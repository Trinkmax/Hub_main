/**
 * «En vivo» (Resumen › En vivo, `/[bar]/local/hoy`): todo lo que el dueño mira del día, armado de una
 * vez — PURO y testeado (`tests/lib/pos-today-live.test.ts`). La página lo arma en el servidor y lo
 * vuelve a armar cada vez que el salón avisa que algo cambió: al navegador viaja el informe, no las
 * filas (un sábado son cientos de renglones, y la pantalla se relee cada pocos segundos).
 *
 * Las palabras, como las usa el salón:
 *   · **comandado**: lo que pidieron las mesas (renglones vivos de las comandas mandadas en el día), ya sin los
 *     descuentos ni las invitaciones (`netCents`, `net.ts`). Las señas quedan adentro (pedido del 28/12/2026);
 *   · **cobrado**: lo que bajó de las cuentas (sin recargo ni propina: lo mismo que ve la caja);
 *   · lo que separa uno del otro: lo que falta cobrar en las mesas abiertas y las señas de las mesas que cerraron.
 *
 * Los turnos son DOS, como trabaja el bar: «Mañana y mediodía» (desayuno y almuerzo, de 5 a 15) y
 * «Tarde y noche» (merienda y cena, de 15 a 5). Los cortes son los mismos de Reservas
 * (`SEGMENT_CUTS`, `lib/salon/segments.ts`), así un almuerzo es almuerzo en todo el sistema.
 */

import { METHOD_LABEL } from '@/lib/pos/cash/types'
import { tablesAndSales } from '@/lib/pos/place'
import { type UnsoldReport, unsoldOfBranch } from '@/lib/pos/unsold/report'
import { SEGMENT_CUTS, type SegmentKey } from '@/lib/salon/segments'
import { serviceDayWindow, shiftWords, summarizeToday } from './summary'
import type { LineKind, TodayBranch, TodayData, TodayLine, TodayShift, TodaySummary } from './types'

// ─── Turnos y horas ──────────────────────────────────────────────────────────

export type ShiftKey = 'am' | 'pm'
export const SHIFT_KEYS: readonly ShiftKey[] = ['am', 'pm']
export const SHIFT_NAME: Readonly<Record<ShiftKey, string>> = {
  am: 'Mañana y mediodía',
  pm: 'Tarde y noche',
}
/** Lo que entra en cada turno, dicho con las comidas. */
export const SHIFT_MEALS: Readonly<Record<ShiftKey, string>> = {
  am: 'Desayuno y almuerzo',
  pm: 'Merienda y cena',
}
export const MEAL_NAME: Readonly<Record<SegmentKey, string>> = {
  breakfast: 'Desayuno',
  lunch: 'Almuerzo',
  tea_time: 'Merienda',
  dinner: 'Cena',
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

/** Minutos desde las 00:00 del reloj del bar. `null` si la fecha no se puede leer. */
export function localMinutes(iso: string, timeZone: string): number | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const parts = clockFormatter(timeZone).formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  return (hour % 24) * 60 + minute
}

/** El turno de un minuto del día: de las 5 a las 15, mañana y mediodía; el resto, tarde y noche. */
export function shiftOfMinutes(minutes: number): ShiftKey {
  return minutes >= SEGMENT_CUTS.nightRolloverMin && minutes < SEGMENT_CUTS.teaStartMin
    ? 'am'
    : 'pm'
}

/** La comida de un minuto del día (los mismos cortes que Reservas). */
export function mealOfMinutes(minutes: number): SegmentKey {
  if (minutes < SEGMENT_CUTS.nightRolloverMin) return 'dinner'
  if (minutes < SEGMENT_CUTS.lunchStartMin) return 'breakfast'
  if (minutes < SEGMENT_CUTS.teaStartMin) return 'lunch'
  if (minutes < SEGMENT_CUTS.dinnerStartMin) return 'tea_time'
  return 'dinner'
}

