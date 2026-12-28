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
import type { MeterProps } from '@/components/administracion/charts/meter'
import type { TotalizerItem, TotalizerTone } from '@/components/administracion/planilla/totalizer'
import type { PostingCatalog } from '@/lib/accounting/context'
import type { MonthDay, MonthDayState } from '@/lib/accounting/home'
import type {
  CashCheck,
  CashTotals,
  Compliance,
  ComplianceTone,
  PendingDay,
  Projection,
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
import { formatCents, formatCentsShort, MINUS_SIGN, NBSP } from '@/lib/money'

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
  /** Las sucursales que se suman mirando «Todas»: cada día se resuelve de a una. Mirando una sola, ninguna. */
  parts?: readonly string[]
}

/** Todo el bar, como antes de las sucursales (y lo que ven las pruebas sin sucursal). */
export const WHOLE_BAR_VENTAS: VentasBranch = { id: null, summed: false }

export function ventasBranchOf(
  scope: Pick<BranchScope, 'isAll' | 'multi' | 'current' | 'ids'>,
): VentasBranch {
  const summed = scope.isAll && scope.multi
  return {
    id: scope.isAll ? null : (scope.current?.id ?? null),
    summed,
    ...(summed ? { parts: scope.ids } : {}),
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

type Pace = Extract<Compliance, { kind: 'value' }>

/** El tono de los números de arriba que le toca a cada cumplimiento. */
const PACE_TONE: Readonly<Record<ComplianceTone, TotalizerTone>> = {
  good: 'ok',
  warn: 'warn',
  bad: 'bad',
}

/**
 * Cómo viene lo vendido contra el objetivo de los MISMOS días (pedido de los socios, 25/12/2026: «si el
 * objetivo hasta hoy da 100 mil y vamos 110 mil, debería decir 10 %»). Va siempre con su signo y sus palabras:
 * un «10 %» pelado no dice para qué lado.
 */
export function paceGap(pace: Pace): { text: string; words: string; tone: ComplianceTone } {
  const tone = complianceTone(pace.percent)
  if (pace.side === 'on') return { text: `0${NBSP}%`, words: 'justo en el objetivo', tone }
  const above = pace.side === 'above'
  return {
    text: `${above ? '+' : MINUS_SIGN}${pace.gapPercent}${NBSP}%`,
    words: above ? 'arriba del objetivo' : 'abajo del objetivo',
    tone,
  }
}

/** Lo mismo, de corrido y corto, debajo de «Falta vender»: «A hoy, 14 % arriba». */
function paceHint(pace: Pace, current: boolean): string {
  const words =
    pace.side === 'on'
      ? 'justo en el objetivo'
      : `${pace.gapPercent}${NBSP}% ${pace.side === 'above' ? 'arriba' : 'abajo'}`
  return current ? `A hoy, ${words}` : capitalizeFirst(words)
}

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
  // Corto: en el celular la celda es media pantalla, y el número no se puede cortar.
  const toDate =
    monthState === 'current' && hasTargets && summary.targetToDateCents > 0
      ? `A hoy ${formatCentsShort(summary.targetToDateCents)}`
      : undefined
  const pace = opts.hasSales ? summary.pace : null
  const remaining: TotalizerItem = {
    ...(!hasTargets
      ? { label: 'Falta vender', cents: null }
      : summary.surplusCents > 0
        ? { label: 'Arriba del objetivo', cents: summary.surplusCents, tone: 'ok' as const }
        : {
            label: monthState === 'past' ? 'Faltó vender' : 'Falta vender',
            cents: summary.remainingCents,
          }),
    ...(pace
      ? {
          hint: paceHint(pace, monthState === 'current'),
          hintTone: PACE_TONE[complianceTone(pace.percent)],
        }
      : {}),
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
        {
          label: 'Venta bar',
          cents: sold(opts.totals.barCents),
          // Las señas son venta de la noche en que se descontaron: se dice, para que se vea que están.
          hint:
            opts.hasSales && opts.totals.depositCents > 0
              ? `Con señas: ${formatCentsShort(opts.totals.depositCents)}`
              : undefined,
        },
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

const METER_TONE: Readonly<Record<ComplianceTone, MeterProps['tone']>> = {
  good: 'in',
  warn: 'gold',
  bad: 'out',
}

/**
 * La barra de «Falta vender»: el riel es el objetivo del mes, lo lleno es lo vendido y la marca, dónde había que
 * estar hoy. Lo que queda vacío es, justo, lo que falta vender. `null` sin objetivo o sin ventas: no hay nada que
 * medir.
 */
export function targetMeter(
  summary: ProjectionSummary,
  hasSales: boolean,
): Pick<MeterProps, 'valueCents' | 'totalCents' | 'markerCents' | 'tone' | 'ariaLabel'> | null {
  if (!summary.hasTargets || !hasSales || summary.monthState === 'future') return null
  const markerCents =
    summary.monthState === 'current' && summary.targetToDateCents > 0
      ? summary.targetToDateCents
      : null
  return {
    valueCents: summary.soldCents,
    totalCents: summary.monthTargetCents,
    markerCents,
    tone: summary.pace ? METER_TONE[complianceTone(summary.pace.percent)] : 'in',
    ariaLabel: `Vendido ${formatCentsShort(summary.soldCents)} de los ${formatCentsShort(summary.monthTargetCents)} del mes.${
      markerCents === null ? '' : ` El objetivo a hoy es ${formatCentsShort(markerCents)}.`
    }`,
  }
}

// ─── El total ────────────────────────────────────────────────────────────────

/** Lo que ya terminó y el total todavía no cuenta: «falta el 26/12 de Alta Córdoba». `null` si está todo. */
export function pendingText(
  pending: readonly PendingDay[],
  nameOf: (branchId: string) => string | null,
): string | null {
  const [first] = pending
  if (!first) return null
  // De quién faltan, si son siempre las mismas.
  const key = (day: PendingDay) => day.branchIds.join(' ')
  const same = pending.every((day) => key(day) === key(first))
  const names = same
    ? first.branchIds.map(nameOf).filter((name): name is string => name !== null)
    : []
  const of = names.length > 0 ? ` de ${joinNames(names)}` : ''
  return pending.length === 1
    ? `falta el ${formatDayMonth(first.day)}${of}`
    : `faltan ${pending.length} días${of}`
}

export type PlanillaTotal = {
  /** «Total al 26/12» mientras el mes corre; «Total» con el mes entero. */
  label: string
  /** Lo que terminó y no entra todavía (`pendingText`). */
  missing: string | null
  /** Los números del renglón: los del objetivo y los de la venta son SIEMPRE de los mismos días. */
  totals: ProjectionTotals
  /** El objetivo del mes entero, si el del renglón es solo el de los días que pasaron. */
  monthTargetCents: number | null
  /** El porcentaje del final; `null` si no hay con qué comparar. */
  gap: ReturnType<typeof paceGap> | null
}

/**
 * El renglón del total: lo vendido hasta el último día terminado contra el objetivo de ESOS días. Antes comparaba
 * lo que iba del mes con el objetivo del mes entero, y un mes que venía bien se veía en rojo hasta el último día.
 *
 * Lo que va de esta noche está en su renglón y en los números de arriba: entra acá cuando termina. Sin nada que
 * comparar (un mes que no empezó, o sin objetivos) suma el mes entero, sin porcentaje.
 */
export function planillaTotal(
  projection: Pick<Projection, 'summary' | 'totals' | 'toDate'>,
  nameOf: (branchId: string) => string | null = () => null,
): PlanillaTotal {
  const { summary, totals, toDate } = projection
  if (!summary.pace || !summary.throughDay) {
    return { label: 'Total', missing: null, totals, monthTargetCents: null, gap: null }
  }
  const whole = toDate.targetCents === totals.targetCents && toDate.netCents === totals.netCents
  return {
    label:
      whole || summary.monthState === 'past'
        ? 'Total'
        : `Total al ${formatDayMonth(summary.throughDay)}`,
    missing: pendingText(summary.pending, nameOf),
    totals: toDate,
    monthTargetCents: toDate.targetCents === totals.targetCents ? null : totals.targetCents,
    gap: paceGap(summary.pace),
  }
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
 * tomó la venta del punto de venta.
 */
export function posNote(days: number): string | null {
  if (days <= 0) return null
  const head =
    days === 1
      ? 'A 1 día le falta el cierre y toma lo que cobró el punto de venta.'
      : `A ${days} días les falta el cierre y toman lo que cobró el punto de venta.`
  return `${head} Sirve para seguir el mes: lo que queda es el cierre, y cuando lo cargás manda él.`
}

/** Por qué las señas están en la venta y no en «Ventas contra caja». `null` si no se descontó ninguna. */
export function depositNote(depositCents: number): string | null {
  if (depositCents <= 0) return null
  return `la venta bar suma ${formatCentsShort(depositCents)} de señas que se descontaron de las cuentas. Cuentan en la noche en que se usaron, aunque se hayan cobrado antes: por eso no entran en «Ventas contra caja».`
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
 * De qué está hecho lo vendido de una noche cuando no es solo su cierre: las señas que se descontaron (la plata
 * ya había entrado, por eso el cierre no las trae) y, mirando «Todas», lo que cobró el punto de venta de la
 * sucursal que todavía no cerró. `null`: es lo del cierre y nada más.
 */
export function nightParts(input: {
  closeCents: number
  depositCents: number
  posCents: number
}): string | null {
  if (input.depositCents <= 0 && input.posCents <= 0) return null
  const parts = [`${formatCentsShort(input.closeCents)} del cierre`]
  if (input.posCents > 0) {
    parts.push(
      `${formatCentsShort(input.posCents)} del punto de venta de la sucursal que falta cerrar`,
    )
  }
  if (input.depositCents > 0) {
    parts.push(`${formatCentsShort(input.depositCents)} de señas cobradas antes`)
  }
  return `${joinNames(parts)}.`
}

/**
 * La oración de la noche abierta: el puente entre lo que se vendió esa noche y el número de la planilla.
 * Sin comisión estimada no hay nada que explicar.
 */
export function nightSentence(input: { loadedCents: number; netCents: number }): string | null {
  const commission = input.loadedCents - input.netCents
  if (!Number.isFinite(commission) || commission <= 0) return null
  return `Sacando lo que se quedan las tarjetas y las apps (unos ${formatCentsShort(commission)}, estimado), cuenta ${formatCentsShort(input.netCents)} para el mes: es el número de la planilla.`
}

/**
 * La pastilla de la noche contra su objetivo: dice UNA cosa («16 % abajo del objetivo»). «84 % · 16 %
 * abajo» eran dos porcentajes pegados que sumaban cien y no decían de qué.
 */
export function nightPaceText(pace: Pace): string {
  if (pace.side === 'on') return 'Justo en el objetivo'
  return `${pace.gapPercent}${NBSP}% ${pace.side === 'above' ? 'arriba' : 'abajo'} del objetivo`
}
