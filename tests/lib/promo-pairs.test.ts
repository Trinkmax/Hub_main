import { describe, expect, it } from 'vitest'
import type { MenuItem } from '@/lib/pos/types'
import { givesOneFree, openPairs, pairWords } from '@/lib/promos/pairs'
import { EMPTY_SCOPE, type Promo, parsePromo } from '@/lib/promos/types'

const item = (id: string, category_id: string, sold_out = false): MenuItem => ({
  id,
  name: id,
  category_id,
  position: 0,
  price_cents: 1_650_000,
  description: null,
  station_id: null,
  sold_out,
})
const menu = {
  categories: [
    { id: 'burgers', name: 'Hamburguesas', parent_id: null, position: 0, station_id: null },
  ],
  items: [
    item('Bacon', 'burgers'),
    item('Golden', 'burgers'),
    item('Oklahoma', 'burgers', true),
    item('Coca', 'x'),
  ],
}
const promo = (patch: Record<string, unknown> = {}): Promo =>
  parsePromo({
    id: 'p',
    name: '2x1 en hamburguesas',
    kind: 'nxm',
    take: 2,
    bp: 10_000,
    scope: { ...EMPTY_SCOPE, categories: ['burgers'] },
    ...patch,
  }) as Promo
const lines = (...units: [string, number][]) =>
  units.map(([menu_item_id, quantity]) => ({ menu_item_id, quantity }))

describe('openPairs — lo que le falta a un 2x1 en el pedido', () => {
  it('una sola: falta la otra, igual o de las que hoy hay', () => {
    const [gap] = openPairs(lines(['Bacon', 1], ['Coca', 1]), [promo()], menu)
    expect(gap).toMatchObject({ key: 'p', units: 1, missing: 1, itemUnits: 1 })
    expect(gap?.item.id).toBe('Bacon')
    expect(gap?.others.map((other) => other.id)).toEqual(['Golden'])
  })

  it('completo no pide nada: dos iguales, o dos distintas', () => {
    expect(openPairs(lines(['Bacon', 2]), [promo()], menu)).toEqual([])
    expect(openPairs(lines(['Bacon', 1], ['Golden', 1]), [promo()], menu)).toEqual([])
  })

  it('con tres falta una, y se ofrece otra de lo último que se tocó', () => {
    const three = lines(['Bacon', 2], ['Golden', 1])
    expect(openPairs(three, [promo()], menu)[0]).toMatchObject({
      units: 3,
      missing: 1,
      item: { id: 'Golden' },
      itemUnits: 1,
    })
    expect(openPairs(three, [promo()], menu, 'Bacon')[0]?.item.id).toBe('Bacon')
    // Se tocó otra cosa: la promo no habla de eso.
    expect(openPairs(three, [promo()], menu, 'Coca')[0]?.item.id).toBe('Golden')
  })

  it('en un 3x2 faltan las que sean', () => {
    const three = promo({ take: 3 })
    expect(openPairs(lines(['Bacon', 1]), [three], menu)[0]?.missing).toBe(2)
    expect(openPairs(lines(['Bacon', 2]), [three], menu)[0]?.missing).toBe(1)
    expect(openPairs(lines(['Bacon', 3]), [three], menu)).toEqual([])
  })

  it('con «solo iguales» cada producto arma sus pares', () => {
    const same = promo({ pays: 'same' })
    const gaps = openPairs(lines(['Bacon', 1], ['Golden', 1]), [same], menu)
    expect(gaps.map((gap) => [gap.key, gap.item.id, gap.others.length])).toEqual([
      ['p:Bacon', 'Bacon', 0],
      ['p:Golden', 'Golden', 0],
    ])
  })

  it('no cuenta lo que va en una promo con precio propio ni las vueltas libres', () => {
    const odd = [
      { menu_item_id: 'Bacon', quantity: 1, refill: { use: 'u', promo_id: 'x', name: 'x' } },
      { menu_item_id: 'Bacon', quantity: 1, promo: { id: 'x', picks: [] } },
    ]
    expect(openPairs(odd, [promo()], menu)).toEqual([])
  })

  it('solo pregunta por las que regalan una: la segunda al 50 % se paga', () => {
    expect(givesOneFree(promo())).toBe(true)
    expect(openPairs(lines(['Bacon', 1]), [promo({ bp: 5_000 })], menu)).toEqual([])
    expect(openPairs(lines(['Bacon', 1]), [promo({ kind: 'percent', bp: 10_000 })], menu)).toEqual(
      [],
    )
  })
})

describe('pairWords — qué hace la cocina y qué se paga', () => {
  it('lo dice con números', () => {
    expect(pairWords(promo())).toBe(
      'Se hacen 2 y se paga 1. Si son distintas, se paga la más cara.',
    )
    expect(pairWords(promo({ pays: 'same' }))).toBe(
      'Se hacen 2 y se paga 1. Tienen que ser iguales.',
    )
    expect(pairWords(promo({ take: 3 }))).toBe('Se hacen 3 y se pagan 2.')
  })
})
