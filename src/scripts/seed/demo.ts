import type {
  CreateCustomerAddressDTO,
  MedusaContainer,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createCustomerAccountWorkflow,
  createCustomerAddressesWorkflow,
  updateInventoryLevelsWorkflow,
} from "@medusajs/medusa/core-flows"
import customerProductFavorite from "../../links/customer-product-favorite"
import { PROCUREMENT_MODULE } from "../../modules/procurement"
import type ProcurementModuleService from "../../modules/procurement/service"
import { UBIGEO_SHIPPING_MODULE } from "../../modules/ubigeo-shipping"
import type UbigeoShippingModuleService from "../../modules/ubigeo-shipping/service"
import { DEMO_ACCOUNT, DEMO_OFFER, DEMO_SUPPLIER } from "../seed-data/demo"
import { PRODUCTS } from "../seed-data/products"
import { assertDemoAllowed, demoPassword } from "./layers"
import { graphRows } from "./query"
import { SETUP } from "./setup"

/** Stock of each in-stock variant (docs/seed-plan.md, step 24). */
export const DEMO_STOCK = 10

export type DemoOptions = {
  /** Defaults to `process.env.NODE_ENV`. */
  nodeEnv?: string
  /** Defaults to `process.env`; holds the demo password. */
  env?: Record<string, string | undefined>
}

export type DemoResult = {
  created: {
    stockLevels: number
    customers: number
    addresses: number
    favorites: number
    suppliers: number
    offers: number
  }
}

type InventoryRow = {
  id: string
  sku: string
  location_levels: { location_id: string; stocked_quantity: number | string }[]
}

/**
 * Step 24: stock 10 on each in-stock variant. Set only while the level's
 * `stocked_quantity` is 0, so stock the owner recorded is never overwritten.
 */
async function seedStock(container: MedusaContainer): Promise<number> {
  const [location] = await graphRows<{ id: string }>(
    container,
    "stock_location",
    ["id"],
    { name: SETUP.stockLocationName },
  )
  const skus = PRODUCTS.flatMap((product) =>
    product.variants
      .filter((variant) => variant.availability === "in_stock")
      .map((variant) => variant.sku),
  )
  const items = await graphRows<InventoryRow>(
    container,
    "inventory_item",
    [
      "id",
      "sku",
      "location_levels.location_id",
      "location_levels.stocked_quantity",
    ],
    { sku: skus },
  )
  const missing = skus.filter((sku) => !items.some((item) => item.sku === sku))
  if (!location || missing.length) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "The demo layer needs the setup and catalog layers first: run `seed.ts setup catalog`.",
    )
  }

  const updates = items.flatMap((item) => {
    const level = item.location_levels.find(
      (candidate) => candidate.location_id === location.id,
    )
    return level && Number(level.stocked_quantity) === 0
      ? [
          {
            inventory_item_id: item.id,
            location_id: location.id,
            stocked_quantity: DEMO_STOCK,
          },
        ]
      : []
  })
  if (updates.length) {
    await updateInventoryLevelsWorkflow(container).run({ input: { updates } })
  }
  return updates.length
}

/** Step 25: the demo supplier, found by name. */
async function ensureSupplier(
  container: MedusaContainer,
): Promise<{ id: string; active: boolean; created: boolean }> {
  const procurement =
    container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
  const [existing] = await procurement.listSuppliers({
    name: DEMO_SUPPLIER.name,
  })
  if (existing) {
    return { id: existing.id, active: existing.active, created: false }
  }
  const supplier = await procurement.createSupplier(DEMO_SUPPLIER)
  return { id: supplier.id, active: supplier.active, created: true }
}

/**
 * Step 26: one offer of the demo supplier per backorder variant, keyed by
 * variant and supplier, so the owner's edits stay. A supplier the owner
 * deactivated gets no new offers.
 */
async function ensureOffers(
  container: MedusaContainer,
  supplier: { id: string; active: boolean },
): Promise<number> {
  if (!supplier.active) return 0
  const skus = PRODUCTS.flatMap((product) =>
    product.variants
      .filter((variant) => variant.availability === "backorder")
      .map((variant) => variant.sku),
  )
  const variants = await graphRows<{
    id: string
    supplier_offers?: ({ supplier_id: string } | null)[] | null
  }>(container, "variant", ["id", "supplier_offers.supplier_id"], {
    sku: skus,
  })
  const missing = variants.filter(
    (variant) =>
      !variant.supplier_offers?.some(
        (offer) => offer?.supplier_id === supplier.id,
      ),
  )
  const procurement =
    container.resolve<ProcurementModuleService>(PROCUREMENT_MODULE)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  for (const variant of missing) {
    const offer = await procurement.createOffer({
      supplier_id: supplier.id,
      ...DEMO_OFFER,
    })
    await link.create({
      [Modules.PRODUCT]: { product_variant_id: variant.id },
      [PROCUREMENT_MODULE]: { supplier_offer_id: offer.id },
    })
  }
  return missing.length
}

