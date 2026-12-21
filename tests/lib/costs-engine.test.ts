import { describe, expect, it } from 'vitest'
import {
  baseCents,
  costLine,
  costRecipe,
  dependentsOf,
  evaluate,
  itemCostable,
  wouldCycle,
} from '@/lib/costs/engine'
import { impactForHistory, recipeImpacts, simulateIncrease, withCosts } from '@/lib/costs/impact'
import { buildPending, usageCounts } from '@/lib/costs/pending'
import {
  type CostCatalog,
  type CostItem,
  DEFAULT_SETTINGS,
  type ItemCost,
  NO_EQUIV,
  type Recipe,
  type RecipeLine,
  type Unit,
  usableItems,
} from '@/lib/costs/types'
import {
  baseFromStockUnit,
  convertBase,
  equivFieldFor,
  formatQty,
  isUnit,
  parseQty,
  presentationText,
  prettyQty,
} from '@/lib/costs/units'
import { priceRows, targetOptions } from '@/lib/costs/view'

const item = (id: string, name: string, unit = 'kg', over: Partial<CostItem> = {}): CostItem => ({
  id,
  code: null,
  name,
  unit,
  packLabel: null,
  packSize: null,
  supplierId: null,
  supplierName: null,
  active: true,
  ...over,
})

const cost = (
  itemId: string,
  pesos: number | null,
  packQty: number,
  contentQty: number,
  contentUnit: Unit,
  over: Partial<ItemCost> = {},
): ItemCost => ({
  itemId,
  priceCents: pesos === null ? null : pesos * 100,
  packQty,
  contentQty,
  contentUnit,
  yieldPct: 100,
  equiv: NO_EQUIV,
  pricedOn: '2026-12-01',
  needsReview: false,
  source: 'manual',
  note: null,
  ...over,
})

let lineSeq = 0
const line = (
  target: { item?: string; recipe?: string } | null,
  qty: number | null,
  unit: Unit | null,
  over: Partial<RecipeLine> = {},
): RecipeLine => {
  lineSeq += 1
  return {
    id: `l${lineSeq}`,
    position: lineSeq,
    itemId: target?.item ?? null,
    subRecipeId: target?.recipe ?? null,
    label: target?.item ?? target?.recipe ?? 'suelto',
    qty,
    unit,
    qtyText: null,
    note: null,
    noCost: false,
    ...over,
  }
}

const recipe = (id: string, lines: RecipeLine[], over: Partial<Recipe> = {}): Recipe => ({
  id,
  kind: 'dish',
  name: id,
  category: null,
  description: null,
  yieldQty: 1,
  yieldUnit: 'u',
  yieldLabel: null,
  equiv: NO_EQUIV,
  steps: [],
  notes: null,
  reviewedAt: null,
  updatedAt: '2026-12-21T12:00:00Z',
  lines,
  ...over,
})

