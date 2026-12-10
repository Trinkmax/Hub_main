import { describe, expect, it } from 'vitest'
import type { MenuItem } from '@/lib/pos/types'
import { runningPromos, searchCombos } from '@/lib/promos/running'
import { EMPTY_SCOPE, PROMO_COLUMNS, type Promo, parsePromo } from '@/lib/promos/types'

const TZ = 'America/Argentina/Cordoba'
const at = new Date('2026-12-03T21:00:00-03:00').getTime()
const item = (id: string, category_id: string): MenuItem => ({
  id,
  name: id,
  category_id,
  position: 0,
  price_cents: 1,
  description: null,
  station_id: null,
  sold_out: false,
})
const menu = {
  categories: [
    { id: 'burgers', name: 'Hamburguesas', parent_id: null, position: 0, station_id: null },
  ],
  items: [item('Bacon burger', 'burgers'), item('Lomo del Chef', 'x'), item('Branca y Cola', 'x')],
}
const promo = (patch: Record<string, unknown>): Promo =>
  parsePromo({ id: String(patch.name), kind: 'nxm', take: 2, bp: 10_000, ...patch }) as Promo

const list = [
  promo({
    name: 'Lomito + fernet libre',
    kind: 'combo',
    price_cents: 2_700_000,
    parts: [
      { label: 'Lomito', scope: { ...EMPTY_SCOPE, items: ['Lomo del Chef'] } },
      { label: 'Fernet', free: true, scope: { ...EMPTY_SCOPE, items: ['Branca y Cola'] } },
    ],
  }),
  promo({ name: 'Solo caja', kind: 'combo', price_cents: 1, loaded_by: 'cash', parts: [] }),
  promo({ name: '2x1', scope: { ...EMPTY_SCOPE, categories: ['burgers'] } }),
  promo({ name: '10 %', kind: 'percent', bp: 1_000, scope: { ...EMPTY_SCOPE, all: true } }),
  promo({
    name: 'Martes',
    schedule: { windows: [{ days: [2] }] },
    scope: { ...EMPTY_SCOPE, all: true },
  }),
  promo({ name: 'Apagada', active: false, scope: { ...EMPTY_SCOPE, all: true } }),
]

describe('runningPromos — lo que corre ahora', () => {
  it('separa lo que se carga de lo que se aplica solo, y marca cada producto una vez', () => {
    const running = runningPromos(list, menu, at, TZ, false)
    expect(running.combos.map((offer) => offer.promo.name)).toEqual(['Lomito + fernet libre'])
    expect(running.autos.map((each) => each.name)).toEqual(['2x1', '10 %'])
    expect([...running.tags]).toEqual([['Bacon burger', '2x1']])
  })

  it('quien tiene la caja ve también las que son solo suyas', () => {
    expect(runningPromos(list, menu, at, TZ, true).combos).toHaveLength(2)
  })

  it('se encuentran escribiendo lo que traen', () => {
    const { combos } = runningPromos(list, menu, at, TZ, false)
    for (const query of ['promo', 'lomito', 'fern', 'branca', 'lomo chef']) {
      expect(searchCombos(combos, query)).toHaveLength(1)
    }
    expect(searchCombos(combos, 'pizza')).toEqual([])
    expect(searchCombos(combos, '  ')).toEqual([])
  })
})

describe('una rebaja que se carga desde Promociones (09/12/2026)', () => {
  // El 2x1 de hamburguesas: «le comandamos dos hamburguesas desde Promociones y se le aplica el descuento».
  const manual = promo({
    name: '2x1 en hamburguesas',
    manual: true,
    methods: ['cash'],
    scope: { ...EMPTY_SCOPE, categories: ['burgers'] },
  })

  it('va con las que se cargan, sin cartelito en los productos ni «Falta 1 para el 2x1»', () => {
    const running = runningPromos([manual], menu, at, TZ, false)
    expect(running.combos.map((offer) => offer.promo.name)).toEqual(['2x1 en hamburguesas'])
    expect(running.autos).toEqual([])
    expect(running.tags.size).toBe(0)
  })

  it('se elige de a dos, de lo que abarca, con el nombre de su grupo', () => {
    const [offer] = runningPromos([manual], menu, at, TZ, false).combos
    if (!offer) throw new Error('sin la promo')
    expect(offer.parts).toHaveLength(1)
    expect(offer?.parts[0]?.part).toMatchObject({ label: 'Hamburguesas', qty: 2, free: false })
    expect(offer?.parts[0]?.options.map((option) => option.id)).toEqual(['Bacon burger'])
    expect(offer?.blocked).toBeNull()
    expect(searchCombos([offer], 'bacon')).toHaveLength(1)
  })

  it('la misma rebaja sin marcar sigue aplicándose sola', () => {
    const running = runningPromos([{ ...manual, manual: false }], menu, at, TZ, false)
    expect(running.combos).toEqual([])
    expect(running.autos.map((each) => each.name)).toEqual(['2x1 en hamburguesas'])
  })
})

describe('el precio del cine para quien ya vino (10/12/2026)', () => {
  // «Porque es la mesa de 35, ya le corresponde»: la promo se aplica sola, pero solo si la reserva de la mesa lo dice.
  const cine = promo({
    name: 'E-Cine y degustación-Ya vino',
    kind: 'price',
    price_cents: 3_500_000,
    returning_only: true,
    methods: ['cash'],
    scope: { ...EMPTY_SCOPE, items: ['Lomo del Chef'] },
  })

  it('en una mesa cualquiera (o en el mostrador) no corre ni pone cartelito', () => {
    const running = runningPromos([cine], menu, at, TZ, false)
    expect(running.autos).toEqual([])
    expect(running.tags.size).toBe(0)
    expect(runningPromos([cine], menu, at, TZ, true).autos).toEqual([])
  })

  it('en la mesa de una reserva de quien ya vino se aplica sola, con su cartelito', () => {
    const running = runningPromos([cine], menu, at, TZ, false, true)
    expect(running.combos).toEqual([])
    expect(running.autos.map((each) => each.name)).toEqual(['E-Cine y degustación-Ya vino'])
    expect([...running.tags]).toEqual([['Lomo del Chef', 'Precio especial']])
  })

  it('las demás promos corren igual en las dos mesas', () => {
    const others = list.filter((each) => !each.returning_only)
    expect(runningPromos(others, menu, at, TZ, false, true)).toEqual(
      runningPromos(others, menu, at, TZ, false),
    )
  })

  it('lo que llega de la base sin el dato es una promo para todos', () => {
    expect(promo({ name: 'Vieja' }).returning_only).toBe(false)
    expect(promo({ name: 'Rara', returning_only: 'sí' }).returning_only).toBe(false)
  })
})

describe('la lista de Carta › Promos lee todo lo que tiene una promo', () => {
  // El 09/12/2026 no leía `manual`: abrir el 2x1 «Desde Promociones» y guardarlo lo volvía a aplicar solo.
  it('cada campo de la promo está en lo que se pide a la base', () => {
    const columns = PROMO_COLUMNS.split(',').map((column) => column.trim())
    expect(Object.keys(promo({ name: 'Cualquiera' })).sort()).toEqual([...columns].sort())
  })
})
