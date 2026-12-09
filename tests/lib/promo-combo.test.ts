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
  manualPriceCents,
  promoParts,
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
      manual: false,
    })
    expect(parsePromo({ id: 'a', name: 'x', kind: 'otra' })).toBeNull()
    expect(parsePromo(null)).toBeNull()
  })
})

describe('un 2x1 que se carga desde Promociones (09/12/2026)', () => {
  const burgers: Pick<PosMenu, 'categories' | 'items'> = {
    categories: [{ ...category('burgers'), name: 'Hamburguesas' }],
    items: [item('cheese', 'burgers', 1_650_000), item('triple', 'burgers', 1_750_000)],
  }
  const twoForOne = {
    kind: 'nxm' as const,
    manual: true,
    parts: [],
    scope: { ...EMPTY_SCOPE, categories: ['burgers'] },
    take: 2,
    bp: 10_000,
    pays: 'highest' as const,
    price_cents: null,
  }
  const priceOf = (id: string) => burgers.items.find((each) => each.id === id)?.price_cents ?? 0
  const pick = (menu_item_id: string) => ({ part: 0, menu_item_id, option_ids: [], notes: null })

  it('tiene una sola parte: lo que abarca, de a dos, con el nombre de su grupo', () => {
    expect(promoParts(twoForOne, burgers)).toEqual([
      { label: 'Hamburguesas', qty: 2, scope: twoForOne.scope, free: false, free_max: null },
    ])
    // Con productos sueltos o varios grupos, «Productos».
    const loose = { ...twoForOne, scope: { ...EMPTY_SCOPE, items: ['cheese', 'triple'] } }
    expect(promoParts(loose, burgers)[0]?.label).toBe('Productos')
    // Una de a una (precio especial o porcentaje) se elige de a una.
    expect(promoParts({ ...twoForOne, kind: 'price', take: null }, burgers)[0]?.qty).toBe(1)
    // Un combo y una rebaja que se aplica sola, como siempre.
    expect(promoParts({ ...twoForOne, manual: false }, burgers)).toEqual([])
    expect(promoParts(lomito, burgers)).toBe(lomito.parts)
  })

  it('dos distintas: se paga la más cara; con cantidad, cada par igual', () => {
    const parts = comboParts(twoForOne, burgers)
    const lines = buildCombos(parts, [{ cheese: 1, triple: 1 }])
    expect(lines).toEqual([{ quantity: 1, picks: [pick('cheese'), pick('triple')] }])
    const first = lines[0]
    if (!first) throw new Error('sin la promo')
    expect(manualPriceCents(twoForOne, lines, priceOf)).toBe(1_750_000)
    // Tres promos iguales (3 cheese y 3 triple): como en la cuenta, se emparejan todas de la más cara a la más barata
    // (triple+triple, triple+cheese, cheese+cheese): se pagan dos triple y una cheese.
    expect(manualPriceCents(twoForOne, [{ quantity: 3, picks: first.picks }], priceOf)).toBe(
      5_150_000,
    )
    // La más barata se paga si así está armada.
    expect(manualPriceCents({ ...twoForOne, pays: 'lowest' }, lines, priceOf)).toBe(1_650_000)
    // Falta una: no se arma nada.
    expect(comboMissing(parts, [{ cheese: 1 }])).toEqual({ label: 'Hamburguesas', units: 1 })
  })
})
