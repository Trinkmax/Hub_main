import { describe, expect, it } from 'vitest'
import { evaluate } from '@/lib/costs/engine'
import {
  daysBetween,
  formatChange,
  formatCost,
  formatCostFine,
  formatPct,
  formatPricedOn,
  formatUnitCost,
} from '@/lib/costs/format'
import {
  buildProductRows,
  classify,
  type ProductRow,
  suggestedPriceCents,
  summarize,
} from '@/lib/costs/products'
import { labelKey, similarity, suggestTargets } from '@/lib/costs/suggest'
import { type MenuProduct, NO_EQUIV, type Recipe } from '@/lib/costs/types'

const menu = (
  id: string,
  name: string,
  pesos: number,
  over: Partial<MenuProduct> = {},
): MenuProduct => ({
  id,
  name,
  category: 'Pizza',
  group: 'Comida',
  priceCents: pesos * 100,
  active: true,
  posOnly: false,
  position: 1,
  ...over,
})

const pizza: Recipe = {
  id: 'pizza',
  kind: 'dish',
  name: 'Pizza Muzza clásica',
  category: 'Pizzas',
  description: null,
  yieldQty: 1,
  yieldUnit: 'u',
  yieldLabel: 'pizza entera',
  equiv: NO_EQUIV,
  steps: [],
  notes: null,
  reviewedAt: null,
  updatedAt: '2026-12-21T12:00:00Z',
  lines: [
    {
      id: 'l1',
      position: 0,
      itemId: 'muzza',
      subRecipeId: null,
      label: 'Mozzarella',
      qty: 350,
      unit: 'g',
      qtyText: null,
      note: null,
      noCost: false,
    },
  ],
}
const salsa: Recipe = {
  ...pizza,
  id: 'salsa',
  kind: 'prep',
  name: 'Salsa de pizza',
  yieldQty: 2,
  yieldUnit: 'kg',
  lines: [],
}

const evaluation = evaluate({
  items: [{ id: 'muzza', unit: 'kg' }],
  costs: [
    {
      itemId: 'muzza',
      priceCents: 4_492_000,
      packQty: 1,
      contentQty: 5,
      contentUnit: 'kg',
      yieldPct: 100,
      equiv: NO_EQUIV,
      pricedOn: '2026-12-01',
      needsReview: false,
      source: 'manual',
      note: null,
    },
  ],
  recipes: [pizza, salsa],
})

