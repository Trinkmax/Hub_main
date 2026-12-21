/**
 * La planilla de fichas (`lib/costs/sheet.ts`). Lo que se fija:
 * - bajar la planilla y subirla sin tocarla no cambia nada (la ida y la vuelta pasan por el `.xlsx` de verdad),
 *   aunque un insumo y una preparación se llamen igual, o un renglón apunte a un insumo que ya no se usa;
 * - una ficha se reconoce por su nombre; los ingredientes pasan a ser los de la planilla y lo que la planilla no
 *   trae (pasos, notas, equivalencias, «no suma costo») no se toca;
 * - un ingrediente se busca por nombre: una preparación (de la planilla o de HUB) y después un insumo; lo que no se
 *   encuentra se carga sin vincular, con el parecido que se sugiere;
 * - una ficha con un problema no se carga y las demás sí; nunca un círculo entre fichas;
 * - lo que va a la base sale ordenado: lo que va adentro de otra ficha, antes que ella;
 * - subir (`sheet-actions.ts`): la vista previa no escribe; guardar es una sola llamada a la base, y si algo cambió
 *   desde la vista previa no guarda; solo quien maneja Costos, con la función prendida.
 */

import { inflateRawSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Lo que contesta la base al guardar (`null`: anduvo). */
const rpc = vi.hoisted(() => ({ error: null as { code?: string; message?: string } | null }))

vi.mock('@/lib/supabase/server', async () => {
  const { fake, fakeClient } = await import('./tex-mensajeria-kit')
  return {
    createClient: async () => {
      const client = fakeClient(fake.db, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
      return {
        ...client,
        rpc: async (name: string, args: Record<string, unknown>) => {
          const result = await client.rpc(name, args)
          return rpc.error ? { data: null, error: rpc.error } : result
        },
      }
    },
  }
})
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => {
    throw new Error('service_role en la planilla')
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const access = vi.hoisted(() => ({ role: 'owner' as string, costs: true, admin: false }))

vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'HUB',
      slug: 'hub',
      feature_flags: { costs: access.costs },
    },
    role: access.role,
    permissions: factoryPermissions(access.role),
    isPlatformAdmin: access.admin,
    user: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
  })),
}))

