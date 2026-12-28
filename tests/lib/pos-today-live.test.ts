// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildLiveReport,
  FEED_SIZE,
  kindShares,
  localMinutes,
  mealOfMinutes,
  moneyParts,
  moneySentence,
  orderWords,
  rankProducts,
  serviceHourIndex,
  shiftAt,
  shiftOfMinutes,
} from '@/lib/pos/today/live'
import type {
  TodayBill,
  TodayData,
  TodayLine,
  TodayOpenTable,
  TodayPayment,
} from '@/lib/pos/today/types'

/**
 * «En vivo»: comandado contra cobrado, el ritmo por hora, los productos de comida y de bebida por
 * turno (mañana y mediodía / tarde y noche), el equipo, la cocina y lo último que pasó.
 *
 * Córdoba es UTC−3: las 22:30 del 13/11 son las 01:30Z del 14/11.
 */

const TZ = 'America/Argentina/Cordoba'
const A = 'alta'
const C = 'cerro'
/** Una hora del reloj del bar, el 13/11 (o el 14/11 de madrugada), como instante. */
const at = (clock: string, day = '2026-11-13') => {
  const [h, m] = clock.split(':').map(Number) as [number, number]
  // Córdoba = UTC−3, sin horario de verano.
  return new Date(Date.UTC(2026, 10, Number(day.slice(8, 10)), h + 3, m)).toISOString()
}
const money = (cents: number) => `$ ${Math.round(cents / 100).toLocaleString('es-AR')}`