describe('costos · lo que deja cada producto', () => {
  const rows = buildProductRows({
    menu: [
      menu('entera', 'Muzzarella', 26_000),
      menu('media', '1/2 Muzarella', 16_000),
      menu('cafe', 'Pocillo', 2_700),
      menu('rara', 'Salsa suelta', 1_000),
    ],
    products: [
      { menuItemId: 'entera', recipeId: 'pizza', portions: 1 },
      { menuItemId: 'media', recipeId: 'pizza', portions: 0.5 },
      { menuItemId: 'rara', recipeId: 'salsa', portions: 1 },
    ],
    recipes: [pizza, salsa],
    evaluation,
    sales: [
      { menuItemId: 'entera', units: 40, revenueCents: 100_000_000 },
      { menuItemId: 'media', units: 10, revenueCents: 16_000_000 },
      { menuItemId: 'cafe', units: 100, revenueCents: 27_000_000 },
    ],
  })
  const by = (id: string) => rows.find((r) => r.menuItemId === id) as ProductRow

  it('la ficha por las porciones que lleva el producto', () => {
    // 350 g de una muzza de $ 8.984 el kilo
    expect(by('entera').costCents).toBeCloseTo(314_440)
    expect(by('entera').marginCents).toBeCloseTo(2_600_000 - 314_440)
    expect(by('entera').costPct).toBeCloseTo(0.1209, 3)
    expect(by('entera').contributionCents).toBeCloseTo((2_600_000 - 314_440) * 40)
    expect(by('media').costCents).toBeCloseTo(157_220)
    expect(by('media').recipeName).toBe('Pizza Muzza clásica')
  })

  it('sin ficha, o con una ficha que no rinde en porciones, no hay costo', () => {
    expect(by('cafe')).toMatchObject({
      recipeId: null,
      costCents: null,
      marginCents: null,
      costPct: null,
      units: 100,
    })
    expect(by('rara')).toMatchObject({ recipeId: 'salsa', costCents: null })
  })

  it('el resumen pesa por lo vendido y dice cuánto de la venta está cubierto', () => {
    const summary = summarize(rows, 30)
    expect(summary).toMatchObject({
      products: 4,
      withRecipe: 3,
      complete: 2,
      weighted: true,
      overTarget: 0,
    })
    // (314.440 × 40 + 157.220 × 10) ÷ (2.600.000 × 40 + 1.600.000 × 10)
    expect(summary.costPct).toBeCloseTo(14_149_800 / 120_000_000)
    // Contra lo que entró de verdad (hubo descuentos en las enteras).
    expect(summary.realCostPct).toBeCloseTo(14_149_800 / 116_000_000)
    expect(summary.salesCovered).toBeCloseTo(116 / 143)
    expect(summarize(rows, 10).overTarget).toBe(1)
  })

  it('sin ventas, el promedio simple', () => {
    const quiet = rows.map((r) => ({ ...r, units: 0, revenueCents: 0, contributionCents: 0 }))
    const summary = summarize(quiet, 30)
    expect(summary.weighted).toBe(false)
    expect(summary.salesCovered).toBeNull()
    expect(summary.realCostPct).toBeNull()
    expect(summary.costPct).toBeCloseTo((314_440 / 2_600_000 + 157_220 / 1_600_000) / 2)
  })

  it('el precio para llegar al techo, redondeado para arriba a los $ 100', () => {
    expect(suggestedPriceCents(481_200, 30)).toBe(1_610_000)
    expect(suggestedPriceCents(300_000, 30)).toBe(1_000_000)
    expect(suggestedPriceCents(null, 30)).toBeNull()
    expect(suggestedPriceCents(0, 30)).toBeNull()
  })
})

describe('costos · la carta en cuatro grupos', () => {
  const row = (id: string, units: number, marginPesos: number): ProductRow => ({
    menuItemId: id,
    name: id,
    category: null,
    group: null,
    priceCents: 1_000_000,
    active: true,
    recipeId: 'r',
    recipeName: 'r',
    portions: 1,
    costCents: 1_000_000 - marginPesos * 100,
    complete: true,
    issues: 0,
    marginCents: marginPesos * 100,
    costPct: 0.3,
    units,
    revenueCents: units * 1_000_000,
    contributionCents: units * marginPesos * 100,
    quadrant: null,
  })

  it('mucho o poco vendido contra el 70 % del promedio; mucho o poco margen contra el promedio de lo vendido', () => {
    const { rows, cut } = classify([
      row('estrella', 100, 8_000),
      row('caballito', 120, 3_000),
      row('joya', 10, 9_000),
      row('repensar', 8, 2_000),
      { ...row('sin-costo', 500, 0), marginCents: null, costCents: null },
      row('sin-ventas', 0, 9_000),
    ])
    // 238 unidades entre 4 → 59,5 de promedio → 41,65 de corte
    expect(cut?.compared).toBe(4)
    expect(cut?.unitsCut).toBeCloseTo(41.65)
    expect(cut?.marginCut).toBeCloseTo(
      (100 * 800_000 + 120 * 300_000 + 10 * 900_000 + 8 * 200_000) / 238,
    )
    expect(Object.fromEntries(rows.map((r) => [r.menuItemId, r.quadrant]))).toEqual({
      estrella: 'star',
      caballito: 'workhorse',
      joya: 'gem',
      repensar: 'rethink',
      'sin-costo': null,
      'sin-ventas': null,
    })
  })

  it('con menos de cuatro para comparar no se agrupa nada', () => {
    const { rows, cut } = classify([row('a', 10, 1), row('b', 20, 2), row('c', 30, 3)])
    expect(cut).toBeNull()
    expect(rows.every((r) => r.quadrant === null)).toBe(true)
  })
})

