/**
 * The owner's procurement alerts, in Spanish. They carry the order number and
 * counts only, never personal data.
 */

export const writeNoOfferAlert = (order: string, lines: number): string => {
  const [subject, rest] =
    lines === 1
      ? [
          "línea sin stock no tiene",
          "no quedó en tu lista de compras. Consigue el producto",
        ]
      : [
          "líneas sin stock no tienen",
          "no quedaron en tu lista de compras. Consigue los productos",
        ]
  return `Pedido ${order}: ${lines} ${subject} una oferta de proveedor disponible, así que ${rest} por tu cuenta.`
}

export const writeGoodsComingAlert = (order: string, lines: number): string => {
  const bought =
    lines === 1 ? "línea ya estaba comprada" : "líneas ya estaban compradas"
  return `Pedido ${order} cancelado: ${lines} ${bought} al proveedor y la mercadería todavía va a llegar. Cuando llegue, regístrala como stock.`
}

export const writePlacedFailedAlert = (order: string): string =>
  `Pedido ${order}: falló el registro de sus compras a proveedor. Si el reintento tampoco funciona, revisa el pedido y compra lo que falte.`

export const writeCancelFailedAlert = (order: string): string =>
  `Pedido ${order} cancelado: falló la cancelación de sus compras a proveedor. No compres nada para este pedido.`

export const writeMissingHolidaysAlert = (years: string[]): string =>
  `Faltan los feriados de ${years.join(" y ")} en el calendario: la fecha esperada de algunas compras puede salir antes de tiempo. Cárgalos.`

export const writeNoEstimateAlert = (order: string, years: string[]): string =>
  `Pedido ${order}: quedó sin fecha de entrega prometida porque faltan los feriados de ${years.join(" y ")} en el calendario. Cárgalos y confirma la fecha con el cliente.`

export const writeEstimateFailedAlert = (order: string): string =>
  `Pedido ${order}: falló el registro de su fecha de entrega prometida. Si el reintento tampoco funciona, confirma la fecha con el cliente.`
