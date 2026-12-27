/**
 * La proyección de ventas (pedido de los socios, 12/10/2026): su planilla, un
 * renglón por día con el objetivo contra lo vendido, y al lado «ventas contra
 * caja». Puro: la base (`acc_report_sales_projection`) trae por día el
 * objetivo, lo vendido por canal, la comisión estimada y lo que entró; las
 * cuentas se hacen acá y las prueba `administracion-proyeccion.test.ts`.
 *
 * Las fórmulas, deducidas de los números de su planilla:
 * - **Venta bar** = lo vendido que no es delivery (salón + canal Eventos), con las señas que se
 *   descontaron esa noche.
 * - **Venta real** = venta bar − comisiones del posnet.
 * - **Venta neta** = venta real + venta delivery − comisión delivery.
 * - **Cumplimiento** = venta neta / objetivo.
 * - **Diferencia de caja** = lo que entró − venta bar (el delivery se acredita
 *   en otro momento y no entra en la comparación, y las señas entraron antes).
 *
 * Las comisiones son ESTIMADAS (medio × porcentaje de Ajustes): la real sale de
 * las acreditaciones, en «Neto por medio».
 *
 * **Con punto de venta** (pedido de los socios del 11/11/2026: «que la
 * proyección se complete sola»). Un día sin cierre toma lo que cobró el punto
 * de venta (`withPosSales`): el cierre del día sigue siendo lo que va a los
 * libros y, cuando existe, manda él. Lo del punto de venta es provisorio y la
 * pantalla lo dice. No escribe nada: es solo cómo se arma esta planilla.
 *
 * **Las señas son venta del día** (pedido de los socios del 25/12/2026: «las señas no las suma como
 * ventas del día y debería»). La plata entró antes, pero lo que se consumió con ella es de esa noche. El
 * cierre no la trae (`posCloseFill` la deja afuera a propósito: ese día no entró), así que la suma el
 * punto de venta, con cierre o sin él. Si el cierre ya la trae por su medio «Seña aplicada»
 * (`closeDepositCents`), no se cuenta dos veces.
 *
 * **«A hoy» compara los mismos días** (mismo pedido: «cómo venimos vs el objetivo de los mismos días que
 * vamos sumando»). Entran los días terminados que ya tienen su venta y el objetivo de ESOS días: ni la
 * noche en curso ni un día sin cargar suman de ningún lado. En «Todas» se mira sucursal por sucursal
 * (`parts`): si a una le falta el cierre de anoche, tampoco cuenta su objetivo.
 */

import { daysInMonth, isRealYearMonth, toIsoDay, weekdayOf } from '@/lib/dates'
import { formatCents, formatCentsShort } from '@/lib/money'

/** Los medios de cobro del punto de venta (`lib/pos/cash/types.ts`), acá sin depender de él. */
export type PosPayMethod = 'cash' | 'transfer' | 'qr' | 'debit' | 'credit' | 'other'

/** Lo que cobró el punto de venta un día de servicio (de `pos_sales_days`), sin lo de práctica. */
export type PosSalesOfDay = {
  day: string
  /** Por medio, venta + recargo (sin propinas). */
  byMethod: Partial<Record<PosPayMethod, number>>
  /** Señas descontadas de las cuentas cobradas ese día: plata que ya había entrado antes. */
  depositCents: number
}

/** Comisión de cada medio, en puntos básicos (314 = 3,14 %): la de Ajustes › Partícipes. */
export type PosCommissionRates = Partial<Record<PosPayMethod, number>>

/** Lo del punto de venta ya resumido para un día de la planilla. */
export type ProjectionPosDay = {
  /** Lo cobrado ese día: venta + recargo, sin propinas. */
  chargedCents: number
  /** Señas que se descontaron: cuentan como venta del día (con cierre o sin él), pero no entraron hoy. */
  depositCents: number
  /** Comisión estimada de lo cobrado (medio × porcentaje de Ajustes). */
  commissionCents: number
}

