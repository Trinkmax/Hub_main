import {
  addDays,
  addMonths,
  capitalizeFirst,
  daysBetween,
  eachIsoDay,
  endOfMonth,
  isRealIsoDay,
  monthName,
  startOfMonth,
  weekdayName,
} from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import type { Evaluation } from './engine'
import { buildProductRows, classify, type MatrixCut, type ProductRow } from './products'
import type { MenuProduct, Recipe, RecipeProduct, SaleKind, SalesByDay, SalesRow } from './types'

/**
 * «Ganancia» (Resumen › Ganancia): de lo que se vendió en un período, cuánto se fue en mercadería y cuánto quedó.
 * Puro. Lo pidió un socio así (video del 17/12/2026): «que yo pueda saber más o menos cuánto estamos ganando y no solo
 * cuánto estamos facturando […] facturación, costo, ganancia: las tres cosas así, rápidamente».
 *
 *   vendido   = los renglones vivos de las comandas del día de servicio, a precio de carta («En vivo» llama comandado a
 *               lo mismo, ya sin los descuentos)
 *   mercadería = unidades vendidas × lo que cuesta hacer una (la ficha del producto × las porciones que lleva)
 *   ganancia  = vendido con costo − mercadería − lo que no se cobró (descuentos e invitaciones)
 *
 * Los descuentos se restan enteros de la ganancia (no se reparten con lo que no tiene costo): es la cuenta más
 * prudente, y con las mesas cerradas el número de descuentos es el mismo que «En vivo» le saca a lo comandado.
 *
 * Un producto sin ficha no tiene costo: lo que vendió no entra en la ganancia y se muestra aparte («sin costo
 * todavía»), para no inventar un margen. Los costos son los de hoy: mirar un día viejo dice cuánto dejaría con los
 * precios de compra actuales.
 */

// ─── El período ──────────────────────────────────────────────────────────────

export const PROFIT_VIEWS = ['hoy', 'ayer', '7', '30', 'mes', 'mes-pasado'] as const
export type ProfitShortcut = (typeof PROFIT_VIEWS)[number]
export type ProfitView = ProfitShortcut | 'dia' | 'rango'

/** Lo más que se mira de una vez (la base corta en 100). */
export const MAX_PROFIT_DAYS = 93

export type ProfitPeriod = {
  view: ProfitView
  from: string
  to: string
  days: number
  /** Es un solo día. */
  single: boolean
  /** Incluye el día de servicio en curso: los números se siguen moviendo. */
  live: boolean
}

export type ProfitQuery = {
  ver?: string | null
  dia?: string | null
  desde?: string | null
  hasta?: string | null
}

function period(view: ProfitView, from: string, to: string, today: string): ProfitPeriod {
  return {
    view,
    from,
    to,
    days: daysBetween(from, to) + 1,
    single: from === to,
    live: to >= today,
  }
}

/**
 * Qué período pide la dirección. `today` es el día de servicio en curso. Un día que todavía no llegó, uno mal escrito
 * o un rango al revés son hoy; un rango más largo que el tope se corta desde el final.
 */
export function resolveProfitPeriod(query: ProfitQuery, today: string): ProfitPeriod {
  const yesterday = addDays(today, -1)
  if (isRealIsoDay(query.dia) && query.dia <= today) {
    const view: ProfitView = query.dia === today ? 'hoy' : query.dia === yesterday ? 'ayer' : 'dia'
    return period(view, query.dia, query.dia, today)
  }
  if (isRealIsoDay(query.desde) && isRealIsoDay(query.hasta) && query.desde <= query.hasta) {
    const to = query.hasta > today ? today : query.hasta
    if (query.desde <= to) {
      const earliest = addDays(to, -(MAX_PROFIT_DAYS - 1))
      const from = query.desde < earliest ? earliest : query.desde
      return period(from === to ? 'dia' : 'rango', from, to, today)
    }
  }
  switch (query.ver) {
    case 'ayer':
      return period('ayer', yesterday, yesterday, today)
    case '7':
      return period('7', addDays(today, -6), today, today)
    case '30':
      return period('30', addDays(today, -29), today, today)
    case 'mes':
      return period('mes', startOfMonth(today), today, today)
    case 'mes-pasado': {
      const last = addMonths(startOfMonth(today), -1)
      return period('mes-pasado', last, endOfMonth(last), today)
    }
    default:
      return period('hoy', today, today, today)
  }
}

