import { describe, expect, it } from 'vitest'
import { evaluate } from '@/lib/costs/engine'
import {
  buildProfit,
  MAX_PROFIT_DAYS,
  periodPhrase,
  periodTitle,
  profitSearch,
  profitSentence,
  rangeWords,
  resolveProfitPeriod,
  salesTotals,
} from '@/lib/costs/profit'
import type {
  CostItem,
  DaySale,
  ItemCost,
  MenuProduct,
  Recipe,
  RecipeLine,
  RecipeProduct,
  SalesByDay,
} from '@/lib/costs/types'
import { NO_EQUIV } from '@/lib/costs/types'

// ─── Un bar chico, con números redondos ──────────────────────────────────────
//   Pan: $ 6.000 las 12 unidades → $ 500 c/u.   Carne: $ 10.000 el kilo.   Coca: $ 12.000 las 12 → $ 1.000 c/u.
//   Burger = 1 pan + 150 g de carne = $ 2.000.   Coca (reventa) = 1 coca = $ 1.000.
//   Evento coreano para 10 personas = 2 kg de carne = $ 20.000 → $ 2.000 por persona.

const item = (id: string, unit: string): CostItem => ({
  id,
  code: null,
  name: id,
  unit,
  packLabel: null,
  packSize: null,
  supplierId: null,
  supplierName: null,
  active: true,
})
const cost = (
  itemId: string,
  priceCents: number,
  contentQty: number,
  contentUnit: 'kg' | 'u',
): ItemCost => ({
  itemId,
  priceCents,
  packQty: 1,
  contentQty,
  contentUnit,
  yieldPct: 100,
  equiv: NO_EQUIV,
  pricedOn: '2026-12-01',
  needsReview: false,
  source: 'manual',
  note: null,
})
let seq = 0
const line = (
  target: { itemId?: string; subRecipeId?: string },
  qty: number | null,
  unit: 'g' | 'kg' | 'u' | null,
  label = 'x',
): RecipeLine => {
  seq += 1
  return {
    id: `l${seq}`,
    position: seq,
    itemId: target.itemId ?? null,
    subRecipeId: target.subRecipeId ?? null,
    label,
    qty,
    unit,
    qtyText: null,
    note: null,
    noCost: false,
  }
}
const recipe = (
  id: string,
  kind: Recipe['kind'],
  yieldQty: number,
  lines: RecipeLine[],
): Recipe => ({
  id,
  kind,
  name: id,
  category: null,
  description: null,
  yieldQty,
  yieldUnit: 'u',
  yieldLabel: null,
  equiv: NO_EQUIV,
  steps: [],
  notes: null,
  reviewedAt: null,
  updatedAt: '2026-12-01T00:00:00Z',
  lines,
})
const product = (id: string, name: string, extra: Partial<MenuProduct> = {}): MenuProduct => ({
  id,
  name,
  category: 'Cocina',
  group: null,
  priceCents: 0,
  active: true,
  posOnly: false,
  position: 1,
  ...extra,
})

const items = [
  item('pan', 'unidad'),
  item('carne', 'kg'),
  item('coca', 'unidad'),
  item('sin-precio', 'kg'),
]
const costs = [
  cost('pan', 600_000, 12, 'u'),
  cost('carne', 1_000_000, 1, 'kg'),
  cost('coca', 1_200_000, 12, 'u'),
]
const recipes = [
  recipe('burger', 'dish', 1, [
    line({ itemId: 'pan' }, 1, 'u'),
    line({ itemId: 'carne' }, 150, 'g'),
  ]),
  recipe('coca-ficha', 'dish', 1, [line({ itemId: 'coca' }, 1, 'u')]),
  recipe('coreano', 'event', 10, [line({ itemId: 'carne' }, 2, 'kg')]),
  recipe('a-medias', 'dish', 1, [
    line({ itemId: 'pan' }, 1, 'u'),
    line({ itemId: 'sin-precio' }, 100, 'g'),
  ]),
  recipe('vacia', 'dish', 1, []),
  recipe('sin-ningun-precio', 'dish', 1, [line({ itemId: 'sin-precio' }, 200, 'g')]),
]
const links: RecipeProduct[] = [
  { menuItemId: 'p-burger', recipeId: 'burger', portions: 1 },
  { menuItemId: 'p-doble', recipeId: 'burger', portions: 2 },
  { menuItemId: 'p-coca', recipeId: 'coca-ficha', portions: 1 },
  { menuItemId: 'p-coreano', recipeId: 'coreano', portions: 1 },
  { menuItemId: 'p-medias', recipeId: 'a-medias', portions: 1 },
  { menuItemId: 'p-vacia', recipeId: 'vacia', portions: 1 },
  { menuItemId: 'p-nada', recipeId: 'sin-ningun-precio', portions: 1 },
]
const menu = [
  product('p-burger', 'Burger'),
  product('p-doble', 'Burger doble'),
  product('p-coca', 'Coca'),
  product('p-coreano', 'E-Koreana', { posOnly: true }),
  product('p-medias', 'A medias'),
  product('p-vacia', 'Sin receta'),
  product('p-agua', 'Agua'),
  product('p-nada', 'Con ficha pero sin ningún precio'),
]
const evaluation = evaluate({ items, costs, recipes })

