import { describe, expect, it } from 'vitest'
import {
  counterAttention,
  counterItemsLine,
  counterPicks,
  counterState,
  counterWord,
  sortCounter,
} from '@/lib/pos/counter/board'
import {
  type CounterSale,
  cleanCounterName,
  newSale,
  restoreSale,
  saleKey,
  serializeSale,
} from '@/lib/pos/counter/draft'
import {
  comboDiscounts,
  counterPromos,
  draftDiscounts,
  hasFood,
  saleFromDetail,
} from '@/lib/pos/counter/sale'
import type { CounterItem, CounterOrder } from '@/lib/pos/counter/types'
import { cartReducer, EMPTY_DRAFT, priceDraft } from '@/lib/pos/order/cart'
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

describe('la venta a medio armar, en el dispositivo', () => {
  const viewer = { by: 'mili', bar: 'hub' }
  const sale = { ...add(newSale('venta-0001'), FERNET, 2), name: 'Martín' }

  it('vuelve entera para quien la armaba, y para nadie más', () => {
    const raw = serializeSale(sale, viewer, NOW)
    expect(restoreSale(raw, viewer, NOW)).toEqual(sale)
    expect(restoreSale(raw, { by: 'simon', bar: 'hub' }, NOW)).toBeNull()
    expect(restoreSale(raw, { by: 'mili', bar: 'otro' }, NOW)).toBeNull()
    // Al otro día ya no se ofrece.
    expect(restoreSale(raw, viewer, NOW + 24 * 60 * 60_000)).toBeNull()
  })

  it('sin nada cargado no se guarda, y lo roto se ignora', () => {
    expect(serializeSale(newSale('venta-0002'), viewer, NOW)).toBeNull()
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

  it('una promo con condición no se adelanta: aparece en la cuenta', () => {
    const con = promo({ needs: { scope: { ...EMPTY_SCOPE, items: [LOMO] }, per: 1 } })
    expect(due(add(newSale('v'), PAPAS, 2), [con]).cents).toBe(1_600_000)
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

describe('retomar una venta que quedó armada', () => {
  it('vuelve con lo mismo, y una promo con precio propio vuelve como promo', () => {
    let n = 0
    const line = (over: Record<string, unknown>) => ({
      id: `r${++n}`,
      quantity: 1,
      modifiers: [],
      notes: null,
      cancelled_at: null,
      ...over,
    })
    const detail = {
      session: { id: 'venta-9999', alias: 'Martín' },
      tickets: [
        {
          items: [
            line({ menu_item_id: FERNET, quantity: 2, notes: 'sin hielo' }),
            line({
              menu_item_id: LOMO,
              quantity: 2,
              modifiers: [{ id: 'punto-jugoso', label: 'Jugoso', group: 'Punto', delta_cents: 0 }],
              promo_id: 'combo',
              promo_use: 'uso-1',
              promo_part: 0,
            }),
            line({
              menu_item_id: PAPAS,
              quantity: 2,
              promo_id: 'combo',
              promo_use: 'uso-1',
              promo_part: 1,
            }),
            line({ menu_item_id: PAPAS, cancelled_at: ago(1) }),
          ],
        },
      ],
    } as unknown as SessionDetail
    const sale = saleFromDetail(detail, () => `clave-${++n}`)
    expect(sale.id).toBe('venta-9999')
    expect(sale.name).toBe('Martín')
    expect(sale.draft.lines.map(({ key: _key, ...rest }) => rest)).toEqual([
      { menu_item_id: FERNET, quantity: 2, option_ids: [], notes: 'sin hielo' },
      {
        menu_item_id: 'combo',
        quantity: 2,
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

  it('si le dieron de baja todo, queda vacía', () => {
    const detail = { session: { id: 'v', alias: null }, tickets: [] } as unknown as SessionDetail
    expect(saleFromDetail(detail, () => 'x').draft).toEqual(EMPTY_DRAFT)
  })
})
