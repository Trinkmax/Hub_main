/**
 * «Hoy en el bar»: la pizarra que ve la persona y lo que lee Claude salen de los mismos números que Resumen › En vivo.
 * Acá, cómo se dice en cada momento del día y para quien no ve las ventas.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

import { serviceToday } from '@/lib/mcp/today'
import { type PeopleToday, type TodayFacts, todayBoard, todayData } from '@/lib/mcp/today-board'
import { offersToday, todayTool } from '@/lib/mcp/today-tool'
import { buildLiveReport } from '@/lib/pos/today/live'
import type {
  SalesDay,
  TodayBill,
  TodayData,
  TodayLine,
  TodayOpenTable,
  TodayPayment,
} from '@/lib/pos/today/types'
import { connectorCall, only, person, textOf } from './mcp-kit'

const TODAY = '2026-12-30'
const ALTA = 'alta'
const CERRO = 'cerro'
/** Una hora de la noche del 30/12 en Córdoba (UTC−3). */
const at = (hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, 30, hour + 3, minute)).toISOString()

let seq = 0
const line = (cents: number, over: Partial<TodayLine> = {}): TodayLine => ({
  id: `l${++seq}`,
  branchId: ALTA,
  sessionId: 's1',
  ticketId: `k${seq}`,
  menuItemId: 'pinta',
  name: 'Pinta rubia',
  quantity: 1,
  totalCents: cents,
  netCents: cents,
  cancelled: false,
  at: at(21),
  firedAt: at(21),
  kind: 'drink',
  stationId: 'barra',
  byUserId: 'ana',
  prepStatus: null,
  readyAt: null,
  ...over,
})
const paid = (cents: number, over: Partial<TodayPayment> = {}): TodayPayment => ({
  id: `p${++seq}`,
  branchId: ALTA,
  sessionId: 's1',
  shiftId: 'turno',
  method: 'cash',
  amountCents: cents,
  surchargeCents: 0,
  tipCents: 0,
  invoice: false,
  status: 'ok',
  createdAt: at(22),
  edits: 0,
  ...over,
})
const closed = (cents: number, over: Partial<TodayBill> = {}): TodayBill => ({
  sessionId: 's1',
  branchId: ALTA,
  partySize: 2,
  subtotalCents: cents,
  discountCents: 0,
  depositCents: 0,
  dueCents: cents,
  closedAt: at(22),
  hasCustomer: false,
  pointsAwarded: 0,
  ...over,
})
const open = (cents: number, over: Partial<TodayOpenTable> = {}): TodayOpenTable => ({
  sessionId: 's2',
  branchId: CERRO,
  label: '12',
  partySize: 4,
  totalCents: cents,
  discountCents: 0,
  paidCents: 0,
  openedAt: at(21),
  billRequestedAt: null,
  ...over,
})
const live = (over: Partial<TodayData> = {}) =>
  buildLiveReport(
    {
      day: TODAY,
      isToday: true,
      loadedAt: 0,
      branches: [
        { id: ALTA, name: 'Alta Córdoba', shortName: null, slug: 'alta-cordoba', color: '#2f5d50' },
        { id: CERRO, name: 'Cerro', shortName: null, slug: 'cerro', color: '#a8452d' },
      ],
      payments: [],
      bills: [],
      shifts: [],
      openTables: [],
      lines: [],
      stations: [
        { id: 'cocina', name: 'Cocina', kind: 'food' },
        { id: 'barra', name: 'Barra', kind: 'drink' },
      ],
      team: [{ id: 'ana', name: 'Ana' }],
      tableLabels: { s1: '3', s2: '12' },
      compare: null,
      unsold: { bills: [], discounts: [], lines: [] },
      ...over,
    } as TodayData,
    { branchId: null, now: Date.parse(at(23)), timeZone: 'America/Argentina/Cordoba' },
  )