const sale = (
  day: string,
  menuItemId: string,
  kind: DaySale['kind'],
  units: number,
  pesos: number,
): DaySale => ({
  day,
  menuItemId,
  kind,
  units,
  revenueCents: pesos * 100,
})
const build = (sales: SalesByDay, from = '2026-12-16', to = '2026-12-16') =>
  buildProfit({ sales, menu, products: links, recipes, evaluation, from, to })

describe('buildProfit: lo vendido, lo que costó y lo que quedó', () => {
  it('un día con todo cargado: vendido − mercadería = ganancia', () => {
    const report = build({
      rows: [
        sale('2026-12-16', 'p-burger', 'food', 10, 100_000), // 10 × $ 10.000; cuesta 10 × $ 2.000
        sale('2026-12-16', 'p-coca', 'drink', 20, 80_000), // 20 × $ 4.000; cuesta 20 × $ 1.000
      ],
      discounts: [],
    })
    expect(report.totals.revenueCents).toBe(18_000_000)
    expect(report.totals.costCents).toBe(4_000_000)
    expect(report.totals.profitCents).toBe(14_000_000)
    expect(report.totals.uncoveredCents).toBe(0)
    expect(report.totals.coverage).toBe(1)
    expect(report.totals.costPct).toBeCloseTo(4 / 18)
    expect(report.totals.marginPct).toBeCloseTo(14 / 18)
    expect(report.totals.units).toBe(30)
    expect(report.totals.products).toBe(2)
    expect(report.totals.covered).toBe(2)
    expect(report.totals.partial).toBe(0)
  })

  it('producto por producto: el costo es unidades × la ficha (× las porciones del producto)', () => {
    const report = build({
      rows: [
        sale('2026-12-16', 'p-burger', 'food', 3, 30_000),
        sale('2026-12-16', 'p-doble', 'food', 2, 36_000), // lleva 2 porciones de la ficha: $ 4.000 c/u
      ],
      discounts: [],
    })
    const burger = report.rows.find((r) => r.menuItemId === 'p-burger')
    const doble = report.rows.find((r) => r.menuItemId === 'p-doble')
    expect(burger?.costTotalCents).toBe(600_000)
    expect(burger?.contributionCents).toBe(2_400_000)
    expect(doble?.costCents).toBe(400_000)
    expect(doble?.costTotalCents).toBe(800_000)
    expect(doble?.contributionCents).toBe(2_800_000)
    // El precio de cada uno es lo que entró de verdad por unidad, no el de la carta.
    expect(doble?.priceCents).toBe(1_800_000)
    expect(doble?.costPct).toBeCloseTo(4 / 18)
  })

  it('lo vendido sin ficha no entra en la ganancia: va aparte, sin inventarle un margen', () => {
    const report = build({
      rows: [
        sale('2026-12-16', 'p-burger', 'food', 10, 100_000),
        sale('2026-12-16', 'p-agua', 'drink', 5, 10_000), // sin ficha
        sale('2026-12-16', 'p-vacia', 'food', 1, 5_000), // ficha vacía: tampoco tiene costo
      ],
      discounts: [],
    })
    expect(report.totals.revenueCents).toBe(11_500_000)
    expect(report.totals.coveredCents).toBe(10_000_000)
    expect(report.totals.uncoveredCents).toBe(1_500_000)
    expect(report.totals.profitCents).toBe(8_000_000)
    expect(report.totals.coverage).toBeCloseTo(100 / 115)
    expect(report.totals.marginPct).toBeCloseTo(0.8)
    expect(report.totals.covered).toBe(1)
    const agua = report.rows.find((r) => r.menuItemId === 'p-agua')
    expect(agua?.costTotalCents).toBeNull()
    expect(agua?.contributionCents).toBeNull()
  })

  it('una ficha en la que no se pudo calcular nada no pasa por ganancia pura: queda sin costo', () => {
    const report = build({ rows: [sale('2026-12-16', 'p-nada', 'food', 3, 30_000)], discounts: [] })
    expect(report.rows[0]?.costTotalCents).toBeNull()
    expect(report.rows[0]?.recipeId).toBe('sin-ningun-precio')
    expect(report.totals.uncoveredCents).toBe(3_000_000)
    expect(report.totals.covered).toBe(0)
    expect(report.totals.profitCents).toBe(0)
  })

  it('una ficha a medias suma lo que se sabe y queda marcada', () => {
    const report = build({
      rows: [sale('2026-12-16', 'p-medias', 'food', 4, 40_000)],
      discounts: [],
    })
    expect(report.totals.costCents).toBe(200_000) // solo el pan
    expect(report.totals.partial).toBe(1)
    expect(report.rows[0]?.complete).toBe(false)
  })

  it('un evento cuesta por persona y sale por «otros» (no tiene estación)', () => {
    const report = build({
      rows: [sale('2026-12-16', 'p-coreano', 'other', 54, 1_458_000)],
      discounts: [],
    })
    const row = report.rows[0]
    expect(row?.kind).toBe('other')
    expect(row?.posOnly).toBe(true)
    expect(row?.costCents).toBe(200_000)
    expect(row?.costTotalCents).toBe(10_800_000)
    expect(report.byKind.other.revenueCents).toBe(145_800_000)
    expect(report.byKind.other.costCents).toBe(10_800_000)
    expect(report.byKind.food.products).toBe(0)
  })

  it('los descuentos se restan enteros de la ganancia (la cuenta prudente)', () => {
    const full = build({
      rows: [sale('2026-12-16', 'p-burger', 'food', 10, 100_000)],
      discounts: [{ day: '2026-12-16', cents: 1_000_000 }],
    })
    expect(full.totals.discountCents).toBe(1_000_000)
    expect(full.totals.profitCents).toBe(7_000_000)
    expect(full.totals.marginPct).toBeCloseTo(0.7)

    // Aunque una parte de lo vendido no tenga costo, el descuento no se reparte.
    const half = build({
      rows: [
        sale('2026-12-16', 'p-burger', 'food', 10, 100_000),
        sale('2026-12-16', 'p-agua', 'drink', 10, 100_000),
      ],
      discounts: [{ day: '2026-12-16', cents: 1_000_000 }],
    })
    expect(half.totals.profitCents).toBe(7_000_000)
    // Las cuatro partes suman lo vendido: ganancia + mercadería + descuentos + sin costo.
    expect(
      half.totals.profitCents +
        half.totals.costCents +
        half.totals.discountCents +
        half.totals.uncoveredCents,
    ).toBe(half.totals.revenueCents)

    // Sin nada con costo no hay ganancia que mostrar (ni negativa por los descuentos).
    const none = build({
      rows: [sale('2026-12-16', 'p-agua', 'drink', 10, 100_000)],
      discounts: [{ day: '2026-12-16', cents: 1_000_000 }],
    })
    expect(none.totals.profitCents).toBe(0)
    expect(none.totals.marginPct).toBeNull()
  })

  it('día por día: sin huecos, cada día con lo suyo', () => {
    const report = build(
      {
        rows: [
          sale('2026-12-14', 'p-burger', 'food', 10, 100_000),
          sale('2026-12-16', 'p-burger', 'food', 5, 50_000),
          sale('2026-12-16', 'p-agua', 'drink', 5, 10_000),
        ],
        discounts: [{ day: '2026-12-16', cents: 600_000 }],
      },
      '2026-12-14',
      '2026-12-16',
    )
    expect(report.days.map((d) => d.day)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
    expect(report.days[0]).toMatchObject({
      revenueCents: 10_000_000,
      costCents: 2_000_000,
      profitCents: 8_000_000,
    })
    expect(report.days[1]).toMatchObject({
      revenueCents: 0,
      costCents: 0,
      profitCents: 0,
      units: 0,
    })
    // El 16: $ 50.000 con costo ($ 10.000 de mercadería) + $ 10.000 sin costo; el descuento ($ 6.000) se resta entero.
    expect(report.days[2]).toMatchObject({
      revenueCents: 6_000_000,
      coveredCents: 5_000_000,
      uncoveredCents: 1_000_000,
      costCents: 1_000_000,
      discountCents: 600_000,
      profitCents: 3_400_000,
    })
    // Los totales del período suman los días (el mismo producto en dos días es un solo renglón).
    expect(report.rows.find((r) => r.menuItemId === 'p-burger')?.units).toBe(15)
    expect(report.totals.revenueCents).toBe(16_000_000)
  })

  it('un producto que salió por dos estaciones queda del lado que más vendió', () => {
    const report = build({
      rows: [
        sale('2026-12-16', 'p-coca', 'drink', 9, 36_000),
        sale('2026-12-16', 'p-coca', 'food', 1, 4_000),
      ],
      discounts: [],
    })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]?.kind).toBe('drink')
    expect(report.rows[0]?.units).toBe(10)
    expect(report.byKind.drink.products).toBe(1)
  })

  it('un producto que ya no está en la carta se muestra igual', () => {
    const report = build({
      rows: [sale('2026-12-16', 'p-borrado', 'food', 2, 8_000)],
      discounts: [],
    })
    expect(report.rows[0]?.name).toBe('Producto que ya no está en la carta')
    expect(report.totals.uncoveredCents).toBe(800_000)
  })

  it('sin ventas: todo en cero y sin porcentajes inventados', () => {
    const report = build({ rows: [], discounts: [] })
    expect(report.rows).toEqual([])
    expect(report.totals).toMatchObject({
      revenueCents: 0,
      costCents: 0,
      profitCents: 0,
      costPct: null,
      marginPct: null,
      coverage: null,
    })
    expect(report.days).toHaveLength(1)
    expect(report.cut).toBeNull()
  })

  it('ordena por unidades, como «Lo que más salió»', () => {
    const report = build({
      rows: [
        sale('2026-12-16', 'p-burger', 'food', 3, 30_000),
        sale('2026-12-16', 'p-coca', 'drink', 20, 80_000),
        sale('2026-12-16', 'p-agua', 'drink', 7, 14_000),
      ],
      discounts: [],
    })
    expect(report.rows.map((r) => r.menuItemId)).toEqual(['p-coca', 'p-agua', 'p-burger'])
  })
})

