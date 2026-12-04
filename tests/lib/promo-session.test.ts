import { describe, expect, it } from 'vitest'
import type { MenuItem, SessionItem, SessionPromoDiscount } from '@/lib/pos/types'
import { priceGroups, priceGroupWords } from '@/lib/promos/prices'
import { freePours, pourFor, tableTotals, ticketRows } from '@/lib/promos/session'
import { EMPTY_SCOPE, type Promo } from '@/lib/promos/types'

let seq = 0
const line = (
  menu_item_id: string,
  cents: number,
  patch: Partial<SessionItem> = {},
): SessionItem => ({
  id: `l${++seq}`,
  menu_item_id,
  name: menu_item_id,
  quantity: 1,
  unit_price_cents: cents,
  line_total_cents: cents,
  notes: null,
  modifiers: [],
  station_id: null,
  prep_status: 'queued',
  ready_at: null,
  served_at: null,
  cancelled_at: null,
  cancellation_reason: null,
  promo_id: null,
  promo_use: null,
  promo_part: null,
  promo_refill: false,
  ...patch,
})
const menuItem = (id: string): MenuItem => ({
  id,
  name: id,
  category_id: 'c',
  position: 0,
  price_cents: 1,
  description: null,
  station_id: null,
  sold_out: false,
})
const menu = { categories: [], items: ['lomo', 'fernet', 'mojito'].map(menuItem) }

function promoWith(freeMax: number | null = null): Pick<Promo, 'id' | 'name' | 'parts'> {
  return {
    id: 'p',
    name: 'Lomito + fernet libre',
    parts: [
      {
        label: 'Lomito',
        qty: 1,
        free: false,
        free_max: null,
        scope: { ...EMPTY_SCOPE, items: ['lomo'] },
      },
      {
        label: 'Fernet',
        qty: 1,
        free: true,
        free_max: freeMax,
        scope: { ...EMPTY_SCOPE, items: ['fernet'] },
      },
    ],
  }
}
const promos = (freeMax: number | null = null) => new Map([['p', promoWith(freeMax)]])
const use = (id: string, quantity = 1) => [
  line('lomo', 2_100_000 * quantity, { promo_id: 'p', promo_use: id, promo_part: 0, quantity }),
  line('fernet', 1_200_000 * quantity, { promo_id: 'p', promo_use: id, promo_part: 1, quantity }),
]
const refill = (id: string, quantity = 1) =>
  line('fernet', 0, { promo_id: 'p', promo_use: id, promo_part: 1, promo_refill: true, quantity })

describe('ticketRows — una promo es un renglón', () => {
  it('junta sus partes y la muestra a su precio', () => {
    const items = [...use('a'), line('mojito', 900_000), refill('a')]
    const off: SessionPromoDiscount = {
      id: 'd',
      promo_id: 'p',
      name: 'Lomito + fernet libre',
      kind: 'combo',
      methods: ['cash', 'qr'],
      item_ids: items.slice(0, 2).map((item) => item.id),
      amount_cents: 600_000,
    }
    const rows = ticketRows({ items }, promos(), [off])
    expect(rows.map((row) => row.kind)).toEqual(['promo', 'item', 'item'])
    expect(rows[0]).toMatchObject({ name: 'Lomito + fernet libre', quantity: 1, cents: 2_700_000 })
    expect(rows[1]).toMatchObject({ tag: null })
    expect(rows[2]).toMatchObject({ tag: 'Lomito + fernet libre · sin cargo' })
  })

  it('si le dieron de baja una parte, lo que queda se ve suelto', () => {
    const items = use('a')
    items[0] = { ...(items[0] as SessionItem), cancelled_at: '2026-12-03T22:00:00Z' }
    const rows = ticketRows({ items }, promos())
    expect(rows.map((row) => row.kind)).toEqual(['item', 'item'])
    expect(rows[1]).toMatchObject({ tag: 'Era de Lomito + fernet libre' })
  })
})

