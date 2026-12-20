import { overtimeAccess } from '@/lib/accounting/overtime-access'
import { type FeatureKey, STRICT_FEATURES, type TenantFeatures } from '@/lib/platform/features'
import { type AccessNeed, meetsNeed, type PermissionViewer } from '@/lib/tenant/permissions'
import type { AccountingAccess } from '@/lib/tenant/types'

/**
 * La puerta de una entrada del menú o de una pestaña de sección: quién la ve. UNA sola regla para el menú, las pestañas y
 * la vista previa de un rol, así no se separan con el tiempo. Solo decide qué se muestra: la página y la base vuelven a
 * decidir todo. Puro.
 */
export type NavGate = {
  /** Lo que hay que poder (`lib/tenant/permissions.ts`): un permiso, alguno de varios, o ser el dueño. Falta = todos. */
  need?: AccessNeed
  /** Una condición que no es un permiso (la contadora en Administración, quién tiene «Salón» para volver). */
  when?: (viewer: PermissionViewer) => boolean
  /** Solo con esta función prendida en el bar (o si quien mira es superadmin, salvo las `STRICT_FEATURES`). */
  feature?: FeatureKey
  /**
   * Administración (H.0): además, el acceso que da la base.
   * `read` = la ve quien tiene acceso de lectura (contadora o dueño habilitado); `read_or_setup` = también el dueño que
   * puede hacer la puesta en marcha; `buy` = también quien entra solo a Compras y pagos; `overtime` = el equipo que carga
   * las horas extra (el encargado: `overtimeAccess` = `staff`). Los socios y la contadora las tienen adentro de «Gastos y
   * sueldos». El superadmin no saltea esto.
   */
  accounting?: AccountingGate
}

export type AccountingGate = 'read' | 'read_or_setup' | 'buy' | 'overtime'

/** Quién mira, tal como sale de `requireTenantAccess`. */
export type NavViewer = PermissionViewer & {
  features: TenantFeatures
  isPlatformAdmin: boolean
  accounting: AccountingAccess
}

/** Sin Administración: lo que se usa si quien llama no pasa el acceso. */
export const NO_ACCOUNTING: AccountingAccess = {
  enabled: false,
  setUp: false,
  read: false,
  write: false,
  admin: false,
  canSetUp: false,
}

export function gateAllows(gate: NavGate, viewer: NavViewer): boolean {
  const canOk = gate.need === undefined || meetsNeed(viewer, gate.need)
  const whenOk = !gate.when || gate.when(viewer)
  // Administración y Contabilidad no se saltean por ser superadmin.
  const featureOk =
    !gate.feature ||
    (!STRICT_FEATURES.has(gate.feature) && viewer.isPlatformAdmin) ||
    viewer.features[gate.feature]
  return canOk && whenOk && featureOk && accountingOk(gate.accounting, viewer)
}

function accountingOk(gate: AccountingGate | undefined, viewer: NavViewer): boolean {
  if (!gate) return true
  const { accounting } = viewer
  // Las horas extra sueltas: el equipo que las carga (su rol, no un acceso por persona). Quien lee Administración entera
  // las tiene como solapa de «Gastos y sueldos».
  if (gate === 'overtime') return overtimeAccess(viewer) === 'staff'
  // `read` y `canSetUp` ya traen el flag del bar adentro (parseAccountingAccess),
  // pero se pide `enabled` igual: fail-closed si alguien arma el objeto a mano.
  if (!accounting.enabled) return false
  if (gate === 'read') return accounting.read
  // Compras y pagos: quien lee todo y quien entra solo ahí (`buyRead`; si la base no lo manda, falta y vale lo de siempre).
  if (gate === 'buy') return accounting.read || accounting.buyRead === true
  return accounting.read || accounting.canSetUp
}
