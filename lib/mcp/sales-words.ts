import { QUADRANT_INFO, type Quadrant } from '@/lib/costs/products'
import {
  type ProfitPeriod,
  type ProfitReport,
  type ProfitRow,
  profitSentence,
} from '@/lib/costs/profit'
import { labelKey } from '@/lib/costs/suggest'
import type { SaleKind, SalesByDay } from '@/lib/costs/types'
import { formatRange, formatWeekdayDayMonth } from '@/lib/dates/format'
import { formatCentsShort } from '@/lib/money/format'
import { some } from './words'

/**
 * Lo que se vendió en un período y lo que dejó, como lo lee Claude: los mismos números y las mismas palabras que Resumen
 * › Ganancia. Puro.
 */

export type SalesFacts = {
  period: ProfitPeriod
  /** De qué sucursal es: una, o «Todas». `null`: la persona ve una sola. */
  branch: string | null
  report: ProfitReport
  sales: SalesByDay
  /** Cada una por separado, si se miran todas. */
  branches: ReadonlyArray<{ name: string; report: ProfitReport }>
}

/** Los que más salen de cada lado, sin pedir todos. */
const SHOWN = 15
/** Lo que trae una búsqueda: con más que esto, la palabra no dice nada. */
const FOUND = 60
/** Los que se nombran al lado de cada sucursal. */
const TOP = 3

const KIND_KEY: Readonly<Record<SaleKind, string>> = {
  food: 'comida',
  drink: 'bebida',
  other: 'eventos_y_otros',
}

/** Espacios comunes: el duro es para la pantalla. */
const plain = (text: string) => text.replace(/\u00a0/g, ' ')
const money = (cents: number) => plain(formatCentsShort(Math.round(cents)))
const moneyIf = (cents: number) => (cents > 0 ? money(cents) : null)

function totalsData({ totals }: ProfitReport) {
  const known = totals.covered > 0
  return some({
    vendido: money(totals.revenueCents),
    descuentos_e_invitaciones: moneyIf(totals.discountCents),
    mercaderia: known ? money(totals.costCents) : null,
    ganancia_bruta: known ? money(totals.profitCents) : null,
    vendido_sin_costo_cargado: moneyIf(totals.uncoveredCents),
  })
}

function productData(row: ProfitRow) {
  return some({
    producto: row.name,
    categoria: row.category,
    unidades: row.units,
    vendido: money(row.revenueCents),
    ganancia: row.contributionCents === null ? null : money(row.contributionCents),
    margen: row.costPct === null ? null : `${Math.round((1 - row.costPct) * 100)} %`,
    en_el_mapa: row.quadrant ? QUADRANT_INFO[row.quadrant].label : null,
  })
}

/** Qué quiere decir cada grupo del mapa de la carta, solo de los que salen. */
function mapLegend(rows: readonly ProfitRow[]) {
  const used = new Set(rows.flatMap((row) => (row.quadrant ? [row.quadrant] : [])))
  return Object.fromEntries(
    (Object.keys(QUADRANT_INFO) as Quadrant[])
      .filter((quadrant) => used.has(quadrant))
      .map((quadrant) => [QUADRANT_INFO[quadrant].label, QUADRANT_INFO[quadrant].short]),
  )
}

/** Lo que cambia cómo se leen los números de esos productos. */
function notes({ report, period }: SalesFacts, rows: readonly ProfitRow[]): string[] {
  const known = rows.filter((row) => row.costCents !== null)
  const partial = known.filter((row) => !row.complete).length
  return [
    ...(known.length > 0
      ? [
          'La ganancia es bruta: no descuenta sueldos, alquiler, servicios ni impuestos.',
          ...(partial > 0
            ? [
                `${partial === 1 ? 'Una ficha está' : `${partial} fichas están`} a medias: la mercadería es por lo menos esa y la ganancia, como mucho esta.`,
              ]
            : []),
        ]
      : []),
    ...(report.totals.discountCents > 0
      ? [
          'Lo vendido va a precio de carta. Lo comandado de hoy_en_el_bar ya no tiene los descuentos.',
        ]
      : []),
    ...(period.live ? ['Cuenta el día de hoy, que sigue abierto.'] : []),
  ]
}

function daysData({ report, branches }: SalesFacts) {
  return report.days
    .filter((day) => day.revenueCents > 0)
    .map((day) =>
      some({
        dia: formatWeekdayDayMonth(day.day),
        vendido: money(day.revenueCents),
        ganancia: day.coveredCents > 0 ? money(day.profitCents) : null,
        ...Object.fromEntries(
          branches.map((branch) => [
            branch.name,
            money(branch.report.days.find((own) => own.day === day.day)?.revenueCents ?? 0),
          ]),
        ),
      }),
    )
}

