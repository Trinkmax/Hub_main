import { describe, expect, it } from 'vitest'
import type { MenuItem, PosMenu } from '@/lib/pos/types'
import {
  buildCombos,
  type ComboCounts,
  comboBlocked,
  comboListCents,
  comboMissing,
  comboParts,
  comboRegularCents,
  comboUnits,
  freePartOf,
} from '@/lib/promos/combo'
import { EMPTY_SCOPE, type Promo, parsePromo } from '@/lib/promos/types'

const item = (id: string, category_id: string, price: number, sold_out = false): MenuItem => ({
  id,
  name: id,
  category_id,
  position: 0,
  price_cents: price,
  description: null,
  station_id: null,
  sold_out,
})
const category = (id: string) => ({ id, name: id, parent_id: null, position: 0, station_id: null })
const menu: Pick<PosMenu, 'categories' | 'items'> = {
  categories: [category('lomitos'), category('tragos'), category('gaseosas')],
  items: [
    item('chef', 'lomitos', 2_100_000),
    item('veggie', 'lomitos', 1_450_000),
    item('fernet', 'tragos', 1_200_000),
    item('coca', 'gaseosas', 390_000),
    item('sprite', 'gaseosas', 390_000),
  ],
}

const part = (label: string, scope: Partial<typeof EMPTY_SCOPE>, extra = {}) => ({
  label,
  qty: 1,
  scope: { ...EMPTY_SCOPE, ...scope },
  free: false,
  free_max: null,
  ...extra,
})
const lomito = {
  parts: [
    part('Lomito', { categories: ['lomitos'] }),
    part('Fernet', { items: ['fernet'] }, { free: true }),
  ],
}

describe('cargar una promo con precio propio', () => {
  it('lo que tiene una sola opción no se elige', () => {
    const parts = comboParts(lomito, menu)
    expect(parts.map((each) => each.fixed?.id ?? null)).toEqual([null, 'fernet'])
    expect(parts[0]?.options.map((option) => option.id)).toEqual(['chef', 'veggie'])
  })

  it('tres personas, dos lomitos distintos: dos renglones, cada uno con lo suyo', () => {
    const parts = comboParts(lomito, menu)
    const counts: ComboCounts = [{ chef: 2, veggie: 1 }, {}]
    expect(comboUnits(parts, counts)).toBe(3)
    expect(comboMissing(parts, counts)).toBeNull()
    expect(buildCombos(parts, counts)).toEqual([
      {
        quantity: 2,
        picks: [
          { part: 0, menu_item_id: 'chef', option_ids: [], notes: null },
          { part: 1, menu_item_id: 'fernet', option_ids: [], notes: null },
        ],
      },
      {
        quantity: 1,
        picks: [
          { part: 0, menu_item_id: 'veggie', option_ids: [], notes: null },
          { part: 1, menu_item_id: 'fernet', option_ids: [], notes: null },
        ],
      },
    ])
  })

  it('dice qué falta elegir, y no arma nada a medias', () => {
    const promo = {
      parts: [
        part('Hamburguesa', { items: ['chef', 'veggie'] }, { qty: 2 }),
        part('Gaseosa', { categories: ['gaseosas'] }),
      ],
    }
    const parts = comboParts(promo, menu)
    expect(comboMissing(parts, [{}, {}])).toEqual({ label: 'Hamburguesa', units: 2 })
    expect(comboMissing(parts, [{ chef: 1 }, {}])).toEqual({ label: 'Hamburguesa', units: 1 })
    expect(comboMissing(parts, [{ chef: 2 }, {}])).toEqual({ label: 'Gaseosa', units: 1 })
    expect(buildCombos(parts, [{ chef: 2 }, {}])).toEqual([])
    expect(buildCombos(parts, [{ chef: 1, veggie: 1 }, { coca: 1 }])[0]?.picks).toHaveLength(3)
  })

  it('una promo sin nada para elegir se cuenta igual', () => {
    const parts = comboParts({ parts: [part('Fernet', { items: ['fernet'] })] }, menu)
    expect(comboUnits(parts, [{ fernet: 2 }])).toBe(2)
    expect(buildCombos(parts, [{ fernet: 2 }])).toEqual([
      { quantity: 2, picks: [{ part: 0, menu_item_id: 'fernet', option_ids: [], notes: null }] },
    ])
  })

  it('si hoy no hay una parte, se sabe antes de tocarla', () => {
    const out = {
      ...menu,
      items: menu.items.map((each) => ({ ...each, sold_out: each.id === 'fernet' })),
    }
    expect(comboBlocked(comboParts(lomito, out))).toBe('Se agotó: fernet')
    const none = { ...menu, items: menu.items.filter((each) => each.category_id !== 'lomitos') }
    expect(comboBlocked(comboParts(lomito, none))).toBe('Hoy no hay lomito')
    expect(comboBlocked(comboParts(lomito, menu))).toBeNull()
  })

  it('con otro medio sale lo que dice el dueño; si no dice, la suma de la carta, nunca menos que la promo', () => {
    const price = (id: string) => menu.items.find((each) => each.id === id)?.price_cents ?? 0
    const list = comboListCents([{ menu_item_id: 'chef' }, { menu_item_id: 'fernet' }], price)
    expect(list).toBe(3_300_000)
    const promo: Pick<Promo, 'price_cents' | 'other_price_cents' | 'methods'> = {
      price_cents: 2_700_000,
      other_price_cents: 3_000_000,
      methods: ['cash', 'qr'],
    }
    expect(comboRegularCents(promo, list)).toBe(3_000_000)
    expect(comboRegularCents({ ...promo, other_price_cents: null }, list)).toBe(3_300_000)
    expect(comboRegularCents({ ...promo, other_price_cents: null }, 2_650_000)).toBe(2_700_000)
    expect(comboRegularCents({ ...promo, methods: null }, list)).toBe(2_700_000)
  })

  it('sabe si un trago es una vuelta de lo libre', () => {
    expect(freePartOf(lomito, 'fernet', menu)).toBe(1)
    expect(freePartOf(lomito, 'chef', menu)).toBeNull()
  })
})

describe('parsePromo — lo que llega de la base', () => {
  it('lo que falta queda en su forma más simple, y lo ilegible no rompe', () => {
    expect(
      parsePromo({
        id: 'a',
        name: '2x1',
        kind: 'nxm',
        take: 2,
        bp: 10_000,
        scope: { categories: ['b', 'b'] },
        methods: ['qr', 'cash', 'cash'],
        schedule: { windows: [] },
      }),
    ).toMatchObject({
      methods: ['cash', 'qr'],
      scope: { all: false, categories: ['b'], items: [], except: [] },
      schedule: null,
      needs: null,
      loaded_by: 'floor',
    })
    expect(parsePromo({ id: 'a', name: 'x', kind: 'otra' })).toBeNull()
    expect(parsePromo(null)).toBeNull()
  })
})
