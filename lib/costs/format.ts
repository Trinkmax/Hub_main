import { formatCents } from '@/lib/money'
import type { BaseUnit } from './types'

/** Cómo se leen los números de Costos. Puro. */

/** Un costo calculado (centavos con decimales) en pesos enteros: `481234.7` → `'$ 4.812'`. */
export function formatCost(cents: number | null | undefined, empty = '—'): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return empty
  return formatCents(Math.round(cents), { decimals: 0 })
}

/** Con centavos cuando la cifra es chica (un huevo, una feta): `33350` → `'$ 333,50'`. */
export function formatCostFine(cents: number | null | undefined, empty = '—'): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return empty
  return Math.abs(cents) < 100_000
    ? formatCents(Math.round(cents), { decimals: 2 })
    : formatCost(cents)
}

const PER: Record<BaseUnit, string> = { kg: 'kg', L: 'L', u: 'u' }

/** `'$ 8.984 / kg'`. */
export function formatUnitCost(
  cents: number | null | undefined,
  base: BaseUnit,
  empty = '—',
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return empty
  return `${formatCostFine(cents)} / ${PER[base]}`
}

/** `0.318` → `'32 %'`. */
export function formatPct(ratio: number | null | undefined, decimals = 0, empty = '—'): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return empty
  const value = (ratio * 100).toLocaleString('es-AR', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  return `${value}\u00a0%`
}

/** `0.102` → `'+10,2 %'`: cuánto subió o bajó. */
export function formatChange(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—'
  const value = Math.abs(ratio * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })
  if (Math.abs(ratio) < 0.0005) return 'igual'
  return `${ratio > 0 ? '+' : '−'}${value}\u00a0%`
}

/** `'2026-01-31'` → `'ene 2026'` si es de otro año o de hace más de dos meses; si no, `'31/01'`. */
export function formatPricedOn(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const [ty, tm] = today.split('-').map(Number)
  if (!y || !m || !d || !ty || !tm) return day
  const months = (ty - y) * 12 + (tm - m)
  if (months >= 2 || months < 0) {
    const names = [
      'ene',
      'feb',
      'mar',
      'abr',
      'may',
      'jun',
      'jul',
      'ago',
      'sep',
      'oct',
      'nov',
      'dic',
    ]
    return `${names[m - 1] ?? ''} ${y}`
  }
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`
}

/** Días entre dos fechas `YYYY-MM-DD` (b − a). */
export function daysBetween(a: string, b: string): number {
  const ta = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)))
  const tb = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)))
  return Math.round((tb - ta) / 86_400_000)
}
