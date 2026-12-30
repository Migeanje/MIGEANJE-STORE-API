import type { MedusaContainer } from "@medusajs/framework/types"
import { UBIGEO_SHIPPING_MODULE } from "../modules/ubigeo-shipping"
import {
  SHIPPING_ZONE_LABELS,
  type ShippingZone,
} from "../modules/ubigeo-shipping/domain/shipping-zone"
import type UbigeoShippingModuleService from "../modules/ubigeo-shipping/service"
import type { ResolvedUbigeo } from "../modules/ubigeo-shipping/service"
import { maskRecipient, maskStreet } from "./order-mask"
import {
  buildOrderView,
  ORDER_VIEW_FIELDS,
  type OrderView,
  type OrderViewRecord,
} from "./order-view"

/**
 * The order view of tracking and confirmation (contract map, Orders section):
 * the account list's view plus the delivery, receipt and masked buyer data.
 * The receipt's document and name are never loaded.
 */
export const ORDER_DETAIL_FIELDS = [
  ...ORDER_VIEW_FIELDS,
  "delivery_estimate.zone",
  "delivery_estimate.transit_min_days",
  "delivery_estimate.transit_max_days",
  "delivery_estimate.lead_time_min_days",
  "delivery_estimate.lead_time_max_days",
  "delivery_estimate.delivery_from",
  "delivery_estimate.delivery_to",
  "cart.receipt_request.type",
  "procurement_items.line_item_id",
  "procurement_items.lead_time_min_days",
  "procurement_items.lead_time_max_days",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.address_1",
  "shipping_address.postal_code",
]

type DayRange = { min: number; max: number }

/** An order as the Query returns it for `ORDER_DETAIL_FIELDS`. */
export type OrderDetailRecord = Omit<OrderViewRecord, "procurement_items"> & {
  procurement_items?:
    | (
        | (NonNullable<
            NonNullable<OrderViewRecord["procurement_items"]>[number]
          > & {
            line_item_id: string
            lead_time_min_days: number
            lead_time_max_days: number
          })
        | null
      )[]
    | null
  delivery_estimate?: {
    zone: ShippingZone
    transit_min_days: number
    transit_max_days: number
    lead_time_min_days: number | null
    lead_time_max_days: number | null
    delivery_from: string
    delivery_to: string
  } | null
  cart?: {
    receipt_request?: { type: "boleta" | "factura" | null } | null
  } | null
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    address_1?: string | null
    postal_code?: string | null
  } | null
}

export type ItemAvailability = {
  status: "in_stock" | "backorder"
  lead_time_days: DayRange | null
}

export type OrderDetail = Omit<OrderView, "items"> & {
  items: Array<
    OrderView["items"][number] & { availability: ItemAvailability | null }
  >
  delivery_estimate: {
    delivery_from: string
    delivery_to: string
    transit_days: DayRange
    lead_time_days: DayRange | null
  } | null
  shipping: {
    zone: ShippingZone | null
    zone_name: string | null
    departamento: string | null
  } | null
  receipt: { type: "boleta" | "factura" } | null
  buyer: {
    recipient: string | null
    street: string | null
    distrito: string | null
    provincia: string | null
    departamento: string | null
  } | null
}

const deliveryEstimateOf = (
  estimate: OrderDetailRecord["delivery_estimate"],
): OrderDetail["delivery_estimate"] => {
  if (!estimate) return null
  const { lead_time_min_days: min, lead_time_max_days: max } = estimate
  return {
    delivery_from: estimate.delivery_from,
    delivery_to: estimate.delivery_to,
    transit_days: {
      min: estimate.transit_min_days,
      max: estimate.transit_max_days,
    },
    lead_time_days: min === null || max === null ? null : { min, max },
  }
}

/**
 * A line bought for the order was sold on order, whatever its item's status.
 * Any other was in stock, which is only known once the snapshot exists.
 */
const availabilityOf = (
  order: OrderDetailRecord,
  lineId: string,
): ItemAvailability | null => {
  const bought = (order.procurement_items ?? []).flatMap((item) =>
    item?.line_item_id === lineId ? [item] : [],
  )
  if (bought.length) {
    return {
      status: "backorder",
      lead_time_days: {
        min: Math.max(...bought.map((item) => item.lead_time_min_days)),
        max: Math.max(...bought.map((item) => item.lead_time_max_days)),
      },
    }
  }
  return order.delivery_estimate
    ? { status: "in_stock", lead_time_days: null }
    : null
}

/**
 * Adds the detail to the order view. `place` is the one of the shipping
 * address distrito code, or null when unknown. Null for a draft order.
 */
export const buildOrderDetail = (
  order: OrderDetailRecord,
  place: ResolvedUbigeo | null,
): OrderDetail | null => {
  const view = buildOrderView(order)
  if (!view) return null

  const zone = order.delivery_estimate?.zone ?? null
  const departamento = place?.departamento.name ?? null
  const type = order.cart?.receipt_request?.type
  const address = order.shipping_address

  return {
    ...view,
    items: view.items.map((item) => ({
      ...item,
      availability: availabilityOf(order, item.id),
    })),
    delivery_estimate: deliveryEstimateOf(order.delivery_estimate),
    shipping:
      zone || departamento
        ? {
            zone,
            zone_name: zone ? SHIPPING_ZONE_LABELS[zone] : null,
            departamento,
          }
        : null,
    receipt: type ? { type } : null,
    buyer: address
      ? {
          recipient: maskRecipient(address.first_name, address.last_name),
          street: maskStreet(address.address_1),
          distrito: place?.distrito.name ?? null,
          provincia: place?.provincia.name ?? null,
          departamento,
        }
      : null,
  }
}

/** `buildOrderDetail` with the places of the order's distrito code. */
export const readOrderDetail = async (
  container: MedusaContainer,
  order: OrderDetailRecord,
): Promise<OrderDetail | null> => {
  const code = order.shipping_address?.postal_code
  const place = code
    ? await container
        .resolve<UbigeoShippingModuleService>(UBIGEO_SHIPPING_MODULE)
        .resolveDistrito(code)
    : null
  return buildOrderDetail(order, place)
}
