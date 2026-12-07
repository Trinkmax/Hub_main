import { formatCentsShort } from '@/lib/money'

/**
 * Mirando una sucursal, el estado de cuenta cuenta cada pago (nota de crédito, cobro, saldo a favor) donde está la
 * deuda que canceló: en su sucursal, lo que fue a deudas de ahí más lo que no canceló nada; en otra, lo que fue a
 * deudas de esa (HUB, 07/12/2026: un pago a Waggon cargado en Alta Córdoba pagó también facturas del Cerro, y la
 * tabla de Alta Córdoba lo restaba entero). Lo arma `acc_report_party_statement`; acá, la línea que lo explica.
 */

/** `part`: parte de un comprobante de esta sucursal (el resto fue a otra). `other_branch`: de otra sucursal, por lo que pagó acá. */
export type StatementBranchShare = 'part' | 'other_branch'

export function parseBranchShare(value: unknown): StatementBranchShare | null {
  return value === 'part' || value === 'other_branch' ? value : null
}

/**
 * «De $ 971.063: $ 609.778 fueron a facturas en Cerro.» / «De $ 20.000: todo fue a facturas en Alta Córdoba.» (un
 * pago de acá que fue entero a otra: sigue a la vista, sin importe) / «Cargado en Alta Córdoba: de $ 971.063, esto fue
 * a facturas de acá.» Sin reparto, nada.
 */
export function statementBranchNote(input: {
  share: StatementBranchShare | null
  /** Lo que el renglón cuenta en la sucursal que se mira. */
  shownCents: number
  /** El renglón entero. */
  fullCents: number | null
  /** Con `part`, las otras sucursales; con `other_branch`, la del comprobante (`null` = de todo el bar). */
  otherBranchNames: string | null
  group: 'payables' | 'receivables'
}): string | null {
  const { share, shownCents, fullCents, otherBranchNames, group } = input
  if (share === null || fullCents === null || fullCents <= 0) return null
  const what = group === 'payables' ? 'facturas' : 'ventas'
  const whole = formatCentsShort(fullCents)
  if (share === 'part') {
    const elsewhere = Math.max(fullCents - shownCents, 0)
    const where = otherBranchNames ? `en ${otherBranchNames}` : 'de otra sucursal'
    if (shownCents <= 0) return `De ${whole}: todo fue a ${what} ${where}.`
    return `De ${whole}: ${formatCentsShort(elsewhere)} fueron a ${what} ${where}.`
  }
  const from = otherBranchNames ? `Cargado en ${otherBranchNames}` : 'Cargado para todo el bar'
  return `${from}: de ${whole}, esto fue a ${what} de acá.`
}
