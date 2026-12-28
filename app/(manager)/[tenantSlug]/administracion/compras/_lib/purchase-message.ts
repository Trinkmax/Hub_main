import { exactAmountText } from '@/components/administracion/acciones/gasto-papel'
import { formatIsoDay } from '@/lib/dates'

/**
 * El mensaje de una compra recién cargada, para pegar en WhatsApp. Puro.
 *
 * Pedido de HUB (28/12/2026): «al momento de cargar una compra, dar la posibilidad de copiar mensaje con el detalle: a
 * qué proveedor, qué monto, fecha. La idea es […] que el encargado lo envíe por WhatsApp para nosotros darle seguimiento
 * a lo que no llegó». Es eso y nada más, para leerlo de un vistazo en el grupo: la sucursal va si el bar tiene más de una
 * y la nota, si la persona escribió algo (ahí se anota lo que faltó).
 */
export type PurchaseMessageFacts = {
  /** `expense`: se pagó sin decir a quién (no hay proveedor al que seguirle nada). */
  kind: 'purchase' | 'expense' | 'credit_note' | 'debit_note'
  supplier: string | null
  /** En qué fue; se dice solo si no hay proveedor. */
  category: string | null
  totalCents: number
  /** La fecha del papel (`yyyy-MM-dd`). */
  date: string
  note: string | null
}

const TITLE: Readonly<Record<PurchaseMessageFacts['kind'], string>> = {
  purchase: 'Compra cargada',
  expense: 'Gasto cargado',
  credit_note: 'Nota de crédito cargada',
  debit_note: 'Nota de débito cargada',
}

/** `branch`: el nombre de la sucursal, o `null` en un bar de una sola. */
export function purchaseMessage(facts: PurchaseMessageFacts, branch: string | null): string {
  const who = facts.supplier?.trim()
  const what = facts.category?.trim()
  const note = facts.note?.trim()
  const lines = [
    // Entre asteriscos, WhatsApp lo pone en negrita.
    `*${[TITLE[facts.kind], branch?.trim()].filter(Boolean).join(' · ')}*`,
    who ? `Proveedor: ${who}` : what ? `Concepto: ${what}` : null,
    `Monto: ${exactAmountText(facts.totalCents)}`,
    `Fecha: ${formatIsoDay(facts.date)}`,
    note ? `Nota: ${note}` : null,
  ]
  return (
    lines
      .filter((line): line is string => line !== null)
      .join('\n')
      // El espacio que no se corta de «$ 1.200» es de la pantalla: en un chat estorba para buscar el monto.
      .replaceAll(String.fromCharCode(160), ' ')
  )
}
