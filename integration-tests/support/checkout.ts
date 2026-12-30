/**
 * Drives a Culqi checkout through the real store routes, as the storefront
 * does: cart, address, shipping method, payment collection, `pp_culqi_culqi`
 * session, client data update and completion.
 */
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createInventoryLevelsWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  createUserAccountWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"

export const CULQI = "pp_culqi_culqi"

/** S/ 118.10 (IGV included) plus S/ 10.00 of shipping and its IGV. */
export const CART_TOTAL_CENTS = 12990

/** The bits of an axios-like client the driver needs. */
export type Api = {
  // biome-ignore lint/suspicious/noExplicitAny: loose HTTP answers.
  get: (url: string, config?: object) => Promise<any>
  // biome-ignore lint/suspicious/noExplicitAny: loose HTTP answers.
  post: (url: string, body?: unknown, config?: object) => Promise<any>
}

/** Stocks a managed variant at a location where it has no level yet. */
export const stockVariant = async (
  container: MedusaContainer,
  variantId: string,
  locationId: string,
  quantity = 1000,
) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [variant],
  } = await query.graph({
    entity: "product_variant",
    fields: ["inventory_items.inventory_item_id"],
    filters: { id: variantId },
  })
  const inventoryItemId = variant.inventory_items?.[0]?.inventory_item_id
  await createInventoryLevelsWorkflow(container).run({
    input: {
      inventory_levels: [
        {
          inventory_item_id: inventoryItemId as string,
          location_id: locationId,
          stocked_quantity: quantity,
        },
      ],
    },
  })
  return inventoryItemId as string
}

export type Checkout = {
  cartId: string
  collectionId: string
  sessionId: string
  email: string
}

/** Everything a Peru store needs to sell one product, plus an admin user. */
export const setupCheckoutStore = async (
  container: MedusaContainer,
  api: Api,
) => {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillment = container.resolve(Modules.FULFILLMENT)

  const {
    result: [salesChannel],
  } = await createSalesChannelsWorkflow(container).run({
    input: { salesChannelsData: [{ name: "Checkout" }] },
  })
  const {
    result: [key],
  } = await createApiKeysWorkflow(container).run({
    input: {
      api_keys: [{ title: "store", type: "publishable", created_by: "test" }],
    },
  })
  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: { id: key.id, add: [salesChannel.id] },
  })
  const {
    result: [region],
  } = await createRegionsWorkflow(container).run({
    input: {
      regions: [
        {
          name: "Peru",
          currency_code: "pen",
          countries: ["pe"],
          payment_providers: [CULQI],
          is_tax_inclusive: true,
        },
      ],
    },
  })
  await createTaxRegionsWorkflow(container).run({
    input: [
      {
        country_code: "pe",
        provider_id: "tp_system",
        default_tax_rate: { name: "IGV", code: "IGV", rate: 18 },
      },
    ],
  })

  const {
    result: [location],
  } = await createStockLocationsWorkflow(container).run({
    input: {
      locations: [
        {
          name: "Lima",
          address: { city: "Lima", country_code: "PE", address_1: "" },
        },
      ],
    },
  })
  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: location.id, add: [salesChannel.id] },
  })
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
  })
  const fulfillmentSet = await fulfillment.createFulfillmentSets({
    name: "Shipping",
    type: "shipping",
    service_zones: [
      { name: "Peru", geo_zones: [{ type: "country", country_code: "pe" }] },
    ],
  })
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
  })
  const {
    result: [profile],
  } = await createShippingProfilesWorkflow(container).run({
    input: { data: [{ name: "Default", type: "default" }] },
  })
  const {
    result: [shippingOption],
  } = await createShippingOptionsWorkflow(container).run({
    input: [
      {
        name: "Standard",
        price_type: "flat" as const,
        provider_id: "manual_manual",
        service_zone_id: fulfillmentSet.service_zones[0].id,
        shipping_profile_id: profile.id,
        type: { label: "Standard", description: "Standard", code: "standard" },
        prices: [{ currency_code: "pen", amount: 10 }],
        rules: [
          {
            attribute: "enabled_in_store",
            value: "true",
            operator: "eq" as const,
          },
          { attribute: "is_return", value: "false", operator: "eq" as const },
        ],
      },
    ],
  })

  const {
    result: [product],
  } = await createProductsWorkflow(container).run({
    input: {
      products: [
        {
          title: "Case",
          status: "published",
          options: [{ title: "Size", values: ["One"] }],
          sales_channels: [{ id: salesChannel.id }],
          shipping_profile_id: profile.id,
          variants: [
            {
              title: "One",
              options: { Size: "One" },
              manage_inventory: true,
              // Price rules are accepted at runtime but not declared.
              prices: [
                {
                  currency_code: "pen",
                  amount: 118.1,
                  rules: { region_id: region.id },
                },
              ] as never,
            },
          ],
        },
      ],
    },
  })

  await stockVariant(container, product.variants[0].id, location.id)

  const credentials = {
    email: "admin@example.com",
    password: "admin-test-password",
  }
  const registered = await api.post(
    "/auth/user/emailpass/register",
    credentials,
  )
  const claims = JSON.parse(
    Buffer.from(registered.data.token.split(".")[1], "base64url").toString(),
  )
  await createUserAccountWorkflow(container).run({
    input: {
      authIdentityId: claims.auth_identity_id,
      userData: { email: credentials.email },
    },
  })
  const login = await api.post("/auth/user/emailpass", credentials)

  return {
    regionId: region.id,
    salesChannelId: salesChannel.id,
    locationId: location.id,
    shippingProfileId: profile.id,
    variantId: product.variants[0].id,
    shippingOptionId: shippingOption.id,
    publishableKey: key.token,
    adminToken: login.data.token as string,
  }
}