/** El turno de un instante; una fecha ilegible va a la noche (el turno que más se mira). */
export function shiftAt(iso: string, timeZone: string): ShiftKey {
  const minutes = localMinutes(iso, timeZone)
  return minutes === null ? 'pm' : shiftOfMinutes(minutes)
}

/** La hora del día de servicio empieza a las 5: la de las 5 es la primera, la de las 4, la última. */
const FIRST_HOUR = SEGMENT_CUTS.nightRolloverMin / 60

/** El lugar de una hora del reloj en el día de servicio (las 5 → 0, las 4 de la mañana → 23). */
export function serviceHourIndex(hour: number): number {
  return (((hour - FIRST_HOUR) % 24) + 24) % 24
}

// ─── El informe ──────────────────────────────────────────────────────────────

/** Comandado y cobrado, y lo que los separa. Todo en centavos. */
export type LiveMoney = {
  /** Lo que pidieron las mesas: renglones vivos, ya sin los descuentos. */
  orderedCents: number
  orderedUnits: number
  /** Lo que bajó de las cuentas (sin recargo ni propina). */
  collectedCents: number
  surchargeCents: number
  tipCents: number
  /**
   * Lo comandado en el día que sigue en mesas abiertas, menos lo que esas mesas ya pagaron en el día.
   */
  openCents: number
  /** En cuántas mesas abiertas está `openCents`, y en cuántas ventas de mostrador sin cobrar. */
  openTables: number
  openSales: number
  /** Descuentos e invitaciones de lo que se pidió en el día. Ya están afuera de `orderedCents`: no es una parte. */
  discountCents: number
  /** Señas que se descontaron al cerrar: plata que entró otro día. */
  depositCents: number
  /**
   * Lo que no cierra entre lo comandado y el resto: cuentas que cruzaron de un día al otro (se
   * comandó antes de las 5 y se cobró después). Casi siempre cero.
   */
  otherCents: number
}

export type LiveOpenTable = {
  sessionId: string
  branchId: string
  label: string
  /** Es del mostrador: no es una mesa. */
  counter: boolean
  partySize: number | null
  openedAt: string
  /** Lo que falta cobrar. */
  pendingCents: number
  billRequested: boolean
}

export type LiveFloor = {
  /** Mesas abiertas de hoy. */
  openTables: number
  /** Personas sentadas ahora en esas mesas. */
  seatedPeople: number
  waitingBill: number
  /** La que más tiempo lleva abierta (de hoy). */
  oldest: { label: string; openedAt: string } | null
  /** Mesas que siguen abiertas desde otro día: alguien se olvidó de cerrarlas. */
  stale: Array<{ sessionId: string; label: string; openedAt: string }>
  /** Mesas cobradas (sin las invitaciones), con sus personas. */
  closedTables: number
  closedPeople: number
  perPersonCents: number | null
  /** Lo que deja, en promedio, una mesa cobrada. */
  averageTableCents: number | null
  /** Lo vendido en el mostrador, aparte de las mesas. */
  counterSales: number
  counterCents: number
}

export type LiveHour = {
  /** Hora del reloj (0–23). */
  hour: number
  shift: ShiftKey
  meal: SegmentKey
  foodCents: number
  drinkCents: number
  otherCents: number
  units: number
  /** Lo comandado a esa hora el mismo día de la semana anterior. `null` sin comparación. */
  compareCents: number | null
  /** La hora en curso (solo hoy): todavía se está llenando. */
  current: boolean
  /** Todavía no llegó (solo hoy). */
  future: boolean
}

export type KindTotal = { cents: number; units: number; products: number }
export type KindTotals = Record<LineKind, KindTotal>

/** Un producto con lo que vendió en el día y en cada turno. */
export type ProductRank = {
  key: string
  menuItemId: string
  name: string
  kind: LineKind
  units: number
  cents: number
  am: { units: number; cents: number }
  pm: { units: number; cents: number }
}

/** Lo que comandó cada persona del equipo. */
export type LivePerson = {
  key: string
  name: string
  cents: number
  units: number
  tickets: number
  tables: number
  /** Ventas de mostrador: no son mesas. */
  counter: number
}

