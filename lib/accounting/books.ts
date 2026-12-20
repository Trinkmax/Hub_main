/**
 * ¿El bar lleva la contabilidad en el sistema? (interruptor `books`, apagado para todos desde el 18/12/2026).
 *
 * Apagada no es que no haya asientos: se hacen solos por atrás con cada carga (de ahí salen lo que se le debe a
 * cada proveedor y la plata de cada caja). Lo que se apaga es lo que se MUESTRA y lo que se PREGUNTA: las pantallas
 * de Contabilidad, «Ver el asiento», el IVA, las percepciones y los avisos que solo le sirven a una contadora.
 * Prenderla lo devuelve todo, con los asientos de mientras tanto adentro.
 *
 * Puro: lo usan el layout, las páginas, las acciones y los tests. Detalle en
 * `docs/features/administracion-sin-contabilidad.md`.
 */

import { isFeatureEnabled } from '@/lib/platform/features'
import type { Tenant } from '@/lib/tenant/types'
import type { SummaryAttentionKind } from './queries/summary'
import type { WarningKey } from './types'

export function keepsBooks(tenant: Pick<Tenant, 'feature_flags'>): boolean {
  return isFeatureEnabled(tenant, 'books')
}

/**
 * Los avisos que, sin contabilidad, no frenan el guardado con un cartel: se dan por aceptados (y quedan anotados en
 * el comprobante, como cuando los tocaba una persona).
 *
 * - `treasury_negative`: la caja queda en negativo. En HUB salía en casi todos los pagos (141 de 154) porque el
 *   saldo de Mercado Pago no se concilia: un «¿guardar igual?» que siempre se contesta que sí (347 veces en un
 *   mes). El formulario ya lo dice abajo de «¿De dónde salió la plata?», sin frenar.
 * - `voucher_condition`, `voucher_m`: ese papel no deja recuperar el IVA.
 * - `vat_diff`: el IVA no da justo.
 * - `late_registration`: la factura es vieja y va al Libro IVA de otro mes.
 *
 * Los que sí protegen a quien carga siguen preguntando: el duplicado, un importe raro, dar por pagada una
 * diferencia.
 */
export const BOOKS_ONLY_WARNINGS = [
  'treasury_negative',
  'voucher_condition',
  'voucher_m',
  'vat_diff',
  'late_registration',
] as const satisfies readonly WarningKey[]

/** Los avisos del Resumen que hablan de los libros: cerrar el mes, el IVA de las comisiones sin factura. */
const BOOKS_ONLY_ATTENTION: ReadonlySet<SummaryAttentionKind> = new Set<SummaryAttentionKind>([
  'month_ready',
  'vat_pending_documentation',
])

/** Los avisos del Resumen que le tocan a este bar. */
export function attentionForBar<T extends { kind: SummaryAttentionKind }>(
  attention: readonly T[],
  books: boolean,
): T[] {
  return attention.filter((item) => books || !BOOKS_ONLY_ATTENTION.has(item.kind))
}

const NO_WARNINGS: ReadonlySet<WarningKey> = new Set<WarningKey>()
const QUIET_WARNINGS: ReadonlySet<WarningKey> = new Set<WarningKey>(BOOKS_ONLY_WARNINGS)

/**
 * Los avisos que este bar no pregunta. El guardado los da por aceptados cuando aparecen —nunca de antemano—, así en el
 * comprobante queda anotado solo lo que de verdad pasó.
 */
export function quietWarnings(tenant: Pick<Tenant, 'feature_flags'>): ReadonlySet<WarningKey> {
  return keepsBooks(tenant) ? NO_WARNINGS : QUIET_WARNINGS
}