// Los datos de ejemplo del prototipo que mandó el bar (HUB_Prototipo_Costos.html): tienen que dar lo mismo.
const ITEMS = [
  item('carne', 'Carne molida'),
  item('pan', 'Pan de hamburguesa', 'unidad'),
  item('cheddar', 'Queso cheddar'),
  item('papas', 'Papas'),
  item('aceite', 'Aceite de girasol', 'L'),
  item('leche', 'Leche', 'unidad'),
  item('sal', 'Sal'),
  item('papel', 'Papel envoltorio', 'unidad'),
  item('tomate', 'Tomate'),
]
const COSTS = [
  cost('carne', 12_000, 1, 1, 'kg'),
  cost('pan', 7_200, 12, 1, 'u'),
  cost('cheddar', 15_000, 1, 1, 'kg'),
  cost('papas', 7_000, 1, 5, 'kg', { yieldPct: 90 }),
  cost('aceite', 18_000, 1, 5, 'L'),
  cost('leche', 9_000, 6, 1, 'L'),
  cost('sal', 1_200, 1, 1, 'kg'),
  cost('papel', 10_000, 100, 1, 'u'),
  cost('tomate', null, 1, 1, 'kg'),
]
const aderezo = recipe(
  'aderezo',
  [
    line({ item: 'aceite' }, 700, 'ml'),
    line({ item: 'leche' }, 300, 'ml'),
    line({ item: 'sal' }, 5, 'g'),
  ],
  { kind: 'prep', yieldQty: 1, yieldUnit: 'L' },
)
const burger = recipe('burger', [
  line({ item: 'carne' }, 180, 'g'),
  line({ item: 'pan' }, 1, 'u'),
  line({ item: 'cheddar' }, 40, 'g'),
  line({ item: 'papas' }, 150, 'g'),
  line({ recipe: 'aderezo' }, 30, 'ml'),
  line({ item: 'papel' }, 1, 'u'),
])
const ensalada = recipe('ensalada', [
  line({ item: 'tomate' }, 250, 'g'),
  line({ item: 'sal' }, 4, 'g'),
])

describe('costos · unidades', () => {
  it('una unidad es una de las cinco, no cualquier palabra que el objeto conozca', () => {
    for (const unit of ['kg', 'g', 'L', 'ml', 'u']) expect(isUnit(unit)).toBe(true)
    for (const other of ['constructor', 'toString', 'l', 'KG', '', null, 3]) {
      expect(isUnit(other)).toBe(false)
    }
  })

  it('pasa de una medida a otra solo con la equivalencia', () => {
    expect(convertBase(2, 'kg', 'kg', NO_EQUIV)).toBe(2)
    expect(convertBase(2, 'u', 'kg', NO_EQUIV)).toBeNull()
    expect(convertBase(2, 'L', 'kg', NO_EQUIV)).toBeNull()
    expect(convertBase(2, 'u', 'kg', { ...NO_EQUIV, gPerU: 600 })).toBeCloseTo(1.2)
    expect(convertBase(0.08, 'kg', 'u', { ...NO_EQUIV, gPerU: 600 })).toBeCloseTo(0.1333, 4)
    expect(convertBase(1, 'u', 'L', { ...NO_EQUIV, mlPerU: 350 })).toBeCloseTo(0.35)
    expect(convertBase(0.7, 'L', 'u', { ...NO_EQUIV, mlPerU: 350 })).toBeCloseTo(2)
    expect(convertBase(1, 'L', 'kg', { ...NO_EQUIV, kgPerL: 0.92 })).toBeCloseTo(0.92)
    expect(convertBase(0.92, 'kg', 'L', { ...NO_EQUIV, kgPerL: 0.92 })).toBeCloseTo(1)
  })

  it('arma la equivalencia que falta con las otras dos', () => {
    const equiv = { gPerU: 500, mlPerU: null, kgPerL: 1.25 }
    // 1 u = 500 g y 1 L = 1,25 kg → 1 u = 400 ml
    expect(convertBase(1, 'u', 'L', equiv)).toBeCloseTo(0.4)
    expect(convertBase(0.4, 'L', 'u', equiv)).toBeCloseTo(1)
    expect(convertBase(1, 'L', 'kg', { gPerU: 500, mlPerU: 400, kgPerL: null })).toBeCloseTo(1.25)
  })

  it('dice qué equivalencia destraba cada cruce', () => {
    expect(equivFieldFor('kg', 'u')).toBe('gPerU')
    expect(equivFieldFor('u', 'L')).toBe('mlPerU')
    expect(equivFieldFor('L', 'kg')).toBe('kgPerL')
    expect(equivFieldFor('kg', 'kg')).toBeNull()
  })

  it('lee la unidad de Compras como base de costo', () => {
    expect(baseFromStockUnit('kg')).toBe('kg')
    expect(baseFromStockUnit('G')).toBe('kg')
    expect(baseFromStockUnit('L')).toBe('L')
    expect(baseFromStockUnit('unidad')).toBe('u')
    expect(baseFromStockUnit('atado')).toBe('u')
    expect(baseFromStockUnit('porción')).toBe('u')
    expect(baseFromStockUnit(null)).toBe('u')
  })

  it('lee y escribe cantidades como se escriben acá', () => {
    expect(parseQty('1,5')).toBe(1.5)
    expect(parseQty(' 2 ')).toBe(2)
    expect(parseQty('0.25')).toBe(0.25)
    expect(parseQty('')).toBeNull()
    expect(parseQty('dos')).toBeNull()
    expect(parseQty('1.500,5')).toBeNull()
    expect(formatQty(150, 'g')).toBe('150\u00a0g')
    expect(formatQty(1.33, 'L')).toBe('1,33\u00a0L')
    expect(formatQty(null, 'g')).toBe('—')
    expect(prettyQty(0.15, 'kg')).toEqual({ qty: 150, unit: 'g' })
    expect(prettyQty(1500, 'ml')).toEqual({ qty: 1.5, unit: 'L' })
    expect(prettyQty(2, 'kg')).toEqual({ qty: 2, unit: 'kg' })
    expect(presentationText(6, 1.5, 'L')).toBe('6 × 1,5\u00a0L')
    expect(presentationText(1, 5, 'kg')).toBe('5\u00a0kg')
  })
})