/** Una fila de `acc_report_sales_projection`, en centavos. */
export type ProjectionSourceDay = {
  day: string
  /** `null` o 0: el día no tiene objetivo. */
  targetCents: number | null
  /** «Evento y acciones» de la planilla, escrito a mano. */
  note: string | null
  /** Cierres del día vigentes de ese día (0 = no se cargó). En «Todas», contados entre sucursales. */
  closes: number
  /**
   * Cuántos cierres se deben ese día (`closes_due`, entrega 2 de sucursales): cuántas sucursales del alcance ya
   * llevaban cierres (0 antes de la apertura o del primer cierre de una sucursal). Falta cierre ⇔ el día ya pasó y
   * `closes < closesDue`. Sin la clave (o `null`, una base de antes): no se sabe y se cuenta como siempre.
   */
  closesDue?: number | null
  salonCents: number
  deliveryCents: number
  eventsCents: number
  salonCommissionCents: number
  deliveryCommissionCents: number
  eventsCommissionCents: number
  /** Σ de lo que entró en las cajas; `null` si ese día no se cargó. */
  cashCountedCents: number | null
  /** Lo que cobró el punto de venta ese día. Sin la clave (o `null`): el bar no lo usa o no hubo nada. */
  pos?: ProjectionPosDay | null
  /**
   * De lo vendido en el cierre, lo que ya es seña (el medio «Seña aplicada», si el bar lo usa): se compara
   * con la del punto de venta para no contarla dos veces. Sin la clave: el cierre no trae ninguna.
   */
  closeDepositCents?: number
  /**
   * En «Todas», el mismo día en cada sucursal (`withBranchParts`). Cada una se resuelve sola: una puede tener
   * su cierre y la otra, todavía, lo que cobró su punto de venta. Sin la clave, el día es de una sola.
   */
  parts?: readonly ProjectionSourceDay[]
  /** De qué sucursal es, en las partes de «Todas»: para decir cuál falta. */
  branchId?: string
}

export type DayMoment = 'past' | 'today' | 'future'

export type Compliance =
  /** Todavía no pasó: solo se muestra el objetivo. */
  | { kind: 'future' }
  | { kind: 'no_target' }
  /** El día de hoy, sin el cierre cargado todavía. */
  | { kind: 'in_progress' }
  /** Ya pasó y no tiene cierre: no se sabe cuánto se vendió. */
  | { kind: 'no_close' }
  | { kind: 'value'; percent: number; side: 'above' | 'below' | 'on'; gapPercent: number }

export type CashCheck =
  /** Todavía no pasó, o no hay nada cargado de ninguna de las dos puntas. */
  | { kind: 'none' }
  /** Hay cierre y falta cargar lo que entró. */
  | { kind: 'missing_count' }
  /** Se cargó lo que entró y falta el cierre. */
  | { kind: 'missing_close' }
  /** Las dos puntas: `diffCents` = entró − venta real del salón (negativo: falta plata). */
  | { kind: 'compared'; diffCents: number }

/**
 * De dónde sale lo vendido de un día: su cierre, el punto de venta (todavía sin cierre) o nada. En «Todas»,
 * `close` con que una sucursal tenga el suyo; lo de las que todavía no, va en `posCents`.
 */
export type SalesSource = 'close' | 'pos' | null

export type ProjectionDay = {
  day: string
  moment: DayMoment
  /** Tiene su cierre del día: es lo que va a los libros. */
  hasClose: boolean
  /** Cuántos cierres tiene (en «Todas», entre sucursales). */
  closes: number
  /** Cuántos se deben (`ProjectionSourceDay.closesDue`); `null` si la base no lo dice. */
  closesDue: number | null
  /** De dónde sale lo vendido que se muestra. */
  source: SalesSource
  /** Hay algo vendido que mostrar (con cierre, o del punto de venta). */
  hasSales: boolean
  /** Es la noche en curso: lo del punto de venta se ve, pero todavía se mueve y no se mide. */
  live: boolean
  /** De la venta bar, lo que sale del punto de venta porque falta el cierre: es provisorio. */
  posCents: number
  /** En «Todas»: terminó y de una sucursal con objetivo no se sabe la venta. Lo que se ve es una parte. */
  partial: boolean
  /** De la venta bar, las señas que se descontaron ese día: plata que entró antes. */
  depositCents: number
  targetCents: number | null
  note: string | null
  barCents: number
  deliveryCents: number
  deliveryCommissionCents: number
  posnetCommissionCents: number
  realCents: number
  netCents: number
  compliance: Compliance
  /** Σ de los objetivos hasta este día. */
  targetAccumCents: number
  /** Σ de la venta neta hasta este día. */
  netAccumCents: number
  cashCountedCents: number | null
  cash: CashCheck
}