/** Cómo viene cada estación de la cocina. */
export type LiveStation = {
  stationId: string
  name: string
  kind: LineKind
  /** Renglones que ya marcaron «listo». */
  done: number
  /** Minutos, en la mitad de los casos, de la comanda al «listo». `null` sin ninguno listo. */
  medianMinutes: number | null
  /** Renglones esperando o en preparación ahora (solo hoy). */
  queued: number
}

/** La cocina entera de un lado (toda la comida o toda la bebida), para decirlo en una frase. */
export type LiveKitchenKind = { done: number; medianMinutes: number | null; queued: number }

/** Algo que pasó en el salón: una comanda o un cobro. */
export type LiveEvent = {
  id: string
  kind: 'order' | 'payment'
  at: string
  branchId: string
  table: string
  cents: number
  /** «2 Fernet, 1 Papas y 2 más» / «Débito». */
  detail: string
  who: string | null
}

export type LiveBranch = TodayBranch & {
  orderedCents: number
  collectedCents: number
  openTables: number
  seatedPeople: number
  cashWords: string
  cashOpen: boolean
}

/** Cómo va el día contra el mismo día de la semana anterior. */
export type LivePace = {
  compareDay: string
  /** Lo comandado ese día hasta esta misma hora (hoy) o en todo el día (un día que ya pasó). */
  compareCents: number
  currentCents: number
  /** Diferencia en %, redondeada. `null` si ese día no hubo nada a esa hora. */
  deltaPct: number | null
}

export type LiveReport = {
  day: string
  isToday: boolean
  loadedAt: number
  timeZone: string
  /** La sucursal que se mira (`null` = todas). */
  branchId: string | null
  money: LiveMoney
  floor: LiveFloor
  openTables: LiveOpenTable[]
  hours: LiveHour[]
  pace: LivePace | null
  kinds: Record<'all' | ShiftKey, KindTotals>
  /** Todos los productos vivos, de más a menos unidades (como mucho `PRODUCTS_PER_KIND` por lado). */
  products: ProductRank[]
  team: LivePerson[]
  kitchen: LiveStation[]
  /** Toda la comida y toda la bebida juntas (la mitad de los casos sale en…). */
  kitchenByKind: Record<'food' | 'drink', LiveKitchenKind>
  feed: LiveEvent[]
  branches: LiveBranch[]
  /** Los números de siempre (medios, factura, para mirar), los mismos de la caja. */
  summary: TodaySummary
  unsold: UnsoldReport
  shifts: TodayShift[]
}

/** Cuántos productos de cada lado viajan a la pantalla (el resto se cuenta en `kinds`). */
export const PRODUCTS_PER_KIND = 60
/** Cuántas cosas muestra «Lo último». */
export const FEED_SIZE = 12

const KINDS: readonly LineKind[] = ['food', 'drink', 'other']