describe('costos · el precio de un insumo', () => {
  it('lo que se paga ÷ envases ÷ contenido ÷ lo que se aprovecha', () => {
    // Los dos ejemplos de la guía del prototipo.
    expect(baseCents(cost('x', 18_000, 6, 1.5, 'L'))).toBeCloseTo(200_000) // $ 2.000 el litro
    expect(baseCents(cost('x', 6_000, 12, 1, 'u'))).toBeCloseTo(50_000) // $ 500 la unidad
    expect(baseCents(cost('x', 7_000, 1, 5, 'kg', { yieldPct: 90 }))).toBeCloseTo(155_555.56, 1)
    expect(baseCents(cost('x', 5_150, 1, 510, 'g'))).toBeCloseTo(1_009_803.92, 1) // $ 10.098 el kilo
  })

  it('sin precio o con la presentación rota, no hay costo', () => {
    expect(baseCents(cost('x', null, 1, 1, 'kg'))).toBeNull()
    expect(baseCents(cost('x', 100, 0, 1, 'kg'))).toBeNull()
    expect(baseCents(cost('x', 100, 1, 1, 'kg', { yieldPct: 0 }))).toBeNull()
    expect(baseCents(cost('x', 100, 1, 1, 'kg', { yieldPct: 120 }))).toBeNull()
    expect(baseCents(undefined)).toBeNull()
  })

  it('sin precio, la medida sale de cómo lo cuenta Compras', () => {
    expect(itemCostable(item('a', 'Ajo', 'kg'), undefined).base).toBe('kg')
    expect(itemCostable(item('a', 'Perejil', 'atado'), undefined).base).toBe('u')
    // Con precio manda la presentación: la leche se cuenta por unidad y se compra por litro.
    expect(itemCostable(item('a', 'Leche', 'unidad'), cost('a', 9_000, 6, 1, 'L')).base).toBe('L')
  })
})