export type ProjectionTotals = {
  targetCents: number
  barCents: number
  /** De la venta bar, las señas: plata que entró antes de esos días. */
  depositCents: number
  deliveryCents: number
  deliveryCommissionCents: number
  posnetCommissionCents: number
  realCents: number
  netCents: number
  /** Lo vendido por el canal Eventos (va adentro de la venta bar). */
  eventsCents: number
}

export type MonthState = 'past' | 'current' | 'future'

/** Un día terminado con objetivo y sin su venta: todavía no cuenta «a hoy», de ninguno de los dos lados. */
export type PendingDay = {
  day: string
  /** En «Todas», las sucursales que faltan. Vacío: mirando una sola (o es de una que ya no está). */
  branchIds: string[]
}

export type ProjectionSummary = {
  monthState: MonthState
  /** Algún día del período tiene objetivo. */
  hasTargets: boolean
  /** «Vas vendiendo»: Σ de la venta neta del período. */
  soldCents: number
  monthTargetCents: number
  /** Hasta qué día llega la comparación «a hoy»: el último día terminado con su venta (`null`: ninguno). */
  throughDay: string | null
  /** «Objetivo a hoy»: Σ de los objetivos de los días que se comparan (los mismos de `soldToDateCents`). */
  targetToDateCents: number
  /** Σ de la venta neta de esos mismos días: sin la noche en curso. */
  soldToDateCents: number
  /** Lo vendido contra el objetivo de los mismos días; `null` si ninguno tiene objetivo. */
  pace: Extract<Compliance, { kind: 'value' }> | null
  /** Lo que ya terminó y falta cargar, del más viejo al más nuevo: su objetivo no está en `targetToDateCents`. */
  pending: PendingDay[]
  /** «Te falta vender»: objetivo del mes − vendido (0 si ya se llegó). */
  remainingCents: number
  /** Lo vendido por arriba del objetivo del mes (0 si todavía falta). */
  surplusCents: number
  /** Lo vendido contra el objetivo del mes entero; `null` sin objetivos. */
  monthPercent: number | null
}

export type CashTotals = {
  /** Días con ventas y con lo que entró cargado: los únicos que se comparan. */
  comparedDays: number
  salesCents: number
  countedCents: number
  /** Σ entró − Σ vendido de los días comparados. */
  diffCents: number
  /** Días con ventas a los que les falta cargar lo que entró. */
  missingCountDays: number
  /** De esos, los que tomaron la venta del punto de venta (no tienen cierre). */
  missingCountPosDays: number
  /** Días con lo que entró cargado y sin cierre. */
  missingCloseDays: number
}

export type Projection = {
  days: ProjectionDay[]
  /** El período entero, con lo que va de la noche en curso. */
  totals: ProjectionTotals
  /** Solo los días que se comparan «a hoy»: terminados y con su venta, contra el objetivo de esos días. */
  toDate: ProjectionTotals
  summary: ProjectionSummary
  cash: CashTotals
}

/** `net` contra `target` (> 0), en porcentaje entero. */
export function complianceOf(
  netCents: number,
  targetCents: number,
): Extract<Compliance, { kind: 'value' }> {
  const percent = Math.round((netCents * 100) / targetCents)
  const side = percent > 100 ? 'above' : percent < 100 ? 'below' : 'on'
  return { kind: 'value', percent, side, gapPercent: Math.abs(percent - 100) }
}

/** Cómo viene un cumplimiento: mal, cerca o cumplido. */
export type ComplianceTone = 'bad' | 'warn' | 'good'

/** Desde qué porcentaje el cumplimiento deja de estar en rojo y pasa a amarillo. */
export const COMPLIANCE_WARN_FROM = 90
/** Desde qué porcentaje está cumplido (verde). */
export const COMPLIANCE_GOOD_FROM = 100

/**
 * El semáforo del cumplimiento (pedido de los socios, 16/11/2026): menos de 90 % en rojo, de 90 a
 * 99 % en amarillo y con el objetivo cumplido en verde. Pidieron «verde desde 101 %»; el 100 % justo
 * también va en verde: llegar al objetivo no es quedarse cerca.
 */
