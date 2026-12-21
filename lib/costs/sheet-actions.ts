'use server'

import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { openTable } from '@/lib/imports/detect'
import type { Cell } from '@/lib/imports/types'
import { isFeatureEnabled } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { getCostCatalog, getMenuProducts } from './queries'
import {
  MAX_SHEET_RECIPES,
  type RecipesSheetPlan,
  readRecipesSheet,
  recipesSheetFingerprint,
  recipesSheetPayload,
  type SheetUnlinked,
} from './sheet'
import { labelKey } from './suggest'

/**
 * Subir la planilla de fichas (`lib/costs/sheet.ts`): la vista previa y el guardado. Guardar vuelve a leer el archivo
 * y a compararlo con HUB en ese momento; si lo que se va a guardar no es lo que se vio (alguien cambió una ficha, un
 * insumo o la carta mientras tanto), no guarda y devuelve la vista previa nueva. Es de quien maneja Costos (permiso
 * `costs`), con la función prendida.
 *
 * Todas las fichas entran en una sola operación de la base (`cst_import_recipes`): o entran todas o ninguna. Esa
 * función ya deja su renglón en el registro de cambios.
 */

const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_ROWS = 3000
const MAX_COLUMNS = 40
/** Cuántos renglones de cada lista viajan a la pantalla (una planilla desordenada puede traer miles de problemas). */
const MAX_LISTED = 200

const NO_ACCESS = 'Tu rol no edita las fichas.'
const NO_FILE = 'Elegí la planilla con las fichas.'
const INVALID = 'Pedido inválido.'
const NOT_SAVED = 'No se pudo guardar. No cambió nada: probá de nuevo en un momento.'

const slugSchema = z.string().trim().min(1).max(80)
const fileSchema = z.instanceof(File).refine((file) => file.size > 0)
const previewSchema = z.object({ slug: slugSchema, file: fileSchema })
const applySchema = previewSchema.extend({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) })

/** Un ingrediente que queda sin vincular, juntado por texto: el mismo en nueve fichas es una sola cosa para resolver. */
export type RecipesSheetUnlinked = {
  key: string
  text: string
  /** En cuántos renglones aparece. */
  count: number
  /** Las primeras fichas que lo llevan, y cuántas son en total. */
  recipes: string[]
  recipeCount: number
  suggestion: string | null
  reason: SheetUnlinked['reason']
}

/**
 * Lo que ve la pantalla antes de guardar (sin ids ni valores crudos). Cada lista trae hasta `MAX_LISTED` renglones;
 * los números de al lado dicen cuántos son en total.
 */
export type RecipesSheetPreview = {
  fileName: string
  fingerprint: string
  rows: number
  /** Fichas nuevas y fichas que cambian: lo que se guarda. */
  created: number
  updated: number
  creates: Array<{ key: string; line: number; name: string; detail: string }>
  updates: Array<{ key: string; line: number; name: string; changes: string[] }>
  same: number
  /** Renglones que quedan sin vincular, y cuántos textos distintos son. */
  unlinkedLines: number
  unlinkedTexts: number
  unlinked: RecipesSheetUnlinked[]
  warningCount: number
  warnings: Array<{ key: string; line: number; recipe: string; text: string }>
  problemCount: number
  problems: Array<{ key: string; line: number; recipe: string; reasons: string[] }>
  /** Fichas que no se cargan porque tienen algún problema. */
  skipped: number
  /** De esas, las que vinieron con las filas repartidas (la planilla quedó ordenada por otra columna). */
  split: number
  /** Fichas cuyos ingredientes vinieron en otro orden: se dejó el que tienen en HUB. */
  reordered: number
  notInSheet: number
  /** Fichas de muestra («EJEMPLO ·») que se ignoraron. */
  examples: number
  /** Las columnas que no vinieron en el archivo: quedan como están. */
  missing: string[]
  noColumns: boolean
  /** Por qué no se puede guardar así como está (trae más fichas que las que entran de una vez), o `null`. */
  blocked: string | null
}