export type CheckoutStore = Awaited<ReturnType<typeof setupCheckoutStore>>

export const checkoutDriver = (api: Api, store: () => CheckoutStore) => {
  const options = () => ({
    headers: { "x-publishable-api-key": store().publishableKey },
    validateStatus: () => true,
  })
  const admin = () => ({
    headers: { authorization: `Bearer ${store().adminToken}` },
    validateStatus: () => true,
  })

  /** Set-up steps must succeed; only the step under test may fail. */
  const ok = async (request: ReturnType<Api["post"]>) => {
    const response = await request
    if (response.status !== 200) {
      throw new Error(
        `Checkout step failed: ${response.status} ${JSON.stringify(response.data)}`,
      )
    }
    return response.data
  }

  const newSession = async (
    collectionId: string,
    data?: Record<string, unknown>,
  ) => {
    const { payment_collection } = await ok(
      api.post(
        `/store/payment-collections/${collectionId}/payment-sessions`,
        { provider_id: CULQI, ...(data ? { data } : {}) },
        options(),
      ),
    )
    return payment_collection.payment_sessions[0].id as string
  }

  /** The contact and receipt steps of a boleta. */
  const postBoleta = async (cartId: string) => {
    const url = `/store/carts/${cartId}/receipt`
    await ok(
      api.post(
        url,
        {
          type: null,
          document_type: "dni",
          document_number: "12345678",
          customer_name: "Ana Quispe",
        },
        options(),
      ),
    )
    await ok(api.post(url, { type: "boleta" }, options()))
  }

  return {
    options,
    admin,
    ok,
    newSession,
    postBoleta,

    /**
     * A cart ready to pay, with its Culqi session. `receipt: false` leaves it
     * without a receipt, so it cannot be completed yet.
     */
    start: async (
      email = "buyer@example.com",
      data?: Record<string, unknown>,
      {
        receipt = true,
        address = {},
      }: { receipt?: boolean; address?: Record<string, string> } = {},
    ): Promise<Checkout> => {
      const { cart } = await ok(
        api.post(
          "/store/carts",
          {
            region_id: store().regionId,
            items: [{ variant_id: store().variantId, quantity: 1 }],
          },
          options(),
        ),
      )
      await ok(
        api.post(
          `/store/carts/${cart.id}`,
          {
            email,
            shipping_address: {
              first_name: "Ana",
              last_name: "Quispe",
              address_1: "Av. Arequipa 100",
              city: "Lima",
              country_code: "pe",
              ...address,
            },
          },
          options(),
        ),
      )
      await ok(
        api.post(
          `/store/carts/${cart.id}/shipping-methods`,
          { option_id: store().shippingOptionId },
          options(),
        ),
      )
      if (receipt) {
        await postBoleta(cart.id)
      }
      const { payment_collection } = await ok(
        api.post("/store/payment-collections", { cart_id: cart.id }, options()),
      )
      const sessionId = await newSession(payment_collection.id, data)
      return {
        cartId: cart.id,
        collectionId: payment_collection.id,
        sessionId,
        email,
      }
    },

    /** What the storefront sends after Culqi's checkout gives it a token. */
    sendClientData: (
      checkout: Checkout,
      clientData: Record<string, unknown>,
      sessionId = checkout.sessionId,
    ) =>
      ok(
        api.post(
          `/store/payment-collections/${checkout.collectionId}/payment-sessions/${sessionId}`,
          { client_data: { email: checkout.email, ...clientData } },
          options(),
        ),
      ),

    complete: (checkout: Pick<Checkout, "cartId">) =>
      api.post(`/store/carts/${checkout.cartId}/complete`, {}, options()),

    getCart: async (cartId: string) =>
      (await ok(api.get(`/store/carts/${cartId}`, options()))).cart,
  }
}