export function complianceTone(percent: number): ComplianceTone {
  if (percent >= COMPLIANCE_GOOD_FROM) return 'good'
  return percent >= COMPLIANCE_WARN_FROM ? 'warn' : 'bad'
}

/** Tiene objetivo: cargado y mayor a cero (un objetivo en cero no se puede cumplir ni incumplir). */
function hasTarget(targetCents: number | null): targetCents is number {
  return targetCents !== null && targetCents > 0
}

function momentOf(day: string, serviceDay: string): DayMoment {
  return day > serviceDay ? 'future' : day === serviceDay ? 'today' : 'past'
}

/** `closesDue` de una fila, solo si es un número de verdad (una base de antes no lo trae). */
function closesDueOf(row: Pick<ProjectionSourceDay, 'closesDue'>): number | null {
  const due = row.closesDue
  return typeof due === 'number' && Number.isFinite(due) ? Math.max(0, Math.trunc(due)) : null
}

/**
 * Cuántos cierres le faltan a un día (entrega 2 de sucursales): solo los que ya pasaron, y solo si la base dice
 * cuántos se deben. Una sucursal que todavía no abrió (o que nunca cargó un cierre) no debe nada; en «Todas», un día
 * con el cierre de una sucursal y sin el de la otra debe uno. `null`: la base no lo dice (se cuenta como siempre).
 */
export function missingCloses(
  day: Pick<ProjectionSourceDay, 'closes' | 'closesDue'> & { day: string },
  serviceDay: string,
): number | null {
  const due = closesDueOf(day)
  if (due === null) return null
  if (day.day >= serviceDay) return 0
  return Math.max(0, due - Math.max(0, day.closes))
}

/**
 * Los días que ya pasaron y deben algún cierre (`closes < closes_due`), del más viejo al más nuevo: los del cierre
 * del día («Faltan…») y el aviso de la planilla. `null` si alguna fila no dice cuántos se deben (una base de antes):
 * quien llama usa la cuenta de siempre (desde el arranque de los libros).
 */
export function missingCloseDays(
  rows: ReadonlyArray<Pick<ProjectionSourceDay, 'day' | 'closes' | 'closesDue'>>,
  serviceDay: string,
): string[] | null {
  const out: string[] = []
  for (const row of [...rows].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    const missing = missingCloses(row, serviceDay)
    if (missing === null) return null
    if (missing > 0) out.push(row.day)
  }
  return out
}

function emptyTotals(): ProjectionTotals {
  return {
    targetCents: 0,
    barCents: 0,
    depositCents: 0,
    deliveryCents: 0,
    deliveryCommissionCents: 0,
    posnetCommissionCents: 0,
    realCents: 0,
    netCents: 0,
    eventsCents: 0,
  }
}

function addTotals(into: ProjectionTotals, from: ProjectionTotals): void {
  for (const key of Object.keys(into) as Array<keyof ProjectionTotals>) into[key] += from[key]
}

/** Un día en una sucursal (o en el bar, si es una sola), ya resuelto de dónde sale lo vendido. */
type PartOfDay = {
  hasClose: boolean
  source: SalesSource
  /** Lo del punto de venta de una noche que no terminó. */
  live: boolean
  /** Terminó y tiene su venta: cuenta «a hoy», de los dos lados. */
  counts: boolean
  /** Terminó, tenía objetivo y no se sabe cuánto vendió. */
  pending: boolean
  branchId: string | null
  cashCountedCents: number | null
  totals: ProjectionTotals
}

