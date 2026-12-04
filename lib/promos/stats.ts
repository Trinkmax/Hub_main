/** Cómo viene una promo — PURO y testeado (`tests/lib/promo-draft.test.ts`). Sale de `promos_stats`. */
import { formatCentsShort } from '@/lib/money/format'
import type { Promo } from './types'

export type PromoStat = {
  /** En cuántas cuentas: mesas y ventas de mostrador. */
  tables: number
  /** Cuántas promos con precio propio, y cuántas vueltas sin cargo se sirvieron. */
  units: number
  refills: number
  /** Lo que entró por lo de la promo. */
  soldCents: number
  /** Lo que se dejó de cobrar contra el precio normal. */
  offCents: number
}

const num = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function parseStats(raw: unknown): Map<string, PromoStat> {
  const out = new Map<string, PromoStat>()
  if (!Array.isArray(raw)) return out
  for (const row of raw as Record<string, unknown>[]) {
    if (typeof row?.promo_id !== 'string') continue
    out.set(row.promo_id, {
      tables: num(row.tables),
      units: num(row.units),
      refills: num(row.refills),
      soldCents: num(row.sold_cents),
      offCents: num(row.off_cents),
    })
  }
  return out
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * «18 vendidas en 11 cuentas · $ 486.000 · 3,4 fernet por promo»: lo que el dueño quiere saber de cada una. `null` = todavía no
 * se usó.
 */
export function statWords(
  promo: Pick<Promo, 'kind' | 'parts'>,
  stat: PromoStat | undefined,
): string[] | null {
  if (!stat || stat.tables === 0) return null
  const out: string[] = []
  if (promo.kind === 'combo') {
    out.push(
      `${count(stat.units, 'vendida', 'vendidas')} en ${count(stat.tables, 'cuenta', 'cuentas')}`,
    )
  } else out.push(count(stat.tables, 'cuenta', 'cuentas'))
  out.push(`${formatCentsShort(stat.soldCents)} vendidos`)
  const free = promo.parts.find((part) => part.free)
  if (free && stat.units > 0) {
    // Con la primera de cada promo, que no es una vuelta.
    const each = (stat.refills + stat.units * free.qty) / stat.units
    out.push(
      `${each.toFixed(1).replace('.', ',').replace(/,0$/, '')} ${free.label.toLowerCase()} por promo`,
    )
  }
  if (stat.offCents > 0) out.push(`${formatCentsShort(stat.offCents)} menos que a precio normal`)
  return out
}