export type RecipesSheetPreviewState =
  | { ok: true; preview: RecipesSheetPreview }
  | { ok: false; message: string }

export type RecipesSheetApplyState =
  | {
      ok: true
      created: number
      updated: number
      /** Fichas con problemas, que no se cargaron. */
      skipped: number
      /** Ingredientes que quedaron sin vincular. */
      unlinked: number
    }
  | { ok: false; message: string; preview?: RecipesSheetPreview }

/** Las tablas y funciones `cst_*` todavía no están en los tipos generados (`types/database.ts`). */
async function untyped(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

async function authorize(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'costs')
    // El superadmin pasa aunque el bar la tenga apagada (para probarla), como en las páginas.
    if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'costs')) return null
    return { tenantId: access.tenant.id }
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

const FILE_MESSAGES: Record<string, string> = {
  file_empty: 'El archivo está vacío.',
  file_xls_biff: 'Es un Excel viejo (.xls). Guardalo como .xlsx (o CSV) y subilo de nuevo.',
  file_pdf: 'Es un PDF. Subí la planilla en Excel (.xlsx) o CSV.',
  file_xlsx_corrupt: 'No pudimos abrir el Excel. Guardalo de nuevo y probá otra vez.',
  file_too_big: 'El archivo es demasiado grande para una planilla de fichas.',
  file_too_many_rows: 'El archivo tiene demasiadas filas para una planilla de fichas.',
  file_zip_many: 'Ese ZIP trae varios archivos. Subí solo la planilla (.xlsx o CSV).',
}

/** El archivo del formulario → sus filas, o el porqué en castellano. */
async function readFile(
  file: File,
): Promise<{ ok: true; rows: Cell[][]; fileName: string } | { ok: false; message: string }> {
  if (file.size > MAX_FILE_BYTES) {
    return { ok: false, message: 'El archivo es demasiado grande para una planilla de fichas.' }
  }
  const opened = await openTable({
    bytes: new Uint8Array(await file.arrayBuffer()),
    fileName: file.name,
  })
  if (!opened.ok) {
    return {
      ok: false,
      message:
        FILE_MESSAGES[opened.issue.code] ??
        'No pudimos leer el archivo como una tabla. Subí la planilla en Excel (.xlsx) o CSV.',
    }
  }
  if (opened.table.rows.length > MAX_ROWS + 15) {
    return {
      ok: false,
      message: `La planilla tiene demasiadas filas: entran hasta ${MAX_ROWS.toLocaleString('es-AR')}. Partila en dos archivos y subilos uno por uno.`,
    }
  }
  const rows = opened.table.rows.map((row) => row.slice(0, MAX_COLUMNS))
  return { ok: true, rows, fileName: file.name.slice(0, 120) }
}

/**
 * Las fichas, los insumos y la carta de HUB en este momento, para comparar la planilla contra ellos. `read` arma el
 * plan: con el parecido de lo que queda sin vincular (lo que muestra la vista previa) o sin él (para guardar alcanza,
 * y es lo único lento).
 */
async function load(
  tenantId: string,
  rows: Cell[][],
): Promise<
  | { ok: true; read: (options: { suggestions: boolean }) => RecipesSheetPlan }
  | { ok: false; message: string }
> {
  try {
    const [catalog, menu] = await Promise.all([
      getCostCatalog(tenantId),
      // La carta de todo el bar: una ficha se vende con el producto, sea de la sucursal que sea.
      getMenuProducts(tenantId, null),
    ])
    return { ok: true, read: (options) => readRecipesSheet(rows, { catalog, menu, ...options }) }
  } catch (error) {
    // El detalle (qué tabla, con qué código) ya lo dejó la lectura. Acá, solo qué clase de error fue: su texto no.
    console.error('[costs.sheet.load]', {
      code: 'read_failed',
      error: error instanceof Error ? error.name : typeof error,
    })
    return {
      ok: false,
      message: 'No pudimos leer las fichas de HUB. Probá de nuevo en un momento.',
    }
  }
}