describe('costos · a qué se parece un ingrediente', () => {
  const candidates = [
    'Muzzarela',
    'Queso Tybo',
    'Queso crema',
    'Queso azul',
    'Tomate Cherry',
    'Tomate perita',
    'Champignones',
    'Pan de campo',
    'Pan rallado',
    'Pechuga de pollo',
    'Jamon Cocido sanguche',
    'Cebolla Blanca',
    'Cebolla morada',
  ].map((name, i) => ({ target: { kind: 'item' as const, id: `i${i}` }, name }))

  it('junta los renglones que dicen lo mismo', () => {
    expect(labelKey('Lactonesa clásica (B4)')).toBe('lactonesa clasica')
    expect(labelKey('  Pan fino (comprado) ')).toBe('pan fino')
    expect(labelKey('Sal / pimienta')).toBe('sal pimienta')
  })

  it('reconoce las distintas maneras de escribir lo mismo', () => {
    expect(similarity('Mozzarella', 'Muzzarela')).toBeGreaterThan(0.9)
    expect(similarity('Tomates cherry', 'Tomate Cherry')).toBe(1)
    expect(similarity('Champiñones', 'Champignones')).toBeGreaterThan(0.9)
    expect(similarity('Queso tybo', 'Queso Tybo')).toBe(1)
    expect(similarity('Lechuga', 'Pan rallado')).toBe(0)
  })

  it('sugiere primero lo más parecido y nada cuando no hay parecido', () => {
    expect(suggestTargets('Mozzarella', candidates)[0]?.name).toBe('Muzzarela')
    expect(suggestTargets('Queso tybo o mozzarella', candidates).map((s) => s.name)).toContain(
      'Queso Tybo',
    )
    expect(suggestTargets('Jamón cocido artesanal', candidates)[0]?.name).toBe(
      'Jamon Cocido sanguche',
    )
    expect(
      suggestTargets('Cebolla', candidates)
        .map((s) => s.name)
        .sort(),
    ).toEqual(['Cebolla Blanca', 'Cebolla morada'])
    expect(suggestTargets('Vinagre de manzana', candidates)).toEqual([])
  })
})

describe('costos · cómo se leen los números', () => {
  it('pesos enteros en los costos; centavos solo en lo chico', () => {
    expect(formatCost(481_234.7)).toBe('$\u00a04.812')
    expect(formatCost(null)).toBe('—')
    expect(formatCostFine(33_350)).toBe('$\u00a0333,50')
    expect(formatCostFine(898_400)).toBe('$\u00a08.984')
    expect(formatUnitCost(898_400, 'kg')).toBe('$\u00a08.984 / kg')
    expect(formatUnitCost(null, 'u')).toBe('—')
  })

  it('porcentajes y cambios', () => {
    expect(formatPct(0.318)).toBe('32\u00a0%')
    expect(formatPct(0.318, 1)).toBe('31,8\u00a0%')
    expect(formatPct(null)).toBe('—')
    expect(formatChange(0.102)).toBe('+10,2\u00a0%')
    expect(formatChange(-0.05)).toBe('−5\u00a0%')
    expect(formatChange(0)).toBe('igual')
  })

  it('de cuándo es un precio', () => {
    expect(formatPricedOn('2026-01-31', '2026-12-21')).toBe('ene 2026')
    expect(formatPricedOn('2026-12-03', '2026-12-21')).toBe('03/12')
    expect(formatPricedOn('2026-11-28', '2026-12-21')).toBe('28/11')
    expect(daysBetween('2026-12-01', '2026-12-21')).toBe(20)
    expect(daysBetween('2026-01-31', '2026-12-21')).toBe(324)
  })
})