function emptyKinds(): KindTotals {
  return {
    food: { cents: 0, units: 0, products: 0 },
    drink: { cents: 0, units: 0, products: 0 },
    other: { cents: 0, units: 0, products: 0 },
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const value =
    sorted.length % 2 === 1
      ? (sorted[middle] as number)
      : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
  return Math.round(value)
}

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

/** «2 Fernet, 1 Papas y 3 más»: lo que pidió una comanda, en una línea. */
export function orderWords(lines: ReadonlyArray<Pick<TodayLine, 'name' | 'quantity'>>): string {
  const byName = new Map<string, number>()
  for (const line of lines) byName.set(line.name, (byName.get(line.name) ?? 0) + line.quantity)
  const items = [...byName.entries()].map(([name, quantity]) => `${quantity} ${name}`)
  if (items.length <= 2) return items.join(' y ')
  return `${items.slice(0, 2).join(', ')} y ${items.length - 2} más`
}

type Scope = {
  mine: <T extends { branchId: string }>(rows: ReadonlyArray<T>) => T[]
  /** La ventana del día (ms): de las 5 de ese día a las 5 del siguiente. */
  windowFrom: number
  windowTo: number
  isToday: boolean
}

/** Comandado, cobrado y el piso de una sucursal (o de todas). */
function moneyAndFloor(
  data: TodayData,
  summary: TodaySummary,
  scope: Scope,
): { money: LiveMoney; floor: LiveFloor; openTables: LiveOpenTable[] } {
  const lines = scope.mine(data.lines).filter((line) => !line.cancelled)
  let orderedCents = 0
  let orderedUnits = 0
  let discountCents = 0
  for (const line of lines) {
    orderedCents += line.netCents
    orderedUnits += line.quantity
    discountCents += line.totalCents - line.netCents
  }

  // Lo que falta cobrar de lo comandado EN ESTE DÍA: por cada mesa que sigue abierta, lo que se le
  // comandó en el día menos lo que pagó en el día. Una mesa que viene de otro día y siguió pidiendo
  // cuenta con lo de este día (lo de antes es de su día).
  const allOpen = scope.mine(data.openTables)
  const openIds = new Set(allOpen.map((table) => table.sessionId))
  const dayLines = new Map<string, number>()
  for (const line of lines) {
    if (!openIds.has(line.sessionId)) continue
    dayLines.set(line.sessionId, (dayLines.get(line.sessionId) ?? 0) + line.netCents)
  }
  const dayPaid = new Map<string, number>()
  for (const payment of scope.mine(data.payments)) {
    if (payment.status !== 'ok' || !openIds.has(payment.sessionId)) continue
    dayPaid.set(payment.sessionId, (dayPaid.get(payment.sessionId) ?? 0) + payment.amountCents)
  }
  let openCents = 0
  let openWithDay = 0
  let salesWithDay = 0
  const onCounter = new Set(allOpen.filter((table) => table.counter).map((t) => t.sessionId))
  for (const [sessionId, cents] of dayLines) {
    const pending = Math.max(0, cents - (dayPaid.get(sessionId) ?? 0))
    if (pending > 0) {
      openCents += pending
      if (onCounter.has(sessionId)) salesWithDay += 1
      else openWithDay += 1
    }
  }

  // Las mesas abiertas de este día: las que se abrieron en el día o recibieron comandas en el día.
  // Hoy, una que sigue abierta desde otro día sin que nadie le cargue nada es una mesa olvidada: se
  // avisa aparte (y no cuenta como gente sentada).
  const active = allOpen.filter(
    (table) => Date.parse(table.openedAt) >= scope.windowFrom || dayLines.has(table.sessionId),
  )
  const stale = scope.isToday
    ? allOpen
        .filter(
          (table) =>
            Date.parse(table.openedAt) < scope.windowFrom && !dayLines.has(table.sessionId),
        )
        .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
        .map((table) => ({
          sessionId: table.sessionId,
          label: table.label,
          openedAt: table.openedAt,
        }))
    : []

  const openTables: LiveOpenTable[] = active
    .map((table) => ({
      sessionId: table.sessionId,
      branchId: table.branchId,
      label: table.label,
      counter: table.counter === true,
      partySize: table.partySize,
      openedAt: table.openedAt,
      pendingCents: Math.max(0, table.totalCents - table.discountCents - table.paidCents),
      billRequested: table.billRequestedAt !== null,
    }))
    .sort((a, b) => b.pendingCents - a.pendingCents || a.openedAt.localeCompare(b.openedAt))

  const depositCents = scope.mine(data.bills).reduce((sum, bill) => sum + bill.depositCents, 0)

  const collectedCents = summary.salesCents
  const otherCents = orderedCents - collectedCents - openCents - depositCents

  let oldest: LiveFloor['oldest'] = null
  for (const table of active) {
    if (table.counter) continue
    if (oldest === null || table.openedAt < oldest.openedAt) {
      oldest = { label: table.label, openedAt: table.openedAt }
    }
  }

  return {
    money: {
      orderedCents,
      orderedUnits,
      collectedCents,
      surchargeCents: summary.surchargeCents,
      tipCents: summary.tipCents,
      openCents,
      openTables: openWithDay,
      openSales: salesWithDay,
      discountCents,
      depositCents,
      otherCents,
    },
    floor: {
      openTables: active.filter((table) => !table.counter).length,
      seatedPeople: active.reduce((sum, table) => sum + (table.partySize ?? 0), 0),
      waitingBill: active.filter((table) => table.billRequestedAt !== null).length,
      oldest,
      stale,
      closedTables: summary.tables,
      closedPeople: summary.people,
      perPersonCents: summary.perPersonCents,
      averageTableCents:
        summary.tables > 0
          ? Math.round(summary.consumptionCents / summary.tables / 100) * 100
          : null,
      counterSales: summary.counterSales,
      counterCents: summary.counterCents,
    },
    openTables,
  }
}

/**
 * Arma el informe del día para una sucursal (o todas, con `branchId = null`). `now` es el reloj de
 * quien lee (ms): decide la hora en curso y hasta dónde se compara con la semana anterior.
 */
export function buildLiveReport(
  data: TodayData,
  options: { branchId: string | null; now: number; timeZone: string },
): LiveReport {
  const { branchId, now, timeZone } = options
  const mine = <T extends { branchId: string }>(rows: ReadonlyArray<T>): T[] =>
    branchId === null ? [...rows] : rows.filter((row) => row.branchId === branchId)
  const window = serviceDayWindow(data.day)
  const windowFrom = Date.parse(window.from)
  const windowTo = Date.parse(window.to)
  const scope: Scope = { mine, windowFrom, windowTo, isToday: data.isToday }

  const summary = summarizeToday(data, branchId)
  const { money, floor, openTables } = moneyAndFloor(data, summary, scope)
  const alive = mine(data.lines).filter((line) => !line.cancelled)

  // ── El ritmo: una columna por hora del día de servicio (de las 5 a las 5).
  const nowMinutes = data.isToday ? localMinutes(new Date(now).toISOString(), timeZone) : null
  const nowIndex = nowMinutes === null ? null : serviceHourIndex(Math.floor(nowMinutes / 60))
  const compareLines = data.compare ? mine(data.compare.lines) : []
  const hasCompare = compareLines.length > 0
  const hours: LiveHour[] = Array.from({ length: 24 }, (_, index) => {
    const hour = (FIRST_HOUR + index) % 24
    return {
      hour,
      shift: shiftOfMinutes(hour * 60),
      meal: mealOfMinutes(hour * 60),
      foodCents: 0,
      drinkCents: 0,
      otherCents: 0,
      units: 0,
      compareCents: hasCompare ? 0 : null,
      current: nowIndex === index,
      future: nowIndex !== null && index > nowIndex,
    }
  })
  const hourOf = (iso: string): LiveHour | null => {
    const minutes = localMinutes(iso, timeZone)
    return minutes === null ? null : (hours[serviceHourIndex(Math.floor(minutes / 60))] ?? null)
  }
  for (const line of alive) {
    const slot = hourOf(line.at)
    if (!slot) continue
    if (line.kind === 'food') slot.foodCents += line.netCents
    else if (line.kind === 'drink') slot.drinkCents += line.netCents
    else slot.otherCents += line.netCents
    slot.units += line.quantity
  }
  for (const line of compareLines) {
    const slot = hourOf(line.at)
    if (slot && slot.compareCents !== null) slot.compareCents += line.cents
  }

  // ── Contra la semana anterior: hoy, hasta la misma hora; un día pasado, entero.
  let pace: LivePace | null = null
  if (data.compare && hasCompare) {
    const weekMs = 7 * 24 * 60 * 60 * 1000
    const cutoff = data.isToday ? now - weekMs : Number.POSITIVE_INFINITY
    const compareCents = compareLines.reduce(
      (sum, line) => (Date.parse(line.at) < cutoff ? sum + line.cents : sum),
      0,
    )
    pace = {
      compareDay: data.compare.day,
      compareCents,
      currentCents: money.orderedCents,
      deltaPct:
        compareCents > 0
          ? Math.round(((money.orderedCents - compareCents) / compareCents) * 100)
          : null,
    }
  }

  // ── Productos: por producto y lado, con lo de cada turno.
  const kinds: LiveReport['kinds'] = { all: emptyKinds(), am: emptyKinds(), pm: emptyKinds() }
  const products = new Map<string, ProductRank>()
  const seen: Record<'all' | ShiftKey, Set<string>> = {
    all: new Set(),
    am: new Set(),
    pm: new Set(),
  }
  for (const line of alive) {
    const shift = shiftAt(line.at, timeZone)
    const key = `${line.menuItemId}:${line.kind}`
    const entry = products.get(key) ?? {
      key,
      menuItemId: line.menuItemId,
      name: line.name,
      kind: line.kind,
      units: 0,
      cents: 0,
      am: { units: 0, cents: 0 },
      pm: { units: 0, cents: 0 },
    }
    entry.units += line.quantity
    entry.cents += line.netCents
    entry[shift].units += line.quantity
    entry[shift].cents += line.netCents
    products.set(key, entry)
    for (const bucket of ['all', shift] as const) {
      const total = kinds[bucket][line.kind]
      total.units += line.quantity
      total.cents += line.netCents
      if (!seen[bucket].has(key)) {
        seen[bucket].add(key)
        total.products += 1
      }
    }
  }
  const ranked = [...products.values()].sort(
    (a, b) => b.units - a.units || b.cents - a.cents || a.name.localeCompare(b.name, 'es'),
  )
  const kept: ProductRank[] = []
  const perKind = new Map<LineKind, number>()
  for (const product of ranked) {
    const taken = perKind.get(product.kind) ?? 0
    if (taken >= PRODUCTS_PER_KIND) continue
    perKind.set(product.kind, taken + 1)
    kept.push(product)
  }

  // ── El equipo: lo que comandó cada uno.
  const names = new Map(data.team.map((person) => [person.id, person.name]))
  const people = new Map<
    string,
    LivePerson & { ticketIds: Set<string>; sessionIds: Set<string>; saleIds: Set<string> }
  >()
  for (const line of alive) {
    const key = line.byUserId ?? 'nadie'
    const entry = people.get(key) ?? {
      key,
      name: (line.byUserId && names.get(line.byUserId)) || 'Alguien del equipo',
      cents: 0,
      units: 0,
      tickets: 0,
      tables: 0,
      counter: 0,
      ticketIds: new Set<string>(),
      sessionIds: new Set<string>(),
      saleIds: new Set<string>(),
    }
    entry.cents += line.netCents
    entry.units += line.quantity
    entry.ticketIds.add(line.ticketId)
    if (line.counter) entry.saleIds.add(line.sessionId)
    else entry.sessionIds.add(line.sessionId)
    people.set(key, entry)
  }
  const team: LivePerson[] = [...people.values()]
    .map(({ ticketIds, sessionIds, saleIds, ...person }) => ({
      ...person,
      tickets: ticketIds.size,
      tables: sessionIds.size,
      counter: saleIds.size,
    }))
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'es'))

  // ── La cocina: cuánto tarda cada estación en marcar «listo» y qué tiene ahora; y toda la comida y
  // toda la bebida juntas (para la frase: la estación más rápida no dice cómo sale la comida).
  const timing = (lines: ReadonlyArray<TodayLine>) => {
    const minutes: number[] = []
    let queued = 0
    for (const line of lines) {
      if (line.readyAt) {
        const elapsed = (Date.parse(line.readyAt) - Date.parse(line.firedAt)) / 60_000
        if (Number.isFinite(elapsed) && elapsed >= 0) minutes.push(elapsed)
      } else if (data.isToday && (line.prepStatus === 'queued' || line.prepStatus === 'started')) {
        queued += 1
      }
    }
    return { done: minutes.length, medianMinutes: median(minutes), queued }
  }
  const kitchen: LiveStation[] = data.stations.flatMap((station) => {
    const own = alive.filter((line) => line.stationId === station.id)
    if (own.length === 0) return []
    return [{ stationId: station.id, name: station.name, kind: station.kind, ...timing(own) }]
  })
  const stationIds = new Set(data.stations.map((station) => station.id))
  const kitchenByKind: LiveReport['kitchenByKind'] = {
    food: timing(
      alive.filter(
        (line) => line.kind === 'food' && line.stationId && stationIds.has(line.stationId),
      ),
    ),
    drink: timing(
      alive.filter(
        (line) => line.kind === 'drink' && line.stationId && stationIds.has(line.stationId),
      ),
    ),
  }

  // ── Lo último: cada comanda (con lo que pidió, a precio de carta: el descuento es de la cuenta) y cada cobro.
  const tickets = new Map<string, TodayLine[]>()
  for (const line of alive) {
    const list = tickets.get(line.ticketId) ?? []
    list.push(line)
    tickets.set(line.ticketId, list)
  }
  const label = (sessionId: string) => data.tableLabels[sessionId] ?? 'Mesa'
  const events: LiveEvent[] = []
  for (const [ticketId, list] of tickets) {
    const first = list[0] as TodayLine
    events.push({
      id: `order:${ticketId}`,
      kind: 'order',
      at: first.at,
      branchId: first.branchId,
      table: label(first.sessionId),
      cents: list.reduce((sum, line) => sum + line.totalCents, 0),
      detail: orderWords(list),
      who: (first.byUserId && names.get(first.byUserId)) || null,
    })
  }
  for (const payment of mine(data.payments)) {
    if (payment.status !== 'ok') continue
    events.push({
      id: `payment:${payment.id}`,
      kind: 'payment',
      at: payment.createdAt,
      branchId: payment.branchId,
      table: label(payment.sessionId),
      cents: payment.amountCents + payment.surchargeCents,
      detail: METHOD_LABEL[payment.method],
      who: null,
    })
  }
  const feed = events
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
    .slice(0, FEED_SIZE)

  // ── Cada sucursal, para compararlas (siempre todas, aunque se mire una).
  const branches: LiveBranch[] = data.branches.map((branch) => {
    const own = <T extends { branchId: string }>(rows: ReadonlyArray<T>): T[] =>
      rows.filter((row) => row.branchId === branch.id)
    const branchSummary = summarizeToday(data, branch.id)
    const result = moneyAndFloor(data, branchSummary, {
      mine: own,
      windowFrom,
      windowTo,
      isToday: data.isToday,
    })
    return {
      ...branch,
      orderedCents: result.money.orderedCents,
      collectedCents: result.money.collectedCents,
      openTables: result.floor.openTables,
      seatedPeople: result.floor.seatedPeople,
      cashWords: shiftWords(branchSummary, data.isToday),
      cashOpen: branchSummary.openShifts > 0,
    }
  })

  const shifts = mine(data.shifts).sort((a, b) => a.openedAt.localeCompare(b.openedAt))

  return {
    day: data.day,
    isToday: data.isToday,
    loadedAt: data.loadedAt,
    timeZone,
    branchId,
    money,
    floor,
    openTables,
    hours,
    pace,
    kinds,
    products: kept,
    team,
    kitchen,
    kitchenByKind,
    feed,
    branches,
    summary,
    unsold: unsoldOfBranch(data.unsold, branchId),
    shifts,
  }
}