/** The auth identity of the demo account: registered once, found by email later. */
async function ensureAuthIdentity(
  container: MedusaContainer,
  password: string,
): Promise<string> {
  const auth = container.resolve(Modules.AUTH)
  const { email } = DEMO_ACCOUNT

  const [existing] = await auth.listProviderIdentities({
    entity_id: email,
    provider: "emailpass",
  })
  if (existing?.auth_identity_id) {
    return existing.auth_identity_id
  }

  const { success, authIdentity, error } = await auth.register("emailpass", {
    body: { email, password },
  } as never)
  if (!success || !authIdentity) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Could not register the demo account: ${error ?? "unknown error"}`,
    )
  }
  return authIdentity.id
}

/** Step 27: the demo customer, keyed by email. */
async function ensureCustomer(
  container: MedusaContainer,
  password: string,
): Promise<{ id: string; created: boolean }> {
  const [existing] = await graphRows<{ id: string }>(
    container,
    "customer",
    ["id"],
    { email: DEMO_ACCOUNT.email },
  )
  if (existing) {
    return { id: existing.id, created: false }
  }

  const authIdentityId = await ensureAuthIdentity(container, password)
  const customer = await createCustomerAccountWorkflow(container).run({
    input: {
      authIdentityId,
      customerData: {
        email: DEMO_ACCOUNT.email,
        first_name: DEMO_ACCOUNT.firstName,
        last_name: DEMO_ACCOUNT.lastName,
        phone: DEMO_ACCOUNT.phone,
      },
    },
  })
  return { id: customer.result.id, created: true }
}

/**
 * The demo email, verified (ADR 0004 point 5; docs/seed-plan.md, step 27).
 * Medusa's sign-in refuses an identity without a verified `auth_verification`
 * row, so the seed requests one through the auth module service and confirms
 * it with the returned code. The service emits no event (the
 * `auth.verification_requested` event comes from the core-flows workflow
 * behind `POST /auth/verification/request`), so no email is sent. Nothing
 * runs when a verified row already exists.
 */
async function ensureEmailVerified(container: MedusaContainer): Promise<void> {
  const auth = container.resolve(Modules.AUTH)
  const { email } = DEMO_ACCOUNT

  const [identity] = await auth.listProviderIdentities({
    entity_id: email,
    provider: "emailpass",
  })
  if (!identity?.auth_identity_id) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `The demo account ${email} has no emailpass identity to verify.`,
    )
  }

  const [existing] = await auth.listAuthVerifications({
    auth_identity_id: identity.auth_identity_id,
    entity_id: email,
    entity_type: "email",
  })
  if (existing?.verified_at) {
    return
  }

  const requested = (await auth.requestAuthVerification({
    auth_identity_id: identity.auth_identity_id,
    entity_id: email,
    entity_type: "email",
    code_provider: "token",
  })) as { code?: string }
  if (!requested.code) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `No verification code was issued for ${email}.`,
    )
  }
  await auth.confirmAuthVerification({ code: requested.code })
}

/**
 * Step 28: the demo addresses, keyed by customer and `address_name`. The
 * address `province` is `subdivisionOf(postal_code)` (ubigeo-shipping), so the
 * reference layer must have run.
 */
async function ensureAddresses(
  container: MedusaContainer,
  customerId: string,
): Promise<number> {
  const ubigeo = container.resolve<UbigeoShippingModuleService>(
    UBIGEO_SHIPPING_MODULE,
  )
  const present = await graphRows<{ address_name: string | null }>(
    container,
    "customer_address",
    ["address_name"],
    { customer_id: customerId },
  )
  const names = new Set(present.map((address) => address.address_name))
  const missing = DEMO_ACCOUNT.addresses.filter(
    (address) => !names.has(address.label),
  )

  const addresses: CreateCustomerAddressDTO[] = []
  for (const address of missing) {
    const province = await ubigeo.subdivisionOf(address.distritoCode)
    if (!province) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Ubigeo ${address.distritoCode} is unknown: run the reference layer first.`,
      )
    }
    addresses.push({
      customer_id: customerId,
      address_name: address.label,
      first_name: DEMO_ACCOUNT.firstName,
      last_name: DEMO_ACCOUNT.lastName,
      address_1: address.line,
      ...(address.reference && { address_2: address.reference }),
      city: address.distritoName,
      province,
      postal_code: address.distritoCode,
      country_code: "pe",
      is_default_shipping: address.isDefaultShipping,
    })
  }
  if (addresses.length) {
    await createCustomerAddressesWorkflow(container).run({
      input: { addresses },
    })
  }
  return addresses.length
}