/** Una noche con $ 60.000 cobrados en Alta Córdoba y $ 40.000 en una mesa del Cerro. */
const NIGHT = live({
  lines: [
    line(6_000_000, { quantity: 6 }),
    line(4_000_000, {
      branchId: CERRO,
      sessionId: 's2',
      name: 'Hamburguesa',
      menuItemId: 'hamburguesa',
      kind: 'food',
      stationId: 'cocina',
      quantity: 2,
    }),
  ],
  payments: [paid(6_000_000)],
  bills: [closed(6_000_000)],
  openTables: [open(4_000_000)],
})

const day = (date: string, salesCents: number): SalesDay => ({
  day: date,
  salesCents,
  surchargeCents: 0,
  tipCents: 0,
  payments: 1,
  tables: 10,
  people: 24,
  consumptionCents: salesCents,
  discountCents: 0,
  depositCents: 0,
})
const WEEK = [day('2026-12-28', 0), day('2026-12-29', 50_000_000), day(TODAY, 6_000_000)]

const PEOPLE: PeopleToday = {
  reservations: 3,
  guests: 14,
  pendingReservations: 2,
  pendingGuests: 9,
  cameGuests: 5,
  missedGuests: 0,
  events: [],
}
const facts = (patch: Partial<TodayFacts> = {}): TodayFacts => ({
  bar: 'El Bar',
  day: TODAY,
  today: TODAY,
  readAt: at(23),
  time: '23:00',
  branch: null,
  live: NIGHT,
  salesHidden: false,
  week: WEEK,
  people: PEOPLE,
  waiting: 0,
  ...patch,
})
const plain = (text: string | null | undefined) => text?.replace(/\u00a0/g, ' ')

describe('la noche en marcha', () => {
  const board = todayBoard(facts())

  it('arriba, lo comandado; abajo, cómo se reparte', () => {
    expect(board.title).toBe('Hoy, miércoles 30')
    expect(board.hero).toMatchObject({ label: 'Comandado', money: true, number: '100.000' })
    expect(board.parts.map((part) => [part.key, plain(part.amount), part.share])).toEqual([
      ['collected', '$ 60.000', 60],
      ['open', '$ 40.000', 40],
    ])
    expect(board.parts[1]?.label).toBe('En 1 mesa abierta')
  })

  it('cada sucursal con lo suyo, y lo que más salió', () => {
    expect(board.branches.map((branch) => [branch.name, branch.share, branch.note])).toEqual([
      ['Alta Córdoba', 60, ''],
      ['Cerro', 40, '1 mesa abierta'],
    ])
    expect(board.products).toEqual([
      { title: 'Lo que más salió de comer', items: [{ name: 'Hamburguesa', units: 2 }] },
      { title: 'Lo que más salió de tomar', items: [{ name: 'Pinta rubia', units: 6 }] },
    ])
  })

  it('las reservas, en una oración', () => {
    expect(board.people).toBe('14 personas con reserva: todavía faltan 9.')
    expect(board.asks).toEqual(['¿Quién falta llegar?', '¿Cómo viene el finde?'])
  })

  it('la semana, contra su mejor día', () => {
    expect(board.week.map((bar) => bar.height)).toEqual([0, 100, 12])
    expect(plain(board.week[1]?.text)).toBe('Martes 29: $ 500.000 cobrados')
    expect(board.week.filter((bar) => bar.current).map((bar) => bar.day)).toEqual([TODAY])
  })

  it('Claude lee los mismos números que ve la persona', () => {
    const data = todayData(facts())
    expect(data).toMatchObject({
      dia: 'miércoles 30/12/2026 (hoy)',
      salon: {
        comandado: '$ 100.000',
        cobrado: '$ 60.000',
        falta_cobrar_en_mesas_abiertas: '$ 40.000',
        mesas_abiertas: 1,
      },
      reservas: { personas: 14, personas_que_faltan: 9 },
    })
    // Lo que no pasó no se cuenta: sin ceros ni listas vacías.
    expect(data).not.toHaveProperty('eventos')
    expect(data).not.toHaveProperty('tiques_esperando')
    expect(JSON.stringify(data)).not.toMatch(/:(0|null|""|\[\]|\{\})[,}]/)
  })
})

