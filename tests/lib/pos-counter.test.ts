import { describe, expect, it } from 'vitest'
import type { Bill } from '@/lib/pos/cash/types'
import {
  counterAttention,
  counterItemsLine,
  counterPicks,
  counterState,
  counterWord,
  neverSent,
  sortCounter,
} from '@/lib/pos/counter/board'
import {
  type CounterSale,
  cleanCounterName,
  counterKey,
  type DeviceSale,
  newSale,
  orderMark,
  restoreSale,
  SALE_TTL_MS,
  saleKey,
  sameOrder,
  savedAs,
  serializeSale,
  storedSaleId,
} from '@/lib/pos/counter/draft'
import {
  comboDiscounts,
  counterPromos,
  draftDiscounts,
  hasFood,
  isEditable,
  remoteFromBill,
  remoteFromDetail,
  syncSale,
} from '@/lib/pos/counter/sale'
import type { CounterItem, CounterOrder } from '@/lib/pos/counter/types'
import { cartReducer, priceDraft } from '@/lib/pos/order/cart'
import { buildMenuIndex } from '@/lib/pos/order/menu-index'
import type { PosMenu, SessionDetail } from '@/lib/pos/types'
import { runningPromos } from '@/lib/promos/running'
import { tableTotals } from '@/lib/promos/session'
import { EMPTY_SCOPE, type Promo } from '@/lib/promos/types'

/**
 * Vender en el mostrador, sin mesa (pedido de Nacho, 04/12/2026). Lo que hace la pantalla con lo que manda la base; la
 * base se prueba en `tests/rls/pos-counter.test.ts`.
 */

