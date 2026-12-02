import 'server-only'
import { mondayOf } from '@/lib/accounting/week-plan'
import { endOfWeek } from '@/lib/dates'
import { cents, isRecord, queryError, readerClient, str } from './shared'

/**
 * Cuánto se le pagó a cada uno en una semana (de lunes a domingo): la columna «Pagado esta semana» de la planilla de
 * proveedores, que pidió Tomás el 02/12/2026.
 *
 * Es la misma cuenta que «Pagó» en el Plan de la semana (`acc_report_week_plan`): los pagos más lo pagado en el momento
 * de comprar. Va aparte de ese informe porque el Plan es del acceso completo y esta columna también la ve quien tiene
 * «solo compras y pagos» (el encargado): la RLS de compradores le muestra los pagos a proveedores y nada más.
 */

/** Los comprobantes con los que sale plata hacia un proveedor. */
const PAID_KINDS = ['payment', 'expense'] as const

/** Una semana no llega nunca a tantos pagos; si llegara, mejor un número parcial que una pantalla caída. */
const MAX_ROWS = 1000

export type PaidWeek = {
  /** El lunes y el domingo de la semana. */
  from: string
  to: string
  /** Por proveedor, en centavos. El que no está no recibió nada. */
  byParty: ReadonlyMap<string, number>
}

/** La semana de `day`. Con `branchId`, lo pagado por esa sucursal; sin ella, por todo el bar. */
export async function getPaidWeek(
  tenantId: string,
  params: { day: string; branchId?: string | null },
): Promise<PaidWeek> {
  const from = mondayOf(params.day)
  const to = endOfWeek(from)
  const supabase = await readerClient()
  let query = supabase
    .from('acc_documents')
    .select('party_id, total_cents')
    .eq('tenant_id', tenantId)
    .eq('status', 'posted')
    .in('kind', [...PAID_KINDS])
    .not('party_id', 'is', null)
    .gte('accounting_date', from)
    .lte('accounting_date', to)
  if (params.branchId) query = query.eq('branch_id', params.branchId)
  const { data, error } = await query.limit(MAX_ROWS)
  if (error) throw queryError('acc_documents', error)

  const byParty = new Map<string, number>()
  for (const row of ((data ?? []) as unknown[]).filter(isRecord)) {
    const partyId = str(row.party_id)
    if (!partyId) continue
    byParty.set(partyId, (byParty.get(partyId) ?? 0) + cents(row.total_cents))
  }
  return { from, to, byParty }
}