function tooMany(plan: RecipesSheetPlan): boolean {
  return plan.creates.length + plan.updates.length > MAX_SHEET_RECIPES
}

function tooManyMessage(plan: RecipesSheetPlan): string {
  const total = plan.creates.length + plan.updates.length
  return `La planilla trae ${total.toLocaleString('es-AR')} fichas para guardar y entran hasta ${MAX_SHEET_RECIPES} por vez. Partila en dos archivos (primero el de las preparaciones) y subilos uno por uno.`
}

function toPreview(plan: RecipesSheetPlan, fileName: string): RecipesSheetPreview {
  const unlinked = new Map<string, RecipesSheetUnlinked & { all: Set<string> }>()
  for (const entry of plan.unlinked) {
    const key = `${entry.reason}:${labelKey(entry.text) || entry.text.toLowerCase()}`
    const group = unlinked.get(key) ?? {
      key,
      text: entry.text,
      count: 0,
      recipes: [],
      recipeCount: 0,
      suggestion: entry.suggestion,
      reason: entry.reason,
      all: new Set<string>(),
    }
    group.count += 1
    group.all.add(entry.recipe)
    unlinked.set(key, group)
  }
  return {
    fileName,
    fingerprint: recipesSheetFingerprint(plan),
    rows: plan.rows,
    created: plan.creates.length,
    updated: plan.updates.length,
    creates: plan.creates.slice(0, MAX_LISTED).map((c) => ({
      key: `c-${c.line}`,
      line: c.line,
      name: c.name,
      detail: c.detail,
    })),
    updates: plan.updates.slice(0, MAX_LISTED).map((u) => ({
      key: `u-${u.line}`,
      line: u.line,
      name: u.name,
      changes: [...u.changes],
    })),
    same: plan.same,
    unlinkedLines: plan.unlinked.length,
    unlinkedTexts: unlinked.size,
    unlinked: [...unlinked.values()]
      .map(({ all, ...group }) => ({
        ...group,
        recipes: [...all].slice(0, 3),
        recipeCount: all.size,
      }))
      .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, 'es'))
      .slice(0, MAX_LISTED),
    warningCount: plan.warnings.length,
    warnings: plan.warnings.slice(0, MAX_LISTED).map((w, index) => ({
      key: `w-${w.line}-${index}`,
      line: w.line,
      recipe: w.recipe,
      text: w.text,
    })),
    problemCount: plan.problems.length,
    problems: plan.problems.slice(0, MAX_LISTED).map((p, index) => ({
      key: `p-${p.line}-${index}`,
      line: p.line,
      recipe: p.recipe,
      reasons: [...p.reasons],
    })),
    skipped: plan.skipped,
    split: plan.split,
    reordered: plan.reordered,
    notInSheet: plan.notInSheet,
    examples: plan.examples,
    missing: [...plan.missing],
    noColumns: plan.noColumns,
    blocked: tooMany(plan) ? tooManyMessage(plan) : null,
  }
}

/** El formulario: `slug` y `file` (y `fingerprint` al guardar). Lo que no es el archivo, mal armado, es un pedido inválido. */
function inputError(error: z.ZodError): { ok: false; message: string } {
  const onlyFile = error.issues.every((issue) => issue.path[0] === 'file')
  return { ok: false, message: onlyFile ? NO_FILE : INVALID }
}