// ─── El ranking, como lo pide la pantalla ───────────────────────────────────

export type RankBy = 'units' | 'cents'
export type RankShift = 'all' | ShiftKey

export type RankRow = {
  key: string
  name: string
  /** Lo que se mide (unidades o centavos) en el turno elegido. */
  value: number
  units: number
  cents: number
  /** Con «todo el día»: cuánto de `value` fue de cada turno (para partir la barra). */
  am: number
  pm: number
}

/**
 * Los productos de un lado (comida o bebida) en un turno, de más a menos. Con «todo el día» cada
 * renglón trae cuánto fue de cada turno; con un turno, solo lo de ese turno (y sin los que no salieron).
 */
export function rankProducts(
  products: ReadonlyArray<ProductRank>,
  options: { kind: LineKind; shift: RankShift; by: RankBy },
): RankRow[] {
  const { kind, shift, by } = options
  const pick = (part: { units: number; cents: number }) =>
    by === 'units' ? part.units : part.cents
  return products
    .filter((product) => product.kind === kind)
    .map((product) => {
      const part = shift === 'all' ? product : product[shift]
      return {
        key: product.key,
        name: product.name,
        value: pick(part),
        units: part.units,
        cents: part.cents,
        am: shift === 'pm' ? 0 : pick(product.am),
        pm: shift === 'am' ? 0 : pick(product.pm),
      }
    })
    .filter((row) => row.units > 0)
    .sort(
      (a, b) =>
        b.value - a.value ||
        (by === 'units' ? b.cents - a.cents : b.units - a.units) ||
        a.name.localeCompare(b.name, 'es'),
    )
}