describe('salesTotals', () => {
  it('suma los días por producto', () => {
    expect(
      salesTotals({
        rows: [
          sale('2026-12-14', 'a', 'food', 1, 10),
          sale('2026-12-15', 'a', 'food', 2, 20),
          sale('2026-12-15', 'b', 'drink', 5, 50),
        ],
        discounts: [],
      }),
    ).toEqual([
      { menuItemId: 'a', units: 3, revenueCents: 3_000 },
      { menuItemId: 'b', units: 5, revenueCents: 5_000 },
    ])
  })
})

describe('el período de «Ganancia»', () => {
  const today = '2026-12-21' // lunes

  it('sin nada es hoy', () => {
    expect(resolveProfitPeriod({}, today)).toEqual({
      view: 'hoy',
      from: today,
      to: today,
      days: 1,
      single: true,
      live: true,
    })
  })

  it('los atajos', () => {
    expect(resolveProfitPeriod({ ver: 'ayer' }, today)).toMatchObject({
      view: 'ayer',
      from: '2026-12-20',
      to: '2026-12-20',
      live: false,
    })
    expect(resolveProfitPeriod({ ver: '7' }, today)).toMatchObject({
      view: '7',
      from: '2026-12-15',
      to: today,
      days: 7,
      single: false,
      live: true,
    })
    expect(resolveProfitPeriod({ ver: '30' }, today)).toMatchObject({
      from: '2026-11-22',
      to: today,
      days: 30,
    })
    expect(resolveProfitPeriod({ ver: 'mes' }, today)).toMatchObject({
      view: 'mes',
      from: '2026-12-01',
      to: today,
      days: 21,
    })
    expect(resolveProfitPeriod({ ver: 'mes-pasado' }, today)).toMatchObject({
      view: 'mes-pasado',
      from: '2026-11-01',
      to: '2026-11-30',
      days: 30,
      live: false,
    })
    // Enero mira a diciembre del año anterior.
    expect(resolveProfitPeriod({ ver: 'mes-pasado' }, '2027-01-03')).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
    })
  })

  it('un día: se reconoce si es hoy o ayer', () => {
    expect(resolveProfitPeriod({ dia: '2026-12-16' }, today)).toMatchObject({
      view: 'dia',
      from: '2026-12-16',
      to: '2026-12-16',
      single: true,
      live: false,
    })
    expect(resolveProfitPeriod({ dia: today }, today).view).toBe('hoy')
    expect(resolveProfitPeriod({ dia: '2026-12-20' }, today).view).toBe('ayer')
  })

  it('lo que no se entiende, o todavía no llegó, es hoy', () => {
    for (const query of [
      { dia: '2026-12-25' },
      { dia: '2026-02-31' },
      { dia: 'ayer' },
      { ver: 'año' },
      { desde: '2026-12-10', hasta: '2026-12-01' },
    ]) {
      expect(resolveProfitPeriod(query, today)).toMatchObject({
        view: 'hoy',
        from: today,
        to: today,
      })
    }
  })

  it('un rango: se corta en hoy y en el tope de días', () => {
    expect(resolveProfitPeriod({ desde: '2026-12-10', hasta: '2026-12-14' }, today)).toMatchObject({
      view: 'rango',
      from: '2026-12-10',
      to: '2026-12-14',
      days: 5,
    })
    expect(resolveProfitPeriod({ desde: '2026-12-18', hasta: '2026-12-30' }, today)).toMatchObject({
      from: '2026-12-18',
      to: today,
      live: true,
    })
    const long = resolveProfitPeriod({ desde: '2026-01-01', hasta: '2026-12-21' }, today)
    expect(long.days).toBe(MAX_PROFIT_DAYS)
    expect(long.to).toBe(today)
    expect(resolveProfitPeriod({ desde: '2026-12-16', hasta: '2026-12-16' }, today)).toMatchObject({
      view: 'dia',
      single: true,
    })
  })

  it('las direcciones', () => {
    expect(profitSearch('hoy')).toBe('')
    expect(profitSearch('mes-pasado')).toBe('ver=mes-pasado')
    expect(profitSearch({ dia: '2026-12-16' })).toBe('dia=2026-12-16')
    expect(profitSearch({ desde: '2026-12-01', hasta: '2026-12-07' })).toBe(
      'desde=2026-12-01&hasta=2026-12-07',
    )
  })

  it('las palabras', () => {
    expect(periodTitle(resolveProfitPeriod({}, today))).toBe('Hoy, lunes 21 de diciembre')
    expect(periodTitle(resolveProfitPeriod({ ver: 'ayer' }, today))).toBe(
      'Ayer, domingo 20 de diciembre',
    )
    expect(periodTitle(resolveProfitPeriod({ dia: '2026-12-16' }, today))).toBe(
      'Miércoles 16 de diciembre',
    )
    expect(periodTitle(resolveProfitPeriod({ ver: '7' }, today))).toBe('Últimos 7 días')
    expect(periodTitle(resolveProfitPeriod({ ver: 'mes' }, today))).toBe('Diciembre, hasta hoy')
    expect(periodTitle(resolveProfitPeriod({ ver: 'mes-pasado' }, today))).toBe('Noviembre')
    expect(
      periodTitle(resolveProfitPeriod({ desde: '2026-11-28', hasta: '2026-12-04' }, today)),
    ).toBe('Del 28 de noviembre al 4 de diciembre')
    expect(rangeWords('2026-12-15', '2026-12-21')).toBe('del 15 al 21 de diciembre')
    expect(periodPhrase(resolveProfitPeriod({}, today))).toBe('hoy')
    expect(periodPhrase(resolveProfitPeriod({ dia: '2026-12-16' }, today))).toBe(
      'el miércoles 16 de diciembre',
    )
    expect(periodPhrase(resolveProfitPeriod({ ver: 'mes' }, today))).toBe(
      'en lo que va de diciembre',
    )
    expect(periodPhrase(resolveProfitPeriod({ ver: 'mes-pasado' }, today))).toBe('en noviembre')
  })
})