describe('freePours — lo que la mesa tiene libre', () => {
  it('cuenta la primera, las vueltas y lo que está sin enviar, y va a nombre de la que menos lleva', () => {
    const tickets = [{ items: [...use('a'), ...use('b')] }, { items: [refill('a', 2)] }]
    const [pour] = freePours(tickets, promos(), menu, [
      { menu_item_id: 'fernet', quantity: 1, refill: { use: 'a', promo_id: 'p', name: 'x' } },
      { menu_item_id: 'fernet', quantity: 3 },
    ])
    expect(pour).toMatchObject({ label: 'Fernet', people: 2, taken: 5, left: null, nextUse: 'b' })
    expect(pour && pourFor([pour], 'fernet')).toBe(pour)
    expect(pour && pourFor([pour], 'mojito')).toBeNull()
  })

  it('con límite: cuántas quedan, y cuando no quedan no se ofrece', () => {
    const [pour] = freePours([{ items: [...use('a', 2), refill('a', 3)] }], promos(3), menu)
    expect(pour).toMatchObject({ people: 2, taken: 5, left: 1 })
    const [full] = freePours([{ items: [...use('a', 2), refill('a', 4)] }], promos(3), menu)
    expect(full?.left).toBe(0)
    expect(full && pourFor([full], 'fernet')).toBeNull()
  })

  it('si la promo se dio de baja, no hay más vueltas', () => {
    const items = use('a').map((item) => ({ ...item, cancelled_at: '2026-12-03T22:00:00Z' }))
    expect(freePours([{ items: [...items, refill('a')] }], promos(), menu)).toEqual([])
  })
})

describe('tableTotals — cuánto viene con las promos', () => {
  const discount = (patch: Partial<SessionPromoDiscount>): SessionPromoDiscount => ({
    id: 'd',
    promo_id: 'p',
    name: '2x1 en hamburguesas',
    kind: 'nxm',
    methods: ['cash'],
    item_ids: [],
    amount_cents: 1_000_000,
    ...patch,
  })

  it('los medios son los que sirven para todas', () => {
    const totals = tableTotals(5_000_000, [
      discount({}),
      discount({ id: 'e', kind: 'combo', methods: ['cash', 'qr'], amount_cents: 600_000 }),
      discount({ id: 'f', kind: 'percent', methods: null, amount_cents: 100_000 }),
      discount({ id: 'g', methods: ['debit'], amount_cents: 0 }),
    ])
    expect(totals).toMatchObject({ cents: 3_300_000, regularCents: 4_900_000, methods: ['cash'] })
    // Las que tienen precio propio ya se leen en su renglón.
    expect(totals.applied.map((each) => each.id)).toEqual(['d', 'f'])
  })

  it('dos promos que no comparten un medio: el total es el más bajo que se puede pagar de verdad', () => {
    const totals = tableTotals(5_000_000, [
      discount({ methods: ['cash', 'qr'], amount_cents: 1_000_000 }),
      discount({ id: 'cafe', methods: ['debit'], amount_cents: 300_000 }),
    ])
    expect(totals).toMatchObject({
      cents: 4_000_000,
      regularCents: 5_000_000,
      methods: ['cash', 'qr'],
    })
  })

  it('sin promos, es el total de siempre', () => {
    expect(tableTotals(5_000_000, [])).toEqual({
      cents: 5_000_000,
      regularCents: 5_000_000,
      methods: null,
      applied: [],
    })
  })
})

describe('priceGroups — cuánto sale según con qué se paga', () => {
  it('junta los medios que salen lo mismo', () => {
    const groups = priceGroups({ cash: 27, qr: 27, transfer: 33, debit: 33, credit: 33, other: 33 })
    expect(priceGroupWords(groups)).toEqual([
      { words: 'en efectivo o QR', cents: 27 },
      { words: 'con otro medio', cents: 33 },
    ])
    const three = priceGroups({ cash: 10, qr: 20, transfer: 30, debit: 30, credit: 30, other: 30 })
    expect(priceGroupWords(three).map((group) => group.words)).toEqual([
      'en efectivo',
      'con QR',
      'con otro medio',
    ])
    const same = priceGroups({ cash: 5, qr: 5, transfer: 5, debit: 5, credit: 5, other: 5 })
    expect(same).toHaveLength(1)
  })
})