function partOfDay(row: ProjectionSourceDay, moment: DayMoment): PartOfDay {
  const hasClose = row.closes > 0
  const posDepositCents = row.pos?.depositCents ?? 0
  // Sin cierre, el día toma lo del punto de venta (si cobró algo). Con cierre manda el cierre: es lo
  // que está en los libros, y sumar los dos sería contar la noche dos veces.
  const pos = !hasClose && row.pos && row.pos.chargedCents + posDepositCents > 0 ? row.pos : null
  const source: SalesSource = hasClose ? 'close' : pos ? 'pos' : null

  // La seña descontada es consumo de esta noche (cuenta para el objetivo) aunque la plata entró antes.
  // El cierre no la trae: la suma el punto de venta, salvo lo que el cierre ya tenga como «Seña aplicada».
  const ownDepositCents = hasClose ? Math.max(0, row.closeDepositCents ?? 0) : 0
  const depositCents = source === null ? 0 : Math.max(ownDepositCents, posDepositCents)
  const barCents = pos
    ? pos.chargedCents + depositCents
    : row.salonCents + row.eventsCents + depositCents - ownDepositCents
  const posnetCommissionCents = pos
    ? pos.commissionCents
    : row.salonCommissionCents + row.eventsCommissionCents
  const realCents = barCents - posnetCommissionCents
  const targetCents = hasTarget(row.targetCents) ? row.targetCents : 0

  return {
    hasClose,
    source,
    live: source === 'pos' && moment === 'today',
    // El de hoy entra recién cuando tiene su cierre: antes, su objetivo contaría contra media noche.
    counts: source !== null && (moment === 'past' || (moment === 'today' && hasClose)),
    pending: source === null && moment === 'past' && targetCents > 0,
    branchId: row.branchId ?? null,
    cashCountedCents: row.cashCountedCents,
    totals: {
      targetCents,
      barCents,
      depositCents,
      deliveryCents: row.deliveryCents,
      deliveryCommissionCents: row.deliveryCommissionCents,
      posnetCommissionCents,
      realCents,
      netCents: realCents + row.deliveryCents - row.deliveryCommissionCents,
      eventsCents: row.eventsCents,
    },
  }
}

/**
 * Lo que entró contra lo vendido ese día, y lo suma a los totales. En «Todas» se compara cada sucursal con lo
 * suyo: la que todavía no anotó lo que entró no hace parecer que falta plata.
 */
function checkCash(parts: readonly PartOfDay[], moment: DayMoment, cash: CashTotals): CashCheck {
  if (moment === 'future') return { kind: 'none' }
  let compared = false
  let diffCents = 0
  let missingCount = false
  let missingCountPos = false
  let missingClose = false
  for (const part of parts) {
    if (part.source !== null && part.cashCountedCents !== null) {
      // Como en su planilla («Sistema» contra «Entra real»): se compara contra la venta real, la del
      // salón sin las comisiones del posnet, que es lo que llega a la caja. Una seña descontada no
      // llegó hoy: queda afuera de la comparación.
      const salesCents = part.totals.realCents - part.totals.depositCents
      compared = true
      diffCents += part.cashCountedCents - salesCents
      cash.salesCents += salesCents
      cash.countedCents += part.cashCountedCents
    } else if (part.source !== null && !part.live) {
      missingCount = true
      if (part.source === 'pos') missingCountPos = true
    } else if (part.source === null && part.cashCountedCents !== null) {
      missingClose = true
    }
  }
  if (compared) {
    cash.comparedDays += 1
    cash.diffCents += diffCents
    return { kind: 'compared', diffCents }
  }
  if (missingCount) {
    cash.missingCountDays += 1
    if (missingCountPos) cash.missingCountPosDays += 1
    return { kind: 'missing_count' }
  }
  if (missingClose) {
    cash.missingCloseDays += 1
    return { kind: 'missing_close' }
  }
  return { kind: 'none' }
}

/**
 * Arma la proyección de un período (un mes) a partir de las filas de la base.
 * `serviceDay` es el día de servicio del bar (antes de las 5:00 es ayer): lo
 * que viene después es futuro y solo muestra el objetivo.
 */
