/**
 * La planilla de fichas (pedido de un socio: «debería poder cargarse con un Excel… subir un Excel con todas las
 * fichas técnicas, para que sea más fácil»). Ver docs/features/costos.md.
 *
 * Se bajan las fichas como `.xlsx`, se cambian en Excel o en Google Sheets y se suben: antes de guardar se muestra qué
 * cambia. Es la misma idea que la planilla de insumos de Compras (`lib/purchasing/sheet.ts`). Puro: arma el libro y
 * lee el que vuelve. Las acciones están en `sheet-actions.ts`.
 *
 * El formato: una fila por ingrediente. Las filas seguidas con el mismo nombre en «Ficha» son una ficha (una celda
 * vacía sigue la de arriba) y los datos de la ficha (tipo, rinde, con qué se vende, categoría) se repiten en cada
 * una: vale el de la primera fila que lo trae.
 *
 * Reglas al leer:
 * - Una ficha se une con la de HUB por el nombre, sin importar mayúsculas, tildes ni signos. Lo que va entre
 *   paréntesis cuenta: «Hamburguesa (triple)» no es «Hamburguesa (doble)». Con otro nombre es una ficha nueva: el
 *   nombre se cambia desde la pantalla.
 * - Los ingredientes de la ficha pasan a ser los de la planilla. Una celda que sigue diciendo lo que bajó es el mismo
 *   renglón: no se le toca a qué apunta (así, bajar y subir sin tocar nada no cambia nada, aunque un insumo y una
 *   preparación se llamen igual). Lo que se escribe nuevo se busca por nombre: primero una preparación (de la
 *   planilla o de HUB), después un insumo activo de Compras (por nombre o por código). Lo que no se encuentra no
 *   frena: queda sin vincular con su texto, y se avisa con el parecido (nunca se vincula solo).
 * - Lo que la planilla no trae no se toca: los pasos, las notas, la descripción, las equivalencias y el «no suma
 *   costo» de cada renglón. Una columna que no viene, tampoco. La cantidad como la dice el papel («2 fetas (40 g)»)
 *   queda mientras la cantidad y la unidad del renglón no cambien.
 * - Borrar las filas de una ficha no la borra: queda como está.
 * - Una ficha con un problema no se carga entera; las demás sí. Nunca un círculo: una ficha no termina llevándose a
 *   sí misma.
 */

import { sha256HexSync } from '@/lib/imports/hash'
import { findHeaderRow, type HeaderRule } from '@/lib/imports/headers'
import type { Cell } from '@/lib/imports/types'
import { columnName, type XlsxSheetSpec } from '@/lib/xlsx/write'
import { labelKey, type Suggestion, suggestTargets } from './suggest'
import {
  type CostCatalog,
  type CostItem,
  type Equiv,
  isSold,
  type MenuProduct,
  NO_EQUIV,
  type Recipe,
  type RecipeKind,
  type RecipeLine,
  type Unit,
  usableItems,
} from './types'
import { formatNumber, formatQty, parseQty, round } from './units'
import { KIND_NAME, yieldText } from './view'

export type RecipeSheetField =
  | 'recipe'
  | 'kind'
  | 'yieldQty'
  | 'yieldUnit'
  | 'products'
  | 'category'
  | 'ingredient'
  | 'qty'
  | 'unit'
  | 'note'

/** Las columnas de la planilla, en el orden en que se bajan. */
export const RECIPE_SHEET_COLUMNS: ReadonlyArray<{
  readonly field: RecipeSheetField
  readonly title: string
  readonly width: number
}> = [
  { field: 'recipe', title: 'Ficha', width: 34 },
  { field: 'kind', title: 'Tipo', width: 14 },
  { field: 'yieldQty', title: 'Rinde', width: 9 },
  { field: 'yieldUnit', title: 'Unidad del rinde', width: 17 },
  { field: 'products', title: 'Se vende como', width: 32 },
  { field: 'category', title: 'Categoría', width: 18 },
  { field: 'ingredient', title: 'Ingrediente', width: 34 },
  { field: 'qty', title: 'Cantidad', width: 11 },
  { field: 'unit', title: 'Unidad', width: 9 },
  { field: 'note', title: 'Aclaración', width: 40 },
]

const TITLE_OF = Object.fromEntries(RECIPE_SHEET_COLUMNS.map((c) => [c.field, c.title])) as Record<
  RecipeSheetField,
  string
>

/**
 * Los títulos que se reconocen, ya normalizados (`normalizeHeader`: sin tildes, minúsculas, sin «de/del/la/el»).
 * Incluye los de una planilla de recetas hecha a mano (receta, insumo, observaciones…).
 */
const HEADER_RULES: readonly HeaderRule<RecipeSheetField>[] = [
  [/^(ficha|fichas|ficha tecnica|receta|recetas|plato|nombre ficha|nombre receta)$/, 'recipe'],
  [/^(tipo|tipo ficha)$/, 'kind'],
  [/^(unidad rinde|unidad rendimiento|rinde en|medida rinde)$/, 'yieldUnit'],
  [/^(rinde|rendimiento|cuanto rinde)$/, 'yieldQty'],
  [/^(se vende como|se vende|producto|productos|producto carta|productos carta)$/, 'products'],
  [/^(categoria|categorias|rubro)$/, 'category'],
  [/^(ingrediente|ingredientes|insumo|insumos)$/, 'ingredient'],
  [/^(cantidad|cantidades|cant)$/, 'qty'],
  [/^(unidad|unidades|medida|um|u m)$/, 'unit'],
  [
    /^(aclaracion|aclaraciones|nota|notas|observacion|observaciones|obs|comentario|comentarios)$/,
    'note',
  ],
]

const MAX_NAME = 100
const MAX_CATEGORY = 60
const MAX_LABEL = 120
const MAX_NOTE = 300
const MAX_LINES = 120
const MAX_PRODUCTS = 60
const MAX_QTY = 1_000_000
const MAX_YIELD = 100_000
/** Dos números que se escriben igual en la planilla son el mismo (Excel guarda con decimales de más). */
const SAME_NUMBER = 1e-6

/** Cuántas fichas guarda la base de una vez (`cst_import_recipes`). */
export const MAX_SHEET_RECIPES = 400

/** Las fichas de muestra de la planilla vacía: no se cargan. */
export const EXAMPLE_PREFIX = 'EJEMPLO ·'

export function isExampleName(name: string): boolean {
  return /^ejemplo\s*·/i.test(name.trim())
}

/** Lo que se necesita de Costos para leer o armar la planilla. */
export type RecipeSheetCatalog = Pick<CostCatalog, 'items' | 'recipes' | 'products'> & {
  /** Los precios: con ellos también valen como ingrediente los insumos que Compras tiene desactivados (la barra). */
  costs?: CostCatalog['costs']
}

/** Los insumos que la planilla acepta como ingrediente (ver `usableItems`). */
function sheetItems(catalog: RecipeSheetCatalog): CostItem[] {
  return usableItems({ items: catalog.items, costs: catalog.costs ?? [] })
}

// ─── Nombres ─────────────────────────────────────────────────────────────────

/**
 * Un texto como queda después de pasar por una celda: sin espacios de más y sin los caracteres que un `.xlsx` no
 * guarda (los mismos que saca `xmlText` al escribir). Así lo que se baja y lo que vuelve se comparan igual.
 */