/**
 * Step 29: the demo favorites, found by product handle. `DEMO_ACCOUNT.favorites`
 * is newest first, so slug i gets `now - i` minutes (docs/seed-plan.md,
 * "Favorites"). A pair that is already linked is skipped: a duplicate
 * `link.create` overwrites `favorited_at` (F3b T3a spike), which would move it.
 */
async function ensureFavorites(
  container: MedusaContainer,
  customerId: string,
): Promise<number> {
  const handles = DEMO_ACCOUNT.favorites
  const products = await graphRows<{ id: string; handle: string }>(
    container,
    "product",
    ["id", "handle"],
    { handle: handles },
  )
  const missing = handles.filter(
    (handle) => !products.some((product) => product.handle === handle),
  )
  if (missing.length) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `The demo favorites need the catalog layer first: run \`seed.ts catalog\` (missing ${missing.join(", ")}).`,
    )
  }

  const linked = await graphRows<{
    product_id: string
    favorited_at: string | Date
  }>(
    container,
    customerProductFavorite.entryPoint,
    ["product_id", "favorited_at"],
    { customer_id: customerId },
  )
  const linkedAt = new Map(
    linked.map((row) => [row.product_id, new Date(row.favorited_at).getTime()]),
  )
  // The date of each slug (by index) that already has a link.
  const dates = new Map<number, number>()
  for (const [index, handle] of handles.entries()) {
    const product = products.find((candidate) => candidate.handle === handle)
    const at = product && linkedAt.get(product.id)
    if (at !== undefined) {
      dates.set(index, at)
    }
  }
  const now = Date.now()
  const link = container.resolve(ContainerRegistrationKeys.LINK)

  let created = 0
  for (const [index, handle] of handles.entries()) {
    const product = products.find((candidate) => candidate.handle === handle)
    if (!product || dates.has(index)) {
      continue
    }
    const at = favoritedAtFor(index, dates, now)
    await link.create({
      [Modules.CUSTOMER]: { customer_id: customerId },
      [Modules.PRODUCT]: { product_id: product.id },
      data: { favorited_at: new Date(at) },
    })
    dates.set(index, at)
    created++
  }
  return created
}

/**
 * The date for slug `index` (0 = newest), given the dates of the slugs that
 * are already linked. A fresh seed gives `now - index` minutes. After a
 * partial run, the date is moved so that it stays older than every lower
 * index and newer than every higher index, so the documented order always
 * holds: a link re-added later than a minute after the others would
 * otherwise get a newer date than a slug that must come after it.
 */
export function favoritedAtFor(
  index: number,
  dates: ReadonlyMap<number, number>,
  now: number,
): number {
  const newer = [...dates]
    .filter(([other]) => other < index)
    .map(([, at]) => at)
  const older = [...dates]
    .filter(([other]) => other > index)
    .map(([, at]) => at)
  const upper = newer.length ? Math.min(...newer) : undefined
  const lower = older.length ? Math.max(...older) : undefined

  let at = now - index * 60_000
  if (upper !== undefined && at >= upper) {
    at = upper - 60_000
  }
  if (lower !== undefined && at <= lower) {
    at = lower + 60_000
    if (upper !== undefined && at >= upper) {
      at = Math.floor((lower + upper) / 2)
    }
  }
  return at
}

/**
 * Demo layer (docs/seed-plan.md, steps 24–29), with the demo email verified.
 * It refuses to run when `NODE_ENV` is `production` and without the demo
 * password variable, before it writes anything.
 */
export async function seedDemo(
  container: MedusaContainer,
  options: DemoOptions = {},
): Promise<DemoResult> {
  assertDemoAllowed(options.nodeEnv ?? process.env.NODE_ENV)
  const password = demoPassword(options.env ?? process.env)

  const stockLevels = await seedStock(container)
  const supplier = await ensureSupplier(container)
  const offers = await ensureOffers(container, supplier)
  const customer = await ensureCustomer(container, password)
  await ensureEmailVerified(container)
  const addresses = await ensureAddresses(container, customer.id)
  const favorites = await ensureFavorites(container, customer.id)

  return {
    created: {
      stockLevels,
      customers: customer.created ? 1 : 0,
      addresses,
      favorites,
      suppliers: supplier.created ? 1 : 0,
      offers,
    },
  }
}