describe('en otros momentos', () => {
  it('a la mañana, lo que se cobró anoche', () => {
    const board = todayBoard(facts({ live: live() }))
    expect(board.hero).toEqual({
      label: 'Ayer se cobró',
      money: true,
      number: '500.000',
      sentence: 'En 10 mesas y 24 personas. Hoy todavía no se comandó nada.',
    })
    expect(board.asks).toContain('¿Qué salió más anoche?')
    // Si anoche estuvo cerrado, se pregunta por el día que se muestra.
    const monday = [day('2026-12-28', 50_000_000), day('2026-12-29', 0), day(TODAY, 0)]
    const closedNight = todayBoard(facts({ live: live(), week: monday }))
    expect(closedNight.hero?.label).toBe('El lunes 28 de diciembre se cobró')
    expect(closedNight.asks).toContain('¿Qué salió más el lunes 28?')
  })

  it('un bar sin nada anotado lo dice en una línea', () => {
    const board = todayBoard(
      facts({ live: null, week: [], people: { ...PEOPLE, guests: 0, reservations: 0 } }),
    )
    expect(board).toMatchObject({ hero: null, empty: 'Todavía no hay nada anotado para hoy.' })
  })

  it('un día que ya pasó lleva la fecha entera y habla en pasado', () => {
    const past = {
      ...PEOPLE,
      pendingGuests: 0,
      pendingReservations: 0,
      cameGuests: 12,
      missedGuests: 2,
    }
    const board = todayBoard(facts({ day: '2026-12-26', live: null, people: past }))
    expect(board.title).toBe('Sábado 26 de diciembre')
    expect(board.hero).toMatchObject({
      label: 'Personas que reservaron',
      number: '16',
      sentence: 'Vinieron 12 y faltaron 2.',
    })
    expect(board.asks).toEqual([])
  })

  it('de un día que ya pasó, lo que nadie marcó no es gente que faltó', () => {
    const past = (came: number, missed: number, unmarked: number) => {
      const people: PeopleToday = {
        ...PEOPLE,
        reservations: came + unmarked > 0 ? 3 : 0,
        guests: came + unmarked,
        cameGuests: came,
        missedGuests: missed,
        pendingGuests: unmarked,
        pendingReservations: unmarked > 0 ? 1 : 0,
      }
      const own = facts({ day: '2026-12-26', people })
      const alone = todayBoard({ ...own, live: null, week: [] })
      const { reservas } = todayData(own) as { reservas?: Record<string, unknown> }
      return {
        number: alone.hero?.number,
        hero: alone.hero?.sentence,
        line: reservas?.en_una_oracion,
        reservas,
      }
    }
    expect(past(30, 5, 12)).toMatchObject({
      number: '47',
      hero: 'Vinieron 30, faltaron 5 y otras 12 quedaron sin marcar.',
      line: 'Vinieron 30 personas con reserva, faltaron 5 y otras 12 quedaron sin marcar.',
    })
    expect(past(30, 5, 12).reservas).toMatchObject({ personas_sin_marcar: 12 })
    expect(past(30, 5, 12).reservas).not.toHaveProperty('personas_que_faltan')
    expect(past(0, 0, 45)).toMatchObject({
      number: '45',
      hero: 'Nadie marcó quién llegó.',
      line: '45 personas con reserva. Nadie marcó quién llegó.',
    })
    expect(past(0, 5, 0)).toMatchObject({
      number: '5',
      hero: 'Faltaron 5.',
      line: 'Faltaron 5 personas con reserva.',
    })
    expect(past(1, 0, 1)).toMatchObject({
      hero: 'Vino 1 y otra quedó sin marcar.',
      line: 'Vino 1 persona con reserva y otra quedó sin marcar.',
    })
    expect(past(0, 0, 0).line).toBe('Ese día no hubo reservas.')
  })

  it('hoy, si ya se sabe que no viene nadie, tampoco dice que no hay reservas', () => {
    const people = { ...PEOPLE, reservations: 0, guests: 0, pendingGuests: 0, cameGuests: 0 }
    const board = todayBoard(
      facts({ live: null, week: [], people: { ...people, missedGuests: 4 } }),
    )
    expect(board).toMatchObject({ hero: null, empty: 'Faltaron 4 personas con reserva.' })
  })

  it('un evento dice de qué sucursal es cuando se miran todas', () => {
    const event = {
      id: 'e',
      branchId: CERRO,
      date: TODAY,
      time: '21:00',
      name: 'Noche de cine',
      color: null,
      capacity: 54,
      reserved: 27,
      privateGroup: false,
    }
    const seen = (branch: string | null, branchLabel: string | null) => {
      const own = facts({ people: { ...PEOPLE, events: [{ ...event, branch, branchLabel }] } })
      return [todayBoard(own).events[0], todayData(own).eventos]
    }
    // La pizarra, con el nombre corto; Claude, con el entero.
    expect(seen('Alta Córdoba', 'Alta Cba')).toEqual([
      {
        time: '21:00',
        name: 'Noche de cine',
        branch: 'Alta Cba',
        note: '27 de 54 lugares',
        share: 50,
      },
      [
        {
          evento: 'Noche de cine',
          sucursal: 'Alta Córdoba',
          hora: '21:00',
          anotados: '27 de 54 lugares',
        },
      ],
    ])
    expect(seen(null, null)[0]).toMatchObject({ branch: null, note: '27 de 54 lugares' })
  })
})

