import { capitalizeFirst, formatDayMonth, monthName, weekdayName } from '@/lib/dates/format'
import { formatCents, formatCentsShort } from '@/lib/money/format'
import { METHOD_LABEL } from '@/lib/pos/cash/types'
import { tablesAndSales } from '@/lib/pos/place'
import {
  type LiveReport,
  type MoneyPartKey,
  moneyParts,
  moneySentence,
  rankProducts,
} from '@/lib/pos/today/live'
import { shiftDay } from '@/lib/pos/today/summary'
import type { SalesDay } from '@/lib/pos/today/types'
import type { UpcomingEvent } from '@/lib/stats/pulse-queries'
import { some } from './words'

/**
 * «Hoy en el bar», en palabras: lo que dibuja la pizarra y lo que lee Claude, con los mismos números que Resumen › En
 * vivo y Reservas. Puro.
 *
 * La pizarra recibe todo escrito: no calcula ni redondea nada, así nunca dice algo distinto que Claude.
 */

/** `branch`: de qué sucursal es, si se miran varias juntas. */
export type EventToday = UpcomingEvent & {
  /** De qué sucursal es, si se miran todas; y cómo se le dice en la pizarra, donde hay poco lugar. */
  branch: string | null
  branchLabel: string | null
}

export type PeopleToday = {
  /** Sin contar a los que ya se marcaron como «No vino». */
  reservations: number
  guests: number
  /** Los que nadie marcó: hoy, los que faltan llegar; en un día que ya pasó, no se sabe si vinieron. */
  pendingReservations: number
  pendingGuests: number
  /** Los que ya vinieron. */
  cameGuests: number
  /** Los que no vinieron. */
  missedGuests: number
  events: readonly EventToday[]
}

export type TodayFacts = {
  bar: string
  /** El día de servicio que se mira y el que corre (`yyyy-MM-dd`): hasta las 5 sigue siendo la noche anterior. */
  day: string
  today: string
  /** Cuándo se leyó: el instante y la hora de Córdoba. */
  readAt: string
  time: string
  /** El nombre de la sucursal, si se mira una sola. */
  branch: string | null
  /** Las ventas del salón. `null`: esta persona no las ve o el bar no usa el punto de venta. */
  live: LiveReport | null
  /** Es dueño, pero sus ventas las ven solo los socios con acceso a Administración. */
  salesHidden: boolean
  /** Lo cobrado en los últimos días, el que corre al final. */
  week: readonly SalesDay[]
  /** Las reservas. `null`: no las ve. */
  people: PeopleToday | null
  /** Tiques que esperan que los confirme. */
  waiting: number
}

// ─── Las palabras ────────────────────────────────────────────────────────────

