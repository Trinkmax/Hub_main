/**
 * La planilla del mes de Ventas: qué dice cada renglón, qué se puede hacer desde él, los tres números
 * de arriba y las oraciones que acompañan. Puro (sin lecturas): sale de lo que ya arma la pantalla
 * (`buildProjection`, `monthDays`) y lo prueban `administracion-ventas-planilla.test.tsx`,
 * `administracion-ventas-vista.test.ts` y `administracion-ventas-noche.test.ts`.
 *
 * Un solo «vendido» para todo el mes: el de cada renglón es la venta neta (sin las comisiones
 * estimadas), que es contra lo que se mide el cumplimiento desde la planilla de los socios. Así la
 * suma de los renglones ES el número de arriba y el del Resumen. Un día sin cargar nunca es un cero.
 */

import { hrefWith } from '@/components/administracion/cajas-ventas/periods'
import type { TotalizerItem } from '@/components/administracion/planilla/totalizer'
import type { PostingCatalog } from '@/lib/accounting/context'
import type { MonthDay, MonthDayState } from '@/lib/accounting/home'
import type {
  CashCheck,
  CashTotals,
  Compliance,
  ComplianceTone,
  ProjectionDay,
  ProjectionSummary,
  ProjectionTotals,
} from '@/lib/accounting/projection'
import { cashDiffText, complianceTone } from '@/lib/accounting/projection'
import type { BranchFilter } from '@/lib/branches/filter'
import type { BranchScope } from '@/lib/branches/types'
import {
  capitalizeFirst,
  formatDayMonth,
  isRealIsoDay,
  monthName,
  WEEKDAY_NAMES_MIN,
  weekdayName,
  weekdayOf,
} from '@/lib/dates'
import { formatCents, formatCentsShort, NBSP } from '@/lib/money'

// ─── La sucursal ─────────────────────────────────────────────────────────────

/**
 * La sucursal que mira Ventas (entrega 2 de sucursales): con una elegida arriba se ve y se carga lo suyo; mirando
 * «Todas» los números son sumas y lo que se carga pide la sucursal (`BranchField`).
 */
export type VentasBranch = {
  /** La sucursal de las lecturas y de lo que se guarda (`p_branch_id`); `null` = «Todas» (o un bar sin sucursales). */
  id: string | null
  /** Mirando «Todas» con varias sucursales: el objetivo y lo que entró son sumas, y se cargan eligiendo una. */
  summed: boolean
}

/** Todo el bar, como antes de las sucursales (y lo que ven las pruebas sin sucursal). */
export const WHOLE_BAR_VENTAS: VentasBranch = { id: null, summed: false }

export function ventasBranchOf(
  scope: Pick<BranchScope, 'isAll' | 'multi' | 'current'>,
): VentasBranch {
  return {
    id: scope.isAll ? null : (scope.current?.id ?? null),
    summed: scope.isAll && scope.multi,
  }
}

/**
 * El filtro de las listas de comprobantes (`listDocuments`): los de esa sucursal; mirando «Todas», todos (también
 * los de todo el bar). Ventas pide el nivel completo, que solo tienen los dueños y la contadora: ven todas.
 */
export function ventasBranchFilter(branch: VentasBranch): BranchFilter {
  return branch.id ? { ids: [branch.id] } : { ids: null }
}

/**
 * La oración del pie sobre desde cuándo se piden cierres, cuando el mes tiene días que no deben ninguno. Con
 * `closesDue` (cada sucursal debe cierres desde que abrió o desde su primer cierre), el primer día que debe; sin él,
 * el arranque de los libros, como siempre. `null` si todos los días que pasaron deben su cierre.
 */
export function closesStartNote(
  days: ReadonlyArray<Pick<MonthDay, 'state'>>,
  projectionDays: ReadonlyArray<Pick<ProjectionDay, 'day' | 'closes' | 'closesDue'>>,
  opts: { booksStart: string | null; reader?: boolean },
): string | null {
  if (!days.some((d) => d.state === 'before')) return null
  const known = projectionDays.length > 0 && projectionDays.every((d) => d.closesDue !== null)
  if (!known) {
    return opts.booksStart ? `Los cierres arrancan el ${formatDayMonth(opts.booksStart)}.` : null
  }
  const first = projectionDays.find((d) => (d.closesDue ?? 0) > 0 || d.closes > 0)
  if (first) return `Los cierres arrancan el ${formatDayMonth(first.day)}.`
  return opts.reader
    ? 'Los cierres se piden desde el primero que se cargue.'
    : 'Los cierres se piden desde el primero que cargues.'
}