describe('costos · una ficha', () => {
  const evaluation = evaluate({ items: ITEMS, costs: COSTS, recipes: [aderezo, burger, ensalada] })

  it('da lo mismo que el prototipo del bar', () => {
    const prep = evaluation.recipes.get('aderezo')
    expect(prep?.totalCents).toBeCloseTo(297_600) // 2.520 + 450 + 6
    expect(prep?.unitCents).toBeCloseTo(297_600)
    expect(prep?.base).toBe('L')
    const dish = evaluation.recipes.get('burger')
    // 2.160 + 600 + 600 + 233,33 + 89,28 + 100
    expect(dish?.totalCents).toBeCloseTo(378_261.33, 1)
    expect(dish?.complete).toBe(true)
    expect(dish?.lines.map((l) => Math.round((l.cents ?? 0) / 100))).toEqual([
      2160, 600, 600, 233, 89, 100,
    ])
  })

  it('lo que no se sabe no frena la suma: queda marcado', () => {
    const dish = evaluation.recipes.get('ensalada')
    expect(dish?.complete).toBe(false)
    expect(dish?.issues).toBe(1)
    expect(dish?.lines[0]).toMatchObject({ cents: null, issue: 'no_price' })
    expect(dish?.totalCents).toBeCloseTo(480) // solo la sal
  })

  it('cada motivo por el que un renglón no tiene costo', () => {
    const milk = evaluation.costable({ kind: 'item', id: 'leche' })
    const bread = evaluation.costable({ kind: 'item', id: 'pan' })
    expect(costLine(line(null, 10, 'g'), undefined).issue).toBe('unlinked')
    expect(costLine(line({ item: 'ya-no-esta' }, 10, 'g'), undefined).issue).toBe('missing')
    expect(costLine(line({ item: 'leche' }, null, 'ml'), milk).issue).toBe('no_qty')
    expect(costLine(line({ item: 'leche' }, 100, null), milk).issue).toBe('no_qty')
    expect(costLine(line({ item: 'leche' }, 0, 'ml'), milk)).toMatchObject({
      cents: 0,
      issue: null,
    })
    expect(costLine(line({ item: 'x' }, 3, 'g', { noCost: true }), undefined)).toMatchObject({
      cents: 0,
      issue: null,
    })
    // El pan se compra por unidad y la ficha lo pide en gramos: falta saber cuánto pesa uno.
    expect(costLine(line({ item: 'pan' }, 80, 'g'), bread)).toMatchObject({
      cents: null,
      issue: 'unit_mismatch',
      needs: { target: { kind: 'item', id: 'pan' }, field: 'gPerU' },
    })
    const withWeight = bread ? { ...bread, equiv: { ...NO_EQUIV, gPerU: 600 } } : undefined
    // 80 g de un pan de 600 g que sale $ 600
    expect(costLine(line({ item: 'pan' }, 80, 'g'), withWeight).cents).toBeCloseTo(8_000)
  })

  it('una preparación sin receta o con faltantes se avisa en quien la lleva', () => {
    const vacia = recipe('vacia', [], { kind: 'prep', yieldUnit: 'kg' })
    const conFaltante = recipe(
      'con-faltante',
      [line({ item: 'tomate' }, 1, 'kg'), line({ item: 'sal' }, 10, 'g')],
      {
        kind: 'prep',
        yieldUnit: 'kg',
      },
    )
    const plato = recipe('plato', [
      line({ recipe: 'vacia' }, 100, 'g'),
      line({ recipe: 'con-faltante' }, 500, 'g'),
      line({ item: 'sal' }, 1, 'g'),
    ])
    const result = evaluate({
      items: ITEMS,
      costs: COSTS,
      recipes: [vacia, conFaltante, plato],
    }).recipes.get('plato')
    expect(result?.lines[0]).toMatchObject({ cents: null, issue: 'sub_empty' })
    // De la preparación incompleta se suma lo que se sabe (la sal: $ 12 el kilo → $ 6 el medio kilo).
    expect(result?.lines[1]?.issue).toBe('sub_incomplete')
    expect(result?.lines[1]?.cents).toBeCloseTo(600)
    expect(result?.complete).toBe(false)
    expect(result?.issues).toBe(2)
  })

  it('rinde: el costo se reparte en lo que sale del lote', () => {
    // 2 kg de carne → 22 bolas de 90 g
    const bolas = recipe('bolas', [line({ item: 'carne' }, 2, 'kg')], {
      kind: 'prep',
      yieldQty: 22,
      yieldUnit: 'u',
      equiv: { ...NO_EQUIV, gPerU: 90 },
    })
    const doble = recipe('doble', [line({ recipe: 'bolas' }, 2, 'u')])
    const porPeso = recipe('por-peso', [line({ recipe: 'bolas' }, 180, 'g')])
    const result = evaluate({ items: ITEMS, costs: COSTS, recipes: [bolas, doble, porPeso] })
    expect(result.recipes.get('bolas')?.unitCents).toBeCloseTo(2_400_000 / 22)
    expect(result.recipes.get('doble')?.totalCents).toBeCloseTo((2_400_000 / 22) * 2)
    // Pedida en gramos da lo mismo, porque la preparación dice cuánto pesa cada una.
    expect(result.recipes.get('por-peso')?.totalCents).toBeCloseTo((2_400_000 / 22) * 2)
    // Un plato que rinde 12 porciones.
    const torta = recipe('torta', [line({ item: 'leche' }, 500, 'ml')], { yieldQty: 12 })
    expect(costRecipe(torta, (t) => result.costable(t)).unitCents).toBeCloseTo(75_000 / 12)
  })

  it('una ficha que se lleva a sí misma no cuelga la cuenta', () => {
    const a = recipe('a', [line({ recipe: 'b' }, 1, 'kg'), line({ item: 'sal' }, 10, 'g')], {
      kind: 'prep',
      yieldUnit: 'kg',
    })
    const b = recipe('b', [line({ recipe: 'a' }, 1, 'kg')], { kind: 'prep', yieldUnit: 'kg' })
    const result = evaluate({ items: ITEMS, costs: COSTS, recipes: [a, b] })
    const issues = [...result.recipes.values()].flatMap((r) => r.lines.map((l) => l.issue))
    expect(issues).toContain('cycle')
    expect(result.recipes.get('a')?.complete).toBe(false)
    expect(wouldCycle('a', 'b', [a, b])).toBe(true)
    expect(wouldCycle('burger', 'aderezo', [aderezo, burger])).toBe(false)
    expect(wouldCycle('aderezo', 'burger', [aderezo, burger])).toBe(true)
    expect(wouldCycle('aderezo', 'aderezo', [aderezo])).toBe(true)
  })

  it('quién cambia si cambia un insumo', () => {
    expect(
      [...dependentsOf({ kind: 'item', id: 'sal' }, [aderezo, burger, ensalada])].sort(),
    ).toEqual(['aderezo', 'burger', 'ensalada'])
    expect([...dependentsOf({ kind: 'item', id: 'pan' }, [aderezo, burger, ensalada])]).toEqual([
      'burger',
    ])
    expect(usageCounts({ recipes: [aderezo, burger, ensalada] }).get('i:sal')).toBe(2)
  })
})