/** Los parámetros de la dirección para un período (sin el `?`). Hoy no lleva ninguno. */
export function profitSearch(
  target: ProfitShortcut | { dia: string } | { desde: string; hasta: string },
): string {
  if (typeof target === 'string') return target === 'hoy' ? '' : `ver=${target}`
  if ('dia' in target) return `dia=${target.dia}`
  return `desde=${target.desde}&hasta=${target.hasta}`
}

function dayWords(day: string): string {
  return `${weekdayName(day)} ${Number(day.slice(8, 10))} de ${monthName(Number(day.slice(5, 7)))}`
}

/** «del 15 al 21 de diciembre», «del 28 de noviembre al 4 de diciembre». */
export function rangeWords(from: string, to: string): string {
  const day = (iso: string) => Number(iso.slice(8, 10))
  const month = (iso: string) => monthName(Number(iso.slice(5, 7)))
  if (from === to) return `el ${dayWords(from)}`
  if (from.slice(0, 7) === to.slice(0, 7)) return `del ${day(from)} al ${day(to)} de ${month(to)}`
  return `del ${day(from)} de ${month(from)} al ${day(to)} de ${month(to)}`
}

/** El título del período: «Hoy, lunes 21 de diciembre», «Últimos 7 días», «Diciembre, hasta hoy», «Noviembre». */
export function periodTitle(p: ProfitPeriod): string {
  if (p.single) {
    const words = dayWords(p.from)
    if (p.view === 'hoy') return `Hoy, ${words}`
    if (p.view === 'ayer') return `Ayer, ${words}`
    return capitalizeFirst(words)
  }
  if (p.view === '7') return 'Últimos 7 días'
  if (p.view === '30') return 'Últimos 30 días'
  if (p.view === 'mes') return `${capitalizeFirst(monthName(Number(p.to.slice(5, 7))))}, hasta hoy`
  if (p.view === 'mes-pasado') return capitalizeFirst(monthName(Number(p.from.slice(5, 7))))
  return capitalizeFirst(rangeWords(p.from, p.to))
}

/** Cómo se nombra el período adentro de una oración: «hoy», «ayer», «en los últimos 7 días», «en noviembre». */
export function periodPhrase(p: ProfitPeriod): string {
  if (p.view === 'hoy') return 'hoy'
  if (p.view === 'ayer') return 'ayer'
  if (p.single) return `el ${dayWords(p.from)}`
  if (p.view === '7') return 'en los últimos 7 días'
  if (p.view === '30') return 'en los últimos 30 días'
  if (p.view === 'mes') return `en lo que va de ${monthName(Number(p.to.slice(5, 7)))}`
  if (p.view === 'mes-pasado') return `en ${monthName(Number(p.from.slice(5, 7)))}`
  return rangeWords(p.from, p.to)
}

// ─── La cuenta ───────────────────────────────────────────────────────────────

/** Un producto vendido en el período: lo que vendió, lo que costó hacerlo y lo que dejó. */
export type ProfitRow = ProductRow & {
  /** De qué lado sale (por la estación que más lo preparó). Los eventos no tienen estación: `other`. */
  kind: SaleKind
  /** La mercadería de todo lo vendido: unidades × costo de una. `null` sin costo. */
  costTotalCents: number | null
  /** Un rubro que solo existe para cobrar (los «E-…» de los eventos). */
  posOnly: boolean
}

export type ProfitSlice = {
  /** Todo lo vendido. */
  revenueCents: number
  /** Lo vendido de productos con costo. */
  coveredCents: number
  /** La mercadería de esos productos. */
  costCents: number
  /** Lo vendido de productos sin ficha (o con la ficha vacía): no se sabe cuánto dejó. */
  uncoveredCents: number
  units: number
  products: number
  /** Productos con costo. */
  covered: number
}

export type ProfitTotals = ProfitSlice & {
  /** Lo que no se cobró (descuentos e invitaciones) de las cuentas que cerraron en el período. */
  discountCents: number
  /** Lo vendido con costo − mercadería − los descuentos. Sin nada con costo, 0 (no se sabe). */
  profitCents: number
  /** Productos con la ficha a medias: su costo es «por lo menos». */
  partial: number
  /** De cada peso vendido con costo, cuánto es mercadería (0 a 1). `null` si nada de lo vendido tiene costo. */
  costPct: number | null
  /** De cada peso vendido con costo, cuánto queda después de la mercadería y los descuentos (0 a 1). */
  marginPct: number | null
  /** Qué parte de lo vendido tiene costo (0 a 1). `null` sin ventas. */
  coverage: number | null
}