export async function previewRecipesSheet(formData: FormData): Promise<RecipesSheetPreviewState> {
  const parsed = previewSchema.safeParse({
    slug: formData.get('slug'),
    file: formData.get('file'),
  })
  if (!parsed.success) return inputError(parsed.error)
  const auth = await authorize(parsed.data.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const file = await readFile(parsed.data.file)
  if (!file.ok) return file
  const loaded = await load(auth.tenantId, file.rows)
  if (!loaded.ok) return loaded
  return { ok: true, preview: toPreview(loaded.read({ suggestions: true }), file.fileName) }
}

type DbError = { code?: string; message?: string }

/** Lo que la base dice con nombre propio (`raise exception '…'`): se loguea el nombre, nunca el texto del error. */
const RAISED = [
  'recipe_cycle',
  'recipe_changed',
  'recipe_not_found',
  'item_not_found',
  'menu_item_of_another_tenant',
  'invalid_recipe',
  'forbidden',
] as const

/** Los errores de la base, dichos para quien está subiendo la planilla. Entra todo o nada: no se guardó nada. */
function dbError(error: DbError): { ok: false; message: string } {
  const raised = RAISED.find((name) => (error.message ?? '').includes(name)) ?? null
  console.error('[costs.sheet.apply]', { code: error.code, raised })
  const again = 'No se guardó nada: subí la planilla de nuevo para ver cómo quedó.'
  if (error.code === '23505') {
    return {
      ok: false,
      message: `Ya hay una ficha con el nombre de una de las nuevas (alguien la cargó mientras mirabas). ${again}`,
    }
  }
  if (raised === 'recipe_cycle') {
    return {
      ok: false,
      message: `Una de las preparaciones termina llevándose a sí misma: no pueden llevarse entre sí. ${again}`,
    }
  }
  if (raised === 'recipe_not_found' || raised === 'recipe_changed') {
    return { ok: false, message: `Una de las fichas cambió o ya no existe en HUB. ${again}` }
  }
  if (raised === 'menu_item_of_another_tenant') {
    return { ok: false, message: `Uno de los productos ya no está en la carta. ${again}` }
  }
  if (raised === 'item_not_found' || error.code === '23503') {
    return {
      ok: false,
      message: `Un insumo o una preparación de la planilla ya no existe en HUB. ${again}`,
    }
  }
  if (error.code === '42501' || raised === 'forbidden') return { ok: false, message: NO_ACCESS }
  return { ok: false, message: NOT_SAVED }
}

export async function applyRecipesSheet(formData: FormData): Promise<RecipesSheetApplyState> {
  const parsed = applySchema.safeParse({
    slug: formData.get('slug'),
    file: formData.get('file'),
    fingerprint: formData.get('fingerprint'),
  })
  if (!parsed.success) return inputError(parsed.error)
  const { slug, fingerprint } = parsed.data
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const file = await readFile(parsed.data.file)
  if (!file.ok) return file
  const loaded = await load(auth.tenantId, file.rows)
  if (!loaded.ok) return loaded
  const plan = loaded.read({ suggestions: false })

  if (recipesSheetFingerprint(plan) !== fingerprint) {
    return {
      ok: false,
      message:
        'Mientras mirabas cambió alguna ficha, un insumo o la carta en HUB. Revisá de nuevo lo que se va a guardar.',
      // Lo que se vuelve a mostrar, con sus parecidos, contra la misma lectura de HUB.
      preview: toPreview(loaded.read({ suggestions: true }), file.fileName),
    }
  }
  if (tooMany(plan)) return { ok: false, message: tooManyMessage(plan) }

  const done = {
    ok: true as const,
    created: plan.creates.length,
    updated: plan.updates.length,
    skipped: plan.skipped,
    unlinked: plan.unlinked.length,
  }
  // Sin nada para guardar no se llama a la base (que no acepta una lista vacía).
  if (done.created + done.updated === 0) return done

  let payload: ReturnType<typeof recipesSheetPayload>
  try {
    payload = recipesSheetPayload(plan, randomUUID)
  } catch {
    console.error('[costs.sheet.apply]', { code: 'payload' })
    return { ok: false, message: NOT_SAVED }
  }

  const db = await untyped()
  const { error } = await db.rpc('cst_import_recipes', {
    p_tenant_id: auth.tenantId,
    p_recipes: payload,
  })
  if (error) return dbError(error)

  revalidatePath(`/${slug}/compras`, 'layout')
  revalidatePath(`/${slug}/ganancia`)
  return done
}