export function buildProjection(
  rows: readonly ProjectionSourceDay[],
  opts: { serviceDay: string },
): Projection {
  const { serviceDay } = opts
  const sorted = [...rows].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  const totals = emptyTotals()
  const toDate = emptyTotals()
  const pending: PendingDay[] = []
  let throughDay: string | null = null
  const cash: CashTotals = {
    comparedDays: 0,
    salesCents: 0,
    countedCents: 0,
    diffCents: 0,
    missingCountDays: 0,
    missingCountPosDays: 0,
    missingCloseDays: 0,
  }

  const days = sorted.map((row): ProjectionDay => {
    const moment = momentOf(row.day, serviceDay)
    const parts = (row.parts?.length ? row.parts : [row]).map((part) => partOfDay(part, moment))
    const day = emptyTotals()
    let posCents = 0
    for (const part of parts) {
      addTotals(day, part.totals)
      if (part.source === 'pos') posCents += part.totals.barCents
      if (part.counts) {
        addTotals(toDate, part.totals)
        throughDay = row.day
      }
    }
    const missing = parts.filter((part) => part.pending)
    if (missing.length > 0) {
      const branchIds = missing.map((part) => part.branchId).filter((id): id is string => !!id)
      pending.push({ day: row.day, branchIds })
    }
    // El objetivo del día es el de la fila: es el que se muestra (y el que se escribe en la planilla).
    const targetCents = hasTarget(row.targetCents) ? row.targetCents : null
    day.targetCents = targetCents ?? 0
    addTotals(totals, day)

    const hasClose = parts.some((part) => part.hasClose)
    const hasSales = parts.some((part) => part.source !== null)
    const live = parts.some((part) => part.live)
    // Hoy no se mide hasta que están todos los cierres: a una sucursal todavía le falta la noche.
    const open =
      moment === 'today' && parts.some((part) => !part.hasClose && part.totals.targetCents > 0)

    let compliance: Compliance
    if (moment === 'future') compliance = { kind: 'future' }
    else if (targetCents === null) compliance = { kind: 'no_target' }
    else if (live || open) compliance = { kind: 'in_progress' }
    else if (!hasSales) compliance = { kind: 'no_close' }
    else compliance = complianceOf(day.netCents, targetCents)

    return {
      day: row.day,
      moment,
      hasClose,
      closes: row.closes,
      closesDue: closesDueOf(row),
      source: hasClose ? 'close' : hasSales ? 'pos' : null,
      hasSales,
      live,
      posCents,
      partial: hasSales && missing.length > 0,
      depositCents: day.depositCents,
      targetCents,
      note: row.note,
      barCents: day.barCents,
      deliveryCents: day.deliveryCents,
      deliveryCommissionCents: day.deliveryCommissionCents,
      posnetCommissionCents: day.posnetCommissionCents,
      realCents: day.realCents,
      netCents: day.netCents,
      compliance,
      targetAccumCents: totals.targetCents,
      netAccumCents: totals.netCents,
      cashCountedCents: row.cashCountedCents,
      cash: checkCash(parts, moment, cash),
    }
  })

  const first = days[0]?.day ?? null
  const last = days.at(-1)?.day ?? null
  const monthState: MonthState =
    last !== null && last < serviceDay
      ? 'past'
      : first !== null && first > serviceDay
        ? 'future'
        : 'current'

  const hasTargets = totals.targetCents > 0
  const summary: ProjectionSummary = {
    monthState,
    hasTargets,
    soldCents: totals.netCents,
    monthTargetCents: totals.targetCents,
    throughDay,
    targetToDateCents: toDate.targetCents,
    soldToDateCents: toDate.netCents,
    pace: toDate.targetCents > 0 ? complianceOf(toDate.netCents, toDate.targetCents) : null,
    pending,
    remainingCents: hasTargets ? Math.max(0, totals.targetCents - totals.netCents) : 0,
    surplusCents: hasTargets ? Math.max(0, totals.netCents - totals.targetCents) : 0,
    monthPercent: hasTargets ? Math.round((totals.netCents * 100) / totals.targetCents) : null,
  }

  return { days, totals, toDate, summary, cash }
}

// ─── Las ventas del punto de venta ───────────────────────────────────────────

/** Los medios, en el orden en que se suman (el mismo en que se cobran). */
const POS_METHODS: readonly PosPayMethod[] = ['cash', 'transfer', 'qr', 'debit', 'credit', 'other']

/**
 * A qué medio de Administración (`acc_sales_methods.system_key`) corresponde cada medio del punto de
 * venta, para tomar su comisión de Ajustes. «Otro» no tiene par: se cuenta entero.
 */
export const POS_METHOD_SYSTEM_KEY: Readonly<Record<PosPayMethod, string | null>> = {
  cash: 'cash',
  transfer: 'transfer',
  qr: 'qr_mp',
  debit: 'debit',
  credit: 'credit',
  other: null,
}