describe('costos · cuando cambia un precio', () => {
  const input = { items: ITEMS, costs: COSTS, recipes: [aderezo, burger, ensalada] }

  it('dice qué platos se movieron y cuánto', () => {
    const before = evaluate(input)
    const after = evaluate(withCosts(input, [cost('carne', 13_200, 1, 1, 'kg')]))
    const impacts = recipeImpacts(input.recipes, before, after)
    expect(impacts.map((i) => i.id)).toEqual(['burger'])
    expect((impacts[0]?.new ?? 0) - (impacts[0]?.old ?? 0)).toBeCloseTo(21_600) // 180 g × $ 1.200 más el kilo
    // La sal está en todas: en el historial van los platos, no la preparación.
    const salt = recipeImpacts(
      input.recipes,
      before,
      evaluate(withCosts(input, [cost('sal', 120_000, 1, 1, 'kg')])),
    )
    expect(salt.map((i) => i.id).sort()).toEqual(['aderezo', 'burger', 'ensalada'])
    expect(
      impactForHistory(salt)
        .top.map((i) => i.name)
        .sort(),
    ).toEqual(['burger', 'ensalada'])
    expect(impactForHistory(salt).count).toBe(2)
  })

  it('«¿y si aumenta…?»: el costo nuevo y a cuánto vender para no perder margen', () => {
    const menu = [
      {
        id: 'm1',
        name: 'Burger doble',
        category: 'Hamburguesas',
        group: 'Comida',
        priceCents: 1_800_000,
        active: true,
        posOnly: false,
        position: 1,
      },
    ]
    const sim = simulateIncrease({
      catalog: input,
      recipes: input.recipes,
      menu,
      products: [{ menuItemId: 'm1', recipeId: 'burger', portions: 1 }],
      sales: [{ menuItemId: 'm1', units: 50, revenueCents: 90_000_000 }],
      increases: new Map([['carne', 0.1]]),
      targetCostPct: 30,
    })
    expect(sim.products).toHaveLength(1)
    const p = sim.products[0]
    expect(p?.newCostCents).toBeCloseTo(378_261.33 + 21_600, 0)
    expect(sim.costPctBefore).toBeCloseTo(0.2101, 3)
    expect(sim.costPctAfter).toBeCloseTo(0.2221, 3)
    expect(sim.lostCents).toBeCloseTo(21_600 * 50)
    // Para dejar el mismo 21 %: $ 19.028 → $ 19.100
    expect(p?.keepMarginPriceCents).toBe(1_910_000)
    expect(p?.targetPriceCents).toBe(1_340_000)
  })
})