describe('para quien no ve las ventas', () => {
  it('son las personas, sin un peso en ningún lado', () => {
    const own = facts({ live: null, week: [] })
    const board = todayBoard(own)
    expect(board.hero).toEqual({
      label: 'Personas con reserva',
      money: false,
      number: '14',
      sentence: 'Todavía faltan 9.',
    })
    expect(JSON.stringify([board, todayData(own)])).not.toContain('$')
    expect(todayData(own)).not.toHaveProperty('salon')
  })

  it('a un dueño sin acceso a Administración se le dice por qué no están', () => {
    const own = facts({ live: null, week: [], salesHidden: true })
    expect(todayData(own).salon).toContain('las ven los socios')
  })

  it('se ofrece a quien ve las reservas o las ventas', () => {
    expect(offersToday(person('owner'))).toBe(true)
    expect(offersToday(person('host'))).toBe(true)
    expect(offersToday(only('messaging'))).toBe(false)
    const describe_ = (ctx: ReturnType<typeof person>) =>
      todayTool(ctx, connectorCall(ctx), true)[0]?.description
    expect(describe_(person('owner'))).toContain('comandado')
    expect(describe_(person('host'))).not.toMatch(/comandado|cobrado|vend/)
  })
})

describe('de qué día se habla', () => {
  it('hasta las 5 de la mañana sigue siendo la noche anterior', () => {
    expect(serviceToday(new Date('2026-12-31T07:59:00Z'))).toBe('2026-12-30')
    expect(serviceToday(new Date('2026-12-31T08:01:00Z'))).toBe('2026-12-31')
  })

  it('un día que no llegó se contesta sin leer nada', async () => {
    const owner = person('owner')
    const [tool] = todayTool(owner, connectorCall(owner), true)
    const said = await tool?.run({ fecha: '2099-01-01' }, {} as never)
    expect(said).toMatchObject({ isError: true })
    expect(textOf(said)).toContain('ver_reservas')
    expect(await tool?.run({ fecha: '2026-02-31' }, {} as never)).toMatchObject({ isError: true })
  })
})