/** Lo que pesa cada lado en lo comandado (de 0 a 100, suman 100). */
export function kindShares(totals: KindTotals): Record<LineKind, number> {
  const total = KINDS.reduce((sum, kind) => sum + totals[kind].cents, 0)
  if (total <= 0) return { food: 0, drink: 0, other: 0 }
  const raw = KINDS.map((kind) => (totals[kind].cents / total) * 100)
  const floors = raw.map((value) => Math.floor(value))
  let left = 100 - floors.reduce((sum, value) => sum + value, 0)
  // Resto mayor: los que más perdieron al redondear se llevan el punto que falta.
  const order = raw
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest)
  for (const { index } of order) {
    if (left <= 0) break
    floors[index] = (floors[index] as number) + 1
    left -= 1
  }
  return { food: floors[0] as number, drink: floors[1] as number, other: floors[2] as number }
}

export type MoneyPartKey = 'collected' | 'open' | 'deposit' | 'other'

/**
 * Las partes de lo comandado, para la barra de arriba: lo cobrado, lo que falta en las mesas abiertas,
 * las señas y, si queda algo sin explicar (cuentas que cruzaron de un día al otro), eso también. Solo las
 * que suman.
 */
export function moneyParts(money: LiveMoney): Array<{ key: MoneyPartKey; cents: number }> {
  return [
    { key: 'collected' as const, cents: money.collectedCents },
    { key: 'open' as const, cents: money.openCents },
    { key: 'deposit' as const, cents: money.depositCents },
    { key: 'other' as const, cents: money.otherCents },
  ].filter((part) => part.cents > 0)
}