function collapse(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: justamente, sacarlos.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/** « Pizza   MUZZA » → «pizza muzza»: el mismo texto, sin mayúsculas ni espacios de más. */
function plainKey(text: string): string {
  return collapse(text).toLowerCase()
}

/**
 * La clave del nombre de una ficha: sin tildes, mayúsculas ni signos (`labelKey`), pero con lo que va entre
 * paréntesis, que en un nombre distingue («Hamburguesa (triple)», «Pizza (chica)», «Burger (copia)»).
 */
export function recipeNameKey(name: string): string {
  return labelKey(name.replace(/[()]/g, ' '))
}

type Found<T> =
  | { readonly kind: 'one'; readonly value: T }
  | { readonly kind: 'many' }
  | { readonly kind: 'none' }

const NONE = { kind: 'none' } as const

type Index<T> = {
  readonly plain: Map<string, T[]>
  readonly name: Map<string, T[]>
  /** Por `labelKey` (sin lo que va entre paréntesis). `bare`: ese nombre no tiene nada entre paréntesis. */
  readonly label: Map<string, Array<{ readonly value: T; readonly bare: boolean }>>
}

function buildIndex<T>(list: readonly T[], namesOf: (value: T) => readonly string[]): Index<T> {
  const index: Index<T> = { plain: new Map(), name: new Map(), label: new Map() }
  const add = (map: Map<string, T[]>, key: string, value: T) => {
    if (!key) return
    const bucket = map.get(key)
    if (!bucket) map.set(key, [value])
    else if (!bucket.includes(value)) bucket.push(value)
  }
  for (const value of list) {
    for (const name of namesOf(value)) {
      add(index.plain, plainKey(name), value)
      add(index.name, recipeNameKey(name), value)
      const key = labelKey(name)
      if (!key) continue
      const bucket = index.label.get(key) ?? []
      bucket.push({ value, bare: recipeNameKey(name) === key })
      index.label.set(key, bucket)
    }
  }
  return index
}

function unique<T>(values: readonly T[]): Found<T> {
  const distinct = [...new Set(values)]
  const [first] = distinct
  if (distinct.length === 1 && first !== undefined) return { kind: 'one', value: first }
  return distinct.length > 1 ? { kind: 'many' } : NONE
}

/** El que se llama así: primero el texto tal cual (sin mayúsculas), después sin tildes ni signos. */
function findExact<T>(
  index: Index<T>,
  text: string,
  narrow?: (values: readonly T[]) => readonly T[],
): Found<T> {
  const tries: ReadonlyArray<readonly [Map<string, T[]>, string]> = [
    [index.plain, plainKey(text)],
    [index.name, recipeNameKey(text)],
  ]
  for (const [map, key] of tries) {
    const values = key ? (map.get(key) ?? []) : []
    if (values.length > 0) return unique(narrow ? narrow(values) : values)
  }
  return NONE
}

/**
 * El que se llama así sin contar lo que va entre paréntesis: «Medallón de carne (B2)» es «Medallón de carne». Si los
 * dos traen algo entre paréntesis y es distinto, no son el mismo («Salsa (verde)» no es «Salsa (roja)»).
 */
function findLoose<T>(
  index: Index<T>,
  text: string,
  skip?: T,
  narrow?: (values: readonly T[]) => readonly T[],
): Found<T> {
  const key = labelKey(text)
  if (!key) return NONE
  const bare = recipeNameKey(text) === key
  const values = (index.label.get(key) ?? [])
    .filter((entry) => (bare || entry.bare) && entry.value !== skip)
    .map((entry) => entry.value)
  if (values.length === 0) return NONE
  return unique(narrow ? narrow(values) : values)
}

/** ['A', 'B', 'C'] → «A, B y C». */
function joinAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`
}

const quoted = (names: readonly string[]) => joinAnd(names.map((name) => `«${name}»`))

function count(n: number, one: string, many: string): string {
  return `${formatNumber(n, 0)} ${n === 1 ? one : many}`
}

// ─── Celdas ──────────────────────────────────────────────────────────────────

/** Una celda como texto, sin espacios de más. */
function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return ''
  if (typeof cell === 'boolean') return cell ? 'Sí' : 'No'
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : ''
  return collapse(cell)
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string }

const KIND_WORDS: ReadonlyMap<string, RecipeKind> = new Map([
  ['plato', 'dish'],
  ['platos', 'dish'],
  ['dish', 'dish'],
  ['preparacion', 'prep'],
  ['preparaciones', 'prep'],
  ['prep', 'prep'],
  ['preps', 'prep'],
  ['evento', 'event'],
  ['eventos', 'event'],
  ['event', 'event'],
])

/** «Plato», «preparacion», «PREP», «Evento» → el tipo. Vacío = `null`. */
export function parseSheetKind(cell: Cell | undefined): Parsed<RecipeKind | null> {
  const text = cellText(cell)
  if (!text) return { ok: true, value: null }
  const kind = KIND_WORDS.get(labelKey(text))
  if (kind) return { ok: true, value: kind }
  return { ok: false, reason: `Tipo: «${text}» no es uno. Poné Plato, Preparación o Evento.` }
}

const UNIT_WORDS: ReadonlyMap<string, Unit> = new Map([
  ['g', 'g'],
  ['gr', 'g'],
  ['grs', 'g'],
  ['gramo', 'g'],
  ['gramos', 'g'],
  ['kg', 'kg'],
  ['kgs', 'kg'],
  ['kilo', 'kg'],
  ['kilos', 'kg'],
  ['kilogramo', 'kg'],
  ['kilogramos', 'kg'],
  ['ml', 'ml'],
  ['cc', 'ml'],
  ['cm3', 'ml'],
  ['mililitro', 'ml'],
  ['mililitros', 'ml'],
  ['l', 'L'],
  ['lt', 'L'],
  ['lts', 'L'],
  ['litro', 'L'],
  ['litros', 'L'],
  ['u', 'u'],
  ['un', 'u'],
  ['uni', 'u'],
  ['unid', 'u'],
  ['unidad', 'u'],
  ['unidades', 'u'],
  ['porcion', 'u'],
  ['porciones', 'u'],
  ['persona', 'u'],
  ['personas', 'u'],
])

/** «Kg.», «grs», «Lts», «c.c.», «porciones» → la unidad de Costos, o `null` si no es ninguna. */
export function unitFromText(text: string): Unit | null {
  const key = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
  return UNIT_WORDS.get(key) ?? null
}

/** La unidad de una celda. Vacía = `null`. `options` es lo que se le propone a quien escribió otra cosa. */
export function parseSheetUnit(
  cell: Cell | undefined,
  column: string,
  options = 'g, kg, ml, L o u (unidades)',
): Parsed<Unit | null> {
  const text = cellText(cell)
  if (!text) return { ok: true, value: null }
  const unit = unitFromText(text)
  if (unit) return { ok: true, value: unit }
  return { ok: false, reason: `${column}: «${text}» no es una unidad. Poné ${options}.` }
}

export type SheetAmount = {
  readonly value: number | null
  /** La unidad, si vino pegada al número («150 g»). */
  readonly unit: Unit | null
}

/**
 * Un número de la planilla: el de la celda, o el que se escribió como texto, con coma o con punto («2,5», «0.25»,
 * «150 g»). Vacío = `null`. «1.500» no se adivina: puede ser mil quinientos o uno y medio, y se pide escribirlo
 * de otra forma.
 */
export function parseSheetQty(cell: Cell | undefined, column: string): Parsed<SheetAmount> {
  const empty: Parsed<SheetAmount> = { ok: true, value: { value: null, unit: null } }
  if (cell === null || cell === undefined) return empty
  const shown = cellText(cell)
  const notNumber: Parsed<SheetAmount> = {
    ok: false,
    reason: `${column}: «${shown}» no es un número.`,
  }
  if (typeof cell === 'boolean') return notNumber
  let n: number
  let unit: Unit | null = null
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return notNumber
    n = cell
  } else {
    if (!shown) return empty
    if (/^[-−]\s*[\d.,]/.test(shown)) {
      return { ok: false, reason: `${column}: no puede ser menos que cero.` }
    }
    const match = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-záéíóúñ][a-záéíóúñ0-9.]*)?$/i.exec(shown)
    const digits = match?.[1]
    if (!digits) return notNumber
    if (/^[1-9]\d{0,2}\.\d{3}$/.test(digits)) {
      return {
        ok: false,
        reason: `${column}: «${digits}» se puede leer de dos formas. Escribilo sin el punto (${digits.replace('.', '')}) o con coma (${formatNumber(Number(digits), 3)}).`,
      }
    }
    const parsed = parseQty(digits)
    if (parsed === null) return notNumber
    n = parsed
    const suffix = match?.[2]
    if (suffix) {
      unit = unitFromText(suffix)
      if (!unit) {
        return {
          ok: false,
          reason: `${column}: «${shown}» no es un número. La unidad va en su columna.`,
        }
      }
    }
  }
  if (n < 0) return { ok: false, reason: `${column}: no puede ser menos que cero.` }
  if (n > MAX_QTY) return { ok: false, reason: `${column}: es demasiado grande.` }
  // Seis decimales alcanzan y sacan el ruido de una cuenta de Excel (0,30000000000000004); algo más chico que eso
  // no se vuelve cero.
  const rounded = round(n, 6)
  return { ok: true, value: { value: rounded === 0 ? n : rounded, unit } }
}

function boundedText(cell: Cell | undefined, column: string, max: number): Parsed<string | null> {
  const text = cellText(cell)
  if (!text) return { ok: true, value: null }
  if (text.length > max) return { ok: false, reason: `${column}: hasta ${max} letras.` }
  return { ok: true, value: text }
}

const sameNumber = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) < SAME_NUMBER

// ─── El plan ─────────────────────────────────────────────────────────────────

/** A qué apunta un renglón de la planilla. */
export type SheetTarget =
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'recipe'; readonly id: string }
  /** Una preparación nueva de la misma planilla (su `key`): el id se le pone al guardar. */
  | { readonly kind: 'new'; readonly key: string }

export type SheetLine = {
  /** La fila de la planilla. */
  readonly row: number
  readonly target: SheetTarget | null
  readonly label: string
  readonly qty: number | null
  readonly unit: Unit | null
  readonly qtyText: string | null
  readonly note: string | null
  readonly noCost: boolean
}

export type SheetProduct = {
  readonly menuItemId: string
  readonly name: string
  readonly portions: number
  /** La ficha que lo tiene hoy, si es otra: al guardar pasa a esta. */
  readonly movedFrom: string | null
}

/** Una ficha como queda al guardar: lo de la planilla, más lo que la planilla no trae (que no se toca). */
export type SheetRecipe = {
  readonly kind: RecipeKind
  readonly name: string
  readonly category: string | null
  readonly description: string | null
  readonly yieldQty: number
  readonly yieldUnit: Unit
  readonly yieldLabel: string | null
  readonly equiv: Equiv
  readonly steps: readonly string[]
  readonly notes: string | null
  readonly lines: readonly SheetLine[]
  readonly products: readonly SheetProduct[]
}

export type SheetCreate = {
  /** `recipeNameKey` del nombre: a esta clave apuntan los renglones de otras fichas de la planilla. */
  readonly key: string
  readonly line: number
  readonly name: string
  /** «Plato · rinde 1 porción · 5 ingredientes». */
  readonly detail: string
  readonly next: SheetRecipe
}

export type SheetUpdate = {
  readonly recipeId: string
  readonly line: number
  readonly name: string
  /** Lo que cambia, en castellano. */
  readonly changes: readonly string[]
  /** Cómo está en HUB ahora (va en la huella: si alguien la cambia antes de guardar, se vuelve a mostrar). */
  readonly before: {
    readonly recipe: Recipe
    readonly products: ReadonlyArray<{ readonly menuItemId: string; readonly portions: number }>
  }
  readonly next: SheetRecipe
}

export type SheetProblem = {
  readonly line: number
  /** La ficha de esa fila (vacío: la fila no tiene ficha). */
  readonly recipe: string
  readonly reasons: readonly string[]
}

/** Algo para saber que no frena la ficha: un producto que no está en la carta, un rinde que falta. */
export type SheetWarning = {
  readonly line: number
  readonly recipe: string
  readonly text: string
}

/** Un ingrediente que se carga sin vincular, con el parecido que se sugiere (nunca se vincula solo). */
export type SheetUnlinked = {
  readonly line: number
  readonly recipe: string
  readonly text: string
  readonly suggestion: string | null
  /** `ambiguous`: hay más de uno con ese nombre. `sold`: es un plato o un evento, que no van adentro de otra ficha. */
  readonly reason: 'unknown' | 'ambiguous' | 'sold'
}

export type RecipesSheetPlan = {
  /** No se encontró una fila de títulos con «Ficha» y algo más. */
  readonly noColumns: boolean
  /** Las columnas que no vinieron: eso queda como está. */
  readonly missing: readonly string[]
  /** Filas con algo escrito. */
  readonly rows: number
  readonly creates: readonly SheetCreate[]
  readonly updates: readonly SheetUpdate[]
  /** Fichas que dicen lo mismo que HUB. */
  readonly same: number
  readonly problems: readonly SheetProblem[]
  /** Fichas que no se cargan porque tienen algún problema. */
  readonly skipped: number
  readonly warnings: readonly SheetWarning[]
  /** Los ingredientes sin vincular de las fichas que se guardan. */
  readonly unlinked: readonly SheetUnlinked[]
  /** Fichas de HUB que no están en la planilla: quedan como están. */
  readonly notInSheet: number
  /** Fichas de muestra («EJEMPLO ·») que se ignoraron. */
  readonly examples: number
  /**
   * Fichas con las filas repartidas en más de un lugar (no se cargan). Con varias, lo más probable es que la planilla
   * haya quedado ordenada por otra columna.
   */
  readonly split: number
  /**
   * Fichas cuyos ingredientes vinieron en otro orden que en HUB: se dejó el de HUB (el orden se cambia desde la
   * ficha, no desde la planilla).
   */
  readonly reordered: number
  /**
   * En qué orden se guardan (`n:<clave>` una nueva, `r:<id>` una que cambia): lo que va adentro de otra, antes que
   * ella.
   */
  readonly order: readonly string[]
}

const EMPTY_PLAN: RecipesSheetPlan = {
  noColumns: true,
  missing: [],
  rows: 0,
  creates: [],
  updates: [],
  same: 0,
  problems: [],
  skipped: 0,
  warnings: [],
  unlinked: [],
  notInSheet: 0,
  examples: 0,
  split: 0,
  reordered: 0,
  order: [],
}

// ─── Lo que se escribe y se lee igual ────────────────────────────────────────

type Lookups = {
  readonly itemById: ReadonlyMap<string, CostItem>
  readonly recipeById: ReadonlyMap<string, Recipe>
}

/**
 * Lo que dice la celda «Ingrediente» de un renglón de HUB: el nombre de hoy del insumo o de la preparación a la que
 * apunta; si no apunta a nada (o eso ya no está), su texto. Lo usa la bajada, y la subida para reconocer el renglón.
 */
function ingredientCell(
  line: Pick<RecipeLine, 'itemId' | 'subRecipeId' | 'label'>,
  { itemById, recipeById }: Lookups,
): string {
  const name = line.itemId
    ? itemById.get(line.itemId)?.name
    : line.subRecipeId
      ? recipeById.get(line.subRecipeId)?.name
      : undefined
  return collapse(name ?? '') || collapse(line.label)
}

/** El nombre de un producto como va en «Se vende como»: el `;` separa, así que adentro de un nombre no va. */
function productCell(name: string): string {
  return collapse(name.replace(/;/g, ','))
}

function yieldUnitCell(recipe: Pick<Recipe, 'kind' | 'yieldUnit'>): string {
  if (recipe.kind === 'dish') return 'porciones'
  if (recipe.kind === 'event') return 'personas'
  return recipe.yieldUnit
}

const KIND_ORDER: Readonly<Record<RecipeKind, number>> = { prep: 0, dish: 1, event: 2 }

// ─── Leer la planilla ────────────────────────────────────────────────────────

type FileLine = {
  readonly row: number
  readonly text: string
  readonly qty: number | null
  readonly unit: Unit | null
  readonly note: string | null
}

/** Una ficha de la planilla: sus filas y, a medida que se lee, lo que dice. */
type Group = {
  readonly name: string
  /** La primera fila de la ficha. */
  readonly line: number
  readonly rows: Array<{ readonly line: number; readonly row: readonly Cell[] }>
  /** Los problemas, por fila. Con uno solo, la ficha no se carga. */
  readonly reasons: Map<number, string[]>
  readonly warnings: SheetWarning[]
  existing: Recipe | null
  /** `r:<id>` si es una de HUB, `n:<clave>` si es nueva. */
  ref: string
  kind: RecipeKind
  yieldQty: number
  yieldUnit: Unit
  category: string | null
  /** Lo que dice «Se vende como» (`null`: la columna no vino). */
  productNames: readonly string[] | null
  lines: FileLine[]
}

function newGroup(name: string, line: number): Group {
  return {
    name,
    line,
    rows: [],
    reasons: new Map(),
    warnings: [],
    existing: null,
    ref: '',
    kind: 'dish',
    yieldQty: 1,
    yieldUnit: 'u',
    category: null,
    productNames: null,
    lines: [],
  }
}

function blame(group: Group, line: number, reason: string): void {
  const list = group.reasons.get(line)
  if (!list) group.reasons.set(line, [reason])
  else if (!list.includes(reason)) list.push(reason)
}

const isGood = (group: Group) => group.reasons.size === 0

type Link = { readonly menuItemId: string; readonly portions: number }

/** Lo que hace falta en cada paso de la lectura: las columnas que vinieron y HUB como está ahora. */
type Reading = {
  readonly has: (field: RecipeSheetField) => boolean
  readonly at: (row: readonly Cell[], field: RecipeSheetField) => Cell | undefined
  readonly catalog: RecipeSheetCatalog
  readonly menu: readonly MenuProduct[]
  readonly lookups: Lookups
  readonly menuById: ReadonlyMap<string, MenuProduct>
  /** Los productos de la carta de una ficha. */
  readonly linksOf: (recipeId: string) => readonly Link[]
  /** La ficha que tiene hoy cada producto. */
  readonly ownerOf: ReadonlyMap<string, string>
  readonly activeItems: readonly CostItem[]
}

function targetOfLine(line: Pick<RecipeLine, 'itemId' | 'subRecipeId'>): SheetTarget | null {
  if (line.itemId) return { kind: 'item', id: line.itemId }
  if (line.subRecipeId) return { kind: 'recipe', id: line.subRecipeId }
  return null
}

function targetKey(target: SheetTarget | null): string | null {
  if (!target) return null
  if (target.kind === 'item') return `i:${target.id}`
  return target.kind === 'recipe' ? `r:${target.id}` : `n:${target.key}`
}

/** La parte de un renglón que se guarda (sin la fila): para comparar y para la huella. */
function lineTuple(line: Omit<SheetLine, 'row'>) {
  return [
    targetKey(line.target),
    line.label,
    line.qty,
    line.unit,
    line.qtyText,
    line.note,
    line.noCost,
  ] as const
}

function recipeTuple(recipe: SheetRecipe) {
  return {
    kind: recipe.kind,
    name: recipe.name,
    category: recipe.category,
    description: recipe.description,
    yieldQty: recipe.yieldQty,
    yieldUnit: recipe.yieldUnit,
    yieldLabel: recipe.yieldLabel,
    equiv: [recipe.equiv.gPerU, recipe.equiv.mlPerU, recipe.equiv.kgPerL],
    steps: recipe.steps,
    notes: recipe.notes,
    lines: recipe.lines.map(lineTuple),
    products: [...recipe.products]
      .sort((a, b) => a.menuItemId.localeCompare(b.menuItemId))
      .map((p) => [p.menuItemId, p.portions, p.movedFrom] as const),
  }
}

/** Un renglón de HUB, tal cual, como renglón de la planilla. */
function sameLine(line: RecipeLine, row: number): SheetLine {
  return {
    row,
    target: targetOfLine(line),
    label: line.label,
    qty: line.qty,
    unit: line.unit,
    qtyText: line.qtyText,
    note: line.note,
    noCost: line.noCost,
  }
}

/** La ficha de HUB con la misma forma, para saber si la planilla la deja igual. */
function currentRecipe(recipe: Recipe, products: readonly Link[]): SheetRecipe {
  return {
    kind: recipe.kind,
    name: recipe.name,
    category: recipe.category,
    description: recipe.description,
    yieldQty: recipe.yieldQty,
    yieldUnit: recipe.yieldUnit,
    yieldLabel: recipe.yieldLabel,
    equiv: recipe.equiv,
    steps: recipe.steps,
    notes: recipe.notes,
    lines: recipe.lines.map((line) => sameLine(line, 0)),
    products: products.map((p) => ({
      menuItemId: p.menuItemId,
      name: '',
      portions: p.portions,
      movedFrom: null,
    })),
  }
}

// ── 1. Las filas, juntadas por ficha ──

/**
 * Las filas seguidas con el mismo nombre en «Ficha» son una ficha; una celda vacía sigue la de arriba. Las de
 * muestra («EJEMPLO ·») se saltean, con las filas sin nombre que tengan abajo.
 */
function groupRows(
  rows: readonly (readonly Cell[])[],
  from: number,
  reading: Reading,
): { groups: Group[]; orphans: SheetProblem[]; examples: number; read: number } {
  const groups: Group[] = []
  const orphans: SheetProblem[] = []
  let examples = 0
  let read = 0
  let current: Group | null = null
  /** La ficha de muestra que se está salteando. */
  let example: string | null = null
  for (let i = from; i < rows.length; i++) {
    const row = rows[i] ?? []
    if (row.every((cell) => cellText(cell) === '')) continue
    read++
    const line = i + 1
    const name = cellText(reading.at(row, 'recipe'))
    if (name && isExampleName(name)) {
      if (example !== plainKey(name)) examples++
      example = plainKey(name)
      current = null
    } else if (name) {
      example = null
      if (!current || plainKey(current.name) !== plainKey(name)) {
        current = newGroup(name, line)
        groups.push(current)
      }
      current.rows.push({ line, row })
    } else if (example !== null) {
      // Sigue la ficha de muestra.
    } else if (current) {
      current.rows.push({ line, row })
    } else {
      orphans.push({
        line,
        recipe: '',
        reasons: [
          'Falta el nombre de la ficha: arriba de esta fila no hay ninguna. Escribilo en la columna «Ficha».',
        ],
      })
    }
  }
  return { groups, orphans, examples, read }
}

// ── 2. Cuál es cada una ──

/**
 * La de HUB que se llama así, o una nueva. Una ficha repetida más abajo, o la misma escrita de dos formas, es un
 * problema de la segunda; y la de arriba tampoco se carga: con las filas repartidas no se sabe si está entera (una
 * planilla que quedó ordenada por otra columna dejaría cada ficha con una parte de sus ingredientes). Devuelve las
 * fichas de HUB que la planilla nombra y cuántas vinieron repartidas.
 */
function matchRecipes(
  groups: readonly Group[],
  catalog: RecipeSheetCatalog,
): { inSheet: Set<string>; split: number } {
  const recipeIndex = buildIndex(catalog.recipes, (recipe) => [recipe.name])
  const firstByPlain = new Map<string, Group>()
  const claimed = new Map<string, Group>()
  const inSheet = new Set<string>()
  const split = new Set<Group>()
  /** La primera aparición de una ficha que sigue en otro lado: tampoco se carga. Se anota una sola vez. */
  const alsoBelow = (first: Group, line: number) => {
    if (split.has(first)) return
    split.add(first)
    blame(
      first,
      first.line,
      `Esta ficha sigue más abajo, en la fila ${line}: juntá todas sus filas, una abajo de la otra.`,
    )
  }
  for (const group of groups) {
    const plain = plainKey(group.name)
    group.ref = `n:${recipeNameKey(group.name) || plain}`
    if (group.name.length > MAX_NAME) {
      blame(group, group.line, `El nombre de la ficha va hasta ${MAX_NAME} letras.`)
    }
    const found = findExact(recipeIndex, group.name)
    if (found.kind === 'one') {
      group.existing = found.value
      group.ref = `r:${found.value.id}`
      inSheet.add(found.value.id)
    }
    const repeated = firstByPlain.get(plain)
    if (repeated) {
      blame(
        group,
        group.line,
        `Esta ficha ya está más arriba, en la fila ${repeated.line}: juntá todas sus filas, una abajo de la otra.`,
      )
      alsoBelow(repeated, group.line)
      continue
    }
    firstByPlain.set(plain, group)
    if (found.kind === 'many') {
      blame(
        group,
        group.line,
        'En HUB hay más de una ficha con ese nombre (cambian en una tilde o un signo): escribilo igual que la que querés cambiar.',
      )
      continue
    }
    const other = claimed.get(group.ref)
    if (other) {
      blame(
        group,
        group.line,
        `Es la misma ficha que «${other.name}» (fila ${other.line}), escrita distinto: dejá una sola.`,
      )
      alsoBelow(other, group.line)
      continue
    }
    claimed.set(group.ref, group)
  }
  return { inSheet, split: split.size }
}

// ── 3. Lo que dice cada ficha ──

/**
 * Un dato de la ficha: el de la primera fila que lo trae. Si más abajo otra fila dice otra cosa, se avisa (una vez):
 * quien lo cambió ahí no se entera de otra forma de que no se tomó.
 */
function headerValue<T>(
  group: Group,
  field: RecipeSheetField,
  reading: Reading,
  parse: (cell: Cell | undefined) => Parsed<T | null>,
  same: (a: T, b: T) => boolean,
): { readonly value: T; readonly line: number } | null {
  let first: { value: T; line: number; text: string } | null = null
  let warned = false
  for (const { line, row } of group.rows) {
    const cell = reading.at(row, field)
    const parsed = parse(cell)
    if (!parsed.ok) {
      blame(group, line, parsed.reason)
      continue
    }
    if (parsed.value === null) continue
    if (!first) first = { value: parsed.value, line, text: cellText(cell) }
    else if (!warned && !same(first.value, parsed.value)) {
      warned = true
      group.warnings.push({
        line,
        recipe: group.name,
        text: `${TITLE_OF[field]}: acá dice «${cellText(cell)}» y en la fila ${first.line}, «${first.text}». Vale el de la fila ${first.line}: si lo querías cambiar, cambialo ahí.`,
      })
    }
  }
  return first
}

function parseYield(cell: Cell | undefined): Parsed<SheetAmount | null> {
  const parsed = parseSheetQty(cell, 'Rinde')
  if (!parsed.ok) return parsed
  if (parsed.value.value === null) return { ok: true, value: null }
  if (parsed.value.value <= 0) return { ok: false, reason: 'Rinde: tiene que ser más que cero.' }
  if (parsed.value.value > MAX_YIELD) return { ok: false, reason: 'Rinde: es demasiado grande.' }
  return parsed
}

function parseProducts(cell: Cell | undefined): Parsed<string[] | null> {
  const names = cellText(cell)
    .split(';')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  if (names.length === 0) return { ok: true, value: null }
  if (names.length > MAX_PRODUCTS) {
    return { ok: false, reason: `Se vende como: hasta ${MAX_PRODUCTS} productos.` }
  }
  return { ok: true, value: names }
}

/** El tipo, el rinde, la categoría y con qué se vende. Lo que no viene es lo que la ficha tenía, o lo de siempre. */
function readHeader(group: Group, reading: Reading): void {
  const before = group.existing
  const fileKind = headerValue(group, 'kind', reading, parseSheetKind, (a, b) => a === b)
  group.kind = fileKind?.value ?? before?.kind ?? 'dish'

  const fileYield = headerValue(
    group,
    'yieldQty',
    reading,
    parseYield,
    (a, b) => sameNumber(a.value, b.value) && a.unit === b.unit,
  )
  const yieldQty = fileYield?.value.value ?? before?.yieldQty ?? 1
  group.yieldQty = before && sameNumber(before.yieldQty, yieldQty) ? before.yieldQty : yieldQty

  const fileUnit = headerValue(
    group,
    'yieldUnit',
    reading,
    (cell) =>
      parseSheetUnit(cell, 'Unidad del rinde', 'porciones, personas, kg, g, L, ml o u (unidades)'),
    (a, b) => a === b,
  )
  const yieldUnit = fileUnit?.value ?? fileYield?.value.unit ?? null
  if (fileUnit && fileYield?.value.unit && fileUnit.value !== fileYield.value.unit) {
    blame(
      group,
      fileYield.line,
      `Rinde dice «${fileYield.value.unit}» y Unidad del rinde dice «${fileUnit.value}»: dejá la unidad en un solo lugar.`,
    )
  }
  if (isSold(group.kind)) {
    if (yieldUnit !== null && yieldUnit !== 'u') {
      blame(
        group,
        fileUnit?.line ?? fileYield?.line ?? group.line,
        group.kind === 'dish'
          ? `Unidad del rinde: un plato rinde en porciones (dice «${yieldUnit}»). Si es un lote que usan otras fichas, poné Preparación en Tipo.`
          : `Unidad del rinde: un evento rinde en personas (dice «${yieldUnit}»).`,
      )
    }
    group.yieldUnit = 'u'
  } else {
    group.yieldUnit = yieldUnit ?? (before?.kind === 'prep' ? before.yieldUnit : 'u')
    if (!before && (yieldUnit === null || !fileYield)) {
      group.warnings.push({
        line: group.line,
        recipe: group.name,
        text: `No dice ${fileYield ? 'en qué rinde' : 'cuánto rinde'}: queda en ${formatQty(group.yieldQty, group.yieldUnit)}. Completalo para que el costo por kilo o por litro dé bien.`,
      })
    }
  }

  if (reading.has('category')) {
    const fileCategory = headerValue(
      group,
      'category',
      reading,
      (cell) => boundedText(cell, 'Categoría', MAX_CATEGORY),
      (a, b) => plainKey(a) === plainKey(b),
    )
    const category = fileCategory?.value ?? null
    // La misma, con espacios de más en HUB, no es un cambio.
    group.category =
      before?.category && collapse(before.category) === category ? before.category : category
  } else {
    group.category = before?.category ?? null
  }

  if (reading.has('products')) {
    const fileProducts = headerValue(
      group,
      'products',
      reading,
      parseProducts,
      (a, b) => a.map(plainKey).sort().join(';') === b.map(plainKey).sort().join(';'),
    )
    group.productNames = fileProducts?.value ?? []
  }
}

/** Los ingredientes de la ficha, como están escritos (todavía sin decidir a qué apunta cada uno). */
function readLines(group: Group, reading: Reading): void {
  for (const { line, row } of group.rows) {
    const text = cellText(reading.at(row, 'ingredient'))
    const qty = parseSheetQty(reading.at(row, 'qty'), 'Cantidad')
    const unit = parseSheetUnit(reading.at(row, 'unit'), 'Unidad')
    const note = boundedText(reading.at(row, 'note'), 'Aclaración', MAX_NOTE)
    if (!text) {
      // Una fila que solo trae los datos de la ficha no es un ingrediente.
      const loose = (['qty', 'unit', 'note'] as const).some(
        (field) => cellText(reading.at(row, field)) !== '',
      )
      if (loose) blame(group, line, 'Falta el ingrediente.')
      continue
    }
    if (text.length > MAX_LABEL) blame(group, line, `Ingrediente: hasta ${MAX_LABEL} letras.`)
    if (!qty.ok) blame(group, line, qty.reason)
    if (!unit.ok) blame(group, line, unit.reason)
    if (!note.ok) blame(group, line, note.reason)
    const attached = qty.ok ? qty.value.unit : null
    const inColumn = unit.ok ? unit.value : null
    if (attached && inColumn && attached !== inColumn) {
      blame(
        group,
        line,
        `Cantidad dice «${attached}» y Unidad dice «${inColumn}»: dejá la unidad en un solo lugar.`,
      )
    }
    group.lines.push({
      row: line,
      text,
      qty: qty.ok ? qty.value.value : null,
      unit: inColumn ?? attached,
      note: note.ok ? note.value : null,
    })
  }
  if (group.lines.length > MAX_LINES) {
    blame(
      group,
      group.line,
      `Tiene ${group.lines.length} ingredientes: una ficha lleva hasta ${MAX_LINES}.`,
    )
  }
}

// ── 4. A qué apunta cada ingrediente ──

/** Una ficha de la planilla o de HUB, como algo que puede ir adentro de otra. */
type Node = {
  readonly ref: string
  readonly names: readonly string[]
  readonly kind: RecipeKind
  readonly target: SheetTarget
}

/** Los renglones de una ficha de la planilla, ya resueltos. */
type Built = {
  readonly group: Group
  readonly lines: SheetLine[]
  /** De qué renglón de la ficha de HUB sale cada uno (`null`: es nuevo). */
  readonly from: Array<number | null>
  /** Los que la planilla deja sin vincular, con el porqué. */
  readonly unlinked: Array<{ readonly index: number; readonly reason: SheetUnlinked['reason'] }>
  /** Los ingredientes que la ficha ya tenía vinieron en otro orden (y se dejaron en el de HUB). */
  readonly moved: boolean
}

type Resolved =
  /** `name`: cómo se llama, cuando lo que se escribió fue su código. */
  | { readonly kind: 'linked'; readonly target: SheetTarget; readonly name?: string }
  /** Es la misma ficha que lo lleva. */
  | { readonly kind: 'self' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'none' }

type Resolver = {
  /** Por nombre, tal cual: una preparación; si no, un insumo de Compras (o su código). */
  readonly exact: (text: string, self: string) => Resolved
  /** Lo mismo, sin contar lo que va entre paréntesis. */
  readonly loose: (text: string, self: string) => Resolved
}

/**
 * Cómo se busca un ingrediente que se escribió nuevo: primero una preparación (de la planilla o de HUB), después un
 * insumo activo de Compras. Un plato o un evento no van adentro de otra ficha. Si hay dos con el mismo nombre, no se
 * elige.
 */
function resolverFor(nodes: readonly Node[], activeItems: readonly CostItem[]): Resolver {
  const nodeByRef = new Map(nodes.map((node) => [node.ref, node]))
  const prepIndex = buildIndex(
    nodes.filter((node) => node.kind === 'prep'),
    (node) => node.names,
  )
  const itemIndex = buildIndex(activeItems, (item) => [item.name])
  const itemsByCode = new Map<string, CostItem[]>()
  for (const item of activeItems) {
    const code = item.code?.trim().toUpperCase()
    if (code) itemsByCode.set(code, [...(itemsByCode.get(code) ?? []), item])
  }
  const toItem = (item: CostItem): Resolved => ({
    kind: 'linked',
    target: { kind: 'item', id: item.id },
  })
  return {
    exact(text, self) {
      const prep = findExact(prepIndex, text)
      if (prep.kind === 'many') return { kind: 'ambiguous' }
      // La ficha con su propio nombre adentro: si hay un insumo que se llama igual, es ese (las papas fritas que
      // se compran congeladas, adentro de las «Papas fritas»). Si no, es un problema.
      const isSelf = prep.kind === 'one' && prep.value.ref === self
      if (prep.kind === 'one' && !isSelf) return { kind: 'linked', target: prep.value.target }
      const item = findExact(itemIndex, text)
      if (item.kind === 'many') return { kind: 'ambiguous' }
      if (item.kind === 'one') return toItem(item.value)
      const coded = itemsByCode.get(text.trim().toUpperCase()) ?? []
      if (coded.length > 1) return { kind: 'ambiguous' }
      if (coded[0]) return { ...toItem(coded[0]), name: coded[0].name }
      return isSelf ? { kind: 'self' } : { kind: 'none' }
    },
    loose(text, self) {
      const prep = findLoose(prepIndex, text, nodeByRef.get(self))
      if (prep.kind === 'many') return { kind: 'ambiguous' }
      if (prep.kind === 'one') return { kind: 'linked', target: prep.value.target }
      const item = findLoose(itemIndex, text)
      if (item.kind === 'many') return { kind: 'ambiguous' }
      if (item.kind === 'one') return toItem(item.value)
      return { kind: 'none' }
    },
  }
}

/**
 * Los renglones de una ficha. Cada fila se une con el renglón que la ficha ya tenía en HUB: primero el que dice lo
 * mismo que bajó (es el mismo renglón: no se le toca a qué apunta); después, el del mismo texto escrito distinto
 * (conserva lo que la planilla no trae). Lo demás se busca por nombre. Devuelve `false` si la ficha se lleva a sí
 * misma (queda con el problema anotado).
 */
function buildLines(group: Group, resolve: Resolver, reading: Reading): Built | false {
  const old = group.existing?.lines ?? []
  if (!reading.has('ingredient')) {
    // Sin la columna, los ingredientes no se tocan.
    return {
      group,
      lines: old.map((line) => sameLine(line, group.line)),
      from: old.map((_, index) => index),
      unlinked: [],
      moved: false,
    }
  }

  const used = new Set<number>()
  const same: Array<number | undefined> = group.lines.map(() => undefined)
  const alike: Array<number | undefined> = group.lines.map(() => undefined)
  const cells = old.map((line) => plainKey(ingredientCell(line, reading.lookups)))
  const labels = old.map((line) => labelKey(line.label))
  group.lines.forEach((fileLine, k) => {
    const key = plainKey(fileLine.text)
    const j = cells.findIndex((cell, index) => cell === key && !used.has(index))
    if (j < 0) return
    used.add(j)
    same[k] = j
  })
  group.lines.forEach((fileLine, k) => {
    if (same[k] !== undefined) return
    const key = labelKey(fileLine.text)
    if (!key) return
    const j = labels.findIndex((label, index) => label === key && !used.has(index))
    if (j < 0) return
    used.add(j)
    alike[k] = j
  })

  const entries: Array<{
    line: SheetLine
    from: number | null
    reason: SheetUnlinked['reason'] | null
  }> = []
  let ok = true
  group.lines.forEach((fileLine, k) => {
    const sameIndex = same[k]
    const alikeIndex = alike[k]
    const kept = sameIndex === undefined ? undefined : old[sameIndex]
    const similar = alikeIndex === undefined ? undefined : old[alikeIndex]
    const source = kept ?? similar
    let target: SheetTarget | null = null
    let label = fileLine.text
    let noCost = false
    let reason: SheetUnlinked['reason'] | null = null
    if (kept) {
      // La celda dice lo mismo que bajó: es el mismo renglón, con lo que tenía (si estaba sin vincular, sigue así y
      // no se avisa de nuevo: eso ya lo muestra «Para completar»).
      target = targetOfLine(kept)
      // Vinculado, la celda trae el nombre de aquello a lo que apunta y el texto del papel no se toca. Sin
      // vincular, la celda es el texto: si le corrigieron una mayúscula, vale lo escrito.
      label = target || collapse(kept.label) === fileLine.text ? kept.label : fileLine.text
      noCost = kept.noCost
    } else if (similar?.noCost) {
      // «Sal» y «sal (a gusto)»: sigue sin sumar costo.
      noCost = true
    } else {
      const exact = resolve.exact(fileLine.text, group.ref)
      const linked = similar ? targetOfLine(similar) : null
      if (exact.kind === 'linked') {
        target = exact.target
        // Por código: el renglón se llama como el insumo, no «INS-006».
        label = collapse(exact.name ?? '') || label
      } else if (exact.kind === 'self') {
        blame(
          group,
          fileLine.row,
          `«${fileLine.text}» es esta misma ficha, y una ficha no puede llevarse a sí misma.`,
        )
        ok = false
        return
      } else if (exact.kind === 'ambiguous') reason = 'ambiguous'
      else if (similar && linked) {
        // Mismo texto que en HUB, escrito distinto: vale lo que HUB ya tenía decidido para ese renglón.
        target = linked
        label = similar.label
      } else {
        const loose = resolve.loose(fileLine.text, group.ref)
        if (loose.kind === 'linked') target = loose.target
        else reason = loose.kind === 'ambiguous' ? 'ambiguous' : 'unknown'
      }
    }
    // Lo que la planilla no trae (la columna no vino) es lo que el renglón tenía.
    const fileQty = reading.has('qty') ? fileLine.qty : (source?.qty ?? null)
    const qty = source && sameNumber(source.qty, fileQty) ? source.qty : fileQty
    const unit =
      reading.has('unit') || fileLine.unit !== null ? fileLine.unit : (source?.unit ?? null)
    const note = reading.has('note') ? fileLine.note : (source?.note ?? null)
    entries.push({
      line: {
        row: fileLine.row,
        target,
        label,
        qty,
        unit,
        // «2 fetas (40 g)» es la cantidad como la dice el papel: si la cantidad o la unidad cambian, ya no vale.
        qtyText:
          source && sameNumber(source.qty, qty) && source.unit === unit ? source.qtyText : null,
        // La misma aclaración, con espacios de más en HUB, no es un cambio.
        note: source?.note && collapse(source.note) === note ? source.note : note,
        noCost,
      },
      from: sameIndex ?? alikeIndex ?? null,
      reason,
    })
  })
  if (!ok) return false

  // El orden de los ingredientes que la ficha ya tenía no se cambia desde la planilla: así se puede ordenar y filtrar
  // en Excel sin desarmar las fichas (el orden se cambia desde la ficha, con Subir y Bajar). Si vienen en el mismo
  // orden, lo nuevo queda donde se escribió; si vienen en otro, quedan como en HUB y lo nuevo va al final.
  const origins = entries.flatMap((entry) => (entry.from === null ? [] : [entry.from]))
  const moved = origins.some((from, index) => index > 0 && from < (origins[index - 1] ?? 0))
  const ordered = moved
    ? [
        ...entries
          .filter((entry) => entry.from !== null)
          .sort((a, b) => (a.from ?? 0) - (b.from ?? 0)),
        ...entries.filter((entry) => entry.from === null),
      ]
    : entries
  return {
    group,
    lines: ordered.map((entry) => entry.line),
    from: ordered.map((entry) => entry.from),
    unlinked: ordered.flatMap((entry, index) =>
      entry.reason ? [{ index, reason: entry.reason }] : [],
    ),
    moved,
  }
}

/** Las fichas que lleva adentro (`r:<id>` de HUB, `n:<clave>` nueva). */
function innerRefs(lines: ReadonlyArray<Pick<SheetLine, 'target'>>): string[] {
  return lines.flatMap((line) => {
    const key = line.target?.kind === 'item' ? null : targetKey(line.target)
    return key ? [key] : []
  })
}

/** El camino `desde → … → desde`, si lo hay. */
function findCycle(start: string, edges: (ref: string) => readonly string[]): string[] | null {
  const parent = new Map<string, string>()
  const queue: string[] = []
  const reach = (from: string, to: string) => {
    if (parent.has(to) || to === start) return
    parent.set(to, from)
    queue.push(to)
  }
  for (const next of edges(start)) {
    if (next === start) return [start, start]
    reach(start, next)
  }
  for (let i = 0; i < queue.length; i++) {
    const ref = queue[i]
    if (ref === undefined) break
    for (const next of edges(ref)) {
      if (next !== start) {
        reach(ref, next)
        continue
      }
      const path = [start]
      let at: string | undefined = ref
      while (at !== undefined && at !== start) {
        path.push(at)
        at = parent.get(at)
      }
      path.push(start)
      return path.reverse()
    }
  }
  return null
}

/**
 * Resuelve los ingredientes de todas las fichas que se cargan. Una ficha que se lleva a sí misma, o que cierra un
 * círculo (A lleva B, B lleva A), deja de cargarse; y eso cambia a qué apuntan las demás (la que llevaba una
 * preparación nueva que ya no se carga queda con su texto; la que llevaba una de HUB sigue con la de HUB): se repite
 * hasta que no caiga ninguna más. `edges` dice qué fichas lleva adentro cada una, como va a quedar.
 */
function resolveIngredients(
  groups: readonly Group[],
  reading: Reading,
): { nodes: Node[]; builtByRef: Map<string, Built>; edges: (ref: string) => string[] } {
  const { recipeById } = reading.lookups
  let nodes: Node[] = []
  let builtByRef = new Map<string, Built>()
  let edges: (ref: string) => string[] = () => []
  for (let round = 0; round <= groups.length; round++) {
    const good = groups.filter(isGood)
    const replaced = new Set(good.flatMap((group) => (group.existing ? [group.existing.id] : [])))
    nodes = [
      ...good.map(
        (group): Node => ({
          ref: group.ref,
          names: group.existing ? [group.name, group.existing.name] : [group.name],
          kind: group.kind,
          target: group.existing
            ? { kind: 'recipe', id: group.existing.id }
            : { kind: 'new', key: group.ref.slice(2) },
        }),
      ),
      // Las de HUB que la planilla no cambia siguen estando, como están.
      ...reading.catalog.recipes
        .filter((recipe) => !replaced.has(recipe.id))
        .map(
          (recipe): Node => ({
            ref: `r:${recipe.id}`,
            names: [recipe.name],
            kind: recipe.kind,
            target: { kind: 'recipe', id: recipe.id },
          }),
        ),
    ]
    const resolve = resolverFor(nodes, reading.activeItems)

    const built = new Map<string, Built>()
    let fell = false
    for (const group of good) {
      const lines = buildLines(group, resolve, reading)
      if (lines) built.set(group.ref, lines)
      else fell = true
    }
    builtByRef = built

    const cache = new Map<string, string[]>()
    edges = (ref) => {
      const cached = cache.get(ref)
      if (cached) return cached
      const fromSheet = built.get(ref)
      const recipe = ref.startsWith('r:') ? recipeById.get(ref.slice(2)) : undefined
      const out = fromSheet
        ? innerRefs(fromSheet.lines)
        : (recipe?.lines ?? []).flatMap((line) =>
            line.subRecipeId ? [`r:${line.subRecipeId}`] : [],
          )
      cache.set(ref, out)
      return out
    }
    const nameOfRef = (ref: string): string =>
      built.get(ref)?.group.existing?.name ??
      built.get(ref)?.group.name ??
      recipeById.get(ref.slice(2))?.name ??
      'otra ficha'
    for (const group of good) {
      if (!isGood(group)) continue
      const path = findCycle(group.ref, edges)
      if (!path) continue
      // «A» lleva «B», que lleva «A».
      const [first, ...rest] = path.map((ref) => `«${nameOfRef(ref)}»`)
      blame(
        group,
        group.line,
        `Se arma un círculo: ${first} lleva ${rest.join(', que lleva ')}. Una ficha no puede terminar llevándose a sí misma: sacá uno de esos ingredientes.`,
      )
      fell = true
    }
    if (!fell) break
  }
  return { nodes, builtByRef, edges }
}

// ── 5. Con qué producto de la carta se vende cada una ──

/**
 * Si la columna vino, la lista de la planilla reemplaza a la de la ficha: los que siguen conservan sus porciones y
 * los nuevos van con 1. Un producto que no está en la carta se avisa y la ficha se carga sin ese. Un producto, una
 * sola ficha: si dos lo piden, queda en la que ya lo tenía, o en la primera.
 */
function assignProducts(
  groups: readonly Group[],
  reading: Reading,
): { productsOf: Map<Group, SheetProduct[]>; warnings: SheetWarning[] } {
  const { menuById, linksOf, ownerOf } = reading
  const good = groups.filter(isGood)
  const productIndex = buildIndex(reading.menu, (product) => [productCell(product.name)])
  // Con dos productos que se llaman igual, el que está a la venta.
  const preferActive = (list: readonly MenuProduct[]) => {
    const active = list.filter((product) => product.active)
    return active.length > 0 ? active : list
  }
  const keep = (link: Link): SheetProduct => ({
    menuItemId: link.menuItemId,
    name: menuById.get(link.menuItemId)?.name ?? '',
    portions: link.portions,
    movedFrom: null,
  })
  const warnings: SheetWarning[] = []
  const productsOf = new Map<Group, SheetProduct[]>()
  const wanted = new Map<Group, Array<{ name: string; product: MenuProduct }>>()
  const takenBy = new Map<string, Group>()
  for (const group of good) {
    const before = group.existing
    const current = before ? linksOf(before.id) : []
    if (!isSold(group.kind)) {
      // Una preparación no se vende sola: si era un plato, deja sus productos.
      productsOf.set(group, before && !isSold(before.kind) ? current.map(keep) : [])
      if (group.productNames && group.productNames.length > 0) {
        warnings.push({
          line: group.line,
          recipe: group.name,
          text: 'Una preparación no se vende sola: lo que dice «Se vende como» no se usa.',
        })
      }
      continue
    }
    if (group.productNames === null) {
      productsOf.set(group, current.map(keep))
      for (const link of current) takenBy.set(link.menuItemId, group)
      continue
    }
    // Los que la ficha ya tiene y la planilla sigue nombrando quedan con sus porciones.
    const pool = new Map<string, Link[]>()
    const kept: SheetProduct[] = []
    for (const link of current) {
      const product = menuById.get(link.menuItemId)
      const key = product ? plainKey(productCell(product.name)) : ''
      // Uno que la planilla no puede nombrar (no está en la carta que se lee, o no tiene nombre) no se toca.
      if (!key) kept.push(keep(link))
      else pool.set(key, [...(pool.get(key) ?? []), link])
    }
    const fresh: Array<{ name: string; product: MenuProduct }> = []
    for (const name of group.productNames) {
      const link = pool.get(plainKey(name))?.shift()
      if (link) {
        kept.push(keep(link))
        continue
      }
      const exact = findExact(productIndex, name, preferActive)
      const found =
        exact.kind === 'none' ? findLoose(productIndex, name, undefined, preferActive) : exact
      if (found.kind === 'one') fresh.push({ name, product: found.value })
      else {
        warnings.push({
          line: group.line,
          recipe: group.name,
          text:
            found.kind === 'many'
              ? `En la carta hay más de un producto que se llama «${name}»: la ficha se carga sin ese. Unilo desde la ficha.`
              : `«${name}» no está en la carta: la ficha se carga sin ese producto.`,
        })
      }
    }
    productsOf.set(group, kept)
    for (const product of kept) takenBy.set(product.menuItemId, group)
    wanted.set(group, fresh)
  }
  // La ficha de la planilla que no se carga (tiene un problema) no pierde por eso el producto que sigue nombrando:
  // cuando la corrijan, tiene que seguir siendo suyo.
  for (const group of groups) {
    if (isGood(group) || !group.existing) continue
    const named = group.productNames ? new Set(group.productNames.map(plainKey)) : null
    for (const link of linksOf(group.existing.id)) {
      const product = menuById.get(link.menuItemId)
      const stillNamed = !named || (product && named.has(plainKey(productCell(product.name))))
      if (stillNamed && !takenBy.has(link.menuItemId)) takenBy.set(link.menuItemId, group)
    }
  }
  for (const group of good) {
    const list = productsOf.get(group) ?? []
    for (const { name, product } of wanted.get(group) ?? []) {
      const holder = takenBy.get(product.id)
      if (holder === group) continue
      if (holder) {
        warnings.push({
          line: group.line,
          recipe: group.name,
          text: `«${name}» ya se vende con la ficha «${holder.existing?.name ?? holder.name}» de esta planilla: queda en esa.`,
        })
        continue
      }
      takenBy.set(product.id, group)
      const owner = ownerOf.get(product.id)
      list.push({
        menuItemId: product.id,
        name: product.name,
        portions: 1,
        movedFrom: owner && owner !== group.existing?.id ? owner : null,
      })
    }
    productsOf.set(group, list)
  }
  return { productsOf, warnings }
}

// ── 6. Qué cambia ──

function qtyLabel(qty: number | null, unit: Unit | null): string {
  return qty === null ? 'sin cantidad' : formatQty(qty, unit)
}

function shortText(text: string): string {
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text
}

/** Cuántos cambios de ingredientes se listan de una ficha antes de resumir el resto. */
const MAX_LINE_CHANGES = 8

/** Los cambios de una ficha, en castellano: «5 ingredientes (tenía 3)», «rinde 3 kg (era 2 kg)». */
function describeChanges(input: {
  readonly before: Recipe
  readonly beforeProducts: readonly Link[]
  readonly next: SheetRecipe
  /** De qué renglón de `before` sale cada renglón de `next`. */
  readonly from: ReadonlyArray<number | null>
  /** Cómo se llama hoy aquello a lo que apunta un renglón. */
  readonly targetName: (target: SheetTarget | null, fallback: string) => string
  readonly reading: Reading
}): string[] {
  const { before, beforeProducts, next, from, targetName, reading } = input
  const { menuById, lookups } = reading
  const targetText = (target: SheetTarget): string => {
    const name = targetName(target, '')
    if (target.kind === 'item') return name ? `el insumo «${name}»` : 'un insumo de Compras'
    return name ? `la ficha «${name}»` : 'otra ficha'
  }
  const changes: string[] = []
  if (before.kind !== next.kind) {
    changes.push(`pasa a ser ${KIND_NAME[next.kind]} (era ${KIND_NAME[before.kind]})`)
  }
  if (
    !sameNumber(before.yieldQty, next.yieldQty) ||
    before.yieldUnit !== next.yieldUnit ||
    (before.kind !== next.kind && yieldText(before) !== yieldText(next))
  ) {
    changes.push(`rinde ${yieldText(next)} (era ${yieldText(before)})`)
  }
  if ((before.category ?? '') !== (next.category ?? '')) {
    changes.push(
      next.category
        ? `categoría «${next.category}» (${before.category ? `era «${before.category}»` : 'no tenía'})`
        : `queda sin categoría (era «${before.category}»)`,
    )
  }

  const productKey = (list: readonly Link[]) =>
    list
      .map((p) => `${p.menuItemId}:${p.portions}`)
      .sort()
      .join(',')
  if (productKey(beforeProducts) !== productKey(next.products)) {
    const was = beforeProducts
      .map((p) => menuById.get(p.menuItemId)?.name ?? '')
      .filter((name) => name !== '')
    changes.push(
      next.products.length > 0
        ? `ahora se vende como ${quoted(next.products.map((p) => p.name))}${was.length > 0 ? ` (antes: ${quoted(was)})` : ''}`
        : `ya no se vende como ${was.length > 0 ? quoted(was) : 'ningún producto de la carta'}`,
    )
    for (const product of next.products) {
      const owner = product.movedFrom ? lookups.recipeById.get(product.movedFrom) : undefined
      if (owner) {
        changes.push(`«${product.name}» hoy está en la ficha «${owner.name}»: pasa a esta`)
      }
    }
  }

  const old = before.lines
  if (old.length !== next.lines.length) {
    changes.push(
      next.lines.length === 0
        ? `queda sin ingredientes (tenía ${formatNumber(old.length, 0)})`
        : `${count(next.lines.length, 'ingrediente', 'ingredientes')} (tenía ${formatNumber(old.length, 0)})`,
    )
  }
  const details: string[] = []
  const usedOld = new Set<number>()
  next.lines.forEach((line, index) => {
    const origin = from[index] ?? null
    const source = origin === null ? undefined : old[origin]
    const name = targetName(line.target, line.label)
    if (origin === null || !source) {
      details.push(
        `se agrega ${name}${line.qty === null ? '' : ` (${qtyLabel(line.qty, line.unit)})`}`,
      )
      return
    }
    usedOld.add(origin)
    if (targetKey(targetOfLine(source)) !== targetKey(line.target)) {
      details.push(
        line.target
          ? `«${line.label}» ahora va con ${targetText(line.target)}`
          : `«${line.label}» queda sin vincular`,
      )
    } else if (source.label !== line.label) {
      details.push(`«${source.label}» ahora dice «${line.label}»`)
    }
    if (!sameNumber(source.qty, line.qty) || source.unit !== line.unit) {
      details.push(
        `${name}: ${qtyLabel(line.qty, line.unit)} (era ${qtyLabel(source.qty, source.unit)})`,
      )
    }
    if ((source.note ?? '') !== (line.note ?? '')) {
      details.push(
        line.note
          ? `${name}: aclaración «${shortText(line.note)}»`
          : `${name}: queda sin aclaración`,
      )
    }
  })
  old.forEach((line, index) => {
    if (!usedOld.has(index)) details.push(`se saca ${ingredientCell(line, lookups)}`)
  })
  changes.push(...details.slice(0, MAX_LINE_CHANGES))
  if (details.length > MAX_LINE_CHANGES) {
    changes.push(
      `y ${count(details.length - MAX_LINE_CHANGES, 'cambio más', 'cambios más')} en los ingredientes`,
    )
  }
  // No debería pasar: si la ficha no queda igual, algo de lo de arriba lo dice.
  if (changes.length === 0) changes.push('cambian los ingredientes')
  return changes
}

// ── 7. En qué orden se guardan ──

/**
 * Lo que va adentro de otra ficha, antes que ella (también si la cadena pasa por una ficha de HUB que no se guarda);
 * primero las preparaciones y después los platos y los eventos. Así la base nunca ve, a mitad de camino, una ficha
 * que lleva a otra que todavía no existe ni un círculo que al terminar no está.
 */
function saveOrder(
  saved: ReadonlyMap<string, SheetRecipe>,
  edges: (ref: string) => readonly string[],
): string[] {
  const order: string[] = []
  const visited = new Set<string>()
  // Sin recursión: una cadena larga de preparaciones no tiene por qué llenar la pila.
  const visit = (start: string) => {
    const stack: Array<{ ref: string; next: readonly string[]; at: number }> = []
    const open = (ref: string) => {
      if (visited.has(ref)) return
      visited.add(ref)
      stack.push({ ref, next: edges(ref), at: 0 })
    }
    open(start)
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      if (!top) break
      const child = top.next[top.at]
      if (child !== undefined) {
        top.at++
        open(child)
        continue
      }
      stack.pop()
      if (saved.has(top.ref)) order.push(top.ref)
    }
  }
  const preparationsFirst = [...saved.entries()].sort(
    (a, b) => Number(isSold(a[1].kind)) - Number(isSold(b[1].kind)),
  )
  for (const [ref] of preparationsFirst) visit(ref)
  return order
}

/** A cuántos textos distintos sin vincular se les busca un parecido (los que más se repiten). */
const MAX_SUGGESTED = 200

/**
 * El parecido que se sugiere para lo que queda sin vincular (nunca se vincula solo): una preparación o un insumo
 * activo, y nunca la misma ficha. El mismo texto en nueve fichas se busca una sola vez. Comparar un texto contra todo
 * Compras es lo único lento de la lectura: con una planilla que casi no coincide con HUB (cientos de textos
 * distintos), se les busca a los que más se repiten, que son los que la vista previa muestra primero.
 */
function withSuggestions(
  loose: ReadonlyArray<{ readonly entry: SheetUnlinked; readonly self: string }>,
  nodes: readonly Node[],
  activeItems: readonly CostItem[],
): SheetUnlinked[] {
  const uses = new Map<string, number>()
  for (const { entry } of loose) {
    const key = plainKey(entry.text)
    uses.set(key, (uses.get(key) ?? 0) + 1)
  }
  // El orden de `sort` es estable: a igual cantidad, el que aparece primero en la planilla.
  const wanted = new Set(
    [...uses.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SUGGESTED)
      .map(([key]) => key),
  )
  const candidates = [
    ...nodes
      .filter((node) => node.kind === 'prep')
      .map((node) => ({
        target: { kind: 'recipe' as const, id: node.ref },
        name: node.names.at(-1) ?? '',
      })),
    ...activeItems.map((item) => ({
      target: { kind: 'item' as const, id: item.id },
      name: item.name,
    })),
  ]
  const found = new Map<string, Suggestion[]>()
  return loose.map(({ entry, self }) => {
    const key = plainKey(entry.text)
    if (!wanted.has(key)) return entry
    let list = found.get(key)
    if (!list) {
      list = suggestTargets(entry.text, candidates, 2)
      found.set(key, list)
    }
    return { ...entry, suggestion: list.find((s) => s.target.id !== self)?.name ?? null }
  })
}

/**
 * Lee la planilla y la compara con HUB: qué fichas son nuevas, cuáles cambian (y cómo), cuántas quedan igual, qué
 * filas tienen problemas y qué ingredientes quedan sin vincular.
 */
export function readRecipesSheet(
  rows: readonly (readonly Cell[])[],
  input: {
    readonly catalog: RecipeSheetCatalog
    readonly menu: readonly MenuProduct[]
    /**
     * Buscarle un parecido a lo que queda sin vincular (lo que muestra la vista previa). Es lo único caro de la
     * lectura y no cambia lo que se guarda ni la huella: al guardar se pide sin él.
     */
    readonly suggestions?: boolean
  },
): RecipesSheetPlan {
  const header = findHeaderRow(
    rows,
    HEADER_RULES,
    (c) => c.recipe !== undefined && Object.keys(c).length >= 2,
    15,
  )
  if (!header) return EMPTY_PLAN
  const columns = header.columns
  const { catalog, menu } = input
  const itemById = new Map(catalog.items.map((item) => [item.id, item]))
  const recipeById = new Map(catalog.recipes.map((recipe) => [recipe.id, recipe]))
  const menuById = new Map(menu.map((product) => [product.id, product]))
  const linksByRecipe = new Map<string, Link[]>()
  const ownerOf = new Map<string, string>()
  for (const link of catalog.products) {
    ownerOf.set(link.menuItemId, link.recipeId)
    const list = linksByRecipe.get(link.recipeId) ?? []
    list.push({ menuItemId: link.menuItemId, portions: link.portions })
    linksByRecipe.set(link.recipeId, list)
  }
  const reading: Reading = {
    has: (field) => columns[field] !== undefined,
    at: (row, field) => {
      const index = columns[field]
      return index === undefined ? undefined : row[index]
    },
    catalog,
    menu,
    lookups: { itemById, recipeById },
    menuById,
    linksOf: (recipeId) => linksByRecipe.get(recipeId) ?? [],
    ownerOf,
    activeItems: sheetItems(catalog),
  }

  const { groups, orphans, examples, read } = groupRows(rows, header.index + 1, reading)
  const { inSheet, split } = matchRecipes(groups, catalog)
  for (const group of groups) {
    readHeader(group, reading)
    if (reading.has('ingredient')) readLines(group, reading)
  }
  const { nodes, builtByRef, edges } = resolveIngredients(groups, reading)
  const products = assignProducts(groups, reading)
  const good = groups.filter(isGood)
  const warnings = [...good.flatMap((group) => group.warnings), ...products.warnings]

  const newNames = new Map(good.filter((g) => !g.existing).map((g) => [g.ref.slice(2), g.name]))
  const targetName = (target: SheetTarget | null, fallback: string): string => {
    if (!target) return fallback
    if (target.kind === 'item') return itemById.get(target.id)?.name ?? fallback
    if (target.kind === 'recipe') return recipeById.get(target.id)?.name ?? fallback
    return newNames.get(target.key) ?? fallback
  }
  const byPosition = (a: SheetProduct, b: SheetProduct) =>
    (menuById.get(a.menuItemId)?.position ?? 0) - (menuById.get(b.menuItemId)?.position ?? 0) ||
    a.name.localeCompare(b.name, 'es')

  const soldIndex = buildIndex(
    nodes.filter((node) => node.kind !== 'prep'),
    (node) => node.names,
  )

  const creates: SheetCreate[] = []
  const updates: SheetUpdate[] = []
  /** Lo que queda sin vincular, con la ficha que lo lleva (para no sugerirle a una ficha ella misma). */
  const loose: Array<{ entry: SheetUnlinked; self: string }> = []
  let same = 0
  for (const group of good) {
    const built = builtByRef.get(group.ref)
    if (!built) continue
    const before = group.existing
    const soldAs = [...(products.productsOf.get(group) ?? [])].sort(byPosition)
    const next: SheetRecipe = {
      kind: group.kind,
      name: before?.name ?? group.name,
      category: group.category,
      description: before?.description ?? null,
      yieldQty: group.yieldQty,
      yieldUnit: group.yieldUnit,
      // «22 bolas» deja de tener sentido si ahora rinde en kilos.
      yieldLabel: before && before.yieldUnit === group.yieldUnit ? before.yieldLabel : null,
      equiv: before?.equiv ?? NO_EQUIV,
      steps: before?.steps ?? [],
      notes: before?.notes ?? null,
      lines: built.lines,
      products: soldAs,
    }
    const beforeProducts = before ? reading.linksOf(before.id) : []
    if (
      before &&
      JSON.stringify(recipeTuple(currentRecipe(before, beforeProducts))) ===
        JSON.stringify(recipeTuple(next))
    ) {
      same++
      continue
    }

    if (before) {
      updates.push({
        recipeId: before.id,
        line: group.line,
        name: next.name,
        changes: describeChanges({
          before,
          beforeProducts,
          next,
          from: built.from,
          targetName,
          reading,
        }),
        before: { recipe: before, products: beforeProducts },
        next,
      })
    } else {
      creates.push({
        key: group.ref.slice(2),
        line: group.line,
        name: next.name,
        detail: [
          KIND_NAME[next.kind],
          `rinde ${yieldText(next)}`,
          next.lines.length === 0
            ? 'sin ingredientes'
            : count(next.lines.length, 'ingrediente', 'ingredientes'),
          soldAs.length > 0 ? `se vende como ${quoted(soldAs.map((p) => p.name))}` : null,
          next.category,
        ]
          .filter(Boolean)
          .join(' · '),
        next,
      })
    }
    for (const { index, reason } of built.unlinked) {
      const line = built.lines[index]
      if (!line) continue
      loose.push({
        self: group.ref,
        entry: {
          line: line.row,
          recipe: next.name,
          text: line.label,
          suggestion: null,
          reason:
            reason === 'unknown' && findExact(soldIndex, line.label).kind !== 'none'
              ? 'sold'
              : reason,
        },
      })
    }
  }
  const unlinked =
    input.suggestions === false
      ? loose.map(({ entry }) => entry)
      : withSuggestions(loose, nodes, reading.activeItems)

  const saved = new Map<string, SheetRecipe>([
    ...creates.map((c) => [`n:${c.key}`, c.next] as const),
    ...updates.map((u) => [`r:${u.recipeId}`, u.next] as const),
  ])
  const problems: SheetProblem[] = [
    ...orphans,
    ...groups.flatMap((group) =>
      [...group.reasons].map(([line, reasons]) => ({ line, recipe: group.name, reasons })),
    ),
  ].sort((a, b) => a.line - b.line)

  return {
    noColumns: false,
    missing: RECIPE_SHEET_COLUMNS.filter((c) => c.field !== 'recipe' && !reading.has(c.field)).map(
      (c) => c.title,
    ),
    rows: read,
    creates,
    updates,
    same,
    problems,
    skipped: groups.filter((group) => !isGood(group)).length,
    warnings: warnings.sort((a, b) => a.line - b.line),
    unlinked: unlinked.sort((a, b) => a.line - b.line),
    notInSheet: catalog.recipes.filter((recipe) => !inSheet.has(recipe.id)).length,
    examples,
    split,
    reordered: good.filter((group) => builtByRef.get(group.ref)?.moved).length,
    order: saveOrder(saved, edges),
  }
}

/**
 * La huella de lo que se va a guardar, con cómo estaba cada ficha: si entre la vista previa y el guardado alguien
 * cambió una (o un insumo, o la carta, y eso mueve a qué apunta algo), no se guarda y se vuelve a mostrar.
 */
export function recipesSheetFingerprint(plan: RecipesSheetPlan): string {
  return sha256HexSync(
    JSON.stringify({
      c: plan.creates.map((c) => [c.key, recipeTuple(c.next)]),
      u: plan.updates.map((u) => [
        u.recipeId,
        u.before.recipe,
        [...u.before.products].sort((a, b) => a.menuItemId.localeCompare(b.menuItemId)),
        recipeTuple(u.next),
      ]),
      o: plan.order,
    }),
  )
}

/** Una ficha como la espera la base (`cst_save_recipe`, de a muchas en `cst_import_recipes`). */
export type RecipeSheetPayload = {
  /** La ficha de HUB que se cambia. */
  id?: string
  /** El id que va a tener una ficha nueva (lo necesitan las que la llevan adentro). */
  new_id?: string
  kind: RecipeKind
  name: string
  category: string | null
  description: string | null
  yield_qty: number
  yield_unit: Unit
  yield_label: string | null
  g_per_u: number | null
  ml_per_u: number | null
  kg_per_l: number | null
  steps: string[]
  notes: string | null
  lines: Array<{
    item_id: string | null
    sub_recipe_id: string | null
    label: string
    qty: number | null
    unit: Unit | null
    qty_text: string | null
    note: string | null
    no_cost: boolean
  }>
  products: Array<{ menu_item_id: string; portions: number }>
}

/**
 * Lo que se le manda a la base, en orden: las preparaciones que van adentro de otras primero, después los platos y
 * los eventos. `newId` arma el id de cada ficha nueva; el renglón que la lleva apunta a ese id. Las fichas que quedan
 * igual no van.
 */
export function recipesSheetPayload(
  plan: RecipesSheetPlan,
  newId: () => string,
): RecipeSheetPayload[] {
  const ids = new Map(plan.creates.map((c) => [c.key, newId()]))
  const creates = new Map(plan.creates.map((c) => [`n:${c.key}`, c]))
  const updates = new Map(plan.updates.map((u) => [`r:${u.recipeId}`, u]))
  const body = (recipe: SheetRecipe) => ({
    kind: recipe.kind,
    name: recipe.name,
    category: recipe.category,
    description: recipe.description,
    yield_qty: recipe.yieldQty,
    yield_unit: recipe.yieldUnit,
    yield_label: recipe.yieldLabel,
    g_per_u: recipe.equiv.gPerU,
    ml_per_u: recipe.equiv.mlPerU,
    kg_per_l: recipe.equiv.kgPerL,
    steps: [...recipe.steps],
    notes: recipe.notes,
    lines: recipe.lines.map((line) => {
      const target = line.target
      let subRecipeId: string | null = null
      if (target?.kind === 'recipe') subRecipeId = target.id
      if (target?.kind === 'new') {
        const id = ids.get(target.key)
        // No puede pasar: el plan solo apunta a las nuevas que se guardan. Mejor frenar que guardar a medias.
        if (!id) throw new Error('recipes_sheet_missing_prep')
        subRecipeId = id
      }
      return {
        item_id: target?.kind === 'item' ? target.id : null,
        sub_recipe_id: subRecipeId,
        label: line.label,
        qty: line.qty,
        unit: line.unit,
        qty_text: line.qtyText,
        note: line.note,
        no_cost: line.noCost,
      }
    }),
    products: recipe.products.map((p) => ({ menu_item_id: p.menuItemId, portions: p.portions })),
  })
  return plan.order.flatMap((ref): RecipeSheetPayload[] => {
    const create = creates.get(ref)
    if (create) {
      const id = ids.get(create.key)
      return id ? [{ new_id: id, ...body(create.next) }] : []
    }
    const update = updates.get(ref)
    return update ? [{ id: update.recipeId, ...body(update.next) }] : []
  })
}

// ─── El libro que se baja ────────────────────────────────────────────────────

export const RECIPES_SHEET_NAME = 'Fichas'
const LISTS_SHEET = 'Listas'
const HELP_SHEET = 'Cómo usarla'

/** «fichas-hub-2026-12-21.xlsx». */
export function recipesSheetFileName(slug: string, today: string): string {
  const safe = slug.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()
  return `fichas-${safe}-${today}.xlsx`
}

/** Las tres filas de muestra de la planilla vacía: una preparación y el plato que la lleva. */
const EXAMPLE_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  [
    `${EXAMPLE_PREFIX} Salsa de tomate`,
    'Preparación',
    2,
    'kg',
    null,
    'Salsas',
    'Tomate triturado',
    2,
    'kg',
    null,
  ],
  [
    `${EXAMPLE_PREFIX} Pizza muzzarella`,
    'Plato',
    1,
    'porciones',
    'Pizza muzzarella',
    'Pizzas',
    `${EXAMPLE_PREFIX} Salsa de tomate`,
    150,
    'g',
    null,
  ],
  [
    `${EXAMPLE_PREFIX} Pizza muzzarella`,
    'Plato',
    1,
    'porciones',
    'Pizza muzzarella',
    'Pizzas',
    'Muzzarella',
    350,
    'g',
    'rallada',
  ],
]

/**
 * El libro: la hoja «Fichas» (la que se edita y se sube), «Cómo usarla» y la oculta «Listas», de donde salen las
 * opciones de Tipo, Unidad e Ingrediente. Primero las preparaciones, después los platos y los eventos, por nombre;
 * cada fila repite los datos de su ficha, así se puede filtrar y ordenar. Sin fichas, baja con tres filas de muestra.
 */
export function recipesWorkbook(input: {
  readonly catalog: RecipeSheetCatalog
  readonly menu: readonly MenuProduct[]
  readonly barName: string
  /** «21/12/2026 18:54». */
  readonly downloadedAt: string
}): XlsxSheetSpec[] {
  const { catalog, menu } = input
  const lookups: Lookups = {
    itemById: new Map(catalog.items.map((item) => [item.id, item])),
    recipeById: new Map(catalog.recipes.map((recipe) => [recipe.id, recipe])),
  }
  const menuById = new Map(menu.map((product) => [product.id, product]))
  const soldAs = new Map<string, MenuProduct[]>()
  for (const link of catalog.products) {
    const product = menuById.get(link.menuItemId)
    if (product) soldAs.set(link.recipeId, [...(soldAs.get(link.recipeId) ?? []), product])
  }
  const recipes = [...catalog.recipes].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name, 'es'),
  )

  const data: Array<Array<string | number | null>> = []
  for (const recipe of recipes) {
    const head = [
      recipe.name,
      KIND_NAME[recipe.kind],
      recipe.yieldQty,
      yieldUnitCell(recipe),
      isSold(recipe.kind)
        ? [...(soldAs.get(recipe.id) ?? [])]
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'es'))
            .map((product) => productCell(product.name))
            .filter((name) => name !== '')
            .join('; ') || null
        : null,
      recipe.category,
    ]
    const lines = [...recipe.lines].sort((a, b) => a.position - b.position)
    // Una ficha sin ingredientes igual baja, con su fila.
    if (lines.length === 0) data.push([...head, null, null, null, null])
    for (const line of lines) {
      data.push([...head, ingredientCell(line, lookups), line.qty, line.unit, line.note])
    }
  }
  const withExamples = recipes.length === 0
  const rows = [RECIPE_SHEET_COLUMNS.map((c) => c.title), ...(withExamples ? EXAMPLE_ROWS : data)]

  // Lo que se puede elegir en «Ingrediente»: las preparaciones y los insumos activos, una vez cada nombre.
  const ingredients = [
    ...new Set(
      [
        ...catalog.recipes.filter((recipe) => recipe.kind === 'prep').map((recipe) => recipe.name),
        ...sheetItems(catalog).map((item) => item.name),
      ].map(collapse),
    ),
  ]
    .filter((name) => name !== '')
    .sort((a, b) => a.localeCompare(b, 'es'))
  const lists: Array<{ title: string; values: string[] }> = [
    { title: 'Tipos', values: [KIND_NAME.dish, KIND_NAME.prep, KIND_NAME.event] },
    { title: 'Unidades', values: ['g', 'kg', 'ml', 'L', 'u'] },
    { title: 'Rinde en', values: ['porciones', 'personas', 'kg', 'g', 'L', 'ml', 'u'] },
    { title: 'Ingredientes', values: ingredients },
  ]
  const longest = Math.max(...lists.map((l) => l.values.length))
  const listRows = [
    lists.map((l) => ({ value: l.title, style: 'header' as const })),
    ...Array.from({ length: longest }, (_, i) => lists.map((l) => l.values[i] ?? null)),
  ]
  const listRange = (column: number) => {
    const letter = columnName(column)
    const size = lists[column]?.values.length ?? 0
    return { sheet: LISTS_SHEET, range: `${letter}2:${letter}${size + 1}` }
  }
  const colLetter = (field: RecipeSheetField) =>
    columnName(RECIPE_SHEET_COLUMNS.findIndex((c) => c.field === field))
  // Las listas llegan más abajo que la última fila: para las fichas que se agregan.
  const lastRow = Math.max(rows.length + 400, 1000)
  const span = (field: RecipeSheetField) => `${colLetter(field)}2:${colLetter(field)}${lastRow}`
  const validations = [
    {
      range: span('kind'),
      source: listRange(0),
      strict: true,
      error: { title: 'Tipo', text: 'Elegí Plato, Preparación o Evento.' },
    },
    { range: span('yieldUnit'), source: listRange(2), strict: false },
    // Un ingrediente que HUB no conoce se puede escribir igual: queda sin vincular.
    ingredients.length > 0
      ? { range: span('ingredient'), source: listRange(3), strict: false }
      : null,
    {
      range: span('unit'),
      source: listRange(1),
      strict: true,
      error: { title: 'Unidad', text: 'Elegí g, kg, ml, L o u (unidades).' },
    },
  ].filter((v) => v !== null)

  const help: string[] = [
    'Cada fila es un ingrediente de una ficha. Las filas de una misma ficha van juntas, una abajo de la otra, con el mismo nombre en «Ficha».',
    'Tipo: Plato (lo que se vende, por porción), Preparación (un lote que usan otras fichas: una salsa, una masa) o Evento (lo que lleva la noche entera, por persona).',
    'Rinde y Unidad del rinde: un plato rinde porciones; un evento, personas; una preparación, kg, g, L, ml o u (unidades).',
    'Se vende como: el nombre del producto de la carta. Si son varios, separalos con punto y coma (;). Solo para platos y eventos.',
    'Ingrediente: el nombre de un insumo de Compras o de una preparación. Se elige de la lista o se escribe.',
    'Si escribís un ingrediente que HUB no conoce, la ficha se carga igual y ese queda «sin vincular»: después lo unís con un toque desde la ficha.',
    'Cantidad y Unidad: cuánto lleva, en g, kg, ml, L o u (unidades).',
    'Para agregar una ficha, sumá sus filas abajo. Para cambiar una, cambiá sus filas: los ingredientes de la ficha pasan a ser los de la planilla.',
    'Los datos de la ficha (Tipo, Rinde, Se vende como, Categoría) se repiten en cada fila, para poder filtrar y ordenar. Vale el de la primera fila de la ficha: si cambiás uno, cambialo ahí.',
    'Si ordenás la planilla por otra columna, antes de subirla volvé a ordenarla por «Ficha»: las filas de cada ficha tienen que quedar juntas. El orden de los ingredientes que la ficha ya tiene no se cambia desde acá: se cambia desde la ficha.',
    'Borrar las filas de una ficha no la borra de HUB: queda como está. Con otro nombre es una ficha nueva: el nombre se cambia desde la ficha.',
    'Los pasos, las notas y las equivalencias no están en la planilla: no se tocan.',
    'Cuando termines, subila en HUB › Compras › Fichas técnicas › Planilla: antes de guardar te mostramos qué cambia.',
    'En Google Sheets: abrila desde Drive y, para subirla, Archivo › Descargar › Microsoft Excel (.xlsx).',
    ...(withExamples
      ? [
          `Las filas que empiezan con «${EXAMPLE_PREFIX}» son de muestra y no se cargan: borralas o escribí encima.`,
        ]
      : []),
  ]

  return [
    {
      name: RECIPES_SHEET_NAME,
      header: true,
      rows,
      columns: RECIPE_SHEET_COLUMNS.map((c) => ({ width: c.width })),
      validations,
    },
    {
      name: HELP_SHEET,
      columns: [{ width: 120 }],
      rows: [
        [
          {
            value: `Fichas técnicas de ${input.barName}: cómo usar esta planilla`,
            style: 'title',
          },
        ],
        [null],
        ...help.map((line) => [`• ${line}`]),
        [null],
        [{ value: `Bajada de HUB el ${input.downloadedAt}.`, style: 'muted' }],
      ],
    },
    {
      name: LISTS_SHEET,
      hidden: true,
      rows: listRows,
      columns: lists.map(() => ({ width: 30 })),
    },
  ]
}
