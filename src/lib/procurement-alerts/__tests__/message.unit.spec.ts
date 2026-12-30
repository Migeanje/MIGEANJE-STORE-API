import {
  writeCancelFailedAlert,
  writeEstimateFailedAlert,
  writeGoodsComingAlert,
  writeMissingHolidaysAlert,
  writeNoEstimateAlert,
  writeNoOfferAlert,
  writePlacedFailedAlert,
} from "../message"

const NUMBER = "MG-2026-000412"

describe("procurement owner alerts", () => {
  it("says which order has lines without an eligible offer", () => {
    expect(writeNoOfferAlert(NUMBER, 1)).toBe(
      "Pedido MG-2026-000412: 1 línea sin stock no tiene una oferta de proveedor disponible, así que no quedó en tu lista de compras. Consigue el producto por tu cuenta.",
    )
    expect(writeNoOfferAlert(NUMBER, 2)).toBe(
      "Pedido MG-2026-000412: 2 líneas sin stock no tienen una oferta de proveedor disponible, así que no quedaron en tu lista de compras. Consigue los productos por tu cuenta.",
    )
  })

  it("says that bought goods of a canceled order still arrive", () => {
    expect(writeGoodsComingAlert(NUMBER, 1)).toBe(
      "Pedido MG-2026-000412 cancelado: 1 línea ya estaba comprada al proveedor y la mercadería todavía va a llegar. Cuando llegue, regístrala como stock.",
    )
    expect(writeGoodsComingAlert(NUMBER, 3)).toContain(
      "3 líneas ya estaban compradas",
    )
  })

  it("says that the items of an order could not be recorded or canceled", () => {
    expect(writePlacedFailedAlert(NUMBER)).toBe(
      "Pedido MG-2026-000412: falló el registro de sus compras a proveedor. Si el reintento tampoco funciona, revisa el pedido y compra lo que falte.",
    )
    expect(writeCancelFailedAlert(NUMBER)).toBe(
      "Pedido MG-2026-000412 cancelado: falló la cancelación de sus compras a proveedor. No compres nada para este pedido.",
    )
  })

  it("says which years miss holidays", () => {
    expect(writeMissingHolidaysAlert(["2029"])).toBe(
      "Faltan los feriados de 2029 en el calendario: la fecha esperada de algunas compras puede salir antes de tiempo. Cárgalos.",
    )
  })

  it("says that an order has no promised delivery date", () => {
    expect(writeNoEstimateAlert(NUMBER, ["2028", "2029"])).toBe(
      "Pedido MG-2026-000412: quedó sin fecha de entrega prometida porque faltan los feriados de 2028 y 2029 en el calendario. Cárgalos y confirma la fecha con el cliente.",
    )
    expect(writeEstimateFailedAlert(NUMBER)).toBe(
      "Pedido MG-2026-000412: falló el registro de su fecha de entrega prometida. Si el reintento tampoco funciona, confirma la fecha con el cliente.",
    )
  })
})