/** La oración del número grande: qué es, cuánto se cobró y cuánto falta. */
export function moneySentence(
  report: Pick<LiveReport, 'money' | 'floor' | 'isToday'>,
  money: (cents: number) => string,
): string {
  const { money: m, floor } = report
  if (m.orderedCents === 0 && m.collectedCents === 0) {
    if (m.discountCents > 0) {
      return `${report.isToday ? 'Por ahora, todo lo que salió está' : 'Todo lo que salió ese día estuvo'} bonificado: ${money(m.discountCents)}.`
    }
    if (!report.isToday) return 'Ese día el salón no comandó nada.'
    return floor.openTables > 0
      ? `Hay ${count(floor.openTables, 'mesa abierta', 'mesas abiertas')} y todavía no se comandó nada.`
      : 'Todavía no se comandó nada.'
  }
  const share = m.orderedCents > 0 ? Math.round((m.collectedCents / m.orderedCents) * 100) : 0
  const collected = `${report.isToday ? 'Ya se cobró' : 'Se cobró'} ${money(m.collectedCents)}${m.orderedCents > 0 ? ` (el ${Math.min(share, 100)} %)` : ''}`
  if (m.openCents > 0) {
    return report.isToday
      ? `${collected} y faltan ${money(m.openCents)} en ${tablesAndSales(m.openTables, m.openSales, 'mesa abierta', 'mesas abiertas')}.`
      : `${collected}. Quedaron ${money(m.openCents)} sin cobrar en ${tablesAndSales(m.openTables, m.openSales, 'mesa que sigue abierta', 'mesas que siguen abiertas')}.`
  }
  return `${collected}.`
}