/**
 * Lo que cobró el punto de venta un día, resumido para la planilla. La comisión se estima como en el
 * reporte de los cierres: importe del medio × su porcentaje, redondeado al centavo por medio. Un medio
 * sin porcentaje cargado cuenta 0.
 */
export function posDaySales(day: PosSalesOfDay, rates: PosCommissionRates): ProjectionPosDay {
  let chargedCents = 0
  let commissionCents = 0
  for (const method of POS_METHODS) {
    const cents = Math.max(0, Math.round(day.byMethod[method] ?? 0))
    if (cents === 0) continue
    chargedCents += cents
    const bp = rates[method] ?? 0
    if (bp > 0) commissionCents += Math.round((cents * bp) / 10000)
  }
  return { chargedCents, depositCents: Math.max(0, Math.round(day.depositCents)), commissionCents }
}

/**
 * Le cuelga a cada fila de la base lo que cobró el punto de venta ese día. No decide nada: quién manda
 * (el cierre, si lo hay) y que las señas se sumen lo resuelve `buildProjection`. Un día que no está en el
 * rango pedido se ignora.
 */
export function withPosSales(
  rows: readonly ProjectionSourceDay[],
  posDays: readonly PosSalesOfDay[],
  rates: PosCommissionRates = {},
): ProjectionSourceDay[] {
  if (posDays.length === 0) return [...rows]
  const byDay = new Map(posDays.map((d) => [d.day, d]))
  return rows.map((row) => {
    const sales = byDay.get(row.day)
    return sales ? { ...row, pos: posDaySales(sales, rates) } : row
  })
}

// ─── «Todas»: el día, sucursal por sucursal ──────────────────────────────────

/** Lo que queda del día al sacarle lo de las sucursales que se leyeron: lo de una que se desactivó. */
function restOfDay(
  row: ProjectionSourceDay,
  parts: readonly ProjectionSourceDay[],
): ProjectionSourceDay | null {
  const left = (of: (day: ProjectionSourceDay) => number | null | undefined): number =>
    parts.reduce((sum, part) => sum - (of(part) ?? 0), of(row) ?? 0)
  // Las lecturas no son del mismo instante: algo que se cobró entre una y otra puede dejar un resto de
  // menos, y ahí no sobra nada.
  const targetCents = Math.max(
    0,
    left((d) => d.targetCents),
  )
  const closes = Math.max(
    0,
    left((d) => d.closes),
  )
  const countedCents = Math.max(
    0,
    left((d) => d.cashCountedCents),
  )
  const pos: ProjectionPosDay = {
    chargedCents: Math.max(
      0,
      left((d) => d.pos?.chargedCents),
    ),
    depositCents: Math.max(
      0,
      left((d) => d.pos?.depositCents),
    ),
    commissionCents: Math.max(
      0,
      left((d) => d.pos?.commissionCents),
    ),
  }
  const hasPos = pos.chargedCents + pos.depositCents > 0
  if (targetCents === 0 && closes === 0 && countedCents === 0 && !hasPos) return null
  const sold = (of: (day: ProjectionSourceDay) => number): number => (closes > 0 ? left(of) : 0)
  return {
    day: row.day,
    targetCents: targetCents > 0 ? targetCents : null,
    note: null,
    closes,
    salonCents: sold((d) => d.salonCents),
    deliveryCents: sold((d) => d.deliveryCents),
    eventsCents: sold((d) => d.eventsCents),
    salonCommissionCents: sold((d) => d.salonCommissionCents),
    deliveryCommissionCents: sold((d) => d.deliveryCommissionCents),
    eventsCommissionCents: sold((d) => d.eventsCommissionCents),
    cashCountedCents: countedCents > 0 ? countedCents : null,
    closeDepositCents: sold((d) => d.closeDepositCents ?? 0),
    pos: hasPos ? pos : null,
  }
}

/**
 * Le cuelga a cada día de «Todas» lo de cada sucursal, para que `buildProjection` las resuelva por separado: un
 * día con el cierre de una y sin el de la otra suma el cierre de la primera y lo que cobró el punto de venta de
 * la segunda, y «a hoy» cuenta el objetivo solo de la que ya tiene su venta.
 *
 * `total` es la lectura de todo el bar, y manda: si tiene algo que no es de ninguna de las sucursales leídas (una
 * que se desactivó), va como una parte más. Así «Todas» nunca suma menos que la base.
 */
