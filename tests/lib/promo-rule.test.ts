import { describe, expect, it } from 'vitest'
import { promoRuleCents, type RuleLine } from '@/lib/promos/rule'

const line = (id: string, quantity: number, unit: number, extras = 0): RuleLine => ({
  id,
  menu_item_id: id,
  quantity,
  unit_price_cents: unit,
  line_total_cents: unit * quantity,
  extras_cents: extras,
})

// Los mismos números que dio la base en el ensayo de la migración.
describe('promoRuleCents — lo que baja una rebaja', () => {
  it('2x1 y 3x2: de la más cara a la más barata, la última de cada grupo', () => {
    const burgers = [line('bacon', 3, 1_750_000), line('simple', 1, 1_550_000)]
    expect(promoRuleCents(burgers, { kind: 'nxm', take: 2, bp: 10_000 })).toBe(3_300_000)
    expect(
      promoRuleCents([line('bacon', 1, 1_750_000)], { kind: 'nxm', take: 2, bp: 10_000 }),
    ).toBe(0)
    const drinks = [line('mojito', 2, 900_000), line('fernet', 1, 1_200_000)]
    expect(promoRuleCents(drinks, { kind: 'nxm', take: 3, bp: 10_000 })).toBe(900_000)
  })

  it('si piden distintas: se paga la más cara, la más barata, o vale solo con iguales', () => {
    const two = [line('bacon', 1, 1_750_000), line('simple', 1, 1_550_000)]
    const rule = { kind: 'nxm', take: 2, bp: 10_000 } as const
    // Se paga la Bacon ($ 17.500): va gratis la Simple.
    expect(promoRuleCents(two, { ...rule, pays: 'highest' })).toBe(1_550_000)
    expect(promoRuleCents(two, { ...rule, pays: 'lowest' })).toBe(1_750_000)
    expect(promoRuleCents(two, { ...rule, pays: 'same' })).toBe(0)
    const mixed = [line('bacon', 3, 1_750_000), line('simple', 2, 1_550_000)]
    expect(promoRuleCents(mixed, { ...rule, pays: 'highest' })).toBe(1_750_000 + 1_550_000)
    expect(promoRuleCents(mixed, { ...rule, pays: 'lowest' })).toBe(1_750_000 + 1_750_000)
    expect(promoRuleCents(mixed, { ...rule, pays: 'same' })).toBe(1_750_000 + 1_550_000)
  })

  it('la segunda al 50 %', () => {
    const two = [line('bacon', 1, 1_750_000), line('simple', 1, 1_550_000)]
    expect(promoRuleCents(two, { kind: 'nxm', take: 2, bp: 5_000 })).toBe(775_000)
  })

  it('porcentaje al peso, y precio especial sin tocar las aclaraciones', () => {
    expect(promoRuleCents([line('a', 1, 1_750_050)], { kind: 'percent', bp: 1_000 })).toBe(175_000)
    expect(
      promoRuleCents([line('lomo', 1, 2_250_000, 150_000)], {
        kind: 'price',
        price_cents: 1_500_000,
      }),
    ).toBe(600_000)
    expect(
      promoRuleCents([line('veggie', 1, 1_450_000)], { kind: 'price', price_cents: 1_500_000 }),
    ).toBe(0)
  })
})