export type ProfitDay = {
  day: string
  revenueCents: number
  coveredCents: number
  costCents: number
  uncoveredCents: number
  discountCents: number
  profitCents: number
  units: number
}

export type ProfitReport = {
  /** Lo vendido, del que más unidades al que menos. */
  rows: ProfitRow[]
  /** Los cortes del mapa de la carta (`null` con menos de cuatro productos para comparar). */
  cut: MatrixCut | null
  totals: ProfitTotals
  byKind: Record<SaleKind, ProfitSlice>
  /** Un renglón por día del período, también los que no vendieron. */
  days: ProfitDay[]
}

const GONE = 'Producto que ya no está en la carta'

function emptySlice(): ProfitSlice {
  return {
    revenueCents: 0,
    coveredCents: 0,
    costCents: 0,
    uncoveredCents: 0,
    units: 0,
    products: 0,
    covered: 0,
  }
}

/** Lo que quedó: lo vendido con costo, menos su mercadería y lo que no se cobró. Sin nada con costo no se sabe: 0. */
function profitOf(covered: number, cost: number, discount: number): number {
  return covered > 0 ? covered - cost - Math.max(discount, 0) : 0
}

export function buildProfit(input: {
  sales: SalesByDay
  /** La carta entera (también lo que hoy está apagado): de acá salen los nombres. */
  menu: ReadonlyArray<MenuProduct>
  products: ReadonlyArray<RecipeProduct>
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'name'>>
  evaluation: Evaluation
  from: string
  to: string
}): ProfitReport {
  const menuById = new Map(input.menu.map((item) => [item.id, item]))

  // Lo vendido de cada producto en todo el período, y de qué lado salió más.
  const sold = new Map<string, { units: number; cents: number; byKind: Record<SaleKind, number> }>()
  for (const row of input.sales.rows) {
    const entry = sold.get(row.menuItemId) ?? {
      units: 0,
      cents: 0,
      byKind: { food: 0, drink: 0, other: 0 },
    }
    entry.units += row.units
    entry.cents += row.revenueCents
    entry.byKind[row.kind] += row.revenueCents > 0 ? row.revenueCents : row.units
    sold.set(row.menuItemId, entry)
  }

  // El precio de cada uno es lo que entró de verdad por unidad (con sus promos), no el de la carta.
  const pseudoMenu: MenuProduct[] = []
  const salesRows: SalesRow[] = []
  for (const [menuItemId, entry] of sold) {
    const known = menuById.get(menuItemId)
    pseudoMenu.push({
      id: menuItemId,
      name: known?.name ?? GONE,
      category: known?.category ?? null,
      group: known?.group ?? null,
      priceCents: entry.units > 0 ? entry.cents / entry.units : 0,
      active: true,
      posOnly: known?.posOnly ?? false,
      position: known?.position ?? Number.MAX_SAFE_INTEGER,
    })
    salesRows.push({ menuItemId, units: entry.units, revenueCents: entry.cents })
  }

  const classified = classify(
    buildProductRows({
      menu: pseudoMenu,
      products: input.products,
      recipes: input.recipes,
      evaluation: input.evaluation,
      sales: salesRows,
    }),
  )

  const unitCost = new Map<string, number>()
  const rows: ProfitRow[] = classified.rows
    .map((row) => {
      const entry = sold.get(row.menuItemId)
      const kinds = entry?.byKind ?? { food: 0, drink: 0, other: 0 }
      const kind: SaleKind =
        kinds.food >= kinds.drink && kinds.food >= kinds.other && kinds.food > 0
          ? 'food'
          : kinds.drink >= kinds.other && kinds.drink > 0
            ? 'drink'
            : 'other'
      if (row.costCents !== null) unitCost.set(row.menuItemId, row.costCents)
      return {
        ...row,
        kind,
        costTotalCents: row.costCents === null ? null : row.costCents * row.units,
        posOnly: menuById.get(row.menuItemId)?.posOnly ?? false,
      }
    })
    .sort(
      (a, b) =>
        b.units - a.units || b.revenueCents - a.revenueCents || a.name.localeCompare(b.name, 'es'),
    )

  const byKind: Record<SaleKind, ProfitSlice> = {
    food: emptySlice(),
    drink: emptySlice(),
    other: emptySlice(),
  }
  const all = emptySlice()
  let partial = 0
  for (const row of rows) {
    for (const slice of [all, byKind[row.kind]]) {
      slice.revenueCents += row.revenueCents
      slice.units += row.units
      slice.products += 1
      if (row.costTotalCents === null) {
        slice.uncoveredCents += row.revenueCents
      } else {
        slice.coveredCents += row.revenueCents
        slice.costCents += row.costTotalCents
        slice.covered += 1
      }
    }
    if (row.costCents !== null && !row.complete) partial += 1
  }

  const discountByDay = new Map<string, number>()
  for (const d of input.sales.discounts) {
    discountByDay.set(d.day, (discountByDay.get(d.day) ?? 0) + d.cents)
  }
  const discountCents = [...discountByDay.values()].reduce((sum, cents) => sum + cents, 0)
  const profitCents = profitOf(all.coveredCents, all.costCents, discountCents)

  // Día por día (también los que no vendieron: la tira no tiene huecos).
  const dayMap = new Map<string, ProfitDay>()
  for (const day of eachIsoDay(input.from, input.to, 200)) {
    dayMap.set(day, {
      day,
      revenueCents: 0,
      coveredCents: 0,
      costCents: 0,
      uncoveredCents: 0,
      discountCents: discountByDay.get(day) ?? 0,
      profitCents: 0,
      units: 0,
    })
  }
  for (const row of input.sales.rows) {
    const day = dayMap.get(row.day)
    if (!day) continue
    day.revenueCents += row.revenueCents
    day.units += row.units
    const cost = unitCost.get(row.menuItemId)
    if (cost === undefined) {
      day.uncoveredCents += row.revenueCents
    } else {
      day.coveredCents += row.revenueCents
      day.costCents += cost * row.units
    }
  }
  const days = [...dayMap.values()].map((day) => ({
    ...day,
    profitCents: profitOf(day.coveredCents, day.costCents, day.discountCents),
  }))

  return {
    rows,
    cut: classified.cut,
    byKind,
    days,
    totals: {
      ...all,
      discountCents,
      profitCents,
      partial,
      costPct: all.coveredCents > 0 ? all.costCents / all.coveredCents : null,
      marginPct: all.coveredCents > 0 ? profitCents / all.coveredCents : null,
      coverage: all.revenueCents > 0 ? all.coveredCents / all.revenueCents : null,
    },
  }
}

