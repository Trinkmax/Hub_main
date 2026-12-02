import { describe, expect, it } from 'vitest'
import { freeText, TWO_FOR_ONE_PREFIX, twoForOne, twoForOneReason } from '@/lib/pos/pay/two-for-one'

const g = (name: string, quantity: number, pesos: number) => ({
  name,
  quantity,
  unitCents: pesos * 100,
})

describe('twoForOne: en cada par va gratis la más barata', () => {
  it('dos iguales: una gratis (la mesa 49 del Cerro, 01/12)', () => {
    const result = twoForOne([g('Bacon burger DOBLE', 2, 16_500)])
    expect(result.cents).toBe(1_650_000)
    expect(result.units).toBe(2)
    expect(result.free).toEqual([{ name: 'Bacon burger DOBLE', quantity: 1, unitCents: 1_650_000 }])
    expect(result.reason).toBe('Promo 2x1 · Bacon burger DOBLE')
  })

  it('tres iguales: una sola gratis', () => {
    expect(twoForOne([g('Bacon burger TRIPLE', 3, 17_500)]).cents).toBe(1_750_000)
  })

  it('dos de cada una: va gratis una de cada una', () => {
    const result = twoForOne([g('Clasica DOBLE', 2, 16_500), g('Bacon burger TRIPLE', 2, 17_500)])
    expect(result.cents).toBe(3_400_000)
    expect(result.free).toEqual([
      { name: 'Bacon burger TRIPLE', quantity: 1, unitCents: 1_750_000 },
      { name: 'Clasica DOBLE', quantity: 1, unitCents: 1_650_000 },
    ])
    expect(result.reason).toBe('Promo 2x1 · Clasica DOBLE, Bacon burger TRIPLE')
  })

  it('distintas: la más barata de cada par', () => {
    // 2 TRIPLE + 4 DOBLE: pares TRIPLE+TRIPLE, DOBLE+DOBLE, DOBLE+DOBLE (mesa 73).
    const result = twoForOne([
      g('Chesse burger DOBLE', 4, 15_500),
      g('Chesse burger TRIPLE', 2, 16_500),
    ])
    expect(result.cents).toBe(4_750_000)
    // Una sola de cada precio: la cara con la barata, la barata va gratis.
    expect(
      twoForOne([g('Bacon burger TRIPLE', 1, 17_500), g('Clasica DOBLE', 1, 16_500)]).cents,
    ).toBe(1_650_000)
  })

  it('con una sola unidad no hay 2x1', () => {
    const result = twoForOne([g('Portobello y Fontina', 1, 16_000)])
    expect(result.cents).toBe(0)
    expect(result.free).toEqual([])
  })

  it('sin nada elegido: cero y el motivo pelado', () => {
    expect(twoForOne([])).toEqual({ units: 0, cents: 0, free: [], reason: TWO_FOR_ONE_PREFIX })
  })
})

describe('twoForOneReason', () => {
  it('no se pasa de lo que entra en la base', () => {
    const reason = twoForOneReason(Array.from({ length: 30 }, (_, i) => `Hamburguesa número ${i}`))
    expect(reason.length).toBe(200)
    expect(reason.endsWith('…')).toBe(true)
  })
})

describe('freeText', () => {
  it('se lee como una oración', () => {
    expect(freeText([{ name: 'Bacon burger DOBLE', quantity: 1, unitCents: 1 }])).toBe(
      '1 Bacon burger DOBLE',
    )
    expect(
      freeText([
        { name: 'Bacon burger TRIPLE', quantity: 1, unitCents: 2 },
        { name: 'Clasica DOBLE', quantity: 2, unitCents: 1 },
      ]),
    ).toBe('1 Bacon burger TRIPLE y 2 Clasica DOBLE')
  })
})