function rankingData({ report }: SalesFacts, all: boolean) {
  const shown = (Object.keys(KIND_KEY) as SaleKind[]).map((kind) => {
    const rows = report.rows.filter((row) => row.kind === kind)
    return { kind, rows: all ? rows : rows.slice(0, SHOWN) }
  })
  const listed = shown.flatMap(({ rows }) => rows)
  return {
    lo_que_mas_sale: some(
      Object.fromEntries(shown.map(({ kind, rows }) => [KIND_KEY[kind], rows.map(productData)])),
    ),
    como_leer_el_mapa: mapLegend(listed),
    productos_que_no_estan_en_la_lista: report.rows.length - listed.length,
  }
}

/** Con todas las palabras y, si así no aparece nada, en singular: «pintas» es «pinta» y «porrones», «porron». */
function searchFor(search: string, rows: readonly ProfitRow[]): (row: ProfitRow) => boolean {
  const words = labelKey(search).split(' ').filter(Boolean)
  const has = (wanted: readonly string[]) => (row: ProfitRow) => {
    const key = labelKey(`${row.name} ${row.category ?? ''} ${row.group ?? ''}`)
    return wanted.length > 0 && wanted.every((word) => key.includes(word))
  }
  const singular = (end: RegExp) =>
    words.map((word) => (word.length > 3 ? word.replace(end, '') : word))
  const tries = [words, singular(/s$/), singular(/es$/)].map(has)
  return tries.find((matches) => rows.some(matches)) ?? has(words)
}

/** Un producto o una categoría: cuánto salió, qué días y en qué sucursal. */
function searchData(facts: SalesFacts, search: string) {
  const matches = searchFor(search, facts.report.rows)
  const rows = facts.report.rows.filter(matches)
  if (rows.length === 0) {
    return {
      busqueda: search,
      nota: 'No se vendió nada con ese nombre en el período. Puede estar escrito distinto en la carta: con menos letras se encuentra más fácil.',
    }
  }
  const sum = (list: ReadonlyArray<{ units: number; revenueCents: number }>) => ({
    unidades: list.reduce((total, row) => total + row.units, 0),
    vendido: money(list.reduce((total, row) => total + row.revenueCents, 0)),
  })
  const ids = new Set(rows.map((row) => row.menuItemId))
  const sold = facts.sales.rows.filter((row) => ids.has(row.menuItemId))
  const days = [...new Set(sold.map((row) => row.day))].sort()
  return {
    busqueda: search,
    ...sum(rows),
    productos: rows.slice(0, FOUND).map(productData),
    productos_que_no_estan_en_la_lista: Math.max(0, rows.length - FOUND),
    por_sucursal: facts.branches.map((branch) => ({
      sucursal: branch.name,
      ...sum(branch.report.rows.filter(matches)),
    })),
    por_dia: facts.period.single
      ? []
      : days.map((day) => ({
          dia: formatWeekdayDayMonth(day),
          ...sum(sold.filter((row) => row.day === day)),
        })),
    aclaraciones: notes(facts, rows),
  }
}

export function salesData(
  facts: SalesFacts,
  show: { search?: string; all?: boolean } = {},
): Record<string, unknown> {
  const { period, report, branches } = facts
  const head = { periodo: formatRange(period.from, period.to), sucursal: facts.branch }
  if (report.rows.length === 0) {
    return some({ ...head, nota: profitSentence(report.totals, period) })
  }
  if (show.search) return some({ ...head, ...searchData(facts, show.search) })
  return some({
    ...head,
    en_una_oracion: plain(profitSentence(report.totals, period)),
    ...totalsData(report),
    por_sucursal: branches.map((branch) => ({
      sucursal: branch.name,
      ...totalsData(branch.report),
      lo_que_mas_sale: branch.report.rows
        .slice(0, TOP)
        .map((row) => `${row.name} (${row.units})`)
        .join(', '),
    })),
    ...(period.single
      ? {}
      : {
          dias_del_periodo: period.days,
          dias_con_ventas: report.days.filter((day) => day.revenueCents > 0).length,
          por_dia: daysData(facts),
        }),
    ...rankingData(facts, show.all === true),
    aclaraciones: notes(facts, report.rows),
  })
}
