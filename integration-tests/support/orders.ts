import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  cancelOrderWorkflow,
  createOrderFulfillmentWorkflow,
  createOrderPaymentCollectionWorkflow,
  createOrderShipmentWorkflow,
  createOrderWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow,
  markPaymentCollectionAsPaid,
  refundPaymentWorkflow,
} from "@medusajs/medusa/core-flows"
import { formatOrderNumber } from "../../src/lib/order-number"

const FULFILLMENT_PROVIDER_ID = "manual_manual"

export type PlacedOrder = {
  id: string
  displayId: number
  /** `MG-YYYY-NNNNNN`. */
  number: string
  email: string
  /** The order's line items, in creation order. */
  items: Array<{ id: string; quantity: number }>
}

export type PlaceOrderOptions = {
  email: string
  customerId?: string
  /** Units of the single line item. Defaults to 2. */
  quantity?: number
  /** Unit price in major units. Defaults to 50. */
  unitPrice?: number
}

/**
 * Drives real orders through the core-flows workflows an operator would use:
 * place, pay (`pp_system_default`), refund, fulfill, ship, deliver and cancel.
 * Every step is the Medusa workflow, never a direct write, so the statuses the
 * order views read (`getLastPaymentStatus`, `getLastFulfillmentStatus`) are the
 * real ones. Amounts are in major units, like Medusa's.
 *
 * `createOrderDriver` prepares one stock location, shipping profile and shipping
 * option once; call it in `beforeAll`.
 */
export const createOrderDriver = async (
  container: MedusaContainer,
  options: { regionId: string; currencyCode?: string },
) => {
  const currencyCode = options.currencyCode ?? "pen"
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillmentModule = container.resolve(Modules.FULFILLMENT)

  const {
    result: [location],
  } = await createStockLocationsWorkflow(container).run({
    input: {
      locations: [
        {
          name: "Order driver warehouse",
          address: { city: "Lima", country_code: "PE", address_1: "" },
        },
      ],
    },
  })
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_provider_id: FULFILLMENT_PROVIDER_ID },
  })

  const fulfillmentSet = await fulfillmentModule.createFulfillmentSets({
    name: "Order driver shipping",
    type: "shipping",
    service_zones: [
      {
        name: "Peru",
        geo_zones: [{ type: "country", country_code: "pe" }],
      },
    ],
  })
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
  })

  const {
    result: [shippingProfile],
  } = await createShippingProfilesWorkflow(container).run({
    input: { data: [{ name: "Order driver profile", type: "default" }] },
  })
  const {
    result: [shippingOption],
  } = await createShippingOptionsWorkflow(container).run({
    input: [
      {
        name: "Order driver shipping",
        price_type: "flat" as const,
        provider_id: FULFILLMENT_PROVIDER_ID,
        service_zone_id: fulfillmentSet.service_zones[0].id,
        shipping_profile_id: shippingProfile.id,
        type: { label: "Standard", description: "Standard", code: "standard" },
        prices: [{ currency_code: currencyCode, amount: 10 }],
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

  const orderRow = async (orderId: string) => {
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "created_at",
        "total",
        "items.id",
        "items.quantity",
      ],
      filters: { id: orderId },
    })
    return order as unknown as {
      id: string
      display_id: number
      created_at: string
      total: number
      items: Array<{ id: string; quantity: number }>
    }
  }

  const fulfillmentItems = async (orderId: string) =>
    (await orderRow(orderId)).items.map((item) => ({
      id: item.id,
      quantity: Number(item.quantity),
    }))

  return {
    /** Places an order (no payment, no fulfillment). */
    placeOrder: async ({
      email,
      customerId,
      quantity = 2,
      unitPrice = 50,
    }: PlaceOrderOptions): Promise<PlacedOrder> => {
      const { result } = await createOrderWorkflow(container).run({
        input: {
          region_id: options.regionId,
          email,
          ...(customerId ? { customer_id: customerId } : {}),
          currency_code: currencyCode,
          items: [{ title: "Case", quantity, unit_price: unitPrice }],
        },
      })
      const order = await orderRow(result.id)
      return {
        id: order.id,
        displayId: Number(order.display_id),
        number: formatOrderNumber(Number(order.display_id), order.created_at),
        email,
        items: order.items.map((item) => ({
          id: item.id,
          quantity: Number(item.quantity),
        })),
      }
    },

    /**
     * Creates the order's payment collection for its whole total, then
     * authorizes and captures it with `pp_system_default`. Answers the payment
     * id, for `refund`.
     */
    pay: async (orderId: string): Promise<string> => {
      const order = await orderRow(orderId)
      const {
        result: [collection],
      } = await createOrderPaymentCollectionWorkflow(container).run({
        input: { order_id: orderId, amount: Number(order.total) },
      })
      const { result: payment } = await markPaymentCollectionAsPaid(
        container,
      ).run({
        input: { order_id: orderId, payment_collection_id: collection.id },
      })
      return (payment as { id: string }).id
    },

    /** Refunds `amount` (major units) of a captured payment. */
    refund: async (paymentId: string, amount: number): Promise<void> => {
      await refundPaymentWorkflow(container).run({
        input: { payment_id: paymentId, amount },
      })
    },

    /** Creates a fulfillment for every unit of the order. Answers its id. */
    fulfill: async (orderId: string): Promise<string> => {
      const { result } = await createOrderFulfillmentWorkflow(container).run({
        input: {
          order_id: orderId,
          shipping_option_id: shippingOption.id,
          items: await fulfillmentItems(orderId),
        },
      })
      return result.id
    },

    /** Ships a fulfillment (`shipped_at`). */
    ship: async (orderId: string, fulfillmentId: string): Promise<void> => {
      await createOrderShipmentWorkflow(container).run({
        input: {
          order_id: orderId,
          fulfillment_id: fulfillmentId,
          items: await fulfillmentItems(orderId),
        },
      })
    },

    /** Marks a shipped fulfillment as delivered (`delivered_at`). */
    deliver: async (orderId: string, fulfillmentId: string): Promise<void> => {
      await markOrderFulfillmentAsDeliveredWorkflow(container).run({
        input: { orderId, fulfillmentId },
      })
    },

    /**
     * Cancels the order. Medusa refunds any captured payment as part of it, so
     * a paid order ends canceled and refunded.
     */
    cancel: async (orderId: string): Promise<void> => {
      await cancelOrderWorkflow(container).run({
        input: { order_id: orderId },
      })
    },
  }
}

export type OrderDriver = Awaited<ReturnType<typeof createOrderDriver>>