describe('la oración del período', () => {
  const DAY = { live: false, single: true }
  const said = (rows: DaySale[], period = DAY) =>
    profitSentence(build({ rows, discounts: [] }).totals, period).replace(/\u00a0/g, ' ')
  const burgers = sale('2026-12-16', 'p-burger', 'food', 10, 100_000)
  const water = sale('2026-12-16', 'p-agua', 'drink', 5, 10_000)

  it('con todo cargado dice cuánto quedó de cada $ 100', () => {
    expect(said([burgers])).toBe(
      'Se vendieron $ 100.000 y hacer eso costó $ 20.000 de mercadería: de cada $ 100, quedaron $ 80.',
    )
  })

  it('con algo sin ficha separa lo que se sabe de lo que no', () => {
    expect(said([burgers, water])).toBe(
      'De los $ 110.000 vendidos, $ 100.000 son de productos con ficha: hacerlos costó $ 20.000 de mercadería, y de cada $ 100 de esos quedaron $ 80. Del resto todavía no se sabe.',
    )
    expect(said([water])).toContain('todavía no se puede decir cuánto quedó')
  })

  it('sin ventas depende de si el período sigue abierto', () => {
    expect(said([])).toBe('Ese día no hubo ventas.')
    expect(said([], { live: true, single: true })).toBe('Todavía no hay nada comandado.')
    expect(said([], { live: false, single: false })).toBe('En ese período no hubo ventas.')
    expect(said([], { live: true, single: false })).toBe('Todavía no hay ventas en este período.')
  })
})