export function withBranchParts(
  total: readonly ProjectionSourceDay[],
  branches: ReadonlyArray<{ id: string; rows: readonly ProjectionSourceDay[] }>,
): ProjectionSourceDay[] {
  if (branches.length < 2) return [...total]
  const byDay = branches.map(
    ({ id, rows }) => new Map(rows.map((row) => [row.day, { ...row, branchId: id }])),
  )
  return total.map((row) => {
    const parts: ProjectionSourceDay[] = byDay.flatMap((days) => days.get(row.day) ?? [])
    const rest = restOfDay(row, parts)
    return { ...row, parts: rest ? [...parts, rest] : parts }
  })
}

// ─── Copiar el mes pasado ────────────────────────────────────────────────────

export type TargetOfDay = { day: string; targetCents: number | null }

/**
 * Los objetivos de `month`, copiados de los de `fromMonth` por día de la semana y número de semana: el primer
 * lunes toma el del primer lunes, el tercer sábado el del tercer sábado. Un quinto lunes que el otro mes no tuvo
 * toma el último lunes de ese mes (así no queda un hueco en un mes más largo).
 *
 * Devuelve solo los días que tienen de dónde copiar: un día sin objetivo en el mes de origen no borra nada.
 */
export function copyMonthTargets(input: {
  month: string
  fromMonth: string
  targets: readonly TargetOfDay[]
}): Array<{ day: string; targetCents: number }> {
  const { month, fromMonth } = input
  if (!isRealYearMonth(month) || !isRealYearMonth(fromMonth)) return []
  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5, 7))
  const fromYear = Number(fromMonth.slice(0, 4))
  const fromNumber = Number(fromMonth.slice(5, 7))
  const fromDays = daysInMonth(fromYear, fromNumber)
  const fromFirstWeekday = weekdayOf(toIsoDay(fromYear, fromNumber, 1))
  const source = new Map(input.targets.map((t) => [t.day, t.targetCents]))

  const out: Array<{ day: string; targetCents: number }> = []
  for (let dayNumber = 1; dayNumber <= daysInMonth(year, monthNumber); dayNumber += 1) {
    const day = toIsoDay(year, monthNumber, dayNumber)
    const ordinal = Math.ceil(dayNumber / 7)
    const firstSameWeekday = 1 + ((weekdayOf(day) - fromFirstWeekday + 7) % 7)
    let fromDay = firstSameWeekday + 7 * (ordinal - 1)
    if (fromDay > fromDays) fromDay -= 7
    const targetCents = source.get(toIsoDay(fromYear, fromNumber, fromDay)) ?? null
    if (hasTarget(targetCents)) out.push({ day, targetCents })
  }
  return out
}

// ─── Textos ──────────────────────────────────────────────────────────────────

/**
 * El cumplimiento en palabras y número, nunca solo con color: «80 % · 20 %
 * abajo», «120 % · 20 % arriba», «Sin objetivo». `null` para un día futuro (no
 * se muestra nada).
 */
export function complianceText(compliance: Compliance): string | null {
  switch (compliance.kind) {
    case 'future':
      return null
    case 'no_target':
      return 'Sin objetivo'
    case 'in_progress':
      return 'En curso'
    case 'no_close':
      return 'Sin cierre'
    case 'value':
      if (compliance.side === 'on') return '100 % · justo el objetivo'
      return `${compliance.percent} % · ${compliance.gapPercent} % ${
        compliance.side === 'above' ? 'arriba' : 'abajo'
      }`
  }
}

/**
 * La diferencia de caja en palabras, nunca con un menos pelado: «Coincide»,
 * «Faltan $ 1.000» (entró menos de lo vendido) o «Sobran $ 500».
 */
export function cashDiffText(diffCents: number): string {
  if (diffCents === 0) return 'Coincide'
  const abs = Math.abs(diffCents)
  // Sin centavos si es redondo; con centavos si no (una diferencia de 50 centavos no es «$ 1»).
  const amount = abs % 100 === 0 ? formatCentsShort(abs) : formatCents(abs)
  return diffCents < 0 ? `Faltan ${amount}` : `Sobran ${amount}`
}
