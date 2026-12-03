import { describe, expect, it } from 'vitest'
import type { MenuItem } from '@/lib/pos/types'
import { runningPromos, searchCombos } from '@/lib/promos/running'
import { EMPTY_SCOPE, type Promo, parsePromo } from '@/lib/promos/types'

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