/**
 * Lo que dice el período en una oración: cuánto se vendió, cuánto costó y cuánto quedó de cada $ 100. La muestran la
 * pantalla (debajo del número) y Claude (docs/features/claude.md).
 */
export function profitSentence(
  totals: ProfitTotals,
  period: Pick<ProfitPeriod, 'live' | 'single'>,
): string {
  const money = (cents: number) => formatCentsShort(Math.round(cents))
  const sold = totals.revenueCents
  if (sold <= 0) {
    if (period.live) {
      return period.single
        ? 'Todavía no hay nada comandado.'
        : 'Todavía no hay ventas en este período.'
    }
    return period.single ? 'Ese día no hubo ventas.' : 'En ese período no hubo ventas.'
  }
  if (totals.covered === 0) {
    return `Se vendieron ${money(sold)}, pero ningún producto vendido tiene su ficha con costo: todavía no se puede decir cuánto quedó.`
  }
  const left = Math.round((totals.marginPct ?? 0) * 100)
  return totals.uncoveredCents <= 0
    ? `Se vendieron ${money(sold)} y hacer eso costó ${money(totals.costCents)} de mercadería: de cada $ 100, quedaron $ ${left}.`
    : `De los ${money(sold)} vendidos, ${money(totals.coveredCents)} son de productos con ficha: hacerlos costó ${money(totals.costCents)} de mercadería, y de cada $ 100 de esos quedaron $ ${left}. Del resto todavía no se sabe.`
}

/** Las ventas de un período sumadas por producto (para el simulador, que no mira día por día). */
export function salesTotals(sales: SalesByDay): SalesRow[] {
  const byItem = new Map<string, SalesRow>()
  for (const row of sales.rows) {
    const entry = byItem.get(row.menuItemId) ?? {
      menuItemId: row.menuItemId,
      units: 0,
      revenueCents: 0,
    }
    entry.units += row.units
    entry.revenueCents += row.revenueCents
    byItem.set(row.menuItemId, entry)
  }
  return [...byItem.values()]
}