describe('costos · lo que falta completar', () => {
  it('junta lo que se resuelve de una vez', () => {
    const pan = recipe('tostado', [
      line(null, 2, 'u', { label: 'Pan fino (comprado)' }),
      line({ item: 'pan' }, 80, 'g'),
    ])
    const otro = recipe('otro tostado', [
      line(null, 2, 'u', { label: 'Pan fino' }),
      line({ item: 'tomate' }, 50, 'g'),
      line({ item: 'sal' }, null, null),
      line({ recipe: 'por-cargar' }, 30, 'g'),
    ])
    const porCargar = recipe('por-cargar', [], { kind: 'prep', yieldUnit: 'kg', name: 'Crutones' })
    const catalog: CostCatalog = {
      items: ITEMS,
      costs: [
        ...COSTS.filter((c) => c.itemId !== 'sal'),
        cost('sal', 1_200, 1, 1, 'kg', { needsReview: true }),
      ],
      recipes: [pan, otro, porCargar],
      products: [],
      settings: DEFAULT_SETTINGS,
    }
    const pending = buildPending(catalog, evaluate(catalog), '2026-12-21')
    expect(pending.unlinked).toHaveLength(1)
    expect(pending.unlinked[0]).toMatchObject({ key: 'pan fino', label: 'Pan fino' })
    expect(pending.unlinked[0]?.lineIds).toHaveLength(2)
    expect(pending.unlinked[0]?.recipes.map((r) => r.name)).toEqual(['tostado', 'otro tostado'])
    expect(pending.unlinked[0]?.suggestions[0]?.name).toBe('Pan de hamburguesa')
    expect(pending.missingPrices).toEqual([
      { itemId: 'tomate', name: 'Tomate', supplierName: null, recipes: 1 },
    ])
    expect(pending.missingEquivs).toHaveLength(1)
    expect(pending.missingEquivs[0]).toMatchObject({ name: 'Pan de hamburguesa', field: 'gPerU' })
    expect(pending.emptyPreps).toEqual([{ recipeId: 'por-cargar', name: 'Crutones', usedIn: 1 }])
    expect(pending.missingQty.map((m) => m.label)).toEqual(['sal'])
    expect(pending.toConfirm).toBe(1)
    expect(pending.total).toBe(5)
  })

  it('un precio viejo se cuenta aparte del que hay que confirmar', () => {
    const catalog: CostCatalog = {
      items: ITEMS,
      costs: [cost('sal', 1_200, 1, 1, 'kg', { pricedOn: '2026-09-01' })],
      recipes: [recipe('r', [line({ item: 'sal' }, 5, 'g')])],
      products: [],
      settings: DEFAULT_SETTINGS,
    }
    const pending = buildPending(catalog, evaluate(catalog), '2026-12-21')
    expect(pending.stale).toBe(1)
    expect(pending.toConfirm).toBe(0)
    expect(pending.total).toBe(0)
  })
})