/** Para la pizarra: el «$» no se separa de su número al cortar el renglón. */
const boardMoney = formatCentsShort
/** Para Claude: espacios comunes. */
const money = (cents: number) => formatCentsShort(cents).replace(/\u00a0/g, ' ')
const digits = (cents: number) => formatCents(cents, { currency: false, decimals: 0 })
const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('es-AR')} ${n === 1 ? one : many}`

const dayNumber = (day: string) => Number(day.slice(8, 10))

/** «martes 30 de diciembre». */
function longDay(day: string): string {
  return `${weekdayName(day)} ${dayNumber(day)} de ${monthName(Number(day.slice(5, 7)))}`
}

/** «el martes 23». */
function weekdayWords(day: string): string {
  return `el ${weekdayName(day)} ${dayNumber(day)}`
}

function paceWords(live: LiveReport): { trend: 'up' | 'down' | 'even'; text: string } | null {
  const { pace, isToday, money: m } = live
  if (!pace || pace.deltaPct === null || m.orderedCents === 0) return null
  const when = `${weekdayWords(pace.compareDay)}${isToday ? ' a esta hora' : ''}`
  const { deltaPct } = pace
  if (deltaPct === 0) return { trend: 'even', text: `Igual que ${when}` }
  return deltaPct > 0
    ? { trend: 'up', text: `${deltaPct} % más que ${when}` }
    : { trend: 'down', text: `${-deltaPct} % menos que ${when}` }
}

/** El último día con ventas antes de hoy: a la mañana es lo que se quiere saber. */
function lastSalesDay(facts: TodayFacts): SalesDay | null {
  return facts.week.filter((day) => day.day < facts.today && day.salesCents > 0).at(-1) ?? null
}

function hasSales(live: LiveReport): boolean {
  return live.money.orderedCents > 0 || live.money.collectedCents > 0
}

/**
 * Quiénes vinieron, un día que ya pasó. Lo que nadie marcó se dice aparte, como en el Resumen: no es gente que faltó.
 * `null`: no marcaron a nadie, así que no se sabe.
 */
function arrivals(people: PeopleToday, who: string): string | null {
  const { cameGuests: came, missedGuests: missed, pendingGuests: unmarked } = people
  if (came === 0 && missed === 0) return null
  const parts = [
    came > 0 ? `${came === 1 ? 'vino' : 'vinieron'} ${came.toLocaleString('es-AR')}${who}` : null,
    missed > 0
      ? `${missed === 1 ? 'faltó' : 'faltaron'} ${missed.toLocaleString('es-AR')}${came > 0 ? '' : who}`
      : null,
    unmarked > 0
      ? `${unmarked === 1 ? 'otra quedó' : `otras ${unmarked.toLocaleString('es-AR')} quedaron`} sin marcar`
      : null,
  ].filter((part) => part !== null)
  const last = parts.pop() ?? ''
  return `${capitalizeFirst(parts.length > 0 ? `${parts.join(', ')} y ${last}` : last)}.`
}

const NOBODY_MARKED = 'Nadie marcó quién llegó.'

function peopleSentence(people: PeopleToday, isToday: boolean): string {
  if (people.guests + people.missedGuests === 0) {
    return isToday ? 'Todavía no hay reservas para hoy.' : 'Ese día no hubo reservas.'
  }
  if (isToday && people.reservations > 0) {
    const total = `${count(people.guests, 'persona', 'personas')} con reserva`
    if (people.pendingGuests === 0) return `${total}: ya llegaron todas.`
    return people.cameGuests > 0
      ? `${total}: todavía ${people.pendingGuests === 1 ? 'falta 1' : `faltan ${people.pendingGuests}`}.`
      : `${total}, en ${count(people.reservations, 'reserva', 'reservas')}.`
  }
  const first = people.cameGuests || people.missedGuests
  return (
    arrivals(people, ` ${first === 1 ? 'persona' : 'personas'} con reserva`) ??
    `${count(people.guests, 'persona', 'personas')} con reserva. ${NOBODY_MARKED}`
  )
}

// ─── La pizarra ──────────────────────────────────────────────────────────────

export type BoardHero = {
  label: string
  /** Lleva el «$» adelante. */
  money: boolean
  number: string
  /** `null`: lo mismo ya lo dice la barra de abajo. */
  sentence: string | null
}

export type TodayBoard = {
  bar: string
  /** «Hoy, miércoles 30» o «Sábado 26 de diciembre». */
  title: string
  /** Siempre con la fecha entera: «hoy» deja de serlo cuando se vuelve a abrir la charla otro día. */
  longTitle: string
  /** Si se mira una sola sucursal. */
  branch: string | null
  day: string
  isToday: boolean
  readAt: string
  time: string
  hero: BoardHero | null
  /** Sin nada para contar: una oración sola. */
  empty: string | null
  pace: { trend: 'up' | 'down' | 'even'; text: string } | null
  parts: Array<{ key: MoneyPartKey; label: string; amount: string; share: number }>
  branches: Array<{ name: string; color: string; amount: string; note: string; share: number }>
  people: string | null
  events: Array<{
    time: string
    name: string
    branch: string | null
    note: string
    share: number | null
  }>
  week: Array<{
    day: string
    letter: string
    number: string
    /** De 0 a 100, contra el mejor de la semana. */
    height: number
    text: string
    current: boolean
    selected: boolean
  }>
  products: Array<{ title: string; items: Array<{ name: string; units: number }> }>
  methods: Array<{ name: string; amount: string; share: number }>
  waiting: string | null
  asks: string[]
}

const PART_LABEL: Readonly<Record<MoneyPartKey, string>> = {
  collected: 'Cobrado',
  open: 'Sin cobrar',
  deposit: 'Señas',
  other: 'De otro día',
}

const PRODUCTS_SHOWN = 5

function heroOf(facts: TodayFacts): BoardHero | null {
  const { live, people } = facts
  const isToday = facts.day === facts.today
  if (live && hasSales(live)) {
    return {
      label: 'Comandado',
      money: true,
      number: digits(live.money.orderedCents),
      sentence: wholeSentence(live),
    }
  }
  const last = live && isToday ? lastSalesDay(facts) : null
  if (last) {
    const when = last.day === shiftDay(facts.today, -1) ? 'Ayer' : `El ${longDay(last.day)}`
    const where = tablesAndSales(last.tables, last.counterSales ?? 0, 'mesa', 'mesas')
    return {
      label: `${when} se cobró`,
      money: true,
      number: digits(last.salesCents),
      sentence: `En ${where}${last.people > 0 ? ` y ${count(last.people, 'persona', 'personas')}` : ''}. Hoy todavía no se comandó nada.`,
    }
  }
  if (people && !isToday && people.guests + people.missedGuests > 0) {
    return {
      label: 'Personas que reservaron',
      money: false,
      number: (people.guests + people.missedGuests).toLocaleString('es-AR'),
      sentence: arrivals(people, '') ?? NOBODY_MARKED,
    }
  }
  if (people && people.guests > 0) {
    return {
      label: 'Personas con reserva',
      money: false,
      number: people.guests.toLocaleString('es-AR'),
      sentence:
        people.pendingGuests === 0
          ? 'Ya llegaron todas.'
          : people.cameGuests > 0
            ? `Todavía ${people.pendingGuests === 1 ? 'falta 1' : `faltan ${people.pendingGuests}`}.`
            : `En ${count(people.reservations, 'reserva', 'reservas')}.`,
    }
  }
  return null
}

/** Lo que va debajo del número cuando no hay barra que lo reparta: el importe ya está arriba, no se repite. */
function wholeSentence(live: LiveReport): string | null {
  const parts = moneyParts(live.money)
  if (parts.length > 1) return null
  const only = parts[0]?.key
  if (only === 'collected' && live.money.collectedCents === live.money.orderedCents) {
    return live.isToday ? 'Ya se cobró todo.' : 'Se cobró todo.'
  }
  if (only === 'open') {
    const { openTables, openSales } = live.money
    const where = tablesAndSales(openTables, openSales, 'mesa abierta', 'mesas abiertas')
    return live.isToday
      ? `Todavía no se cobró nada: está todo en ${where}.`
      : `No se cobró nada: quedó todo en ${where}.`
  }
  return moneySentence(live, boardMoney)
}

function partsOf(live: LiveReport): TodayBoard['parts'] {
  const parts = moneyParts(live.money)
  if (parts.length < 2) return []
  const total = parts.reduce((sum, part) => sum + part.cents, 0)
  const { openTables, openSales } = live.money
  const where = tablesAndSales(openTables, openSales, 'mesa abierta', 'mesas abiertas')
  return parts.map((part) => ({
    key: part.key,
    label: part.key === 'open' && live.isToday ? `En ${where}` : PART_LABEL[part.key],
    amount: boardMoney(part.cents),
    share: Math.round((part.cents / total) * 100),
  }))
}

function branchesOf(live: LiveReport): TodayBoard['branches'] {
  if (live.branchId !== null || live.branches.length < 2 || !hasSales(live)) return []
  const total = live.branches.reduce((sum, branch) => sum + branch.orderedCents, 0)
  return live.branches.map((branch) => ({
    name: branch.shortName?.trim() || branch.name,
    color: branch.color,
    amount: boardMoney(branch.orderedCents),
    note:
      live.isToday && branch.openTables > 0
        ? count(branch.openTables, 'mesa abierta', 'mesas abiertas')
        : '',
    share: total > 0 ? Math.round((branch.orderedCents / total) * 100) : 0,
  }))
}

function eventNote(event: EventToday): string {
  if (event.privateGroup) return 'Grupo privado'
  return event.capacity > 0
    ? `${event.reserved} de ${event.capacity} lugares`
    : count(event.reserved, 'anotado', 'anotados')
}

function weekOf(facts: TodayFacts): TodayBoard['week'] {
  const top = Math.max(0, ...facts.week.map((day) => day.salesCents))
  if (top === 0) return []
  return facts.week.map((day) => ({
    day: day.day,
    letter: weekdayName(day.day).charAt(0).toUpperCase(),
    number: String(dayNumber(day.day)),
    height: Math.round((day.salesCents / top) * 100),
    text: `${capitalizeFirst(weekdayName(day.day))} ${dayNumber(day.day)}: ${
      day.salesCents > 0 ? `${boardMoney(day.salesCents)} cobrados` : 'sin ventas'
    }`,
    current: day.day === facts.today,
    selected: day.day === facts.day,
  }))
}

function productsOf(live: LiveReport): TodayBoard['products'] {
  return (
    [
      ['food', 'Lo que más salió de comer'],
      ['drink', 'Lo que más salió de tomar'],
    ] as const
  ).flatMap(([kind, title]) => {
    const items = rankProducts(live.products, { kind, shift: 'all', by: 'units' })
      .slice(0, PRODUCTS_SHOWN)
      .map(({ name, units }) => ({ name, units }))
    return items.length > 0 ? [{ title, items }] : []
  })
}

function methodsOf(live: LiveReport): TodayBoard['methods'] {
  return live.summary.byMethod
    .filter((method) => method.cents > 0)
    .map((method) => ({
      name: METHOD_LABEL[method.method],
      amount: boardMoney(method.cents),
      share: Math.round(method.share),
    }))
}

/** Hasta dos preguntas para seguir, con las palabras de la persona. */
function asksOf(facts: TodayFacts): string[] {
  const { live, people } = facts
  const isToday = facts.day === facts.today
  const asks: string[] = []
  if (!isToday) return live && hasSales(live) ? ['¿Quién vendió más ese día?'] : []
  if (people && people.pendingGuests > 0) {
    asks.push(people.cameGuests > 0 ? '¿Quién falta llegar?' : '¿Quiénes reservaron para hoy?')
  }
  const last = live && !hasSales(live) ? lastSalesDay(facts) : null
  if (last) {
    const when = last.day === shiftDay(facts.today, -1) ? 'anoche' : weekdayWords(last.day)
    asks.push(`¿Qué salió más ${when}?`)
  }
  if (people) asks.push('¿Cómo viene el finde?')
  return asks.slice(0, 2)
}

export function todayBoard(facts: TodayFacts): TodayBoard {
  const { live, people } = facts
  const isToday = facts.day === facts.today
  const hero = heroOf(facts)
  const heroIsPeople = hero !== null && !hero.money
  const longTitle = capitalizeFirst(longDay(facts.day))
  return {
    bar: facts.bar,
    title: isToday ? `Hoy, ${weekdayName(facts.day)} ${dayNumber(facts.day)}` : longTitle,
    longTitle,
    branch: facts.branch,
    day: facts.day,
    isToday,
    readAt: facts.readAt,
    time: facts.time,
    hero,
    empty: hero
      ? null
      : people && people.missedGuests > 0
        ? peopleSentence(people, isToday)
        : isToday
          ? 'Todavía no hay nada anotado para hoy.'
          : 'Ese día no quedó nada anotado.',
    pace: live ? paceWords(live) : null,
    parts: live ? partsOf(live) : [],
    branches: live ? branchesOf(live) : [],
    people: people && hero && !heroIsPeople ? peopleSentence(people, isToday) : null,
    events: (people?.events ?? []).map((event) => ({
      time: event.time,
      name: event.name,
      branch: event.branchLabel,
      note: eventNote(event),
      share:
        !event.privateGroup && event.capacity > 0
          ? Math.min(100, Math.round((event.reserved / event.capacity) * 100))
          : null,
    })),
    week: weekOf(facts),
    products: live ? productsOf(live) : [],
    methods: live ? methodsOf(live) : [],
    waiting:
      facts.waiting > 0
        ? `${count(facts.waiting, 'tique espera', 'tiques esperan')} que lo${facts.waiting === 1 ? '' : 's'} confirmes`
        : null,
    asks: asksOf(facts),
  }
}

// ─── Lo que lee Claude ───────────────────────────────────────────────────────

const RANK_READ = 10

function rank(live: LiveReport, kind: 'food' | 'drink') {
  return rankProducts(live.products, { kind, shift: 'all', by: 'units' })
    .slice(0, RANK_READ)
    .map((row) => ({ producto: row.name, unidades: row.units, plata: money(row.cents) }))
}

const cents = (value: number | null) => (value ? money(value) : null)

function salonData(live: LiveReport) {
  const { money: m, floor, summary } = live
  const kitchen = (['food', 'drink'] as const).flatMap((kind) => {
    const { done, medianMinutes, queued } = live.kitchenByKind[kind]
    if (done === 0 && queued === 0) return []
    return [
      some({
        que: kind === 'food' ? 'comida' : 'bebida',
        minutos_en_la_mitad_de_los_casos: medianMinutes,
        en_espera: queued,
      }),
    ]
  })
  return some({
    comandado: money(m.orderedCents),
    en_una_oracion: moneySentence(live, money),
    contra_la_semana_anterior: live.pace
      ? (paceWords(live)?.text ?? `Sin comandas ${weekdayWords(live.pace.compareDay)}`)
      : null,
    cobrado: money(m.collectedCents),
    falta_cobrar_en_mesas_abiertas: cents(m.openCents),
    senas_descontadas: cents(m.depositCents),
    descuentos_ya_restados: cents(m.discountCents),
    propinas: cents(m.tipCents),
    recargo_de_credito: cents(m.surchargeCents),
    mesas_abiertas: floor.openTables,
    personas_sentadas: floor.seatedPeople,
    mesas_que_pidieron_la_cuenta: floor.waitingBill,
    mesas_cobradas: floor.closedTables,
    personas_de_esas_mesas: floor.closedPeople,
    promedio_por_persona: cents(floor.perPersonCents),
    promedio_por_mesa: cents(floor.averageTableCents),
    ventas_de_mostrador: floor.counterSales,
    plata_de_mostrador: cents(floor.counterCents),
    por_sucursal:
      live.branchId === null && live.branches.length > 1
        ? live.branches.map((branch) =>
            some({
              sucursal: branch.name,
              comandado: money(branch.orderedCents),
              cobrado: money(branch.collectedCents),
              mesas_abiertas: branch.openTables,
              personas_sentadas: branch.seatedPeople,
              caja: branch.cashWords,
            }),
          )
        : null,
    lo_mas_pedido_de_comer: rank(live, 'food'),
    lo_mas_pedido_de_tomar: rank(live, 'drink'),
    medios_de_pago: summary.byMethod
      .filter((method) => method.cents > 0)
      .map((method) => ({
        medio: METHOD_LABEL[method.method],
        cobrado: money(method.cents),
        porcentaje: Math.round(method.share),
      })),
    quien_comando: live.team.slice(0, RANK_READ).map((person) => ({
      nombre: person.name,
      comandado: money(person.cents),
      mesas: person.tables,
    })),
    cocina: kitchen,
    para_mirar: some({
      mesas_abiertas_desde_otro_dia: floor.stale.map((table) => table.label),
      renglones_dados_de_baja: summary.voidedLines,
      plata_dada_de_baja: cents(summary.voidedCents),
      cobros_anulados: summary.voidedPayments,
      cobros_corregidos: summary.correctedPayments,
      cajas_que_cerraron_con_diferencia: summary.shiftsOff,
    }),
  })
}

export function todayData(facts: TodayFacts): Record<string, unknown> {
  const { live, people } = facts
  const isToday = facts.day === facts.today
  return some({
    dia: `${weekdayName(facts.day)} ${formatDayMonth(facts.day)}/${facts.day.slice(0, 4)}${isToday ? ' (hoy)' : ''}`,
    leido_a_las: facts.time,
    sucursal: facts.branch,
    salon: live
      ? hasSales(live)
        ? salonData(live)
        : moneySentence(live, money)
      : facts.salesHidden
        ? 'No se muestran las ventas: las ven los socios con acceso completo a Administración.'
        : null,
    reservas: people
      ? some({
          en_una_oracion: peopleSentence(people, isToday),
          reservas: people.reservations,
          personas: people.guests,
          personas_que_llegaron: people.cameGuests,
          [isToday ? 'personas_que_faltan' : 'personas_sin_marcar']: people.pendingGuests,
          personas_que_no_vinieron: people.missedGuests,
        })
      : null,
    eventos: (people?.events ?? []).map((event) => ({
      evento: event.name,
      ...(event.branch ? { sucursal: event.branch } : {}),
      hora: event.time,
      anotados: eventNote(event),
    })),
    cobrado_por_dia: facts.week
      .filter((day) => day.salesCents > 0)
      .map((day) => ({
        dia: `${weekdayName(day.day)} ${formatDayMonth(day.day)}`,
        cobrado: money(day.salesCents),
        mesas: day.tables,
        personas: day.people,
      })),
    tiques_esperando: facts.waiting,
  })
}