const NOW = Date.parse('2026-12-05T04:00:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

let serial = 0
function item(over: Partial<CounterItem> = {}): CounterItem {
  serial += 1
  return {
    id: `i${serial}`,
    name: 'Fernet',
    quantity: 1,
    notes: null,
    modifiers: [],
    prep_status: 'queued',
    sent: true,
    station: 'Barra',
    kind: 'drink',
    ...over,
  }
}
function order(number: number, over: Partial<CounterOrder> = {}): CounterOrder {
  return {
    id: `s${number}`,
    number,
    alias: null,
    status: 'paid',
    is_practice: false,
    opened_at: ago(10),
    paid_at: ago(9),
    by_name: 'Mili',
    sent: true,
    ready_since: null,
    waiting_since: ago(9),
    items: [item()],
    bill: null,
    ...over,
  }
}
const owing = (cents: number) => ({ due_cents: cents, paid_cents: 0, remaining_cents: cents })

describe('en qué está cada venta', () => {
  const lista = order(203, {
    items: [item({ prep_status: 'ready', name: 'Lomo', kind: 'food' }), item()],
    ready_since: ago(3),
  })
  const enCocina = order(205, {
    waiting_since: ago(6),
    items: [item({ prep_status: 'preparing' })],
  })
  const armada = order(206, {
    status: 'open',
    paid_at: null,
    sent: false,
    opened_at: ago(2),
    items: [item({ sent: false })],
    bill: owing(1_000_000),
  })
  const debe = order(207, {
    status: 'open',
    paid_at: null,
    waiting_since: ago(4),
    bill: owing(980_000),
  })

  it('lista, sin cobrar o en preparación, con hace cuánto', () => {
    expect(counterState(lista, NOW)).toEqual({ stage: 'ready', owesCents: 0, minutes: 3 })
    expect(counterState(armada, NOW)).toEqual({ stage: 'unpaid', owesCents: 1_000_000, minutes: 2 })
    expect(counterState(enCocina, NOW)).toEqual({ stage: 'kitchen', owesCents: 0, minutes: 6 })
    // La mandaron sin cobrar: se está haciendo y además debe.
    expect(counterState(debe, NOW)).toEqual({ stage: 'kitchen', owesCents: 980_000, minutes: 4 })
    expect(counterWord(counterState(armada, NOW))).toBe('Sin cobrar')
  })

  it('se la llevaron sin pagar: se ve que falta cobrarla, no que se está haciendo', () => {
    const llevada = order(208, {
      status: 'open',
      paid_at: null,
      opened_at: ago(12),
      waiting_since: null,
      items: [item({ prep_status: 'served' })],
      bill: owing(980_000),
    })
    const state = counterState(llevada, NOW)
    expect(state).toEqual({ stage: 'owing', owesCents: 980_000, minutes: 12 })
    expect(counterWord(state)).toBe('Entregado')
    expect(sortCounter([debe, llevada, lista], NOW).map((each) => each.number)).toEqual([
      203, 208, 207,
    ])
    expect(counterAttention([llevada], NOW)).toEqual({ ready: 0, owing: 1, total: 1 })
  })

  it('una que quedó con un cobro de más se ve, aunque no deba nada', () => {
    const rara = order(209, {
      status: 'open',
      paid_at: null,
      sent: false,
      items: [],
      bill: { due_cents: 0, paid_cents: 400_000, remaining_cents: 0 },
    })
    expect(counterWord(counterState(rara, NOW))).toBe('Para revisar')
  })

  it('primero lo que hay que entregar, después lo que falta cobrar, al final lo que se hace', () => {
    const sorted = sortCounter([debe, enCocina, armada, lista], NOW)
    expect(sorted.map((each) => each.number)).toEqual([203, 206, 205, 207])
  })

  it('el botón del mapa cuenta lo que pide algo, no lo que se está haciendo ya cobrado', () => {
    expect(counterAttention([lista, enCocina, armada, debe], NOW)).toEqual({
      ready: 1,
      owing: 2,
      total: 3,
    })
    // Con la base anterior no viene nada: no cuenta nada.
    expect(counterAttention(undefined, NOW).total).toBe(0)
  })

  it('la que quedó armada sin salir ni cobrarse no es plata que alguien deba', () => {
    const sale = (sessionId: string, fired: boolean, counter = true) => ({
      sessionId,
      counter,
      fired,
    })
    const armed = neverSent(
      [
        sale('armada', false),
        sale('enviada', true),
        sale('mitad', false),
        sale('mitad', true),
        sale('con-un-cobro', false),
        sale('mesa-en-espera', false, false),
      ],
      new Map([
        ['con-un-cobro', 500],
        ['armada', 0],
      ]),
    )
    expect([...armed]).toEqual(['armada'])
  })

  it('dice qué lleva, juntando lo repetido', () => {
    expect(
      counterItemsLine([
        { name: 'Fernet', quantity: 1 },
        { name: 'Fernet', quantity: 2 },
        { name: 'Agua', quantity: 1 },
      ]),
    ).toBe('3 Fernet · 1 Agua')
    expect(
      counterItemsLine(
        ['A', 'B', 'C', 'D'].map((name) => ({ name, quantity: 2 })),
        3,
      ),
    ).toBe('2 A · 2 B · 2 C · y 2 más')
  })

  it('lo que más sale por el mostrador va antes que lo que más sale a esta hora', () => {
    expect(counterPicks(['b', 'a'], ['a', 'c'])).toEqual(['b', 'a', 'c'])
  })
})

// ─── La venta que se está armando ────────────────────────────────────────────

const FERNET = 'fernet'
const LOMO = 'lomo'
const PAPAS = 'papas'
const menu: PosMenu = {
  service_day: '2026-12-04',
  categories: [
    { id: 'tragos', name: 'Tragos', parent_id: null, position: 0, station_id: 'barra' },
    { id: 'comida', name: 'Comida', parent_id: null, position: 1, station_id: 'plancha' },
  ],
  items: [
    {
      id: FERNET,
      name: 'Fernet',
      category_id: 'tragos',
      position: 0,
      price_cents: 1_000_000,
      description: null,
      station_id: 'barra',
      sold_out: false,
    },
    {
      id: LOMO,
      name: 'Lomo',
      category_id: 'comida',
      position: 0,
      price_cents: 2_000_000,
      description: null,
      station_id: 'plancha',
      sold_out: false,
    },
    {
      id: PAPAS,
      name: 'Papas',
      category_id: 'comida',
      position: 1,
      price_cents: 800_000,
      description: null,
      station_id: 'plancha',
      sold_out: false,
    },
  ],
  stations: [
    { id: 'barra', name: 'Barra', color: '#6d28d9', kind: 'drink' },
    { id: 'plancha', name: 'Plancha', color: '#0e7490', kind: 'food' },
  ],
  modifier_groups: [],
  popular_now: [],
}
const index = buildMenuIndex(menu)

const add = (sale: CounterSale, menu_item_id: string, quantity = 1): CounterSale => ({
  ...sale,
  draft: cartReducer(sale.draft, {
    type: 'add',
    menu_item_id,
    quantity,
    lineKey: `l${++serial}`,
    draftKey: 'borrador-1',
  }),
})

const onDevice = (sale: CounterSale, over: Partial<DeviceSale> = {}): DeviceSale => ({
  ...sale,
  saved: null,
  at: NOW,
  ...over,
})

describe('la venta a medio armar, en el dispositivo', () => {
  const viewer = { by: 'mili', bar: 'hub' }
  const sale = { ...add(newSale('venta-0001'), FERNET, 2), name: 'Martín' }

  it('vuelve entera para quien la armaba, hace un rato nomás', () => {
    const stored = onDevice(sale, { saved: savedAs(sale) })
    const raw = serializeSale(stored, viewer)
    expect(restoreSale(raw, viewer, NOW + 60_000)).toEqual(stored)
    expect(restoreSale(raw, { by: 'simon', bar: 'hub' }, NOW)).toBeNull()
    expect(restoreSale(raw, { by: 'mili', bar: 'otro' }, NOW)).toBeNull()
    // Cuenta desde que se la tocó, no desde que se abrió la pantalla: lo de anoche no se ofrece hoy.
    expect(restoreSale(raw, viewer, NOW + SALE_TTL_MS + 1)).toBeNull()
    expect(storedSaleId(raw)).toBe('venta-0001')
    expect(storedSaleId('cualquier cosa')).toBeNull()
  })

  it('cada persona tiene la suya en el mismo equipo', () => {
    expect(counterKey('cerro', 'mili')).not.toBe(counterKey('cerro', 'simon'))
    expect(counterKey('cerro', 'mili')).not.toBe(counterKey('alta', 'mili'))
  })

  it('sin nada cargado no se guarda, y lo roto se ignora', () => {
    expect(serializeSale(onDevice(newSale('venta-0002')), viewer)).toBeNull()
    for (const raw of [null, '', 'x', '{}', '{"v":2}', '{"v":1,"id":"venta-0001","order":"x"}']) {
      expect(restoreSale(raw, viewer, NOW)).toBeNull()
    }
  })

  it('la clave es la misma mientras se manda lo mismo y otra si algo cambió', () => {
    const key = saleKey(sale, false)
    expect(saleKey({ ...sale, draft: { ...sale.draft } }, false)).toBe(key)
    expect(key.length).toBeLessThanOrEqual(80)
    const otras = [
      saleKey(sale, true),
      saleKey(add(sale, FERNET), false),
      saleKey(add(sale, LOMO), false),
      saleKey({ ...sale, name: 'Martina' }, false),
    ]
    expect(new Set([key, ...otras]).size).toBe(5)
  })

  it('el nombre se limpia y se acorta', () => {
    expect(cleanCounterName('  Martín   de la  barra ')).toBe('Martín de la barra')
    expect(cleanCounterName('x'.repeat(90))).toHaveLength(40)
  })

  it('con comida conviene un nombre; con un trago no', () => {
    expect(hasFood(add(newSale('v'), FERNET).draft.lines, index, menu)).toBe(false)
    expect(hasFood(add(newSale('v'), LOMO).draft.lines, index, menu)).toBe(true)
  })
})

// ─── Las promos, antes de cobrar ─────────────────────────────────────────────

const promo = (over: Partial<Promo>): Promo => ({
  id: 'promo',
  name: '2x1 en papas',
  description: null,
  kind: 'nxm',
  price_cents: null,
  other_price_cents: null,
  take: 2,
  bp: 10_000,
  pays: 'highest',
  parts: [],
  scope: { ...EMPTY_SCOPE, items: [PAPAS] },
  needs: null,
  methods: ['cash'],
  schedule: null,
  starts_on: null,
  ends_on: null,
  branch_ids: null,
  loaded_by: 'floor',
  manual: false,
  returning_only: false,
  in_menu: false,
  active: true,
  position: 0,
  ...over,
})
const due = (sale: CounterSale, autos: Promo[], withMenu = index) => {
  const totals = priceDraft(sale.draft, withMenu)
  const combos = comboDiscounts(totals)
  return tableTotals(totals.total_cents + combos.extraCents, [
    ...draftDiscounts(totals.lines, autos, menu),
    ...combos.discounts,
  ])
}

describe('«Cobrar» dice lo que se va a pagar', () => {
  it('con un 2x1 en efectivo: los dos precios', () => {
    const sale = add(add(newSale('v'), PAPAS, 2), FERNET)
    const total = due(sale, [promo({})])
    expect(total.cents).toBe(1_800_000)
    expect(total.regularCents).toBe(2_600_000)
    expect(total.methods).toEqual(['cash'])
    expect(total.applied.map((each) => each.name)).toEqual(['2x1 en papas'])
  })

  it('una sola no arma el 2x1', () => {
    const total = due(add(newSale('v'), PAPAS), [promo({})])
    expect(total.cents).toBe(800_000)
    expect(total.regularCents).toBe(800_000)
  })

  it('un producto no entra en dos promos: manda la de más arriba', () => {
    const rebaja = promo({
      id: 'diez',
      name: '10 % en comida',
      kind: 'percent',
      bp: 1000,
      take: null,
      methods: null,
      scope: { ...EMPTY_SCOPE, categories: ['comida'] },
    })
    const sale = add(add(newSale('v'), PAPAS, 2), LOMO)
    // 2x1 en las papas (−8.000) y el 10 % solo al lomo (−2.000).
    expect(due(sale, [promo({ methods: null }), rebaja]).cents).toBe(2_600_000)
  })

  it('una promo con condición no se adelanta, y el botón nunca dice de menos', () => {
    const con = promo({ needs: { scope: { ...EMPTY_SCOPE, items: [LOMO] }, per: 1 } })
    expect(due(add(newSale('v'), PAPAS, 2), [con]).cents).toBe(1_600_000)
    // Está por cumplirse y va primero: las papas son suyas, no de la de más abajo.
    const abajo = promo({
      id: 'abajo',
      name: '10 % en papas',
      kind: 'percent',
      bp: 1000,
      take: null,
    })
    const juntas = add(add(newSale('v'), PAPAS, 2), LOMO)
    expect(due(juntas, [con, abajo]).cents).toBe(3_600_000)
    // Si no se puede cumplir, la de más abajo corre.
    expect(due(add(newSale('v'), PAPAS, 2), [con, abajo]).cents).toBe(1_440_000)
  })

  it('las que tienen algo libre son de una mesa: acá no se ofrecen', () => {
    const part = (label: string, id: string, free: boolean) => ({
      label,
      qty: 1,
      free,
      free_max: null,
      scope: { ...EMPTY_SCOPE, items: [id] },
    })
    const libre = promo({
      id: 'libre',
      name: 'Lomo + fernet libre',
      kind: 'combo',
      price_cents: 2_700_000,
      take: null,
      bp: null,
      parts: [part('Lomo', LOMO, false), part('Fernet', FERNET, true)],
    })
    const combo = promo({
      id: 'combo',
      name: 'Lomo + papas',
      kind: 'combo',
      price_cents: 2_200_000,
      take: null,
      bp: null,
      parts: [part('Lomo', LOMO, false), part('Papas', PAPAS, false)],
    })
    const running = runningPromos([libre, combo], menu, NOW, 'America/Argentina/Cordoba', true)
    expect(running.combos).toHaveLength(2)
    expect(counterPromos(running).combos.map((each) => each.promo.id)).toEqual(['combo'])
  })
})

// ─── La de acá contra la de la base ──────────────────────────────────────────

let keys = 0
const newKey = () => `clave-${++keys}`
let rows = 0
const row = (over: Record<string, unknown>) => ({
  id: `r${++rows}`,
  quantity: 1,
  modifiers: [],
  notes: null,
  cancelled_at: null,
  ...over,
})
const combo = (use: string, over: Record<string, unknown> = {}) => [
  row({
    menu_item_id: LOMO,
    modifiers: [{ id: 'punto-jugoso', label: 'Jugoso', group: 'Punto', delta_cents: 0 }],
    promo_id: 'combo',
    promo_use: use,
    promo_part: 0,
  }),
  row({ menu_item_id: PAPAS, promo_id: 'combo', promo_use: use, promo_part: 1, ...over }),
]
const detailOf = (
  items: Record<string, unknown>[],
  over: { status?: string; alias?: string | null; fired?: boolean } = {},
) =>
  ({
    session: { id: 'venta-9999', alias: over.alias ?? null, status: over.status ?? 'open' },
    tickets: [{ id: 't1', fired_at: over.fired ? ago(1) : null, items }],
  }) as unknown as SessionDetail
const remote = (...args: Parameters<typeof detailOf>) =>
  remoteFromDetail(detailOf(...args), false, newKey)
const plain = (sale: CounterSale) => sale.draft.lines.map(({ key: _key, ...rest }) => rest)

describe('una venta que está en la base, para seguir armándola', () => {
  it('vuelve con lo mismo, y una promo con precio propio vuelve como promo', () => {
    const there = remote(
      [
        row({ menu_item_id: FERNET, quantity: 2, notes: 'sin hielo' }),
        ...combo('uso-1'),
        row({ menu_item_id: PAPAS, cancelled_at: ago(1) }),
      ],
      { alias: 'Martín' },
    )
    expect(isEditable(there)).toBe(true)
    expect(there.sale).toMatchObject({ id: 'venta-9999', name: 'Martín' })
    expect(plain(there.sale)).toEqual([
      { menu_item_id: FERNET, quantity: 2, option_ids: [], notes: 'sin hielo' },
      {
        menu_item_id: 'combo',
        quantity: 1,
        option_ids: [],
        notes: null,
        promo: {
          id: 'combo',
          picks: [
            { part: 0, menu_item_id: LOMO, option_ids: ['punto-jugoso'], notes: null },
            { part: 1, menu_item_id: PAPAS, option_ids: [], notes: null },
          ],
        },
      },
    ])
  })

  it('a la promo que le dieron de baja una parte, lo que queda va suelto', () => {
    const there = remote(combo('uso-1', { cancelled_at: ago(1) }))
    expect(plain(there.sale)).toEqual([
      { menu_item_id: LOMO, quantity: 1, option_ids: ['punto-jugoso'], notes: null },
    ])
  })

  it('no se sigue armando si salió a preparar, se cobró algo, la cerraron o quedó vacía', () => {
    const items = [row({ menu_item_id: FERNET })]
    expect(isEditable(remote(items, { fired: true }))).toBe(false)
    expect(isEditable(remote(items, { status: 'paid' }))).toBe(false)
    expect(isEditable(remoteFromDetail(detailOf(items), true, newKey))).toBe(false)
    expect(isEditable(remote([row({ menu_item_id: FERNET, cancelled_at: ago(1) })]))).toBe(false)
    // Salió y la dieron de baja entera antes de rehacerla: no hay nada afuera.
    const back = remote(items)
    expect(isEditable({ ...back, sent: false })).toBe(true)
  })
})

describe('volver de la cuenta (o abrir con una a medio armar)', () => {
  const here = add(add(newSale('venta-9999'), FERNET), LOMO)
  const saved = savedAs(here)
  const fernet = () => row({ menu_item_id: FERNET })
  const lomo = () => row({ menu_item_id: LOMO })

  it('si allá está lo mismo, en cualquier orden, queda como estaba y no se manda de nuevo', () => {
    const sync = syncSale(onDevice(here, { saved }), remote([lomo(), fernet()]))
    expect(sync).toEqual({ kind: 'keep', sale: here, saved, changed: false })
    expect(sameOrder(onDevice(here, { saved }))).toBe(true)
    expect(sameOrder(onDevice(add(here, FERNET), { saved }))).toBe(false)
    // La respuesta se perdió y el dispositivo no sabía que existía: ahora sí.
    expect(syncSale(onDevice(here), remote([fernet(), lomo()]))).toMatchObject({ saved })
  })

  it('una baja hecha en la cuenta se ve al volver: no se le vuelve a cobrar', () => {
    const sync = syncSale(
      onDevice(here, { saved }),
      remote([fernet(), row({ menu_item_id: LOMO, cancelled_at: ago(1) })]),
    )
    if (sync.kind !== 'keep') throw new Error('tenía que seguir')
    expect(sync.changed).toBe(true)
    expect(plain(sync.sale).map((line) => line.menu_item_id)).toEqual([FERNET])
  })

  it('lo que se agregó acá y todavía no se mandó, se conserva si allá no tocaron nada', () => {
    const more = add(here, PAPAS)
    const kept = syncSale(onDevice(more, { saved }), remote([fernet(), lomo()]))
    expect(kept).toEqual({ kind: 'keep', sale: more, saved, changed: false })
    // Si allá también cambió, manda lo de allá: se ve antes de cobrar.
    const clash = syncSale(onDevice(more, { saved }), remote([fernet()]))
    expect(clash).toMatchObject({ kind: 'keep', changed: true })
  })

  it('el nombre que le pusieron en la cuenta queda, salvo que acá se haya cambiado', () => {
    const there = () => remote([fernet(), lomo()], { alias: 'Martín' })
    const named = syncSale(onDevice(here, { saved }), there())
    expect(named).toMatchObject({ sale: { name: 'Martín' }, saved: { name: 'Martín' } })
    const renamed = syncSale(onDevice({ ...here, name: 'Sofi' }, { saved }), there())
    expect(renamed).toMatchObject({ sale: { name: 'Sofi' }, saved: { name: 'Martín' } })
  })

  it('la que ya no es de quien la armaba se suelta: lo suyo no se le suma al que sigue', () => {
    for (const status of ['paid', 'abandoned', 'merged']) {
      const gone = syncSale(onDevice(here, { saved }), remote([fernet(), lomo()], { status }))
      expect(gone).toEqual({ kind: 'drop' })
    }
    const voided = remote([row({ menu_item_id: FERNET, cancelled_at: ago(1) })])
    expect(syncSale(onDevice(here, { saved }), voided)).toEqual({ kind: 'drop' })
  })

  it('si en la base no existe, sigue siendo solo de este dispositivo', () => {
    expect(syncSale(onDevice(here, { saved }), null)).toEqual({
      kind: 'keep',
      sale: here,
      saved: null,
      changed: false,
    })
  })

  it('desde la cuenta se lee igual que desde el pedido', () => {
    const bill = {
      session: { id: 'venta-9999', alias: 'Martín', status: 'open' },
      lines: [lomo(), fernet(), ...combo('uso-1')],
      payments: [{ status: 'voided' }],
    } as unknown as Bill
    const there = remoteFromBill(bill, newKey)
    expect(isEditable(there)).toBe(true)
    expect(orderMark(there.sale.draft)).toBe(
      orderMark(remote([...combo('uso-9'), fernet(), lomo()]).sale.draft),
    )
    const half = { ...bill, payments: [{ status: 'ok' }] } as unknown as Bill
    expect(isEditable(remoteFromBill(half, newKey))).toBe(false)
  })
})