// HUB, 21/12/2026: las bebidas no estaban en Compras. Se cargaron desactivadas allá (para no sumar filas a los conteos,
// a los pedidos ni a los «datos para corregir» de la cocina) y Costos las tiene que usar igual.
describe('costos · los insumos que Compras no cuenta (la barra)', () => {
  const ml = (mlPerU: number) => ({ equiv: { ...NO_EQUIV, mlPerU } })
  const catalog: CostCatalog = {
    items: [
      item('fernet', 'Fernet Branca 750 ml', 'unidad', { active: false }),
      item('coca', 'Coca-Cola 1,5 L', 'unidad', { active: false }),
      item('discontinuado', 'Salsa que ya no se compra', 'kg', { active: false }),
      item('hielo', 'Hielo'),
    ],
    costs: [
      cost('fernet', 169_920, 12, 750, 'ml', ml(750)),
      cost('coca', 18_232, 6, 1500, 'ml', ml(1500)),
      cost('hielo', 5_060, 1, 10, 'kg'),
    ],
    recipes: [
      recipe('branca y cola', [
        line({ item: 'fernet' }, 120, 'ml'),
        line({ item: 'coca' }, 350, 'ml'),
        line({ item: 'hielo' }, 150, 'g'),
      ]),
      recipe('fernet + 2 coca', [line({ item: 'fernet' }, 1, 'u'), line({ item: 'coca' }, 2, 'u')]),
      recipe('trago nuevo', [line(null, 60, 'ml', { label: 'Fernet Branca' })]),
    ],
    products: [],
    settings: DEFAULT_SETTINGS,
  }
  const evaluation = evaluate(catalog)

  it('vale el desactivado que tiene precio; el que el bar dejó de comprar, no', () => {
    expect(usableItems(catalog).map((i) => i.id)).toEqual(['fernet', 'coca', 'hielo'])
  })

  it('la ficha del trago calcula con la botella por medida, y el combo con la botella entera', () => {
    const trago = evaluation.recipes.get('branca y cola')
    // 120 ml de una caja de 12 × 750 ml a $ 169.920 + 350 ml de un pack de 6 × 1,5 L a $ 18.232 + 150 g de hielo.
    expect(trago?.complete).toBe(true)
    expect(Math.round(trago?.totalCents ?? 0)).toBe(226_560 + 70_902 + 7_590)
    const combo = evaluation.recipes.get('fernet + 2 coca')
    expect(combo?.complete).toBe(true)
    expect(Math.round(combo?.totalCents ?? 0)).toBe(1_416_000 + 607_733)
  })

  it('se pueden elegir en un renglón y están en la lista de precios', () => {
    const names = targetOptions(catalog, evaluation)
      .filter((option) => option.kind === 'item')
      .map((option) => option.name)
    expect(names).toEqual(['Fernet Branca 750 ml', 'Coca-Cola 1,5 L', 'Hielo'])
    expect(priceRows(catalog, '2026-12-21').map((row) => row.item.name)).toEqual(names)
  })

  it('un renglón suelto se sugiere unir con la botella desactivada', () => {
    const pending = buildPending(catalog, evaluation, '2026-12-21')
    expect(pending.unlinked).toHaveLength(1)
    expect(pending.unlinked[0]?.suggestions[0]?.name).toBe('Fernet Branca 750 ml')
  })
})
