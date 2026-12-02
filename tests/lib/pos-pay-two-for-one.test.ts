import { describe, expect, it } from 'vitest'
import { twoForOne } from '@/lib/pos/pay/two-for-one'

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

  it('sin nada elegido: cero', () => {
    expect(twoForOne([])).toEqual({ units: 0, cents: 0, free: [] })
  })
})