import { revalidatePath } from 'next/cache'
import {
  EXAMPLE_PREFIX,
  isExampleName,
  parseSheetKind,
  parseSheetQty,
  parseSheetUnit,
  RECIPE_SHEET_COLUMNS,
  type RecipeSheetCatalog,
  type RecipesSheetPlan,
  readRecipesSheet,
  recipeNameKey,
  recipesSheetFileName,
  recipesSheetFingerprint,
  recipesSheetPayload,
  recipesWorkbook,
  unitFromText,
} from '@/lib/costs/sheet'
import { applyRecipesSheet, previewRecipesSheet } from '@/lib/costs/sheet-actions'
import {
  type CostItem,
  type MenuProduct,
  NO_EQUIV,
  type Recipe,
  type RecipeLine,
  type RecipeProduct,
  type Unit,
} from '@/lib/costs/types'
import { openTable } from '@/lib/imports/detect'
import type { Cell } from '@/lib/imports/types'
import { buildXlsx } from '@/lib/xlsx/write'
import { factoryPermissions } from './_permissions'
import { FakeDb, type FakeRow, fake } from './tex-mensajeria-kit'

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`

const I = {
  tomate: id(1),
  muzza: id(2),
  harina: id(3),
  carne: id(4),
  pan: id(5),
  aros: id(6),
  oregano: id(7),
  cheddar: id(8),
}
const R = { salsa: id(21), aros: id(22), pizza: id(23), burger: id(24), noche: id(25) }
const M = { pizza: id(41), media: id(42), burger: id(43), noche: id(44), fugazza: id(45) }

const item = (itemId: string, name: string, over: Partial<CostItem> = {}): CostItem => ({
  id: itemId,
  code: null,
  name,
  unit: 'kg',
  packLabel: null,
  packSize: null,
  supplierId: null,
  supplierName: null,
  active: true,
  ...over,
})

let lineSeq = 0
const line = (
  label: string,
  target: { item?: string; recipe?: string } | null,
  qty: number | null,
  unit: Unit | null,
  over: Partial<RecipeLine> = {},
): RecipeLine => {
  lineSeq += 1
  return {
    id: id(1000 + lineSeq),
    position: lineSeq,
    itemId: target?.item ?? null,
    subRecipeId: target?.recipe ?? null,
    label,
    qty,
    unit,
    qtyText: null,
    note: null,
    noCost: false,
    ...over,
  }
}

const recipe = (
  recipeId: string,
  name: string,
  lines: RecipeLine[],
  over: Partial<Recipe> = {},
): Recipe => ({
  id: recipeId,
  kind: 'dish',
  name,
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

const menuItem = (
  menuId: string,
  name: string,
  position: number,
  over: Partial<MenuProduct> = {},
): MenuProduct => ({
  id: menuId,
  name,
  category: 'Comida',
  group: null,
  priceCents: 1_000_000,
  active: true,
  posOnly: false,
  position,
  ...over,
})

/**
 * Un fichero chico con lo que complica: un insumo y una preparación que se llaman igual («Aros de cebolla», como en
 * HUB), un renglón con el texto del papel («Salsa de pizza (B4)»), uno que apunta a un insumo dado de baja, uno sin
 * vincular y uno que no suma costo.
 */
function seed(): { catalog: RecipeSheetCatalog; menu: MenuProduct[] } {
  // Los mismos ids de renglón cada vez: dos lecturas de la misma base tienen que dar lo mismo.
  lineSeq = 0
  const items = [
    item(I.tomate, 'Tomate triturado', { code: 'INS-001' }),
    item(I.muzza, 'Muzzarella', { code: 'INS-002' }),
    item(I.harina, 'Harina 000'),
    item(I.carne, 'Carne molida'),
    item(I.pan, 'Pan de hamburguesa', { unit: 'unidad' }),
    item(I.aros, 'Aros de cebolla'),
    item(I.oregano, 'Orégano', { active: false }),
    item(I.cheddar, 'Queso cheddar (barra)'),
  ]
  const recipes = [
    recipe(R.aros, 'Aros de cebolla', [line('Harina', { item: I.harina }, 200, 'g')], {
      kind: 'prep',
      yieldQty: 1,
      yieldUnit: 'kg',
    }),
    recipe(
      R.burger,
      'Hamburguesa doble',
      [
        line('Medallón de carne', { item: I.carne }, 240, 'g'),
        line('Pan', { item: I.pan }, 1, 'u'),
        // El comprado y el casero: los dos se llaman «Aros de cebolla».
        line('Aros comprados', { item: I.aros }, 3, 'u'),
        line('Aros caseros', { recipe: R.aros }, 50, 'g'),
      ],
      { category: 'Hamburguesas' },
    ),
    recipe(R.noche, 'Noche coreana', [line('Carne', { item: I.carne }, 5, 'kg')], {
      kind: 'event',
      yieldQty: 40,
    }),
    recipe(
      R.pizza,
      'Pizza muzzarella',
      [
        line('Salsa de pizza (B4)', { recipe: R.salsa }, 150, 'g'),
        line('Mozzarella', { item: I.muzza }, 350, 'g', {
          note: 'rallada',
          qtyText: '2 puñados',
        }),
        line('Orégano seco', { item: I.oregano }, 2, 'g'),
        line('Albahaca fresca', null, 4, 'u'),
      ],
      {
        category: 'Pizzas',
        description: 'La de siempre',
        yieldLabel: 'pizza entera',
        steps: ['Estirar', 'Hornear'],
        notes: 'Horno a 300 °C',
        equiv: { ...NO_EQUIV, gPerU: 480 },
      },
    ),
    recipe(
      R.salsa,
      'Salsa de tomate',
      [
        line('Tomate', { item: I.tomate }, 2, 'kg'),
        line('Sal', null, null, null, { noCost: true }),
      ],
      { kind: 'prep', yieldQty: 2, yieldUnit: 'kg', category: 'Salsas' },
    ),
  ]
  const products: RecipeProduct[] = [
    { menuItemId: M.pizza, recipeId: R.pizza, portions: 1 },
    { menuItemId: M.media, recipeId: R.pizza, portions: 0.5 },
    { menuItemId: M.burger, recipeId: R.burger, portions: 1 },
    { menuItemId: M.noche, recipeId: R.noche, portions: 1 },
  ]
  const menu = [
    menuItem(M.pizza, 'Pizza muzzarella', 1),
    menuItem(M.media, 'Media muzzarella', 2),
    menuItem(M.burger, 'Hamburguesa doble', 3),
    menuItem(M.noche, 'E-Noche coreana', 4, { posOnly: true }),
    menuItem(M.fugazza, 'Fugazza', 5),
  ]
  return { catalog: { items, recipes, products }, menu }
}

const inflate = (data: Uint8Array) => new Uint8Array(inflateRawSync(data))

/** La planilla como la baja el bar: el `.xlsx` de verdad, abierto como lo abre la subida. */
async function downloaded(input: {
  catalog: RecipeSheetCatalog
  menu: MenuProduct[]
}): Promise<Cell[][]> {
  const bytes = buildXlsx(
    recipesWorkbook({ ...input, barName: 'HUB', downloadedAt: '21/12/2026 18:54' }),
  )
  const opened = await openTable({ bytes, fileName: 'fichas-hub.xlsx', inflateRaw: inflate })
  if (!opened.ok) throw new Error(opened.issue.code)
  return opened.table.rows
}

const TITLES = RECIPE_SHEET_COLUMNS.map((c) => c.title)
const col = (title: string) => {
  const index = TITLES.indexOf(title)
  if (index < 0) throw new Error(`no hay columna ${title}`)
  return index
}

/** Una fila de la planilla, por título. */
function row(cells: Record<string, Cell>): Cell[] {
  const out: Cell[] = TITLES.map(() => null)
  for (const [title, value] of Object.entries(cells)) out[col(title)] = value
  return out
}

/** Una planilla escrita a mano: los títulos y esas filas. */
function sheet(...rows: Array<Record<string, Cell>>): Cell[][] {
  return [TITLES, ...rows.map(row)]
}

/** Las filas de esa ficha en una planilla bajada. */
function rowsOf(rows: Cell[][], name: string): Cell[][] {
  const found = rows.filter((r) => r[col('Ficha')] === name)
  if (found.length === 0) throw new Error(`no está ${name}`)
  return found
}

/** Cambia una celda de la fila de esa ficha que tiene ese ingrediente. */
function edit(rows: Cell[][], name: string, ingredient: string, title: string, value: Cell): void {
  const found = rowsOf(rows, name).find((r) => r[col('Ingrediente')] === ingredient)
  if (!found) throw new Error(`${name} no lleva ${ingredient}`)
  while (found.length <= col(title)) found.push(null)
  found[col(title)] = value
}

/** Cambia un dato de la ficha en todas sus filas. */
function editAll(rows: Cell[][], name: string, title: string, value: Cell): void {
  for (const r of rowsOf(rows, name)) {
    while (r.length <= col(title)) r.push(null)
    r[col(title)] = value
  }
}

const newIds = () => {
  let n = 0
  return () => id(900 + ++n)
}

const changesOf = (plan: RecipesSheetPlan) => plan.updates.map((u) => [u.name, [...u.changes]])

describe('ida y vuelta', () => {
  it('bajarla y subirla sin tocar nada no cambia nada', async () => {
    const input = seed()
    const plan = readRecipesSheet(await downloaded(input), input)
    expect(plan).toMatchObject({
      noColumns: false,
      missing: [],
      rows: 12,
      creates: [],
      updates: [],
      same: 5,
      problems: [],
      skipped: 0,
      warnings: [],
      unlinked: [],
      notInSheet: 0,
      examples: 0,
      split: 0,
      reordered: 0,
      order: [],
    })
    expect(recipesSheetPayload(plan, newIds())).toEqual([])
  })

  it('el libro: preparaciones, platos y eventos, por nombre, con los datos de la ficha en cada fila', async () => {
    const input = seed()
    const rows = await downloaded(input)
    expect(rows[0]).toEqual([
      'Ficha',
      'Tipo',
      'Rinde',
      'Unidad del rinde',
      'Se vende como',
      'Categoría',
      'Ingrediente',
      'Cantidad',
      'Unidad',
      'Aclaración',
    ])
    expect(rows.slice(1).map((r) => [r[0], r[1], r[6]])).toEqual([
      ['Aros de cebolla', 'Preparación', 'Harina 000'],
      ['Salsa de tomate', 'Preparación', 'Tomate triturado'],
      ['Salsa de tomate', 'Preparación', 'Sal'],
      ['Hamburguesa doble', 'Plato', 'Carne molida'],
      ['Hamburguesa doble', 'Plato', 'Pan de hamburguesa'],
      ['Hamburguesa doble', 'Plato', 'Aros de cebolla'],
      ['Hamburguesa doble', 'Plato', 'Aros de cebolla'],
      // El nombre de hoy de la preparación y del insumo (aunque esté dado de baja), no la etiqueta vieja.
      ['Pizza muzzarella', 'Plato', 'Salsa de tomate'],
      ['Pizza muzzarella', 'Plato', 'Muzzarella'],
      ['Pizza muzzarella', 'Plato', 'Orégano'],
      ['Pizza muzzarella', 'Plato', 'Albahaca fresca'],
      ['Noche coreana', 'Evento', 'Carne molida'],
    ])
    expect(rows[9]).toEqual([
      'Pizza muzzarella',
      'Plato',
      1,
      'porciones',
      'Pizza muzzarella; Media muzzarella',
      'Pizzas',
      'Muzzarella',
      350,
      'g',
      'rallada',
    ])
    expect(rows[2]?.slice(0, 6)).toEqual([
      'Salsa de tomate',
      'Preparación',
      2,
      'kg',
      null,
      'Salsas',
    ])
    expect(rows[12]?.slice(0, 5)).toEqual([
      'Noche coreana',
      'Evento',
      40,
      'personas',
      'E-Noche coreana',
    ])
  })

  it('las hojas: «Cómo usarla» y las listas ocultas; Tipo y Unidad no dejan escribir otra cosa', () => {
    const sheets = recipesWorkbook({ ...seed(), barName: 'HUB', downloadedAt: 'x' })
    expect(sheets.map((s) => [s.name, s.hidden ?? false])).toEqual([
      ['Fichas', false],
      ['Cómo usarla', false],
      ['Listas', true],
    ])
    expect(sheets[0]?.validations?.map((v) => [v.range, v.source.range, v.strict])).toEqual([
      ['B2:B1000', 'A2:A4', true],
      ['D2:D1000', 'C2:C8', false],
      // Un ingrediente que HUB no conoce se puede escribir igual.
      ['G2:G1000', 'D2:D9', false],
      ['I2:I1000', 'B2:B6', true],
    ])
    const lists = sheets[2]?.rows ?? []
    expect(lists[0]?.map((c) => (c !== null && typeof c === 'object' ? c.value : c))).toEqual([
      'Tipos',
      'Unidades',
      'Rinde en',
      'Ingredientes',
    ])
    // Las preparaciones y los insumos activos, una vez cada nombre.
    expect(lists.slice(1).map((r) => r[3])).toEqual([
      'Aros de cebolla',
      'Carne molida',
      'Harina 000',
      'Muzzarella',
      'Pan de hamburguesa',
      'Queso cheddar (barra)',
      'Salsa de tomate',
      'Tomate triturado',
    ])
    expect(lists.slice(1, 4).map((r) => r[0])).toEqual(['Plato', 'Preparación', 'Evento'])
    expect(lists.slice(1, 6).map((r) => r[1])).toEqual(['g', 'kg', 'ml', 'L', 'u'])
  })

  it('el nombre del archivo', () => {
    expect(recipesSheetFileName('hub', '2026-12-21')).toBe('fichas-hub-2026-12-21.xlsx')
    expect(recipesSheetFileName('Demo Bar/1', '2026-12-21')).toBe(
      'fichas-demo-bar-1-2026-12-21.xlsx',
    )
  })
})

/** Suma filas al final de esa ficha (las filas de una ficha van juntas). */
function addTo(rows: Cell[][], name: string, ...cells: Array<Record<string, Cell>>): void {
  let last = -1
  rows.forEach((r, index) => {
    if (r[col('Ficha')] === name) last = index
  })
  if (last < 0) throw new Error(`no está ${name}`)
  rows.splice(last + 1, 0, ...cells.map((c) => row({ Ficha: name, ...c })))
}

/** Saca la fila de ese ingrediente. */
function drop(rows: Cell[][], name: string, ingredient: string): void {
  const index = rows.findIndex(
    (r) => r[col('Ficha')] === name && r[col('Ingrediente')] === ingredient,
  )
  if (index < 0) throw new Error(`${name} no lleva ${ingredient}`)
  rows.splice(index, 1)
}

/** Las filas sin esa columna (una planilla que no la trae). */
function without(rows: Cell[][], title: string): Cell[][] {
  return rows.map((r) => r.filter((_, index) => index !== col(title)))
}

describe('una ficha nueva', () => {
  // HUB, 21/12/2026: las botellas de la barra están desactivadas en Compras (no se cuentan ni se piden) y tienen su
  // precio en Costos. En la planilla valen como ingrediente; lo que el bar dejó de comprar (sin precio), no.
  it('un insumo desactivado en Compras vale como ingrediente si Costos le tiene precio', async () => {
    const input = seed()
    const rows = await downloaded(input)
    rows.push(
      row({
        Ficha: 'Fugazza',
        Tipo: 'plato',
        Rinde: 8,
        'Unidad del rinde': 'Porciones',
        Ingrediente: 'Orégano',
        Cantidad: 5,
        Unidad: 'g',
      }),
    )
    const without = readRecipesSheet(rows, input)
    expect(without.unlinked.map((u) => u.text)).toEqual(['Orégano'])

    const priced = {
      ...input,
      catalog: {
        ...input.catalog,
        costs: [
          {
            itemId: I.oregano,
            priceCents: 1_110_500,
            packQty: 1,
            contentQty: 120,
            contentUnit: 'g' as const,
            yieldPct: 100,
            equiv: NO_EQUIV,
            pricedOn: '2026-01-31',
            needsReview: true,
            source: 'import' as const,
            note: null,
          },
        ],
      },
    }
    const plan = readRecipesSheet(rows, priced)
    expect(plan.unlinked).toEqual([])
    expect(plan.problems).toEqual([])
    expect(recipesSheetPayload(plan, newIds())[0]?.lines).toMatchObject([
      { item_id: I.oregano, label: 'Orégano', qty: 5, unit: 'g' },
    ])
  })

  it('se arma con lo que dice la planilla; cada ingrediente se busca por nombre o por código', async () => {
    const input = seed()
    const rows = await downloaded(input)
    rows.push(
      row({
        Ficha: 'Fugazza',
        Tipo: 'plato',
        Rinde: 8,
        'Unidad del rinde': 'Porciones',
        'Se vende como': 'fugazza',
        Categoría: 'Pizzas',
        Ingrediente: 'salsa de tomate',
        Cantidad: 150,
        Unidad: 'gr',
      }),
      // Una celda «Ficha» vacía sigue la ficha de arriba.
      row({ Ingrediente: 'INS-002', Cantidad: '0,35', Unidad: 'Kilos', Aclaración: 'en fetas' }),
      row({ Ficha: 'FUGAZZA', Ingrediente: 'Cebolla', Cantidad: 2, Unidad: 'u' }),
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 5, updates: [], problems: [], warnings: [], rows: 15 })
    expect(plan.creates).toHaveLength(1)
    expect(plan.creates[0]).toMatchObject({
      key: 'fugazza',
      line: 14,
      name: 'Fugazza',
      detail: 'Plato · rinde 8 porciones · 3 ingredientes · se vende como «Fugazza» · Pizzas',
    })
    expect(plan.unlinked).toEqual([
      {
        line: 16,
        recipe: 'Fugazza',
        text: 'Cebolla',
        suggestion: 'Aros de cebolla',
        reason: 'unknown',
      },
    ])
    expect(plan.order).toEqual(['n:fugazza'])

    const payload = recipesSheetPayload(plan, newIds())
    expect(payload).toEqual([
      {
        new_id: id(901),
        kind: 'dish',
        name: 'Fugazza',
        category: 'Pizzas',
        description: null,
        yield_qty: 8,
        yield_unit: 'u',
        yield_label: null,
        g_per_u: null,
        ml_per_u: null,
        kg_per_l: null,
        steps: [],
        notes: null,
        lines: [
          {
            item_id: null,
            sub_recipe_id: R.salsa,
            label: 'salsa de tomate',
            qty: 150,
            unit: 'g',
            qty_text: null,
            note: null,
            no_cost: false,
          },
          {
            item_id: I.muzza,
            sub_recipe_id: null,
            // Por código: el renglón se llama como el insumo.
            label: 'Muzzarella',
            qty: 0.35,
            unit: 'kg',
            qty_text: null,
            note: 'en fetas',
            no_cost: false,
          },
          {
            item_id: null,
            sub_recipe_id: null,
            label: 'Cebolla',
            qty: 2,
            unit: 'u',
            qty_text: null,
            note: null,
            no_cost: false,
          },
        ],
        products: [{ menu_item_id: M.fugazza, portions: 1 }],
      },
    ])
    expect(payload[0]).not.toHaveProperty('id')
  })

  it('sin Tipo es un plato y sin Rinde rinde 1; a una preparación sin rinde se le avisa', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        { Ficha: 'Tostado', Ingrediente: 'Muzzarella', Cantidad: 40, Unidad: 'g' },
        { Ficha: 'Chimichurri', Tipo: 'Preparación', Ingrediente: 'Orégano fresco' },
      ),
      input,
    )
    expect(plan.problems).toEqual([])
    expect(plan.creates.map((c) => [c.name, c.detail])).toEqual([
      ['Tostado', 'Plato · rinde 1 porción · 1 ingrediente'],
      ['Chimichurri', 'Preparación · rinde 1 u · 1 ingrediente'],
    ])
    expect(plan.warnings).toEqual([
      {
        line: 3,
        recipe: 'Chimichurri',
        text: 'No dice cuánto rinde: queda en 1\u00a0u. Completalo para que el costo por kilo o por litro dé bien.',
      },
    ])
    // El insumo dado de baja no se ofrece para algo nuevo.
    expect(plan.unlinked).toEqual([
      {
        line: 3,
        recipe: 'Chimichurri',
        text: 'Orégano fresco',
        suggestion: null,
        reason: 'unknown',
      },
    ])
    // Las preparaciones se guardan primero.
    expect(plan.order).toEqual(['n:chimichurri', 'n:tostado'])
    expect(plan.notInSheet).toBe(5)
  })

  it('una preparación nueva que lleva un plato de la misma planilla: se guarda antes y el plato apunta a su id', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        // El plato está arriba de las preparaciones que lleva.
        {
          Ficha: 'Papas con cheddar',
          Tipo: 'Plato',
          Ingrediente: 'Salsa cheddar',
          Cantidad: 80,
          Unidad: 'ml',
        },
        {
          Ficha: 'Papas con cheddar',
          Ingrediente: 'Base de quesos (B7)',
          Cantidad: 10,
          Unidad: 'g',
        },
        {
          Ficha: 'Salsa cheddar',
          Tipo: 'prep',
          Rinde: '1,5',
          'Unidad del rinde': 'lts',
          Ingrediente: 'Queso cheddar (barra)',
          Cantidad: 500,
          Unidad: 'g',
        },
        { Ficha: 'Salsa cheddar', Ingrediente: 'base de quesos', Cantidad: 100, Unidad: 'g' },
        {
          Ficha: 'Base de quesos',
          Tipo: 'Preparación',
          Rinde: 2,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Muzzarella',
          Cantidad: 1,
          Unidad: 'kg',
        },
      ),
      input,
    )
    expect(plan.problems).toEqual([])
    expect(plan.unlinked).toEqual([])
    expect(plan.creates.map((c) => c.key)).toEqual([
      'papas con cheddar',
      'salsa cheddar',
      'base de quesos',
    ])
    // Lo que va adentro de otra, antes: la base, la salsa que la lleva y recién después el plato.
    expect(plan.order).toEqual(['n:base de quesos', 'n:salsa cheddar', 'n:papas con cheddar'])

    const payload = recipesSheetPayload(plan, newIds())
    expect(payload.map((r) => [r.name, r.kind, r.new_id])).toEqual([
      ['Base de quesos', 'prep', id(903)],
      ['Salsa cheddar', 'prep', id(902)],
      ['Papas con cheddar', 'dish', id(901)],
    ])
    expect(payload[1]).toMatchObject({ yield_qty: 1.5, yield_unit: 'L' })
    expect(payload[1]?.lines.map((l) => [l.label, l.item_id, l.sub_recipe_id])).toEqual([
      ['Queso cheddar (barra)', I.cheddar, null],
      ['base de quesos', null, id(903)],
    ])
    expect(payload[2]?.lines.map((l) => [l.label, l.item_id, l.sub_recipe_id])).toEqual([
      ['Salsa cheddar', null, id(902)],
      // «(B7)» es la referencia del papel: es la «Base de quesos».
      ['Base de quesos (B7)', null, id(903)],
    ])
  })
})

describe('una ficha que cambia', () => {
  it('los ingredientes pasan a ser los de la planilla y lo que la planilla no trae no se toca', async () => {
    const input = seed()
    const rows = await downloaded(input)
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', '400')
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Aclaración', null)
    drop(rows, 'Pizza muzzarella', 'Albahaca fresca')
    addTo(
      rows,
      'Pizza muzzarella',
      { Ingrediente: 'Harina 000', Cantidad: 5, Unidad: 'g' },
      { Ingrediente: 'Aceitunas', Cantidad: 4, Unidad: 'u' },
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 4, creates: [], problems: [], warnings: [] })
    expect(changesOf(plan)).toEqual([
      [
        'Pizza muzzarella',
        [
          '5 ingredientes (tenía 4)',
          'Muzzarella: 400\u00a0g (era 350\u00a0g)',
          'Muzzarella: queda sin aclaración',
          'se agrega Harina 000 (5\u00a0g)',
          'se agrega Aceitunas (4\u00a0u)',
          'se saca Albahaca fresca',
        ],
      ],
    ])
    expect(plan.unlinked).toEqual([
      {
        line: 13,
        recipe: 'Pizza muzzarella',
        text: 'Aceitunas',
        suggestion: null,
        reason: 'unknown',
      },
    ])

    const [saved] = recipesSheetPayload(plan, newIds())
    expect(saved).toMatchObject({
      id: R.pizza,
      kind: 'dish',
      name: 'Pizza muzzarella',
      category: 'Pizzas',
      // Nada de esto está en la planilla: queda como estaba.
      description: 'La de siempre',
      yield_qty: 1,
      yield_unit: 'u',
      yield_label: 'pizza entera',
      g_per_u: 480,
      ml_per_u: null,
      kg_per_l: null,
      steps: ['Estirar', 'Hornear'],
      notes: 'Horno a 300 °C',
      products: [
        { menu_item_id: M.pizza, portions: 1 },
        { menu_item_id: M.media, portions: 0.5 },
      ],
    })
    expect(saved).not.toHaveProperty('new_id')
    expect(saved).not.toHaveProperty('expected_updated_at')
    expect(saved?.lines).toEqual([
      // Los renglones que no se tocaron siguen con el texto del papel y con a qué apuntaban.
      {
        item_id: null,
        sub_recipe_id: R.salsa,
        label: 'Salsa de pizza (B4)',
        qty: 150,
        unit: 'g',
        qty_text: null,
        note: null,
        no_cost: false,
      },
      {
        item_id: I.muzza,
        sub_recipe_id: null,
        label: 'Mozzarella',
        qty: 400,
        unit: 'g',
        // «2 puñados» era la cantidad de antes, como la decía el papel: con otra cantidad ya no vale.
        qty_text: null,
        note: null,
        no_cost: false,
      },
      {
        item_id: I.oregano,
        sub_recipe_id: null,
        label: 'Orégano seco',
        qty: 2,
        unit: 'g',
        qty_text: null,
        note: null,
        no_cost: false,
      },
      {
        item_id: I.harina,
        sub_recipe_id: null,
        label: 'Harina 000',
        qty: 5,
        unit: 'g',
        qty_text: null,
        note: null,
        no_cost: false,
      },
      {
        item_id: null,
        sub_recipe_id: null,
        label: 'Aceitunas',
        qty: 4,
        unit: 'u',
        qty_text: null,
        note: null,
        no_cost: false,
      },
    ])
  })

  it('la cantidad como la dice el papel («2 puñados») se conserva solo si la cantidad y la unidad quedan iguales', async () => {
    /** El renglón de la muzzarella de la pizza, como va a la base después de ese cambio. */
    const muzzaWith = async (title: string, value: Cell) => {
      const input = seed()
      const rows = await downloaded(input)
      edit(rows, 'Pizza muzzarella', 'Muzzarella', title, value)
      const plan = readRecipesSheet(rows, input)
      const [saved] = recipesSheetPayload(plan, newIds())
      const muzza = saved?.lines.find((l) => l.item_id === I.muzza)
      return muzza ? [muzza.qty, muzza.unit, muzza.qty_text, muzza.note] : plan.same
    }
    // Cambia otra cosa del renglón: la cantidad sigue siendo la del papel.
    expect(await muzzaWith('Aclaración', 'en fetas')).toEqual([350, 'g', '2 puñados', 'en fetas'])
    // Cambia la cantidad, o la unidad: el texto viejo quedaría al lado de un número que ya no es el suyo.
    expect(await muzzaWith('Cantidad', 400)).toEqual([400, 'g', null, 'rallada'])
    expect(await muzzaWith('Unidad', 'kg')).toEqual([350, 'kg', null, 'rallada'])
    expect(await muzzaWith('Cantidad', null)).toEqual([null, 'g', null, 'rallada'])
    // La misma cantidad escrita de otra forma no es un cambio: las cinco fichas quedan igual.
    expect(await muzzaWith('Cantidad', '350,0')).toBe(5)
    expect(await muzzaWith('Unidad', 'Gramos')).toBe(5)
  })

  it('con el texto del papel en el Ingrediente también: si cambia la cantidad, no queda la vieja', () => {
    const input = seed()
    const plan = readRecipesSheet(
      [
        ['Ficha', 'Ingrediente', 'Cantidad', 'Unidad'],
        ['Pizza muzzarella', 'Salsa de pizza', 150, 'g'],
        // «Mozzarella» es como lo dice el papel (en HUB apunta a la Muzzarella), con otra cantidad.
        ['Pizza muzzarella', 'mozzarella', 380, 'g'],
        ['Pizza muzzarella', 'Orégano seco', 2, 'g'],
        ['Pizza muzzarella', 'Albahaca fresca', 4, 'u'],
      ],
      input,
    )
    expect(changesOf(plan)).toEqual([
      ['Pizza muzzarella', ['Muzzarella: 380\u00a0g (era 350\u00a0g)']],
    ])
    expect(recipesSheetPayload(plan, newIds())[0]?.lines[1]).toMatchObject({
      item_id: I.muzza,
      label: 'Mozzarella',
      qty: 380,
      qty_text: null,
      // La columna Aclaración no vino: queda la que tenía.
      note: 'rallada',
    })
  })

  it('el rinde, la categoría y el tipo', async () => {
    const input = seed()
    const rows = await downloaded(input)
    editAll(rows, 'Salsa de tomate', 'Rinde', 3)
    editAll(rows, 'Salsa de tomate', 'Categoría', null)
    editAll(rows, 'Aros de cebolla', 'Rinde', 30)
    editAll(rows, 'Aros de cebolla', 'Unidad del rinde', 'unidades')
    editAll(rows, 'Aros de cebolla', 'Categoría', 'Fritos')
    editAll(rows, 'Noche coreana', 'Tipo', 'plato')
    editAll(rows, 'Noche coreana', 'Rinde', '60')
    editAll(rows, 'Noche coreana', 'Unidad del rinde', 'porciones')
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 2, creates: [], problems: [], warnings: [], unlinked: [] })
    expect(changesOf(plan)).toEqual([
      ['Aros de cebolla', ['rinde 30 u (era 1\u00a0kg)', 'categoría «Fritos» (no tenía)']],
      [
        'Salsa de tomate',
        ['rinde 3\u00a0kg (era 2\u00a0kg)', 'queda sin categoría (era «Salsas»)'],
      ],
      ['Noche coreana', ['pasa a ser Plato (era Evento)', 'rinde 60 porciones (era 40 personas)']],
    ])
    // Las preparaciones, antes que lo que se vende.
    expect(plan.order).toEqual([`r:${R.aros}`, `r:${R.salsa}`, `r:${R.noche}`])
  })

  it('una columna que no viene no se toca', () => {
    const input = seed()
    const plan = readRecipesSheet(
      [
        ['Ficha', 'Ingrediente'],
        ['Pizza muzzarella', 'Muzzarella'],
        ['Pizza muzzarella', 'Salsa de tomate'],
        ['Pizza muzzarella', 'Tomate triturado'],
      ],
      input,
    )
    expect(plan.missing).toEqual([
      'Tipo',
      'Rinde',
      'Unidad del rinde',
      'Se vende como',
      'Categoría',
      'Cantidad',
      'Unidad',
      'Aclaración',
    ])
    expect(plan.notInSheet).toBe(4)
    expect(changesOf(plan)).toEqual([
      [
        'Pizza muzzarella',
        [
          '3 ingredientes (tenía 4)',
          'se agrega Tomate triturado',
          'se saca Orégano',
          'se saca Albahaca fresca',
        ],
      ],
    ])
    // La planilla trae la muzzarella antes que la salsa: el orden que ya tenía la ficha no se toca.
    expect(plan.reordered).toBe(1)
    const [saved] = recipesSheetPayload(plan, newIds())
    expect(saved).toMatchObject({
      kind: 'dish',
      category: 'Pizzas',
      yield_qty: 1,
      products: [
        { menu_item_id: M.pizza, portions: 1 },
        { menu_item_id: M.media, portions: 0.5 },
      ],
    })
    // La cantidad, la unidad y la aclaración de los que siguen son las que tenían.
    expect(saved?.lines.map((l) => [l.label, l.qty, l.unit, l.note, l.qty_text])).toEqual([
      ['Salsa de pizza (B4)', 150, 'g', null, null],
      ['Mozzarella', 350, 'g', 'rallada', '2 puñados'],
      ['Tomate triturado', null, null, null, null],
    ])
  })

  it('sin la columna Ingrediente, los ingredientes quedan como están', () => {
    const input = seed()
    const plan = readRecipesSheet(
      [
        ['Ficha', 'Categoría'],
        ['Pizza muzzarella', 'Pizzas a la piedra'],
        ['Hamburguesa doble', 'Hamburguesas'],
      ],
      input,
    )
    expect(plan.same).toBe(1)
    expect(changesOf(plan)).toEqual([
      ['Pizza muzzarella', ['categoría «Pizzas a la piedra» (era «Pizzas»)']],
    ])
    const [saved] = recipesSheetPayload(plan, newIds())
    expect(saved?.lines.map((l) => l.label)).toEqual([
      'Salsa de pizza (B4)',
      'Mozzarella',
      'Orégano seco',
      'Albahaca fresca',
    ])
  })

  it('el dato de la ficha es el de la primera fila que lo trae; si otra dice otra cosa, se avisa', async () => {
    const input = seed()
    const rows = await downloaded(input)
    const second = rowsOf(rows, 'Pizza muzzarella')[1]
    if (second) second[col('Rinde')] = 8
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 5, updates: [], problems: [] })
    expect(plan.warnings).toEqual([
      {
        line: 10,
        recipe: 'Pizza muzzarella',
        text: 'Rinde: acá dice «8» y en la fila 9, «1». Vale el de la fila 9: si lo querías cambiar, cambialo ahí.',
      },
    ])
  })

  it('borrar las filas de una ficha no la borra: queda como está', async () => {
    const input = seed()
    const rows = (await downloaded(input)).filter((r) => r[0] !== 'Noche coreana')
    expect(readRecipesSheet(rows, input)).toMatchObject({
      same: 4,
      updates: [],
      creates: [],
      notInSheet: 1,
    })
  })

  it('se reconoce por el nombre, sin importar mayúsculas ni tildes; lo que va entre paréntesis cuenta', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        { Ficha: 'PIZZA  Muzzarélla', Ingrediente: 'Muzzarella', Cantidad: 350, Unidad: 'g' },
        {
          Ficha: 'Hamburguesa doble (copia)',
          Ingrediente: 'Carne molida',
          Cantidad: 360,
          Unidad: 'g',
        },
      ),
      input,
    )
    expect(plan.problems).toEqual([])
    // El nombre no se cambia desde la planilla: vale el de HUB.
    expect(plan.updates.map((u) => [u.recipeId, u.name])).toEqual([[R.pizza, 'Pizza muzzarella']])
    // «(copia)» es otra ficha: no pisa la «Hamburguesa doble».
    expect(plan.creates.map((c) => [c.key, c.name])).toEqual([
      ['hamburguesa doble copia', 'Hamburguesa doble (copia)'],
    ])
    expect(recipeNameKey('Hamburguesa doble (copia)')).not.toBe(recipeNameKey('Hamburguesa doble'))
    expect(recipeNameKey('  PIZZA  Muzzarélla ')).toBe(recipeNameKey('Pizza muzzarella'))
  })
})

describe('a qué apunta cada ingrediente', () => {
  it('con el mismo nombre, primero la preparación y después el insumo', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet({ Ficha: 'Picada', Ingrediente: 'aros de cebolla', Cantidad: 100, Unidad: 'g' }),
      input,
    )
    expect(plan.creates[0]?.next.lines[0]?.target).toEqual({ kind: 'recipe', id: R.aros })
  })

  it('lo que no se encuentra se carga sin vincular, con el parecido que se sugiere', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        { Ficha: 'Tostado', Ingrediente: 'Mozarela', Cantidad: 40, Unidad: 'g' },
        { Ficha: 'Tostado', Ingrediente: 'Pan de miga', Cantidad: 2, Unidad: 'u' },
        { Ficha: 'Tostado', Ingrediente: 'Manteca', Cantidad: 5, Unidad: 'g' },
      ),
      input,
    )
    // No es un problema: la ficha se carga igual.
    expect(plan.problems).toEqual([])
    expect(plan.creates).toHaveLength(1)
    expect(plan.unlinked).toEqual([
      { line: 2, recipe: 'Tostado', text: 'Mozarela', suggestion: 'Muzzarella', reason: 'unknown' },
      {
        line: 3,
        recipe: 'Tostado',
        text: 'Pan de miga',
        suggestion: 'Pan de hamburguesa',
        reason: 'unknown',
      },
      { line: 4, recipe: 'Tostado', text: 'Manteca', suggestion: null, reason: 'unknown' },
    ])
    // Nunca se vincula solo con el parecido.
    const [saved] = recipesSheetPayload(plan, newIds())
    expect(saved?.lines.map((l) => [l.label, l.item_id, l.sub_recipe_id, l.qty, l.unit])).toEqual([
      ['Mozarela', null, null, 40, 'g'],
      ['Pan de miga', null, null, 2, 'u'],
      ['Manteca', null, null, 5, 'g'],
    ])
  })

  it('el parecido es lo único caro: guardar lo saltea (la huella es la misma) y con cientos de textos va a los que más se repiten', () => {
    const input = seed()
    const rows = sheet(
      { Ficha: 'Tostado', Ingrediente: 'Mozarela', Cantidad: 40, Unidad: 'g' },
      { Ficha: 'Tostado', Ingrediente: 'Manteca', Cantidad: 5, Unidad: 'g' },
    )
    const seen = readRecipesSheet(rows, input)
    const saving = readRecipesSheet(rows, { ...input, suggestions: false })
    expect(seen.unlinked.map((u) => u.suggestion)).toEqual(['Muzzarella', null])
    expect(saving.unlinked).toEqual(seen.unlinked.map((u) => ({ ...u, suggestion: null })))
    expect(recipesSheetFingerprint(saving)).toBe(recipesSheetFingerprint(seen))
    expect(recipesSheetPayload(saving, newIds())).toEqual(recipesSheetPayload(seen, newIds()))

    // 250 textos distintos que se parecen a la Muzzarella; el último está en dos fichas.
    const many = sheet(
      ...Array.from({ length: 250 }, (_, n) => ({
        Ficha: `Grande ${Math.floor(n / 100)}`,
        Ingrediente: `Mozarela ${n}`,
      })),
      { Ficha: 'Otra', Ingrediente: 'Mozarela 249' },
    )
    const plan = readRecipesSheet(many, input)
    expect(plan.problems).toEqual([])
    expect(plan.unlinked).toHaveLength(251)
    // Se le busca a 200 textos: primero al que más se repite, después por orden de aparición.
    expect(plan.unlinked.filter((u) => u.suggestion === 'Muzzarella')).toHaveLength(201)
    expect(plan.unlinked.filter((u) => u.text === 'Mozarela 249').map((u) => u.suggestion)).toEqual(
      ['Muzzarella', 'Muzzarella'],
    )
    expect(plan.unlinked.find((u) => u.text === 'Mozarela 198')?.suggestion).toBe('Muzzarella')
    expect(plan.unlinked.find((u) => u.text === 'Mozarela 199')?.suggestion).toBeNull()
  })

  it('la referencia del papel entre paréntesis no cuenta; dos variantes entre paréntesis no se confunden', () => {
    const input = seed()
    const medallon = id(31)
    const clasica = id(32)
    const picante = id(33)
    input.catalog.recipes.push(
      recipe(medallon, 'Medallón de carne', [], { kind: 'prep', yieldUnit: 'kg' }),
      recipe(clasica, 'Lactonesa (clásica)', [], { kind: 'prep', yieldUnit: 'kg' }),
      recipe(picante, 'Lactonesa (picante)', [], { kind: 'prep', yieldUnit: 'kg' }),
    )
    const plan = readRecipesSheet(
      sheet(
        { Ficha: 'Burger', Ingrediente: 'Medallón de carne (B2)', Cantidad: 2, Unidad: 'u' },
        { Ficha: 'Burger', Ingrediente: 'Lactonesa (picante)', Cantidad: 20, Unidad: 'g' },
        { Ficha: 'Burger', Ingrediente: 'Lactonesa (de ajo)', Cantidad: 20, Unidad: 'g' },
        { Ficha: 'Burger', Ingrediente: 'Lactonesa', Cantidad: 20, Unidad: 'g' },
        { Ficha: 'Burger', Ingrediente: 'queso cheddar', Cantidad: 40, Unidad: 'g' },
      ),
      input,
    )
    expect(plan.creates[0]?.next.lines.map((l) => l.target)).toEqual([
      { kind: 'recipe', id: medallon },
      { kind: 'recipe', id: picante },
      // «(de ajo)» no es ni la clásica ni la picante.
      null,
      // «Lactonesa» a secas puede ser cualquiera de las dos: no se elige.
      null,
      { kind: 'item', id: I.cheddar },
    ])
    expect(plan.unlinked.map((u) => [u.text, u.reason])).toEqual([
      ['Lactonesa (de ajo)', 'unknown'],
      ['Lactonesa', 'ambiguous'],
    ])
  })

  it('una planilla propia, con los textos del papel, no rompe lo que HUB ya tenía vinculado', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Pizza muzzarella',
          Tipo: 'Plato',
          Rinde: 1,
          'Unidad del rinde': 'porciones',
          'Se vende como': 'Pizza muzzarella; Media muzzarella',
          Categoría: 'Pizzas',
          Ingrediente: 'salsa de pizza',
          Cantidad: 150,
          Unidad: 'g',
        },
        {
          Ficha: 'Pizza muzzarella',
          Ingrediente: 'MOZZARELLA',
          Cantidad: 350,
          Unidad: 'g',
          Aclaración: 'rallada',
        },
        { Ficha: 'Pizza muzzarella', Ingrediente: 'Orégano seco', Cantidad: 2, Unidad: 'g' },
        { Ficha: 'Pizza muzzarella', Ingrediente: 'Albahaca fresca', Cantidad: 4, Unidad: 'u' },
      ),
      input,
    )
    // «Salsa de pizza (B4)» sigue yendo a la Salsa de tomate; «Mozzarella», a la Muzzarella.
    expect(plan).toMatchObject({ same: 1, updates: [], creates: [], problems: [], unlinked: [] })
  })

  it('un plato no va adentro de otra ficha: queda sin vincular, y se dice por qué', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet({ Ficha: 'Menú del día', Ingrediente: 'Pizza muzzarella', Cantidad: 1, Unidad: 'u' }),
      input,
    )
    expect(plan.creates[0]?.next.lines[0]?.target).toBeNull()
    expect(plan.unlinked).toMatchObject([{ text: 'Pizza muzzarella', reason: 'sold' }])
  })

  it('lo que no suma costo sigue sin sumar, aunque se escriba distinto', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Salsa de tomate',
          Tipo: 'Preparación',
          Rinde: 2,
          'Unidad del rinde': 'kg',
          Categoría: 'Salsas',
          Ingrediente: 'Tomate triturado',
          Cantidad: 2,
          Unidad: 'kg',
        },
        { Ficha: 'Salsa de tomate', Ingrediente: 'sal (a gusto)' },
      ),
      input,
    )
    expect(changesOf(plan)).toEqual([['Salsa de tomate', ['«Sal» ahora dice «sal (a gusto)»']]])
    expect(plan.updates[0]?.next.lines[1]).toMatchObject({
      label: 'sal (a gusto)',
      target: null,
      noCost: true,
    })
    expect(plan.unlinked).toEqual([])
  })
})

describe('con qué producto de la carta se vende', () => {
  it('si la columna no vino, los productos quedan como estaban', async () => {
    const input = seed()
    const rows = without(await downloaded(input), 'Se vende como')
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ missing: ['Se vende como'], same: 5, updates: [] })
  })

  it('si vino, la lista de la planilla reemplaza a la de la ficha; los que siguen conservan sus porciones', async () => {
    const input = seed()
    const rows = await downloaded(input)
    editAll(rows, 'Pizza muzzarella', 'Se vende como', 'media muzzarella; Fugazza')
    editAll(rows, 'Hamburguesa doble', 'Se vende como', null)
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 3, warnings: [], problems: [] })
    expect(changesOf(plan)).toEqual([
      ['Hamburguesa doble', ['ya no se vende como «Hamburguesa doble»']],
      [
        'Pizza muzzarella',
        [
          'ahora se vende como «Media muzzarella» y «Fugazza» (antes: «Pizza muzzarella» y «Media muzzarella»)',
        ],
      ],
    ])
    const payload = recipesSheetPayload(plan, newIds())
    expect(payload.map((r) => [r.name, r.products])).toEqual([
      ['Hamburguesa doble', []],
      [
        'Pizza muzzarella',
        [
          // La media sigue llevando media pizza; el nuevo va con 1.
          { menu_item_id: M.media, portions: 0.5 },
          { menu_item_id: M.fugazza, portions: 1 },
        ],
      ],
    ])
  })

  it('un producto que no está en la carta es un aviso: la ficha se carga sin ese', async () => {
    const input = seed()
    const rows = await downloaded(input)
    editAll(
      rows,
      'Pizza muzzarella',
      'Se vende como',
      'Pizza muzzarella; Media muzzarella; Calzone',
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 5, updates: [], problems: [] })
    expect(plan.warnings).toEqual([
      {
        line: 9,
        recipe: 'Pizza muzzarella',
        text: '«Calzone» no está en la carta: la ficha se carga sin ese producto.',
      },
    ])
  })

  it('un producto, una sola ficha: si dos lo piden, queda en la que ya lo tenía', async () => {
    const input = seed()
    const rows = await downloaded(input)
    editAll(rows, 'Noche coreana', 'Se vende como', 'E-Noche coreana; Hamburguesa doble')
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 5, updates: [] })
    expect(plan.warnings).toEqual([
      {
        line: 13,
        recipe: 'Noche coreana',
        text: '«Hamburguesa doble» ya se vende con la ficha «Hamburguesa doble» de esta planilla: queda en esa.',
      },
    ])
  })

  it('si la ficha que lo tenía no está en la planilla, pasa a la nueva y se dice', async () => {
    const input = seed()
    const rows = (await downloaded(input)).filter((r) => r[0] !== 'Hamburguesa doble')
    editAll(rows, 'Noche coreana', 'Se vende como', 'E-Noche coreana; Hamburguesa doble')
    const plan = readRecipesSheet(rows, input)
    expect(changesOf(plan)).toEqual([
      [
        'Noche coreana',
        [
          'ahora se vende como «Hamburguesa doble» y «E-Noche coreana» (antes: «E-Noche coreana»)',
          '«Hamburguesa doble» hoy está en la ficha «Hamburguesa doble»: pasa a esta',
        ],
      ],
    ])
    expect(plan.updates[0]?.next.products).toEqual([
      { menuItemId: M.burger, name: 'Hamburguesa doble', portions: 1, movedFrom: R.burger },
      { menuItemId: M.noche, name: 'E-Noche coreana', portions: 1, movedFrom: null },
    ])
  })

  it('una preparación no se vende sola', async () => {
    const input = seed()
    const rows = await downloaded(input)
    editAll(rows, 'Salsa de tomate', 'Se vende como', 'Fugazza')
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ same: 5, updates: [] })
    expect(plan.warnings).toEqual([
      {
        line: 3,
        recipe: 'Salsa de tomate',
        text: 'Una preparación no se vende sola: lo que dice «Se vende como» no se usa.',
      },
    ])
  })
})

describe('los problemas', () => {
  it('cada fila dice qué tiene; la ficha con un problema no se carga y las demás sí', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        { Ingrediente: 'Muzzarella', Cantidad: 1, Unidad: 'kg' },
        { Ficha: 'Uno', Tipo: 'Postre', Ingrediente: 'Muzzarella', Cantidad: 1, Unidad: 'kg' },
        { Ficha: 'Dos', Ingrediente: 'Muzzarella', Cantidad: 'un poco', Unidad: 'g' },
        { Ficha: 'Dos', Ingrediente: 'Harina 000', Cantidad: 2, Unidad: 'cucharadas' },
        {
          Ficha: 'Tres',
          Tipo: 'Plato',
          Rinde: 2,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Muzzarella',
          Cantidad: 1,
          Unidad: 'kg',
        },
        { Ficha: 'Cuatro', Rinde: 0, Ingrediente: 'Muzzarella' },
        { Ficha: 'Uno', Ingrediente: 'Harina 000' },
        { Ficha: 'x'.repeat(101), Ingrediente: 'Muzzarella' },
        { Ficha: 'Cinco', Cantidad: 3, Unidad: 'g' },
        { Ficha: 'Seis', Ingrediente: 'Muzzarella', Cantidad: '1.500', Unidad: 'g' },
        { Ficha: 'Siete', Tipo: 'Evento', 'Unidad del rinde': 'litros', Ingrediente: 'Muzzarella' },
        { Ficha: 'Buena', Ingrediente: 'Muzzarella', Cantidad: 1, Unidad: 'kg' },
      ),
      input,
    )
    expect(plan.problems).toEqual([
      {
        line: 2,
        recipe: '',
        reasons: [
          'Falta el nombre de la ficha: arriba de esta fila no hay ninguna. Escribilo en la columna «Ficha».',
        ],
      },
      {
        line: 3,
        recipe: 'Uno',
        reasons: [
          'Esta ficha sigue más abajo, en la fila 8: juntá todas sus filas, una abajo de la otra.',
          'Tipo: «Postre» no es uno. Poné Plato, Preparación o Evento.',
        ],
      },
      { line: 4, recipe: 'Dos', reasons: ['Cantidad: «un poco» no es un número.'] },
      {
        line: 5,
        recipe: 'Dos',
        reasons: ['Unidad: «cucharadas» no es una unidad. Poné g, kg, ml, L o u (unidades).'],
      },
      {
        line: 6,
        recipe: 'Tres',
        reasons: [
          'Unidad del rinde: un plato rinde en porciones (dice «kg»). Si es un lote que usan otras fichas, poné Preparación en Tipo.',
        ],
      },
      { line: 7, recipe: 'Cuatro', reasons: ['Rinde: tiene que ser más que cero.'] },
      {
        line: 8,
        recipe: 'Uno',
        reasons: [
          'Esta ficha ya está más arriba, en la fila 3: juntá todas sus filas, una abajo de la otra.',
        ],
      },
      {
        line: 9,
        recipe: 'x'.repeat(101),
        reasons: ['El nombre de la ficha va hasta 100 letras.'],
      },
      { line: 10, recipe: 'Cinco', reasons: ['Falta el ingrediente.'] },
      {
        line: 11,
        recipe: 'Seis',
        reasons: [
          'Cantidad: «1.500» se puede leer de dos formas. Escribilo sin el punto (1500) o con coma (1,5).',
        ],
      },
      {
        line: 12,
        recipe: 'Siete',
        reasons: ['Unidad del rinde: un evento rinde en personas (dice «L»).'],
      },
    ])
    expect(plan.skipped).toBe(9)
    expect(plan.creates.map((c) => c.name)).toEqual(['Buena'])
    expect(plan.order).toEqual(['n:buena'])
  })

  it('una ficha repetida en dos lugares: la segunda es el problema, y la de arriba tampoco se carga', async () => {
    const input = seed()
    const rows = await downloaded(input)
    edit(rows, 'Aros de cebolla', 'Harina 000', 'Cantidad', 250)
    rows.push(
      row({ Ficha: 'aros de cebolla', Ingrediente: 'Muzzarella', Cantidad: 1, Unidad: 'kg' }),
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan.problems).toEqual([
      {
        line: 2,
        recipe: 'Aros de cebolla',
        reasons: [
          'Esta ficha sigue más abajo, en la fila 14: juntá todas sus filas, una abajo de la otra.',
        ],
      },
      {
        line: 14,
        recipe: 'aros de cebolla',
        reasons: [
          'Esta ficha ya está más arriba, en la fila 2: juntá todas sus filas, una abajo de la otra.',
        ],
      },
    ])
    // Con las filas repartidas no se sabe si la ficha está entera: no se guarda ninguna de las dos partes.
    expect(plan).toMatchObject({
      updates: [],
      creates: [],
      same: 4,
      split: 1,
      skipped: 2,
      order: [],
    })
  })

  it('una planilla que quedó ordenada por otra columna no desarma ninguna ficha', async () => {
    const input = seed()
    const [titles, ...data] = await downloaded(input)
    const byIngredient = (a: Cell[], b: Cell[]) =>
      String(a[col('Ingrediente')] ?? '').localeCompare(String(b[col('Ingrediente')] ?? ''), 'es')
    const byRecipe = (a: Cell[], b: Cell[]) =>
      String(a[col('Ficha')] ?? '').localeCompare(String(b[col('Ficha')] ?? ''), 'es')

    // Ordenada por Ingrediente y subida así: las fichas quedan repartidas, y no se carga ninguna a medias.
    const sorted = [titles ?? [], ...[...data].sort(byIngredient)]
    const scattered = readRecipesSheet(sorted, input)
    expect(scattered).toMatchObject({ updates: [], creates: [], order: [] })
    expect(scattered.split).toBe(3)
    expect(scattered.same).toBe(2)
    expect(recipesSheetPayload(scattered, newIds())).toEqual([])
    expect(scattered.problems.every((p) => /más abajo|más arriba/.test(p.reasons.join(' ')))).toBe(
      true,
    )

    // Vuelta a ordenar por Ficha (cada ficha con sus ingredientes por orden alfabético): no cambia nada, ni el orden.
    const regrouped = [titles ?? [], ...[...data].sort(byIngredient).sort(byRecipe)]
    const plan = readRecipesSheet(regrouped, input)
    expect(plan).toMatchObject({
      same: 5,
      updates: [],
      creates: [],
      problems: [],
      split: 0,
      order: [],
    })
    // La hamburguesa, la pizza y la salsa vinieron en otro orden: se dejan como están en HUB.
    expect(plan.reordered).toBe(3)
  })

  it('lo nuevo queda donde se escribió; si la ficha vino en otro orden, queda como en HUB y lo nuevo va al final', async () => {
    const input = seed()
    const rows = await downloaded(input)
    // Una fila nueva en el medio de la pizza, sin mover las demás.
    const at = rows.findIndex((r) => r[col('Ingrediente')] === 'Orégano')
    rows.splice(
      at,
      0,
      row({ Ficha: 'Pizza muzzarella', Ingrediente: 'Harina 000', Cantidad: 5, Unidad: 'g' }),
    )
    const inPlace = readRecipesSheet(rows, input)
    expect(inPlace.reordered).toBe(0)
    expect(inPlace.updates[0]?.next.lines.map((l) => l.label)).toEqual([
      'Salsa de pizza (B4)',
      'Mozzarella',
      'Harina 000',
      'Orégano seco',
      'Albahaca fresca',
    ])

    // La misma planilla con las filas de la pizza al revés.
    const pizza = rows.filter((r) => r[col('Ficha')] === 'Pizza muzzarella').reverse()
    const others = rows.filter((r) => r[col('Ficha')] !== 'Pizza muzzarella')
    const reversed = readRecipesSheet([...others, ...pizza], input)
    expect(reversed.reordered).toBe(1)
    expect(changesOf(reversed)).toEqual([
      ['Pizza muzzarella', ['5 ingredientes (tenía 4)', 'se agrega Harina 000 (5\u00a0g)']],
    ])
    expect(reversed.updates[0]?.next.lines.map((l) => l.label)).toEqual([
      'Salsa de pizza (B4)',
      'Mozzarella',
      'Orégano seco',
      'Albahaca fresca',
      'Harina 000',
    ])
  })

  it('más de 120 ingredientes', () => {
    const input = seed()
    const many = Array.from({ length: 121 }, (_, n) => ({
      Ficha: 'Enorme',
      Ingrediente: `Cosa ${n + 1}`,
    }))
    const plan = readRecipesSheet(sheet(...many), input)
    expect(plan.creates).toEqual([])
    expect(plan.problems).toEqual([
      {
        line: 2,
        recipe: 'Enorme',
        reasons: ['Tiene 121 ingredientes: una ficha lleva hasta 120.'],
      },
    ])
  })

  it('una ficha no puede llevarse a sí misma; si hay un insumo que se llama igual, es ese', () => {
    const chimi = {
      Ficha: 'Chimichurri',
      Tipo: 'Preparación',
      Rinde: 1,
      'Unidad del rinde': 'kg',
      Ingrediente: 'Chimichurri',
      Cantidad: 10,
      Unidad: 'g',
    }
    const input = seed()
    const alone = readRecipesSheet(sheet(chimi), input)
    expect(alone.creates).toEqual([])
    expect(alone.problems).toEqual([
      {
        line: 2,
        recipe: 'Chimichurri',
        reasons: ['«Chimichurri» es esta misma ficha, y una ficha no puede llevarse a sí misma.'],
      },
    ])

    // El «Chimichurri» que se compra hecho, adentro del que se prepara.
    const bought = id(9)
    input.catalog.items.push(item(bought, 'Chimichurri'))
    const withItem = readRecipesSheet(sheet(chimi), input)
    expect(withItem.problems).toEqual([])
    expect(withItem.creates[0]?.next.lines[0]?.target).toEqual({ kind: 'item', id: bought })
  })

  it('en una ficha de HUB, el ingrediente con su mismo nombre es el insumo', async () => {
    const input = seed()
    const rows = await downloaded(input)
    addTo(rows, 'Aros de cebolla', { Ingrediente: 'Aros de cebolla', Cantidad: 1, Unidad: 'kg' })
    const plan = readRecipesSheet(rows, input)
    expect(plan.problems).toEqual([])
    expect(changesOf(plan)).toEqual([
      ['Aros de cebolla', ['2 ingredientes (tenía 1)', 'se agrega Aros de cebolla (1\u00a0kg)']],
    ])
    expect(plan.updates[0]?.next.lines[1]?.target).toEqual({ kind: 'item', id: I.aros })
  })

  it('un círculo entre preparaciones: ninguna de las dos se carga', async () => {
    const input = seed()
    const rows = await downloaded(input)
    addTo(rows, 'Salsa de tomate', { Ingrediente: 'Aros de cebolla', Cantidad: 10, Unidad: 'g' })
    addTo(rows, 'Aros de cebolla', { Ingrediente: 'Salsa de tomate', Cantidad: 10, Unidad: 'g' })
    const plan = readRecipesSheet(rows, input)
    expect(plan.problems).toEqual([
      {
        line: 2,
        recipe: 'Aros de cebolla',
        reasons: [
          'Se arma un círculo: «Aros de cebolla» lleva «Salsa de tomate», que lleva «Aros de cebolla». Una ficha no puede terminar llevándose a sí misma: sacá uno de esos ingredientes.',
        ],
      },
      {
        line: 4,
        recipe: 'Salsa de tomate',
        reasons: [
          'Se arma un círculo: «Salsa de tomate» lleva «Aros de cebolla», que lleva «Salsa de tomate». Una ficha no puede terminar llevándose a sí misma: sacá uno de esos ingredientes.',
        ],
      },
    ])
    // Las demás siguen como estaban: apuntan a las preparaciones de HUB, que no cambian.
    expect(plan).toMatchObject({ same: 3, updates: [], creates: [], skipped: 2, order: [] })
  })

  it('un círculo que se cierra por una ficha de HUB que no está en la planilla', () => {
    const input = seed()
    // En HUB, la salsa ya lleva los aros.
    input.catalog.recipes
      .find((r) => r.id === R.salsa)
      ?.lines.push(line('Aros', { recipe: R.aros }, 10, 'g'))
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Aros de cebolla',
          Tipo: 'Preparación',
          Rinde: 1,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Harina 000',
          Cantidad: 200,
          Unidad: 'g',
        },
        { Ficha: 'Aros de cebolla', Ingrediente: 'Salsa de tomate', Cantidad: 5, Unidad: 'g' },
      ),
      input,
    )
    expect(plan.updates).toEqual([])
    expect(plan.problems.map((p) => [p.line, p.recipe])).toEqual([[2, 'Aros de cebolla']])
    expect(plan.problems[0]?.reasons[0]).toMatch(
      /^Se arma un círculo: «Aros de cebolla» lleva «Salsa de tomate», que lleva «Aros de cebolla»\./,
    )
  })

  it('la ficha que se lleva a sí misma no arrastra a la que la lleva a ella', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Relleno',
          Tipo: 'Preparación',
          Rinde: 1,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Relleno',
          Cantidad: 1,
          Unidad: 'kg',
        },
        { Ficha: 'Relleno', Ingrediente: 'Masa', Cantidad: 1, Unidad: 'kg' },
        {
          Ficha: 'Masa',
          Tipo: 'Preparación',
          Rinde: 1,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Relleno',
          Cantidad: 100,
          Unidad: 'g',
        },
      ),
      input,
    )
    // El relleno no se carga; con eso ya no hay círculo, y la masa entra con «Relleno» sin vincular.
    expect(plan.problems).toEqual([
      {
        line: 2,
        recipe: 'Relleno',
        reasons: ['«Relleno» es esta misma ficha, y una ficha no puede llevarse a sí misma.'],
      },
    ])
    expect(plan.creates.map((c) => c.name)).toEqual(['Masa'])
    expect(plan.creates[0]?.next.lines[0]?.target).toBeNull()
    expect(plan.unlinked.map((u) => [u.recipe, u.text])).toEqual([['Masa', 'Relleno']])
  })

  it('si la preparación de la planilla tiene un problema, quien la lleva se carga igual', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Salsa nueva',
          Tipo: 'Preparación',
          Rinde: 1,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Tomate triturado',
          Cantidad: 'mucho',
          Unidad: 'kg',
        },
        { Ficha: 'Fideos', Ingrediente: 'Salsa nueva', Cantidad: 100, Unidad: 'g' },
        { Ficha: 'Fideos', Ingrediente: 'Salsa de tomate', Cantidad: 100, Unidad: 'g' },
        {
          Ficha: 'Salsa de tomate',
          Tipo: 'Preparación',
          Rinde: 'x',
          Ingrediente: 'Tomate triturado',
        },
      ),
      input,
    )
    expect(plan.problems.map((p) => [p.line, p.recipe, p.reasons])).toEqual([
      [2, 'Salsa nueva', ['Cantidad: «mucho» no es un número.']],
      [5, 'Salsa de tomate', ['Rinde: «x» no es un número.']],
    ])
    expect(plan.creates.map((c) => c.name)).toEqual(['Fideos'])
    expect(plan.creates[0]?.next.lines.map((l) => l.target)).toEqual([
      // La nueva no se carga: el renglón queda con su texto, para unirlo cuando esté.
      null,
      // La de HUB sigue estando, como estaba.
      { kind: 'recipe', id: R.salsa },
    ])
    expect(plan.unlinked.map((u) => u.text)).toEqual(['Salsa nueva'])
    expect(plan.order).toEqual(['n:fideos'])
    expect(recipesSheetPayload(plan, newIds())).toHaveLength(1)
  })

  it('sin fila de títulos', () => {
    const input = seed()
    expect(
      readRecipesSheet(
        [
          ['hola', 'chau'],
          ['1', '2'],
        ],
        input,
      ),
    ).toMatchObject({
      noColumns: true,
      rows: 0,
    })
    // La planilla de insumos no es la de fichas.
    expect(
      readRecipesSheet(
        [
          ['Código', 'Insumo', 'Unidad'],
          ['INS-001', 'Tomate', 'kg'],
        ],
        input,
      ).noColumns,
    ).toBe(true)
    expect(readRecipesSheet([], input).noColumns).toBe(true)
  })

  it('los títulos se buscan en las primeras filas y se leen aunque estén escritos de otra forma', () => {
    const input = seed()
    const plan = readRecipesSheet(
      [
        ['Recetas de HUB'],
        [],
        ['RECETA', 'insumo', 'CANT.', 'unidad', 'Observaciones'],
        ['Tostado', 'Muzzarella', '40', 'grs', 'en fetas'],
      ],
      input,
    )
    expect(plan.noColumns).toBe(false)
    expect(plan.creates[0]?.next.lines[0]).toMatchObject({
      row: 4,
      target: { kind: 'item', id: I.muzza },
      qty: 40,
      unit: 'g',
      note: 'en fetas',
    })
  })
})

describe('las celdas', () => {
  it('el tipo, con o sin tilde, en mayúsculas o abreviado', () => {
    expect(parseSheetKind('Plato')).toEqual({ ok: true, value: 'dish' })
    expect(parseSheetKind('PREPARACION')).toEqual({ ok: true, value: 'prep' })
    expect(parseSheetKind('preparación')).toEqual({ ok: true, value: 'prep' })
    expect(parseSheetKind('Prep.')).toEqual({ ok: true, value: 'prep' })
    expect(parseSheetKind('evento')).toEqual({ ok: true, value: 'event' })
    expect(parseSheetKind('')).toEqual({ ok: true, value: null })
    expect(parseSheetKind(null)).toEqual({ ok: true, value: null })
    expect(parseSheetKind('Postre').ok).toBe(false)
  })

  it('las unidades de siempre, escritas de cualquier forma', () => {
    const units = (words: string[]) => words.map((word) => unitFromText(word))
    expect(units(['g', 'G', 'gr', 'Grs.', 'gramos'])).toEqual(['g', 'g', 'g', 'g', 'g'])
    expect(units(['kg', 'KG', 'Kilo', 'kilos', 'Kg.'])).toEqual(['kg', 'kg', 'kg', 'kg', 'kg'])
    expect(units(['ml', 'ML', 'cc', 'c.c.'])).toEqual(['ml', 'ml', 'ml', 'ml'])
    expect(units(['L', 'l', 'lt', 'Lts', 'litro', 'Litros'])).toEqual([
      'L',
      'L',
      'L',
      'L',
      'L',
      'L',
    ])
    expect(units(['u', 'un', 'unidad', 'Unidades', 'porción', 'Porciones', 'personas'])).toEqual([
      'u',
      'u',
      'u',
      'u',
      'u',
      'u',
      'u',
    ])
    expect(units(['cucharada', 'taza', '', 'constructor'])).toEqual([null, null, null, null])
    expect(parseSheetUnit('Kg.', 'Unidad')).toEqual({ ok: true, value: 'kg' })
    expect(parseSheetUnit(null, 'Unidad')).toEqual({ ok: true, value: null })
    expect(parseSheetUnit('taza', 'Unidad')).toEqual({
      ok: false,
      reason: 'Unidad: «taza» no es una unidad. Poné g, kg, ml, L o u (unidades).',
    })
  })

  it('la cantidad: número de la celda, o texto con coma o con punto', () => {
    const qty = (cell: Cell) => {
      const parsed = parseSheetQty(cell, 'Cantidad')
      return parsed.ok ? parsed.value : parsed.reason
    }
    expect(qty(2.5)).toEqual({ value: 2.5, unit: null })
    expect(qty('2,5')).toEqual({ value: 2.5, unit: null })
    expect(qty('0.25')).toEqual({ value: 0.25, unit: null })
    expect(qty(' 150 ')).toEqual({ value: 150, unit: null })
    expect(qty(',5')).toEqual({ value: 0.5, unit: null })
    expect(qty(0)).toEqual({ value: 0, unit: null })
    expect(qty('')).toEqual({ value: null, unit: null })
    expect(qty(null)).toEqual({ value: null, unit: null })
    // Lo que deja Excel con una cuenta.
    expect(qty(0.1 + 0.2)).toEqual({ value: 0.3, unit: null })
    // La unidad pegada al número vale.
    expect(qty('150 g')).toEqual({ value: 150, unit: 'g' })
    expect(qty('1,5kg')).toEqual({ value: 1.5, unit: 'kg' })
    // «0.500» es medio; «1.500» puede ser mil quinientos: no se adivina.
    expect(qty('0.500')).toEqual({ value: 0.5, unit: null })
    expect(qty('1.500')).toMatch(/se puede leer de dos formas/)
    expect(qty('dos')).toBe('Cantidad: «dos» no es un número.')
    expect(qty('1.234,5')).toBe('Cantidad: «1.234,5» no es un número.')
    expect(qty('2 fetas')).toBe('Cantidad: «2 fetas» no es un número. La unidad va en su columna.')
    expect(qty(-1)).toBe('Cantidad: no puede ser menos que cero.')
    expect(qty('-2')).toBe('Cantidad: no puede ser menos que cero.')
    expect(qty(true)).toBe('Cantidad: «Sí» no es un número.')
    expect(qty(2_000_000)).toBe('Cantidad: es demasiado grande.')
  })

  it('la unidad pegada a la cantidad se usa si la columna Unidad está vacía; si dicen distinto, es un problema', () => {
    const input = seed()
    const plan = readRecipesSheet(
      sheet(
        { Ficha: 'Tostado', Ingrediente: 'Muzzarella', Cantidad: '40 g' },
        { Ficha: 'Otro', Ingrediente: 'Muzzarella', Cantidad: '40 g', Unidad: 'kg' },
      ),
      input,
    )
    expect(plan.creates[0]?.next.lines[0]).toMatchObject({ qty: 40, unit: 'g' })
    expect(plan.problems).toEqual([
      {
        line: 3,
        recipe: 'Otro',
        reasons: ['Cantidad dice «g» y Unidad dice «kg»: dejá la unidad en un solo lugar.'],
      },
    ])
  })
})

describe('las fichas de ejemplo', () => {
  it('sin fichas, la planilla baja con tres filas de muestra, que al subir se ignoran', async () => {
    const full = seed()
    const input = {
      catalog: { items: full.catalog.items, recipes: [], products: [] },
      menu: full.menu,
    }
    const rows = await downloaded(input)
    expect(rows.slice(1).map((r) => [r[0], r[1], r[6]])).toEqual([
      ['EJEMPLO · Salsa de tomate', 'Preparación', 'Tomate triturado'],
      ['EJEMPLO · Pizza muzzarella', 'Plato', 'EJEMPLO · Salsa de tomate'],
      ['EJEMPLO · Pizza muzzarella', 'Plato', 'Muzzarella'],
    ])
    expect(readRecipesSheet(rows, input)).toMatchObject({
      noColumns: false,
      rows: 3,
      examples: 2,
      creates: [],
      updates: [],
      problems: [],
      same: 0,
    })
    const help = recipesWorkbook({ ...input, barName: 'HUB', downloadedAt: 'x' })[1]
    expect(JSON.stringify(help?.rows)).toContain(EXAMPLE_PREFIX)

    // Lo que se escribe abajo sí se carga; una fila sin nombre bajo un ejemplo sigue siendo del ejemplo.
    rows.push(
      row({ Ingrediente: 'Sal', Cantidad: 1, Unidad: 'g' }),
      row({ Ficha: 'Tostado', Ingrediente: 'Muzzarella', Cantidad: 40, Unidad: 'g' }),
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan).toMatchObject({ rows: 5, examples: 2, problems: [] })
    expect(plan.creates.map((c) => c.name)).toEqual(['Tostado'])
  })

  it('con fichas, no baja ninguna de muestra', async () => {
    const rows = await downloaded(seed())
    expect(rows.some((r) => isExampleName(String(r[0] ?? '')))).toBe(false)
    expect(isExampleName('ejemplo · Algo')).toBe(true)
    expect(isExampleName('  EJEMPLO·Algo')).toBe(true)
    expect(isExampleName('Ejemplo de salsa')).toBe(false)
  })
})

describe('la huella', () => {
  it('es la misma para el mismo plan y cambia cuando cambia lo que se va a guardar', async () => {
    const input = seed()
    const rows = await downloaded(input)
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', 400)
    const first = recipesSheetFingerprint(readRecipesSheet(rows, input))
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(recipesSheetFingerprint(readRecipesSheet(rows, seed()))).toBe(first)

    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', 420)
    const second = recipesSheetFingerprint(readRecipesSheet(rows, input))
    expect(second).not.toBe(first)

    rows.push(row({ Ficha: 'Tostado', Ingrediente: 'Muzzarella', Cantidad: 40, Unidad: 'g' }))
    expect(recipesSheetFingerprint(readRecipesSheet(rows, input))).not.toBe(second)
  })

  it('también cambia si alguien tocó en HUB una ficha que la planilla cambia, y lo suyo no se pisa', async () => {
    const input = seed()
    const rows = await downloaded(input)
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', 400)
    const seen = readRecipesSheet(rows, input)

    // Mientras se miraba la vista previa, alguien le cambió las notas a la pizza.
    const later = seed()
    const pizza = later.catalog.recipes.find((r) => r.id === R.pizza)
    if (pizza) {
      pizza.notes = 'Horno a 320 °C'
      pizza.updatedAt = '2026-12-21T13:00:00Z'
    }
    const now = readRecipesSheet(rows, later)
    expect(changesOf(now)).toEqual(changesOf(seen))
    expect(recipesSheetFingerprint(now)).not.toBe(recipesSheetFingerprint(seen))
    expect(recipesSheetPayload(now, newIds())[0]?.notes).toBe('Horno a 320 °C')
  })

  it('y si alguien cambió una ficha que la planilla dejaba igual', async () => {
    const input = seed()
    const rows = await downloaded(input)
    const seen = readRecipesSheet(rows, input)
    const later = seed()
    const burger = later.catalog.recipes.find((r) => r.id === R.burger)
    const [meat] = burger?.lines ?? []
    if (meat) meat.qty = 300
    const now = readRecipesSheet(rows, later)
    // La planilla la devolvería a como estaba: se muestra antes de guardar.
    expect(changesOf(now)).toEqual([
      ['Hamburguesa doble', ['Carne molida: 240\u00a0g (era 300\u00a0g)']],
    ])
    expect(recipesSheetFingerprint(now)).not.toBe(recipesSheetFingerprint(seen))
  })
})

describe('el orden en que se guarda', () => {
  it('lo nuevo que va adentro de una ficha que cambia, antes que ella; los platos al final', async () => {
    const input = seed()
    const rows = await downloaded(input)
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', 300)
    addTo(rows, 'Salsa de tomate', { Ingrediente: 'Base de ajo', Cantidad: 20, Unidad: 'g' })
    rows.push(
      row({
        Ficha: 'Base de ajo',
        Tipo: 'Preparación',
        Rinde: 500,
        'Unidad del rinde': 'g',
        Ingrediente: 'Harina 000',
        Cantidad: 1,
        Unidad: 'kg',
      }),
    )
    const plan = readRecipesSheet(rows, input)
    expect(plan.problems).toEqual([])
    expect(plan.order).toEqual(['n:base de ajo', `r:${R.salsa}`, `r:${R.pizza}`])
    const payload = recipesSheetPayload(plan, newIds())
    expect(payload.map((r) => r.id ?? r.new_id)).toEqual([id(901), R.salsa, R.pizza])
    expect(payload[1]?.lines.at(-1)).toMatchObject({
      label: 'Base de ajo',
      sub_recipe_id: id(901),
      item_id: null,
    })
  })

  it('también cuando la cadena pasa por una ficha de HUB que no se guarda', () => {
    const input = seed()
    // En HUB, los aros llevan la salsa; la planilla trae una preparación nueva que lleva los aros, y cambia la salsa.
    input.catalog.recipes
      .find((r) => r.id === R.aros)
      ?.lines.push(line('Salsa', { recipe: R.salsa }, 10, 'g'))
    const plan = readRecipesSheet(
      sheet(
        {
          Ficha: 'Mix frito',
          Tipo: 'Preparación',
          Rinde: 1,
          'Unidad del rinde': 'kg',
          Ingrediente: 'Aros de cebolla',
          Cantidad: 500,
          Unidad: 'g',
        },
        {
          Ficha: 'Salsa de tomate',
          Tipo: 'Preparación',
          Rinde: 4,
          'Unidad del rinde': 'kg',
          Categoría: 'Salsas',
          Ingrediente: 'Tomate triturado',
          Cantidad: 2,
          Unidad: 'kg',
        },
        { Ficha: 'Salsa de tomate', Ingrediente: 'Sal' },
      ),
      input,
    )
    expect(plan.problems).toEqual([])
    expect(plan.order).toEqual([`r:${R.salsa}`, 'n:mix frito'])
  })
})

/** Un azar que se repite: la misma semilla da siempre el mismo fichero. */
function dice(seedValue: number) {
  let state = seedValue >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (max: number) => Math.floor(next() * max)
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T
  const chance = (p: number) => next() < p
  return { next, int, pick, chance }
}

/**
 * Un fichero armado al azar con todo lo que la base permite y complica: insumos con el mismo nombre, dados de baja,
 * una preparación que se llama como un insumo, nombres que solo cambian en una tilde o en lo que va entre paréntesis,
 * renglones sin vincular, que no suman costo o que apuntan a algo que ya no está, y productos de la carta repetidos.
 */
function randomBook(seedValue: number): { catalog: RecipeSheetCatalog; menu: MenuProduct[] } {
  const { int, pick, chance, next } = dice(seedValue)
  const words = ['Tomate', 'Queso', 'Harina', 'Salsa', 'Aceite', 'Pan', 'Carne', 'Cebolla', 'Ajo']
  const tails = [
    '',
    '',
    ' (barra)',
    ' (rallado)',
    ' triturado',
    ' 000',
    ' de campo',
    ' (B4)',
    ' casera',
  ]
  const units: Unit[] = ['kg', 'g', 'L', 'ml', 'u']
  const accents = (text: string) => (chance(0.15) ? text.replace('o', 'ó') : text)
  const maybe = <T>(value: T, p = 0.5): T | null => (chance(p) ? value : null)
  const amount = () =>
    pick([1, 2, 150, 0.35, 0.3333333333, 2.5, 1 / 3, 0, 1200, 0.1 + 0.2, 12.125] as const)

  const items: CostItem[] = Array.from({ length: 10 + int(12) }, (_, n) =>
    item(id(100 + n), accents(`${pick(words)}${pick(tails)}`), {
      code: chance(0.4) ? `INS-${String(n).padStart(3, '0')}` : null,
      active: !chance(0.15),
    }),
  )

  const names = new Set<string>()
  const recipes: Recipe[] = []
  const total = 6 + int(10)
  for (let n = 0; n < total; n++) {
    // A veces, el nombre de un insumo: la preparación casera de algo que también se compra.
    const base = chance(0.2) ? pick(items).name : `${pick(words)}${pick(tails)}`
    let name = chance(0.2) ? base.toUpperCase() : accents(base)
    // En la base, dos fichas activas no se llaman igual (sin mirar mayúsculas).
    while (names.has(name.toLowerCase())) name = `${name} (copia)`
    names.add(name.toLowerCase())
    const kind = pick(['dish', 'prep', 'prep', 'event'] as const)
    const lines: RecipeLine[] = Array.from({ length: int(8) }, () => {
      const roll = next()
      const target =
        roll < 0.45
          ? { item: pick(items).id }
          : roll < 0.65 && recipes.length > 0
            ? { recipe: pick(recipes).id }
            : roll < 0.72
              ? // Algo que ya no está: una ficha archivada, un insumo borrado.
                chance(0.5)
                ? { recipe: id(7000 + int(5)) }
                : { item: id(8000 + int(5)) }
              : null
      const label = chance(0.3)
        ? `${pick(words)}${pick(tails)} `
        : accents(`${pick(words)} del papel`)
      return line(label, target, maybe(amount(), 0.85), maybe(pick(units), 0.85), {
        note: maybe(pick(['rallada', 'en  cubos', 'a gusto\nsin pasarse']), 0.3),
        qtyText: maybe('2 fetas (40 g)', 0.2),
        noCost: target === null && chance(0.4),
      })
    })
    recipes.push(
      recipe(id(200 + n), name, lines, {
        kind,
        category: maybe(pick(['Pizzas', 'Salsas ', 'Para  compartir']), 0.6),
        yieldQty: pick([1, 2, 8, 0.75, 22, 1 / 3, 0.0000004]),
        yieldUnit: kind === 'prep' ? pick(units) : 'u',
        yieldLabel: maybe(pick(['bolas', 'pizza entera']), 0.3),
        equiv: { gPerU: maybe(90, 0.3), mlPerU: null, kgPerL: maybe(0.92, 0.2) },
        steps: chance(0.5) ? ['Mezclar', 'Cocinar'] : [],
        notes: maybe('Guardar en frío', 0.3),
        description: maybe('La de siempre', 0.3),
      }),
    )
  }

  const menu: MenuProduct[] = Array.from({ length: 6 + int(8) }, (_, n) =>
    menuItem(
      id(300 + n),
      pick(['Pizza', 'pizza', 'Burger; con papas', 'Tostado (grande)', 'Promo']),
      n,
      {
        active: !chance(0.2),
        posOnly: chance(0.2),
      },
    ),
  )
  // Un producto, una sola ficha (casi siempre de las que se venden).
  const products: RecipeProduct[] = menu.flatMap((product) => {
    if (recipes.length === 0 || chance(0.35)) return []
    return [
      { menuItemId: product.id, recipeId: pick(recipes).id, portions: pick([1, 0.5, 2, 0.25]) },
    ]
  })
  // Y uno que la carta que se lee no trae.
  if (recipes[0]) products.push({ menuItemId: id(399), recipeId: recipes[0].id, portions: 1 })
  return { catalog: { items, recipes, products }, menu }
}

describe('ida y vuelta, con cualquier fichero', () => {
  it('bajar y subir sin tocar nada nunca cambia nada', async () => {
    for (let seedValue = 1; seedValue <= 150; seedValue++) {
      const input = randomBook(seedValue)
      const plan = readRecipesSheet(await downloaded(input), input)
      const summary = {
        seed: seedValue,
        same: plan.same,
        creates: plan.creates.map((c) => c.name),
        updates: plan.updates.map((u) => [u.name, u.changes]),
        problems: plan.problems,
        warnings: plan.warnings,
        unlinked: plan.unlinked,
        notInSheet: plan.notInSheet,
      }
      expect(summary).toEqual({
        seed: seedValue,
        same: input.catalog.recipes.length,
        creates: [],
        updates: [],
        problems: [],
        warnings: [],
        unlinked: [],
        notInSheet: 0,
      })
      expect(recipesSheetPayload(plan, newIds())).toEqual([])
    }
  })

  it('y un cambio en una ficha solo toca esa ficha', async () => {
    for (let seedValue = 1; seedValue <= 60; seedValue++) {
      const input = randomBook(seedValue)
      const rows = await downloaded(input)
      const target = input.catalog.recipes.find((r) => r.lines.length > 0)
      if (!target) continue
      const first = rows.find((r) => r[col('Ficha')] === target.name)
      if (!first) throw new Error(`semilla ${seedValue}: no bajó ${target.name}`)
      first[col('Cantidad')] = 987
      const plan = readRecipesSheet(rows, input)
      expect([seedValue, plan.updates.map((u) => u.recipeId), plan.problems]).toEqual([
        seedValue,
        [target.id],
        [],
      ])
      expect(plan.same).toBe(input.catalog.recipes.length - 1)
      const payload = recipesSheetPayload(plan, newIds())
      expect(payload.map((r) => r.id)).toEqual([target.id])
      // Lo demás de la ficha va como estaba.
      expect(payload[0]).toMatchObject({
        name: target.name,
        kind: target.kind,
        description: target.description,
        steps: target.steps,
        notes: target.notes,
        yield_label: target.yieldLabel,
        g_per_u: target.equiv.gPerU,
        kg_per_l: target.equiv.kgPerL,
      })
      expect(
        payload[0]?.lines.map((l) => [l.item_id, l.sub_recipe_id, l.label, l.no_cost]),
      ).toEqual(target.lines.map((l) => [l.itemId, l.subRecipeId, l.label, l.noCost]))
    }
  })
})

/** El fichero de `seed()` como está en la base: lo que leen `getCostCatalog` y `getMenuProducts`. */
function tablesOf(input: {
  catalog: RecipeSheetCatalog
  menu: MenuProduct[]
}): Record<string, FakeRow[]> {
  const { catalog, menu } = input
  return {
    pur_items: catalog.items.map((i) => ({
      id: i.id,
      tenant_id: TENANT,
      code: i.code,
      name: i.name,
      unit: i.unit,
      pack_label: i.packLabel,
      pack_size: i.packSize,
      supplier_id: i.supplierId,
      active: i.active,
    })),
    pur_suppliers: [],
    cst_item_costs: [],
    cst_recipes: catalog.recipes.map((r) => ({
      id: r.id,
      tenant_id: TENANT,
      active: true,
      kind: r.kind,
      name: r.name,
      category: r.category,
      description: r.description,
      yield_qty: r.yieldQty,
      yield_unit: r.yieldUnit,
      yield_label: r.yieldLabel,
      g_per_u: r.equiv.gPerU,
      ml_per_u: r.equiv.mlPerU,
      kg_per_l: r.equiv.kgPerL,
      steps: r.steps,
      notes: r.notes,
      reviewed_at: r.reviewedAt,
      updated_at: r.updatedAt,
    })),
    cst_recipe_lines: catalog.recipes.flatMap((r) =>
      r.lines.map((l) => ({
        id: l.id,
        tenant_id: TENANT,
        recipe_id: r.id,
        position: l.position,
        item_id: l.itemId,
        sub_recipe_id: l.subRecipeId,
        label: l.label,
        qty: l.qty,
        unit: l.unit,
        qty_text: l.qtyText,
        note: l.note,
        no_cost: l.noCost,
      })),
    ),
    cst_recipe_products: catalog.products.map((p) => ({
      menu_item_id: p.menuItemId,
      tenant_id: TENANT,
      recipe_id: p.recipeId,
      portions: p.portions,
    })),
    cst_settings: [],
    menu_items: menu.map((m) => ({
      id: m.id,
      tenant_id: TENANT,
      name: m.name,
      category_id: null,
      price_cents: m.priceCents,
      position: m.position,
      active: m.active,
    })),
    menu_categories: [],
  }
}

function xlsxFile(rows: Cell[][], name = 'fichas-hub.xlsx'): File {
  const cells = rows.map((r) => r.map((c) => (typeof c === 'boolean' ? (c ? 'Sí' : 'No') : c)))
  const bytes = buildXlsx([{ name: 'Fichas', header: true, rows: cells }])
  return new File([bytes as Uint8Array<ArrayBuffer>], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

function form(file: File | null, fingerprint?: string, slug: string | null = 'hub'): FormData {
  const data = new FormData()
  if (slug !== null) data.set('slug', slug)
  if (file) data.set('file', file)
  if (fingerprint) data.set('fingerprint', fingerprint)
  return data
}

describe('subir y guardar', () => {
  beforeEach(() => {
    fake.db = new FakeDb(tablesOf(seed()))
    access.role = 'owner'
    access.costs = true
    access.admin = false
    rpc.error = null
    vi.mocked(revalidatePath).mockClear()
  })

  /** La planilla bajada, con una cantidad cambiada, una ficha nueva (con un ingrediente que HUB no conoce) y una con un problema. */
  async function editedFile(): Promise<File> {
    const rows = await downloaded(seed())
    edit(rows, 'Pizza muzzarella', 'Muzzarella', 'Cantidad', 400)
    rows.push(
      row({ Ficha: 'Tostado', Ingrediente: 'Muzzarella', Cantidad: 40, Unidad: 'g' }),
      row({ Ficha: 'Tostado', Ingrediente: 'Pan de miga', Cantidad: 2, Unidad: 'u' }),
      row({ Ficha: 'Rota', Ingrediente: 'Muzzarella', Cantidad: 'mucho', Unidad: 'g' }),
    )
    return xlsxFile(rows)
  }

  it('la vista previa lee la base de ese momento y no escribe nada', async () => {
    const result = await previewRecipesSheet(form(await editedFile()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview).toMatchObject({
      fileName: 'fichas-hub.xlsx',
      rows: 15,
      created: 1,
      updated: 1,
      same: 4,
      unlinkedLines: 1,
      unlinkedTexts: 1,
      warningCount: 0,
      problemCount: 1,
      skipped: 1,
      split: 0,
      reordered: 0,
      notInSheet: 0,
      examples: 0,
      missing: [],
      noColumns: false,
      blocked: null,
    })
    expect(result.preview.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(result.preview.creates).toEqual([
      {
        key: 'c-14',
        line: 14,
        name: 'Tostado',
        detail: 'Plato · rinde 1 porción · 2 ingredientes',
      },
    ])
    expect(result.preview.updates).toEqual([
      {
        key: 'u-9',
        line: 9,
        name: 'Pizza muzzarella',
        changes: ['Muzzarella: 400\u00a0g (era 350\u00a0g)'],
      },
    ])
    expect(result.preview.unlinked).toEqual([
      {
        key: 'unknown:pan de miga',
        text: 'Pan de miga',
        count: 1,
        recipes: ['Tostado'],
        recipeCount: 1,
        suggestion: 'Pan de hamburguesa',
        reason: 'unknown',
      },
    ])
    expect(result.preview.problems.map((p) => [p.line, p.recipe, p.reasons])).toEqual([
      [16, 'Rota', ['Cantidad: «mucho» no es un número.']],
    ])
    expect(fake.db.rpcs).toEqual([])
    expect(fake.db.writes).toEqual([])
  })

  it('guardar es una sola llamada a la base, con todo en orden', async () => {
    const file = await editedFile()
    const preview = await previewRecipesSheet(form(file))
    if (!preview.ok) throw new Error(preview.message)
    const result = await applyRecipesSheet(form(file, preview.preview.fingerprint))
    expect(result).toEqual({ ok: true, created: 1, updated: 1, skipped: 1, unlinked: 1 })

    // Nada se escribe tabla por tabla: entra todo o nada, en la función de la base.
    expect(fake.db.writes).toEqual([])
    expect(fake.db.rpcs).toHaveLength(1)
    const [call] = fake.db.rpcs
    expect(call?.name).toBe('cst_import_recipes')
    expect(Object.keys(call?.args ?? {}).sort()).toEqual(['p_recipes', 'p_tenant_id'])
    expect(call?.args.p_tenant_id).toBe(TENANT)
    const recipes = call?.args.p_recipes as Array<Record<string, unknown>>
    expect(recipes.map((r) => [r.name, r.kind])).toEqual([
      ['Tostado', 'dish'],
      ['Pizza muzzarella', 'dish'],
    ])
    expect(recipes[0]).not.toHaveProperty('id')
    expect(String(recipes[0]?.new_id)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(recipes[1]).toMatchObject({ id: R.pizza, notes: 'Horno a 300 °C' })
    expect(recipes[1]).not.toHaveProperty('new_id')
    expect(recipes[1]).not.toHaveProperty('expected_updated_at')
    expect(recipes[0]?.lines).toEqual([
      {
        item_id: I.muzza,
        sub_recipe_id: null,
        label: 'Muzzarella',
        qty: 40,
        unit: 'g',
        qty_text: null,
        note: null,
        no_cost: false,
      },
      {
        item_id: null,
        sub_recipe_id: null,
        label: 'Pan de miga',
        qty: 2,
        unit: 'u',
        qty_text: null,
        note: null,
        no_cost: false,
      },
    ])
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      ['/hub/compras', 'layout'],
      ['/hub/ganancia'],
    ])
  })

  it('si algo cambió desde la vista previa, no guarda y muestra lo nuevo', async () => {
    const file = await editedFile()
    const preview = await previewRecipesSheet(form(file))
    if (!preview.ok) throw new Error(preview.message)
    // Mientras tanto, alguien le cambió la cantidad a ese renglón desde la ficha.
    const muzza = fake.db
      .rows('cst_recipe_lines')
      .find((l) => l.recipe_id === R.pizza && l.item_id === I.muzza)
    if (muzza) muzza.qty = 380
    const result = await applyRecipesSheet(form(file, preview.preview.fingerprint))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toMatch(/cambió alguna ficha/)
    expect(result.preview?.updates[0]?.changes).toEqual(['Muzzarella: 400\u00a0g (era 380\u00a0g)'])
    expect(result.preview?.fingerprint).not.toBe(preview.preview.fingerprint)
    expect(fake.db.rpcs).toEqual([])
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('sin nada para guardar no llama a la base', async () => {
    const file = xlsxFile(await downloaded(seed()))
    const preview = await previewRecipesSheet(form(file))
    if (!preview.ok) throw new Error(preview.message)
    expect(preview.preview).toMatchObject({ same: 5, creates: [], updates: [] })
    const result = await applyRecipesSheet(form(file, preview.preview.fingerprint))
    expect(result).toEqual({ ok: true, created: 0, updated: 0, skipped: 0, unlinked: 0 })
    expect(fake.db.rpcs).toEqual([])
  })

  it('el pedido mal armado: sin huella, sin archivo, sin bar', async () => {
    const file = await editedFile()
    expect(await applyRecipesSheet(form(file))).toEqual({ ok: false, message: 'Pedido inválido.' })
    expect(await applyRecipesSheet(form(file, 'no-es-una-huella'))).toEqual({
      ok: false,
      message: 'Pedido inválido.',
    })
    expect(await previewRecipesSheet(form(file, undefined, null))).toEqual({
      ok: false,
      message: 'Pedido inválido.',
    })
    expect(await previewRecipesSheet(form(null))).toEqual({
      ok: false,
      message: 'Elegí la planilla con las fichas.',
    })
    expect(await previewRecipesSheet(form(new File([], 'vacio.xlsx')))).toEqual({
      ok: false,
      message: 'Elegí la planilla con las fichas.',
    })
    expect(fake.db.rpcs).toEqual([])
  })

  it('solo quien maneja Costos, con la función prendida (el superadmin pasa igual)', async () => {
    const file = await editedFile()
    access.role = 'kitchen'
    expect(await previewRecipesSheet(form(file))).toEqual({
      ok: false,
      message: 'Tu rol no edita las fichas.',
    })
    expect(await applyRecipesSheet(form(file, 'a'.repeat(64)))).toEqual({
      ok: false,
      message: 'Tu rol no edita las fichas.',
    })
    access.role = 'owner'
    access.costs = false
    expect(await previewRecipesSheet(form(file))).toEqual({
      ok: false,
      message: 'Tu rol no edita las fichas.',
    })
    access.admin = true
    expect((await previewRecipesSheet(form(file))).ok).toBe(true)
    expect(fake.db.rpcs).toEqual([])
  })

  it('un archivo que no es una planilla', async () => {
    const pdf = new File([new TextEncoder().encode('%PDF-1.4 hola')], 'fichas.pdf')
    expect(await previewRecipesSheet(form(pdf))).toEqual({
      ok: false,
      message: 'Es un PDF. Subí la planilla en Excel (.xlsx) o CSV.',
    })
    const other = await previewRecipesSheet(
      form(
        xlsxFile([
          ['hola', 'chau'],
          ['1', '2'],
        ]),
      ),
    )
    expect(other.ok && other.preview.noColumns).toBe(true)
    const long = xlsxFile([
      TITLES,
      ...Array.from({ length: 3020 }, (_, n) => row({ Ficha: `Ficha ${n}`, Ingrediente: 'Sal' })),
    ])
    const tooLong = await previewRecipesSheet(form(long))
    expect(tooLong.ok).toBe(false)
    expect(!tooLong.ok && tooLong.message).toMatch(/demasiadas filas: entran hasta 3\.000/)
  })

  it('también lee un CSV de Excel en castellano', async () => {
    const csv =
      '\uFEFFFicha;Tipo;Ingrediente;Cantidad;Unidad\r\nTostado;Plato;Muzzarella;0,04;kg\r\n;;Harina 000;1,5;kg\r\n'
    const file = new File([new TextEncoder().encode(csv)], 'fichas.csv', { type: 'text/csv' })
    const result = await previewRecipesSheet(form(file))
    expect(result.ok && result.preview.creates).toEqual([
      { key: 'c-2', line: 2, name: 'Tostado', detail: 'Plato · rinde 1 porción · 2 ingredientes' },
    ])
    expect(result.ok && result.preview.problems).toEqual([])
  })

  it('más de 400 fichas para guardar: se dice antes, y no se guarda', async () => {
    const many = xlsxFile([
      TITLES,
      ...Array.from({ length: 401 }, (_, n) =>
        row({ Ficha: `Ficha ${n + 1}`, Ingrediente: 'Muzzarella', Cantidad: 1, Unidad: 'g' }),
      ),
    ])
    const preview = await previewRecipesSheet(form(many))
    if (!preview.ok) throw new Error(preview.message)
    expect(preview.preview.created).toBe(401)
    // A la pantalla viajan las primeras 200 de cada lista; el número dice cuántas son.
    expect(preview.preview.creates).toHaveLength(200)
    expect(preview.preview.blocked).toBe(
      'La planilla trae 401 fichas para guardar y entran hasta 400 por vez. Partila en dos archivos (primero el de las preparaciones) y subilos uno por uno.',
    )
    const result = await applyRecipesSheet(form(many, preview.preview.fingerprint))
    expect(result).toEqual({ ok: false, message: preview.preview.blocked })
    expect(fake.db.rpcs).toEqual([])
  })

  it('el mismo ingrediente sin vincular en varias fichas se muestra una sola vez', async () => {
    const file = xlsxFile(
      sheet(
        { Ficha: 'Uno', Ingrediente: 'Mozarela', Cantidad: 1, Unidad: 'g' },
        { Ficha: 'Dos', Ingrediente: 'mozarela', Cantidad: 1, Unidad: 'g' },
        { Ficha: 'Dos', Ingrediente: 'Mozarela (rallada)', Cantidad: 1, Unidad: 'g' },
        { Ficha: 'Tres', Ingrediente: 'Manteca', Cantidad: 1, Unidad: 'g' },
      ),
    )
    const result = await previewRecipesSheet(form(file))
    expect(result.ok && result.preview.unlinked).toEqual([
      {
        key: 'unknown:mozarela',
        text: 'Mozarela',
        count: 3,
        recipes: ['Uno', 'Dos'],
        recipeCount: 2,
        suggestion: 'Muzzarella',
        reason: 'unknown',
      },
      {
        key: 'unknown:manteca',
        text: 'Manteca',
        count: 1,
        recipes: ['Tres'],
        recipeCount: 1,
        suggestion: null,
        reason: 'unknown',
      },
    ])
  })

  it('los errores de la base, dichos para quien sube; en el registro, solo códigos', async () => {
    const file = await editedFile()
    const preview = await previewRecipesSheet(form(file))
    if (!preview.ok) throw new Error(preview.message)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const save = async (error: { code?: string; message?: string }) => {
      rpc.error = error
      const result = await applyRecipesSheet(form(file, preview.preview.fingerprint))
      return result.ok ? 'guardó' : result.message
    }
    expect(
      await save({
        code: '23505',
        message: 'duplicate key value violates unique constraint "cst_recipes_name_uq"',
      }),
    ).toMatch(/^Ya hay una ficha con el nombre de una de las nuevas/)
    expect(await save({ code: 'P0001', message: 'recipe_cycle' })).toMatch(
      /termina llevándose a sí misma/,
    )
    expect(await save({ code: '23503', message: 'insert or update violates foreign key' })).toMatch(
      /^Un insumo o una preparación de la planilla ya no existe en HUB/,
    )
    expect(await save({ code: 'P0002', message: 'recipe_not_found' })).toMatch(
      /^Una de las fichas cambió o ya no existe en HUB/,
    )
    expect(await save({ code: '42501', message: 'forbidden' })).toBe('Tu rol no edita las fichas.')
    expect(await save({ code: 'XX000', message: 'Tostado: algo raro con Pan de miga' })).toBe(
      'No se pudo guardar. No cambió nada: probá de nuevo en un momento.',
    )
    // Cada intento falló sin dar nada por guardado.
    expect(revalidatePath).not.toHaveBeenCalled()
    // Ni el nombre de una ficha ni el texto del error de la base van al registro.
    const text = JSON.stringify(logged.mock.calls)
    expect(text).toContain('"code":"23505"')
    expect(text).toContain('"raised":"recipe_cycle"')
    expect(text).not.toMatch(/Tostado|Pan de miga|Pizza|duplicate key|algo raro/)
    logged.mockRestore()
  })
})

/**
 * Lo que hace la base con lo que se le manda (`cst_import_recipes`: una por una, en orden, todo o nada), en lo que
 * importa acá: la ficha que se cambia existe, la nueva no pisa un nombre, lo que lleva adentro ya está guardado, y
 * después de cada una no queda ninguna llevándose a sí misma. Devuelve el error con el que frenaría, o `null`.
 */
function databaseSays(
  catalog: RecipeSheetCatalog,
  payload: ReturnType<typeof recipesSheetPayload>,
): string | null {
  const inside = new Map(
    catalog.recipes.map((r) => [
      r.id,
      r.lines.flatMap((l) => (l.subRecipeId ? [l.subRecipeId] : [])),
    ]),
  )
  const names = new Map(catalog.recipes.map((r) => [r.name.trim().toLowerCase(), r.id]))
  for (const entry of payload) {
    const ref = entry.id ?? entry.new_id
    if (!ref || (entry.id && entry.new_id)) return 'sin id'
    if (entry.id && !inside.has(entry.id)) return 'recipe_not_found'
    if (entry.new_id && inside.has(entry.new_id)) return 'id repetido'
    const owner = names.get(entry.name.trim().toLowerCase())
    if (owner && owner !== ref) return '23505'
    names.set(entry.name.trim().toLowerCase(), ref)
    if (entry.name.trim() === '' || entry.name.length > 100) return 'nombre'
    if (entry.kind !== 'prep' && entry.yield_unit !== 'u') return 'cst_recipes_sold_in_portions'
    if (!(entry.yield_qty > 0) || entry.lines.length > 120 || entry.products.length > 60) {
      return 'invalid_recipe'
    }
    for (const l of entry.lines) {
      if (l.item_id && l.sub_recipe_id) return 'cst_recipe_lines_one_target'
      if (l.sub_recipe_id === ref) return 'cst_recipe_lines_not_itself'
      // Las «archivadas» del fichero al azar (7000 y pico) existen en la base, aunque no se lean.
      const archived = /-00000000700\d$/.test(l.sub_recipe_id ?? '')
      if (l.sub_recipe_id && !inside.has(l.sub_recipe_id) && !archived) return '23503'
      if (l.label.trim() === '' || l.label.length > 120) return 'label'
      if (l.qty !== null && !(l.qty >= 0)) return 'qty'
      if ((l.note ?? '').length > 300) return 'note'
    }
    inside.set(
      ref,
      entry.lines.flatMap((l) => (l.sub_recipe_id ? [l.sub_recipe_id] : [])),
    )
    // ¿Desde esta ficha se vuelve a ella?
    const seen = new Set<string>()
    const queue = [...(inside.get(ref) ?? [])]
    while (queue.length > 0) {
      const at = queue.pop()
      if (at === undefined || seen.has(at)) continue
      if (at === ref) return 'recipe_cycle'
      seen.add(at)
      queue.push(...(inside.get(at) ?? []))
    }
  }
  return null
}

describe('lo que se manda siempre lo acepta la base', () => {
  it('con fichas nuevas y cambiadas que se llevan entre sí de cualquier forma (círculos incluidos)', async () => {
    let saved = 0
    let refused = 0
    for (let seedValue = 1; seedValue <= 120; seedValue++) {
      const input = randomBook(seedValue)
      const { int, pick, chance } = dice(seedValue * 7919)
      const rows = await downloaded(input)
      const fresh = Array.from({ length: 2 + int(5) }, (_, n) => `Nueva ${'ABCDEFG'[n]}`)
      const pool = [
        ...input.catalog.recipes.map((r) => r.name),
        ...fresh,
        ...fresh,
        ...input.catalog.items.slice(0, 6).map((i) => i.name),
        'Algo que no está',
      ]
      for (const name of fresh) {
        const kind = pick(['Preparación', 'Preparación', 'Plato', 'Evento', ''])
        const count = 1 + int(4)
        for (let n = 0; n < count; n++) {
          rows.push(
            row({
              Ficha: name,
              Tipo: kind,
              Rinde: chance(0.5) ? 2 : null,
              'Unidad del rinde': kind === 'Preparación' && chance(0.5) ? 'kg' : null,
              Ingrediente: pick(pool),
              Cantidad: chance(0.8) ? 100 : null,
              Unidad: chance(0.8) ? 'g' : null,
            }),
          )
        }
      }
      // Y a algunas de las que ya están se les suma algo que puede cerrar un círculo.
      for (const existing of input.catalog.recipes) {
        if (chance(0.4))
          addTo(rows, existing.name, { Ingrediente: pick(pool), Cantidad: 1, Unidad: 'u' })
      }

      const plan = readRecipesSheet(rows, input)
      const payload = recipesSheetPayload(plan, newIds())
      expect([seedValue, payload.length]).toEqual([
        seedValue,
        plan.creates.length + plan.updates.length,
      ])
      expect([seedValue, databaseSays(input.catalog, payload)]).toEqual([seedValue, null])
      // Cada problema dice qué pasa, y la ficha que lo tiene no viaja.
      const withProblems = new Set(plan.problems.map((p) => p.recipe))
      for (const entry of payload) expect(withProblems.has(entry.name)).toBe(false)
      for (const problem of plan.problems) expect(problem.reasons.length).toBeGreaterThan(0)
      saved += payload.length
      refused += plan.skipped
    }
    // La prueba sirve si de verdad hubo de las dos: fichas que se guardan y fichas frenadas.
    expect(saved).toBeGreaterThan(300)
    expect(refused).toBeGreaterThan(30)
  })
})