/** Al lado de «Ver cierre» de un día al que le falta el de otra sucursal: «Falta 1». */
export function missingClosesHint(missing: number): string | null {
  if (!Number.isFinite(missing) || missing <= 0) return null
  return missing === 1 ? 'Falta 1' : `Faltan ${missing}`
}

// ─── Los días ────────────────────────────────────────────────────────────────

/** El día en su renglón: «lu 02». Vacío si no es un día real. */
export function dayCell(day: string): string {
  if (!isRealIsoDay(day)) return ''
  return `${WEEKDAY_NAMES_MIN[weekdayOf(day)] ?? ''} ${day.slice(8, 10)}`
}

/** «lunes 02/11», para los lectores de pantalla de las celdas que se escriben. */
export function longDay(day: string): string {
  return `${weekdayName(day)} ${formatDayMonth(day)}`.trim()
}

/** «Miércoles 7 de octubre». Vacío si no es un día real. */
export function longDayTitle(day: string): string {
  if (!isRealIsoDay(day)) return ''
  const month = monthName(Number(day.slice(5, 7)))
  return capitalizeFirst(`${weekdayName(day)} ${Number(day.slice(8, 10))} de ${month}`)
}

/** «a», «a y b», «a, b y c». */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`
}

/** El evento del calendario y la nota del día, en la línea chica debajo del día. */
export function dayExtra(events: readonly string[], note: string | null): string | null {
  const parts = [...events, ...(note ? [note] : [])]
  return parts.length > 0 ? parts.join(' · ') : null
}

// ─── Los objetivos mientras se escriben ──────────────────────────────────────

/**
 * Lo recién guardado, por día: se muestra hasta que la página trae el dato nuevo. `from` es lo que
 * decía la página al guardar: cuando ya dice otra cosa, manda la página.
 */
export type PendingTargets = Readonly<Record<string, { from: number | null; value: number | null }>>

/** El objetivo guardado de un día: el de la página o, mientras viaja, el recién guardado. */
export function savedTarget(
  server: number | null,
  pending: PendingTargets[string] | undefined,
): number | null {
  return pending && pending.from === server ? pending.value : server
}

/**
 * Las filas de la base con los objetivos de la pantalla: lo que se está escribiendo manda sobre lo
 * guardado. Con esto se vuelve a hacer la misma cuenta del servidor, y el tipo del día, el
 * cumplimiento y los totales cambian mientras se escribe.
 */
export function liveTargets<R extends { day: string; targetCents: number | null }>(
  rows: readonly R[],
  typed: Readonly<Record<string, number | null>>,
  pending: PendingTargets,
): R[] {
  return rows.map((row) => ({
    ...row,
    targetCents:
      row.day in typed ? (typed[row.day] ?? null) : savedTarget(row.targetCents, pending[row.day]),
  }))
}

/** De lo que se quiere guardar, lo que cambia algo. */
export function changedTargets<T extends { day: string; targetCents: number | null }>(
  items: readonly T[],
  savedOf: (day: string) => number | null,
): T[] {
  return items.filter((item) => savedOf(item.day) !== item.targetCents)
}

// ─── Lo que se hace desde un renglón ─────────────────────────────────────────

export type RowAction = 'view' | 'load' | 'none'

/**
 * «Ver cierre» si el día lo tiene; «Cargar cierre» si ya llegó y falta, para quien carga. Antes del
 * arranque de los libros y en lo que todavía no llegó no hay nada que hacer. Quien solo mira no
 * carga: ve «Ver cierre» y nada más.
 *
 * Mirando «Todas», un día puede tener el cierre de una sucursal y deber el de otra (`hasClose` con el
 * día `missing` o `today`): se ve el que está y lo que falta se dice al lado (y se carga desde la noche).
 */
export function rowAction(
  state: MonthDayState | undefined,
  canWrite: boolean,
  hasClose = false,
): RowAction {
  if (state === 'loaded') return 'view'
  if (hasClose && (state === 'missing' || state === 'today')) return 'view'
  if ((state === 'missing' || state === 'today') && canWrite) return 'load'
  return 'none'
}

/**
 * El cierre que toca cargar en este mes: el primero que falta (sin ningún cierre: el que tiene el de
 * otra sucursal se carga desde la noche) o, si no falta ninguno, el de hoy. Su «Cargar cierre» es el
 * botón lleno del renglón; los demás van en contorno.
 */
export function nextCloseDay(
  days: ReadonlyArray<{ day: string; closes?: number }>,
  states: Readonly<Record<string, MonthDayState>>,
): string | null {
  const loadable = (d: { closes?: number }) => !((d.closes ?? 0) > 0)
  const missing = days.find((d) => states[d.day] === 'missing' && loadable(d))
  if (missing) return missing.day
  return days.find((d) => states[d.day] === 'today' && loadable(d))?.day ?? null
}

/** Dónde se carga el cierre de un día. */
export function closeHref(base: string, day: string): string {
  return hrefWith(`${base}/ventas/cierre`, { fecha: day })
}

export type PlanillaLink = {
  /** `/<bar>/administracion`. */
  base: string
  /** El `?tab=` de la URL, si vino por `proyeccion` o `caja`. */
  tab: 'proyeccion' | 'caja' | null
  /** El `?mes=` de la URL, si hay. */
  month: string | null
  /** El `?detalle=` que corresponde al interruptor. */
  detail: string | null
}

/** La planilla con una noche abierta (`?dia=`), o cerrada si `day` es `null`. */
export function planillaHref(link: PlanillaLink, day: string | null): string {
  return hrefWith(`${link.base}/ventas`, {
    tab: link.tab,
    mes: link.month,
    detalle: link.detail,
    dia: day,
  })
}

/**
 * La noche que se abre con `?dia=`: solo un día de este mes que tenga su cierre (mirando «Todas», también
 * uno que tiene el de una sucursal y le falta el de otra). Un `?dia=` viejo o de un día sin cierre no abre
 * nada (en ese renglón está «Cargar cierre»).
 */
export function openNight(
  requested: string | null,
  days: ReadonlyArray<{ date: string; state: MonthDayState; closes?: number }>,
): string | null {
  if (!requested) return null
  return (
    days.find((d) => d.date === requested && (d.state === 'loaded' || (d.closes ?? 0) > 0))?.date ??
    null
  )
}

// ─── Los números ─────────────────────────────────────────────────────────────

/**
 * «Objetivo del mes · Vendido · Falta vender». Lo que no se sabe va con «—», nunca con un «$ 0» que
 * afirme algo: un mes sin objetivos no tiene objetivo cero. Con el objetivo pasado, el tercer número
 * cambia de nombre: una «falta» en cero esconde cuánto se pasó.
 */
export function planillaTotals(
  summary: ProjectionSummary,
  /**
   * `hasSales`: algún día del mes tiene ventas (con cierre, o del punto de venta).
   * `totals`: los del mes, para abrir lo vendido en bar y delivery. Sin ellos va un solo «Vendido».
   */
  opts: { hasSales: boolean; totals?: ProjectionTotals },
): TotalizerItem[] {
  const { hasTargets, monthState } = summary
  const toDate =
    monthState === 'current' && hasTargets && summary.targetToDateCents > 0
      ? `Objetivo a hoy ${formatCentsShort(summary.targetToDateCents)}`
      : undefined
  const remaining: TotalizerItem = !hasTargets
    ? { label: 'Falta vender', cents: null }
    : summary.surplusCents > 0
      ? { label: 'Arriba del objetivo', cents: summary.surplusCents, tone: 'ok' }
      : {
          label: monthState === 'past' ? 'Faltó vender' : 'Falta vender',
          cents: summary.remainingCents,
        }
  const sold = (cents: number): number | null => (opts.hasSales ? cents : null)
  // «Venta bar · Venta delivery · Venta total» (pedido de los socios, 16/11/2026). La total es lo
  // que se compara con el objetivo: la venta neta, sin las comisiones estimadas. Si hay comisiones,
  // el renglón de abajo lo dice (por eso bar + delivery puede dar un poco más).
  const commissions = opts.totals
    ? opts.totals.deliveryCommissionCents + opts.totals.posnetCommissionCents
    : 0
  const split: TotalizerItem[] = opts.totals
    ? [
        { label: 'Venta bar', cents: sold(opts.totals.barCents) },
        { label: 'Venta delivery', cents: sold(opts.totals.deliveryCents) },
      ]
    : []
  return [
    {
      label: 'Objetivo del mes',
      cents: hasTargets ? summary.monthTargetCents : null,
      hint: toDate,
    },
    ...split,
    {
      label: opts.totals ? 'Venta total' : 'Vendido',
      cents: sold(summary.soldCents),
      tone: 'ok',
      hint:
        opts.hasSales && commissions > 0
          ? `Sin ${formatCentsShort(commissions)} de comisiones`
          : undefined,
    },
    remaining,
  ]
}

/**
 * El cumplimiento de un renglón: el número, sin palabras, y cómo viene (`complianceTone`: rojo abajo
 * de 90 %, amarillo de 90 a 99 % y verde con el objetivo cumplido). El color lo pone la pantalla.
 */
export function compliancePercent(compliance: Compliance): {
  text: string
  tone: ComplianceTone
} | null {
  if (compliance.kind !== 'value') return null
  return { text: `${compliance.percent}${NBSP}%`, tone: complianceTone(compliance.percent) }
}

/** La clase de cada tono del cumplimiento. El número siempre va escrito: el color no va solo. */
export const COMPLIANCE_CLASS: Readonly<Record<ComplianceTone, string>> = {
  bad: 'text-destructive',
  warn: 'text-warning-text',
  good: 'text-success',
}

// ─── Ventas contra caja ──────────────────────────────────────────────────────

/** La columna «Diferencia» en palabras, nunca con un menos pelado; `null` si no hay nada que decir. */
export function cashCheckText(cash: CashCheck): string | null {
  switch (cash.kind) {
    case 'compared':
      return cashDiffText(cash.diffCents)
    case 'missing_count':
      return 'Falta cargar'
    case 'missing_close':
      return 'Falta el cierre'
    default:
      return null
  }
}

/**
 * Lo que falta para poder comparar, una oración por motivo. Si alguno de los días tomó la venta del
 * punto de venta (no tiene cierre), ya no son «días con cierre»: son días con ventas.
 */
export function cashPending(
  cash: Pick<CashTotals, 'missingCountDays' | 'missingCloseDays'> &
    Partial<Pick<CashTotals, 'missingCountPosDays'>>,
) {
  const out: string[] = []
  if (cash.missingCountDays > 0) {
    const what = (cash.missingCountPosDays ?? 0) > 0 ? 'ventas' : 'cierre'
    out.push(
      cash.missingCountDays === 1
        ? `A 1 día con ${what} le falta cargar lo que entró.`
        : `A ${cash.missingCountDays} días con ${what} les falta cargar lo que entró.`,
    )
  }
  if (cash.missingCloseDays > 0) {
    out.push(
      cash.missingCloseDays === 1
        ? 'A 1 día con lo que entró le falta el cierre.'
        : `A ${cash.missingCloseDays} días con lo que entró les falta el cierre.`,
    )
  }
  return out
}

/**
 * Cómo viene «Ventas contra caja», que afirma: «En 8 noches anotadas, faltan $ 12.400». A quien solo
 * mira (`reader`) no se le dice «anotaste»: no carga.
 */
export function cashTitle(
  cash: Pick<CashTotals, 'comparedDays' | 'diffCents'>,
  opts: { reader?: boolean } = {},
): string {
  if (cash.comparedDays <= 0) {
    return opts.reader
      ? 'Todavía no se anotó lo que entró ninguna noche'
      : 'Todavía no anotaste lo que entró ninguna noche'
  }
  const nights =
    cash.comparedDays === 1 ? 'En 1 noche anotada' : `En ${cash.comparedDays} noches anotadas`
  if (cash.diffCents === 0) return `${nights}, coincide`
  const abs = Math.abs(cash.diffCents)
  const amount = abs % 100 === 0 ? formatCentsShort(abs) : formatCents(abs)
  return cash.diffCents < 0 ? `${nights}, faltan ${amount}` : `${nights}, sobran ${amount}`
}

// ─── El punto de venta ───────────────────────────────────────────────────────

/** Dónde se ve un día del punto de venta por dentro: «Hoy en vivo», parado en ese día. */
export function posDayHref(tenantSlug: string, day: string): string {
  return `/${tenantSlug}/local/hoy?dia=${day}`
}

/**
 * La oración que explica los días marcados: de dónde sale el número y qué manda. `null` si ningún día
 * tomó la venta del punto de venta. `depositCents` son las señas descontadas de esos días.
 */
export function posNote(input: { days: number; depositCents: number }): string | null {
  if (input.days <= 0) return null
  const head =
    input.days === 1
      ? '1 día todavía no tiene cierre y toma lo que cobró el punto de venta.'
      : `${input.days} días todavía no tienen cierre y toman lo que cobró el punto de venta.`
  const deposits =
    input.depositCents > 0
      ? ` Incluye ${formatCentsShort(input.depositCents)} de señas cobradas antes: cuentan como venta de esa noche, pero no en «ventas contra caja».`
      : ''
  return `${head} Sirve para seguir el mes; a los libros va el cierre, y cuando lo cargás manda él.${deposits}`
}

// ─── Las comisiones ──────────────────────────────────────────────────────────

export type CommissionGaps = { names: string[]; sentence: string }

/** Cuántos nombres se dicen antes de pasar a «y N más». */
const MAX_GAP_NAMES = 4

/**
 * Los medios que pagan después (tarjetas y apps) cuyo pagador no tiene la comisión cargada: mientras
 * tanto se cuentan enteros en lo vendido. `null` si no falta ninguna.
 */
export function commissionGaps(
  catalog: Pick<PostingCatalog, 'methods' | 'parties'>,
): CommissionGaps | null {
  const parties = new Map(catalog.parties.map((p) => [p.id, p]))
  const names: string[] = []
  for (const method of catalog.methods) {
    if (!method.active || method.kind !== 'receivable' || !method.partyId) continue
    const party = parties.get(method.partyId)
    if (!party || party.rates.commissionBp !== null) continue
    if (!names.includes(method.name)) names.push(method.name)
  }
  if (names.length === 0) return null
  const shown =
    names.length > MAX_GAP_NAMES
      ? `${names.slice(0, MAX_GAP_NAMES - 1).join(', ')} y ${names.length - (MAX_GAP_NAMES - 1)} más`
      : joinNames(names)
  const sentence =
    names.length === 1
      ? `1 medio no tiene la comisión cargada (${shown}): por ahora se cuenta entero.`
      : `${names.length} medios no tienen la comisión cargada (${shown}): por ahora se cuentan enteros.`
  return { names, sentence }
}

// ─── La noche ────────────────────────────────────────────────────────────────

/**
 * La oración de la noche abierta: el puente entre lo que se cargó esa noche y el número de la planilla.
 * Sin comisión estimada no hay nada que explicar.
 */
export function nightSentence(input: { loadedCents: number; netCents: number }): string | null {
  const commission = input.loadedCents - input.netCents
  if (!Number.isFinite(commission) || commission <= 0) return null
  return `Sacando lo que se quedan las tarjetas y las apps (unos ${formatCentsShort(commission)}, estimado), cuenta ${formatCentsShort(input.netCents)} para el mes: es el número de la planilla.`
}

type Pace = Extract<Compliance, { kind: 'value' }>

/**
 * La pastilla de la noche contra su objetivo: dice UNA cosa («16 % abajo del objetivo»). «84 % · 16 %
 * abajo» eran dos porcentajes pegados que sumaban cien y no decían de qué.
 */
export function nightPaceText(pace: Pace): string {
  if (pace.side === 'on') return 'Justo en el objetivo'
  return `${pace.gapPercent}${NBSP}% ${pace.side === 'above' ? 'arriba' : 'abajo'} del objetivo`
}