let seq = 0
const line = (over: Partial<TodayLine>): TodayLine => ({
  id: `l${++seq}`,
  branchId: C,
  sessionId: 's1',
  ticketId: `k${++seq}`,
  menuItemId: 'fernet',
  name: 'Fernet',
  quantity: 1,
  totalCents: 1_000_000,
  // Sin descuentos, lo comandado es el precio de carta.
  netCents: over.totalCents ?? 1_000_000,
  cancelled: false,
  at: at('22:30'),
  firedAt: at('22:30'),
  kind: 'drink',
  stationId: 'barra',
  byUserId: 'ana',
  prepStatus: null,
  readyAt: null,
  ...over,
})
const pay = (over: Partial<TodayPayment>): TodayPayment => ({
  id: `p${++seq}`,
  branchId: C,
  sessionId: 's1',
  shiftId: 'turno',
  method: 'cash',
  amountCents: 0,
  surchargeCents: 0,
  tipCents: 0,
  invoice: false,
  status: 'ok',
  createdAt: at('23:30'),
  edits: 0,
  ...over,
})
const bill = (over: Partial<TodayBill>): TodayBill => ({
  sessionId: 's1',
  branchId: C,
  partySize: 2,
  subtotalCents: 0,
  discountCents: 0,
  depositCents: 0,
  dueCents: 0,
  closedAt: at('23:30'),
  hasCustomer: false,
  pointsAwarded: 0,
  ...over,
})
const open = (over: Partial<TodayOpenTable>): TodayOpenTable => ({
  sessionId: `o${++seq}`,
  branchId: C,
  label: '12',
  partySize: 2,
  totalCents: 0,
  discountCents: 0,
  paidCents: 0,
  openedAt: at('21:00'),
  billRequestedAt: null,
  ...over,
})
const data = (over: Partial<TodayData>): TodayData => ({
  day: '2026-11-13',
  isToday: true,
  loadedAt: 0,
  branches: [
    { id: A, name: 'Alta Córdoba', shortName: null, slug: 'alta-cordoba', color: '#2f5d50' },
    { id: C, name: 'Cerro', shortName: null, slug: 'cerro', color: '#a8452d' },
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
  team: [
    { id: 'ana', name: 'Ana' },
    { id: 'beto', name: 'Beto' },
  ],
  tableLabels: { s1: '12', s2: '30' },
  compare: null,
  unsold: { bills: [], discounts: [], lines: [] },
  ...over,
})
const report = (
  over: Partial<TodayData>,
  now = Date.parse(at('23:45')),
  branchId: string | null = null,
) => buildLiveReport(data(over), { branchId, now, timeZone: TZ })

describe('los dos turnos', () => {
  it('mañana y mediodía va de 5 a 15; tarde y noche, de 15 a 5', () => {
    expect(shiftOfMinutes(5 * 60)).toBe('am')
    expect(shiftOfMinutes(14 * 60 + 59)).toBe('am')
    expect(shiftOfMinutes(15 * 60)).toBe('pm')
    expect(shiftOfMinutes(23 * 60)).toBe('pm')
    expect(shiftOfMinutes(4 * 60 + 59)).toBe('pm')
  })

  it('las comidas son las de Reservas: desayuno, almuerzo, merienda y cena', () => {
    expect(mealOfMinutes(9 * 60)).toBe('breakfast')
    expect(mealOfMinutes(12 * 60)).toBe('lunch')
    expect(mealOfMinutes(15 * 60)).toBe('tea_time')
    expect(mealOfMinutes(19 * 60)).toBe('dinner')
    expect(mealOfMinutes(2 * 60)).toBe('dinner')
  })

  it('se leen con el reloj del bar', () => {
    expect(localMinutes(at('22:30'), TZ)).toBe(22 * 60 + 30)
    expect(shiftAt(at('10:15'), TZ)).toBe('am')
    expect(shiftAt(at('02:00', '2026-11-14'), TZ)).toBe('pm')
    expect(shiftAt('no es una fecha', TZ)).toBe('pm')
  })

  it('el día de servicio arranca a las 5 y termina a las 4', () => {
    expect(serviceHourIndex(5)).toBe(0)
    expect(serviceHourIndex(0)).toBe(19)
    expect(serviceHourIndex(4)).toBe(23)
  })
})

describe('comandado y cobrado', () => {
  it('lo comandado va sin los descuentos y con las señas: es el cobro, lo que falta en las mesas y las señas', () => {
    const r = report({
      lines: [
        // Mesa 12, cerrada: $ 30.000 a precio de carta, $ 3.000 de descuento y $ 5.000 de seña.
        line({ sessionId: 's1', totalCents: 3_000_000, netCents: 2_700_000 }),
        // Mesa 30, abierta: $ 20.000 a precio de carta con el 10 %, y ya pagaron una parte de $ 5.000.
        line({ sessionId: 's2', totalCents: 2_000_000, netCents: 1_800_000 }),
        // Lo dado de baja no es comandado.
        line({ sessionId: 's2', totalCents: 900_000, netCents: 0, cancelled: true }),
      ],
      bills: [
        bill({
          sessionId: 's1',
          subtotalCents: 3_000_000,
          discountCents: 300_000,
          depositCents: 500_000,
          dueCents: 2_200_000,
        }),
      ],
      payments: [
        pay({ sessionId: 's1', amountCents: 2_200_000, tipCents: 100_000 }),
        pay({ sessionId: 's2', amountCents: 500_000, method: 'debit' }),
        pay({ sessionId: 's2', amountCents: 999_900, status: 'voided' }),
      ],
      openTables: [
        open({
          sessionId: 's2',
          label: '30',
          totalCents: 2_000_000,
          discountCents: 200_000,
          paidCents: 500_000,
        }),
      ],
    })
    expect(r.money).toMatchObject({
      orderedCents: 4_500_000,
      collectedCents: 2_700_000,
      tipCents: 100_000,
      openCents: 1_300_000,
      discountCents: 500_000,
      depositCents: 500_000,
      otherCents: 0,
    })
    expect(r.openTables.map((table) => [table.label, table.pendingCents])).toEqual([
      ['30', 1_300_000],
    ])
    // Los descuentos no son una parte de lo comandado: las partes suman el número grande.
    const parts = moneyParts(r.money)
    expect(parts.map((part) => part.key)).toEqual(['collected', 'open', 'deposit'])
    expect(parts.reduce((sum, part) => sum + part.cents, 0)).toBe(r.money.orderedCents)
    expect(moneySentence(r, money)).toBe(
      'Ya se cobró $ 27.000 (el 60 %) y faltan $ 13.000 en 1 mesa abierta.',
    )
  })

  it('todo lo que la pantalla llama comandado suma lo mismo, y «Lo último» muestra el precio de carta', () => {
    const r = report({
      lines: [
        line({ ticketId: 't1', at: at('13:00'), kind: 'food', netCents: 800_000, branchId: A }),
        line({ ticketId: 't2', at: at('21:00'), netCents: 500_000, byUserId: 'beto' }),
        line({ ticketId: 't3', at: at('22:00'), kind: 'other', netCents: 0, menuItemId: 'e' }),
      ],
      bills: [bill({ subtotalCents: 3_000_000, discountCents: 1_700_000, dueCents: 1_300_000 })],
      payments: [pay({ amountCents: 1_300_000 })],
    })
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
    expect(r.money).toMatchObject({
      orderedCents: 1_300_000,
      discountCents: 1_700_000,
      otherCents: 0,
    })
    expect(sum(r.hours.map((hour) => hour.foodCents + hour.drinkCents + hour.otherCents))).toBe(
      1_300_000,
    )
    for (const totals of [[r.kinds.all], [r.kinds.am, r.kinds.pm]]) {
      expect(sum(totals.flatMap((kinds) => Object.values(kinds).map((kind) => kind.cents)))).toBe(
        1_300_000,
      )
    }
    expect(sum(r.products.map((product) => product.cents))).toBe(1_300_000)
    expect(sum(r.team.map((person) => person.cents))).toBe(1_300_000)
    expect(sum(r.branches.map((branch) => branch.orderedCents))).toBe(1_300_000)
    // Lo que salió bonificado salió igual: cuenta en las unidades.
    expect(r.money.orderedUnits).toBe(3)
    expect(r.feed.filter((event) => event.kind === 'order').map((event) => event.cents)).toEqual([
      1_000_000, 1_000_000, 1_000_000,
    ])
  })

  it('si todo salió bonificado, no dice que no se comandó nada', () => {
    const over = { lines: [line({ totalCents: 4_600_000, netCents: 0 })] }
    expect(moneySentence(report(over), money)).toBe(
      'Por ahora, todo lo que salió está bonificado: $ 46.000.',
    )
    expect(moneySentence(report({ ...over, isToday: false }), money)).toBe(
      'Todo lo que salió ese día estuvo bonificado: $ 46.000.',
    )
  })

  it('una mesa que sigue abierta desde otro día sin moverse está olvidada: se avisa aparte', () => {
    const r = report({
      lines: [line({ sessionId: 's9', totalCents: 1_000_000 })],
      openTables: [
        open({ label: '4', totalCents: 0, partySize: 4, openedAt: at('16:43', '2026-11-11') }),
        open({
          sessionId: 's9',
          label: '9',
          totalCents: 1_000_000,
          partySize: 3,
          billRequestedAt: at('23:40'),
        }),
      ],
    })
    expect(r.floor.openTables).toBe(1)
    expect(r.floor.seatedPeople).toBe(3)
    expect(r.floor.waitingBill).toBe(1)
    expect(r.floor.oldest?.label).toBe('9')
    expect(r.floor.stale.map((table) => table.label)).toEqual(['4'])
    expect(r.money).toMatchObject({ openCents: 1_000_000, openTables: 1, otherCents: 0 })
  })

  it('una mesa de otro día que siguió pidiendo cuenta con lo de hoy, y no está olvidada', () => {
    const r = report({
      lines: [line({ sessionId: 'vieja', totalCents: 700_000 })],
      openTables: [
        open({
          sessionId: 'vieja',
          label: '7',
          totalCents: 2_700_000,
          openedAt: at('22:00', '2026-11-12'),
        }),
      ],
    })
    expect(r.money).toMatchObject({ orderedCents: 700_000, openCents: 700_000, otherCents: 0 })
    expect(r.floor.stale).toEqual([])
    expect(r.openTables.map((table) => [table.label, table.pendingCents])).toEqual([
      ['7', 2_700_000],
    ])
  })

  it('lo del mostrador suma a lo comandado y lo cobrado, pero no es una mesa ni gente sentada', () => {
    const r = report({
      lines: [
        line({ sessionId: 's1', totalCents: 3_000_000 }),
        line({ sessionId: 'v1', totalCents: 1_000_000, counter: true }),
        line({ sessionId: 'v2', totalCents: 980_000, counter: true }),
      ],
      bills: [
        bill({ sessionId: 's1', subtotalCents: 3_000_000, dueCents: 3_000_000, partySize: 2 }),
        bill({
          sessionId: 'v1',
          subtotalCents: 1_000_000,
          dueCents: 1_000_000,
          partySize: null,
          counter: true,
        }),
      ],
      payments: [
        pay({ sessionId: 's1', amountCents: 3_000_000 }),
        pay({ sessionId: 'v1', amountCents: 1_000_000 }),
      ],
      openTables: [
        open({
          sessionId: 'v2',
          label: 'Mostrador 206',
          totalCents: 980_000,
          partySize: null,
          counter: true,
        }),
      ],
    })
    expect(r.money).toMatchObject({
      orderedCents: 4_980_000,
      collectedCents: 4_000_000,
      openCents: 980_000,
      openTables: 0,
      openSales: 1,
      otherCents: 0,
    })
    expect(r.floor).toMatchObject({
      openTables: 0,
      oldest: null,
      closedTables: 1,
      closedPeople: 2,
      perPersonCents: 1_500_000,
      averageTableCents: 3_000_000,
      counterSales: 1,
      counterCents: 1_000_000,
    })
    expect(r.openTables).toMatchObject([{ label: 'Mostrador 206', counter: true }])
    expect(r.team).toMatchObject([{ name: 'Ana', tables: 1, counter: 2 }])
    expect(moneySentence(r, money)).toBe(
      'Ya se cobró $ 40.000 (el 80 %) y faltan $ 9.800 en 1 venta de mostrador.',
    )
  })

  it('un día que ya pasó: lo que quedó en mesas que siguen abiertas es lo que no se cobró', () => {
    const r = report({
      isToday: false,
      lines: [line({ sessionId: 's2', totalCents: 1_500_000 }), line({ sessionId: 's1' })],
      bills: [bill({ sessionId: 's1', subtotalCents: 1_000_000, dueCents: 1_000_000 })],
      payments: [pay({ sessionId: 's1', amountCents: 1_000_000 })],
      openTables: [open({ sessionId: 's2', label: '30', totalCents: 1_500_000 })],
    })
    expect(r.money).toMatchObject({
      orderedCents: 2_500_000,
      collectedCents: 1_000_000,
      openCents: 1_500_000,
      openTables: 1,
      otherCents: 0,
    })
    expect(r.floor.stale).toEqual([])
    expect(moneySentence(r, money)).toBe(
      'Se cobró $ 10.000 (el 40 %). Quedaron $ 15.000 sin cobrar en 1 mesa que sigue abierta.',
    )
  })

  it('sin nada comandado lo dice con palabras', () => {
    expect(moneySentence(report({}), money)).toBe('Todavía no se comandó nada.')
    expect(moneySentence(report({ isToday: false }), money)).toBe(
      'Ese día el salón no comandó nada.',
    )
  })
})

describe('el ritmo, hora por hora', () => {
  it('cada renglón cae en su hora, separado en comida y bebida, del lado de su turno', () => {
    const r = report({
      lines: [
        line({ at: at('10:20'), kind: 'food', totalCents: 500_000 }),
        line({ at: at('22:10'), kind: 'food', totalCents: 800_000 }),
        line({ at: at('22:40'), kind: 'drink', totalCents: 300_000, quantity: 2 }),
        line({ at: at('01:15', '2026-11-14'), kind: 'drink', totalCents: 400_000 }),
      ],
    })
    expect(r.hours).toHaveLength(24)
    expect(r.hours[0]?.hour).toBe(5)
    const ten = r.hours.find((hour) => hour.hour === 10)
    expect(ten).toMatchObject({ foodCents: 500_000, shift: 'am', meal: 'breakfast' })
    const ten_pm = r.hours.find((hour) => hour.hour === 22)
    expect(ten_pm).toMatchObject({
      foodCents: 800_000,
      drinkCents: 300_000,
      units: 3,
      shift: 'pm',
      meal: 'dinner',
    })
    expect(r.hours.find((hour) => hour.hour === 1)?.drinkCents).toBe(400_000)
  })

  it('hoy marca la hora en curso y las que todavía no llegaron', () => {
    const r = report({}, Date.parse(at('23:45')))
    expect(r.hours.find((hour) => hour.current)?.hour).toBe(23)
    expect(r.hours.find((hour) => hour.hour === 0)?.future).toBe(true)
    expect(r.hours.find((hour) => hour.hour === 22)?.future).toBe(false)
    const past = report({ isToday: false })
    expect(past.hours.some((hour) => hour.current || hour.future)).toBe(false)
  })

  it('contra la semana anterior: hoy, hasta la misma hora', () => {
    const r = report(
      {
        lines: [line({ totalCents: 1_200_000 })],
        compare: {
          day: '2026-11-06',
          lines: [
            { branchId: C, at: at('21:00', '2026-11-06'), cents: 1_000_000 },
            // Después de las 23:45 de aquel día: todavía no cuenta.
            { branchId: C, at: at('23:59', '2026-11-06'), cents: 5_000_000 },
            // De otra sucursal: cuenta solo mirando todas.
            { branchId: A, at: at('20:00', '2026-11-06'), cents: 0 },
          ],
        },
      },
      Date.parse(at('23:45')),
    )
    expect(r.pace).toEqual({
      compareDay: '2026-11-06',
      compareCents: 1_000_000,
      currentCents: 1_200_000,
      deltaPct: 20,
    })
    expect(r.hours.find((hour) => hour.hour === 21)?.compareCents).toBe(1_000_000)
    expect(r.hours.find((hour) => hour.hour === 23)?.compareCents).toBe(5_000_000)
  })

  it('sin datos de la semana anterior no inventa una comparación', () => {
    const r = report({ compare: { day: '2026-11-06', lines: [] } })
    expect(r.pace).toBeNull()
    expect(r.hours.every((hour) => hour.compareCents === null)).toBe(true)
  })
})

describe('lo que más salió', () => {
  const lines = [
    // Comida: milanesa al mediodía y a la noche; papas solo a la noche.
    line({
      menuItemId: 'mila',
      name: 'Milanesa',
      kind: 'food',
      at: at('13:00'),
      quantity: 2,
      totalCents: 4_000_000,
    }),
    line({
      menuItemId: 'mila',
      name: 'Milanesa',
      kind: 'food',
      at: at('21:30'),
      quantity: 1,
      totalCents: 2_000_000,
    }),
    line({
      menuItemId: 'papas',
      name: 'Papas',
      kind: 'food',
      at: at('22:00'),
      quantity: 4,
      totalCents: 2_400_000,
    }),
    // Bebida: café a la mañana, fernet a la noche.
    line({
      menuItemId: 'cafe',
      name: 'Café',
      kind: 'drink',
      at: at('09:00'),
      quantity: 6,
      totalCents: 1_200_000,
    }),
    line({
      menuItemId: 'fernet',
      name: 'Fernet',
      kind: 'drink',
      at: at('23:00'),
      quantity: 3,
      totalCents: 3_000_000,
    }),
    line({
      menuItemId: 'fernet',
      name: 'Fernet',
      kind: 'drink',
      at: at('23:10'),
      quantity: 9,
      cancelled: true,
    }),
  ]
  const r = report({ lines })

  it('comida y bebida por separado, con lo de cada turno', () => {
    const food = rankProducts(r.products, { kind: 'food', shift: 'all', by: 'units' })
    expect(food.map((row) => [row.name, row.value, row.am, row.pm])).toEqual([
      ['Papas', 4, 0, 4],
      ['Milanesa', 3, 2, 1],
    ])
    const drink = rankProducts(r.products, { kind: 'drink', shift: 'all', by: 'units' })
    expect(drink.map((row) => row.name)).toEqual(['Café', 'Fernet'])
  })

  it('un turno solo muestra lo que salió en ese turno', () => {
    const morning = rankProducts(r.products, { kind: 'food', shift: 'am', by: 'units' })
    expect(morning.map((row) => [row.name, row.value, row.pm])).toEqual([['Milanesa', 2, 0]])
    const night = rankProducts(r.products, { kind: 'drink', shift: 'pm', by: 'units' })
    expect(night.map((row) => row.name)).toEqual(['Fernet'])
  })

  it('por plata cambia el orden', () => {
    const food = rankProducts(r.products, { kind: 'food', shift: 'all', by: 'cents' })
    expect(food.map((row) => [row.name, row.value])).toEqual([
      ['Milanesa', 6_000_000],
      ['Papas', 2_400_000],
    ])
  })

  it('cuánto pesa cada lado, en el día y en cada turno', () => {
    expect(r.kinds.all.food).toEqual({ cents: 8_400_000, units: 7, products: 2 })
    expect(r.kinds.am.drink).toEqual({ cents: 1_200_000, units: 6, products: 1 })
    expect(r.kinds.pm.food.products).toBe(2)
    const shares = kindShares(r.kinds.all)
    expect(shares.food + shares.drink + shares.other).toBe(100)
    expect([shares.food, shares.drink]).toEqual([67, 33])
  })
})

describe('el equipo, la cocina y lo último', () => {
  it('lo que comandó cada uno, con sus comandas y sus mesas', () => {
    const r = report({
      lines: [
        line({ byUserId: 'ana', ticketId: 't1', sessionId: 's1', totalCents: 1_000_000 }),
        line({ byUserId: 'ana', ticketId: 't1', sessionId: 's1', totalCents: 500_000 }),
        line({ byUserId: 'ana', ticketId: 't2', sessionId: 's2', totalCents: 500_000 }),
        line({ byUserId: 'beto', ticketId: 't3', sessionId: 's2', totalCents: 3_000_000 }),
        line({ byUserId: 'ghost', ticketId: 't4', sessionId: 's2', totalCents: 100_000 }),
      ],
    })
    expect(
      r.team.map((person) => [person.name, person.cents, person.tickets, person.tables]),
    ).toEqual([
      ['Beto', 3_000_000, 1, 1],
      ['Ana', 2_000_000, 2, 2],
      ['Alguien del equipo', 100_000, 1, 1],
    ])
  })

  it('cuánto tarda cada estación en marcar «listo» y qué tiene en cola', () => {
    const r = report({
      lines: [
        line({ stationId: 'cocina', kind: 'food', firedAt: at('21:00'), readyAt: at('21:10') }),
        line({ stationId: 'cocina', kind: 'food', firedAt: at('21:00'), readyAt: at('21:14') }),
        line({ stationId: 'cocina', kind: 'food', firedAt: at('21:00'), readyAt: at('21:30') }),
        line({ stationId: 'cocina', kind: 'food', prepStatus: 'queued' }),
        line({ stationId: 'barra', prepStatus: 'started' }),
        line({ stationId: 'barra', prepStatus: 'started', cancelled: true }),
      ],
    })
    expect(r.kitchen).toEqual([
      { stationId: 'cocina', name: 'Cocina', kind: 'food', done: 3, medianMinutes: 14, queued: 1 },
      { stationId: 'barra', name: 'Barra', kind: 'drink', done: 0, medianMinutes: null, queued: 1 },
    ])
    expect(r.kitchenByKind).toEqual({
      food: { done: 3, medianMinutes: 14, queued: 1 },
      drink: { done: 0, medianMinutes: null, queued: 1 },
    })
  })

  it('la frase de la cocina mira toda la comida junta, no la estación más rápida', () => {
    const r = buildLiveReport(
      data({
        stations: [
          { id: 'cocina', name: 'Cocina', kind: 'food' },
          { id: 'plancha', name: 'Plancha', kind: 'food' },
        ],
        lines: [
          // La cocina saca uno en 5 minutos; la plancha, tres en 12.
          line({ stationId: 'cocina', kind: 'food', firedAt: at('21:00'), readyAt: at('21:05') }),
          ...[0, 1, 2].map(() =>
            line({
              stationId: 'plancha',
              kind: 'food',
              firedAt: at('21:00'),
              readyAt: at('21:12'),
            }),
          ),
        ],
      }),
      { branchId: null, now: Date.parse(at('23:45')), timeZone: TZ },
    )
    expect(r.kitchen.map((station) => station.medianMinutes)).toEqual([5, 12])
    expect(r.kitchenByKind.food.medianMinutes).toBe(12)
  })

  it('lo último: cada comanda con lo que pidió y cada cobro, lo más nuevo arriba', () => {
    const r = report({
      lines: [
        line({ ticketId: 't1', sessionId: 's2', at: at('22:00'), name: 'Fernet', quantity: 2 }),
        line({
          ticketId: 't1',
          sessionId: 's2',
          at: at('22:00'),
          name: 'Papas',
          menuItemId: 'papas',
        }),
        line({
          ticketId: 't1',
          sessionId: 's2',
          at: at('22:00'),
          name: 'Agua',
          menuItemId: 'agua',
        }),
      ],
      payments: [
        pay({
          sessionId: 's2',
          amountCents: 3_000_000,
          surchargeCents: 90_000,
          method: 'credit',
          createdAt: at('23:00'),
        }),
        pay({ sessionId: 's2', amountCents: 10, status: 'voided', createdAt: at('23:10') }),
      ],
    })
    expect(r.feed.map((event) => [event.kind, event.table, event.detail, event.cents])).toEqual([
      ['payment', '30', 'Crédito', 3_090_000],
      ['order', '30', '2 Fernet, 1 Papas y 1 más', 3_000_000],
    ])
    expect(r.feed[1]?.who).toBe('Ana')
  })

  it('«Lo último» tiene un tope', () => {
    const r = report({
      lines: Array.from({ length: FEED_SIZE + 5 }, (_, index) =>
        line({ ticketId: `t${index}`, at: at(`22:${String(index).padStart(2, '0')}`) }),
      ),
    })
    expect(r.feed).toHaveLength(FEED_SIZE)
    expect(r.feed[0]?.at).toBe(at('22:16'))
  })

  it('las palabras de una comanda', () => {
    expect(orderWords([{ name: 'Fernet', quantity: 1 }])).toBe('1 Fernet')
    expect(
      orderWords([
        { name: 'Fernet', quantity: 1 },
        { name: 'Fernet', quantity: 2 },
        { name: 'Papas', quantity: 1 },
      ]),
    ).toBe('3 Fernet y 1 Papas')
  })
})

describe('por sucursal', () => {
  const lines = [
    line({ branchId: A, totalCents: 1_000_000 }),
    line({ branchId: C, totalCents: 4_000_000 }),
  ]

  it('mirando una, todo es de esa; las tarjetas de sucursal siguen siendo todas', () => {
    const r = report(
      { lines, payments: [pay({ branchId: A, amountCents: 700_000 })] },
      undefined,
      A,
    )
    expect(r.money.orderedCents).toBe(1_000_000)
    expect(r.money.collectedCents).toBe(700_000)
    expect(
      r.branches.map((branch) => [branch.slug, branch.orderedCents, branch.collectedCents]),
    ).toEqual([
      ['alta-cordoba', 1_000_000, 700_000],
      ['cerro', 4_000_000, 0],
    ])
  })
})
