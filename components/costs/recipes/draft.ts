import { costRecipe, type RecipeCost } from '@/lib/costs/engine'
import type { RecipeInput } from '@/lib/costs/schemas'
import { isSold, type Recipe, type RecipeKind, type RecipeLine, type Unit } from '@/lib/costs/types'
import type { TargetOption } from '@/lib/costs/view'

/**
 * La ficha mientras se edita, en el navegador. Puro: el costo se recalcula con cada tecla con la misma cuenta del
 * servidor (`costRecipe`), contra los insumos y las preparaciones que ya vienen calculados.
 */

export type DraftLine = {
  /** Estable mientras dura la edición (para React y para mover el foco). */
  uid: string
  /** `i:<insumo>` o `r:<ficha>`; `null` sin vincular. */
  target: string | null
  label: string
  qty: number | null
  unit: Unit | null
  qtyText: string | null
  note: string | null
  noCost: boolean
}

export type DraftProduct = { menuItemId: string; portions: number }

export type Draft = {
  kind: RecipeKind
  name: string
  category: string
  description: string
  yieldQty: number | null
  yieldUnit: Unit
  yieldLabel: string
  gPerU: number | null
  mlPerU: number | null
  kgPerL: number | null
  steps: Array<{ uid: string; text: string }>
  notes: string
  lines: DraftLine[]
  products: DraftProduct[]
}

let seq = 0
export function uid(): string {
  seq += 1
  return `n${seq}`
}

export function blankLine(): DraftLine {
  return {
    uid: uid(),
    target: null,
    label: '',
    qty: null,
    unit: null,
    qtyText: null,
    note: null,
    noCost: false,
  }
}

export function draftOf(
  recipe: Recipe | null,
  kind: RecipeKind,
  products: DraftProduct[],
  name = '',
): Draft {
  if (!recipe) {
    return {
      kind,
      name,
      category: '',
      description: '',
      // Un plato rinde una porción; un evento se carga para toda la gente que viene; una preparación, por lote.
      yieldQty: kind === 'dish' ? 1 : null,
      yieldUnit: isSold(kind) ? 'u' : 'kg',
      yieldLabel: '',
      gPerU: null,
      mlPerU: null,
      kgPerL: null,
      steps: [],
      notes: '',
      lines: [blankLine()],
      products,
    }
  }
  return {
    kind: recipe.kind,
    name: recipe.name,
    category: recipe.category ?? '',
    description: recipe.description ?? '',
    yieldQty: recipe.yieldQty,
    yieldUnit: recipe.yieldUnit,
    yieldLabel: recipe.yieldLabel ?? '',
    gPerU: recipe.equiv.gPerU,
    mlPerU: recipe.equiv.mlPerU,
    kgPerL: recipe.equiv.kgPerL,
    steps: recipe.steps.map((text) => ({ uid: uid(), text })),
    notes: recipe.notes ?? '',
    lines: recipe.lines.map((line) => ({
      uid: line.id,
      target: line.itemId ? `i:${line.itemId}` : line.subRecipeId ? `r:${line.subRecipeId}` : null,
      label: line.label,
      qty: line.qty,
      unit: line.unit,
      qtyText: line.qtyText,
      note: line.note,
      noCost: line.noCost,
    })),
    products,
  }
}

function toEngineLine(line: DraftLine, index: number): RecipeLine {
  return {
    id: line.uid,
    position: index,
    itemId: line.target?.startsWith('i:') ? line.target.slice(2) : null,
    subRecipeId: line.target?.startsWith('r:') ? line.target.slice(2) : null,
    label: line.label,
    qty: line.qty,
    unit: line.unit,
    qtyText: line.qtyText,
    note: line.note,
    noCost: line.noCost,
  }
}

/** Los renglones que cuentan: los vacíos del todo (recién agregados) no son un faltante. */
export function filledLines(draft: Draft): DraftLine[] {
  return draft.lines.filter((l) => l.label.trim() !== '' || l.target !== null || l.qty !== null)
}

export function costDraft(draft: Draft, options: ReadonlyMap<string, TargetOption>): RecipeCost {
  return costRecipe(
    {
      id: 'draft',
      yieldQty: draft.yieldQty ?? 0,
      yieldUnit: draft.yieldUnit,
      lines: filledLines(draft).map(toEngineLine),
    },
    (target) => options.get(`${target.kind === 'item' ? 'i' : 'r'}:${target.id}`),
  )
}

/** Lo que se le manda al servidor. `null` con el motivo si todavía no se puede guardar. */
export function toInput(
  draft: Draft,
  slug: string,
  id: string | null,
  expectedUpdatedAt: string | null,
  options: ReadonlyMap<string, TargetOption>,
): { input: RecipeInput } | { problem: string } {
  if (draft.name.trim() === '') return { problem: 'Ponele un nombre a la ficha.' }
  if (draft.yieldQty === null || draft.yieldQty <= 0) {
    return {
      problem:
        draft.kind === 'event'
          ? 'Decí para cuánta gente son esas cantidades.'
          : 'Decí cuánto rinde (mayor que cero).',
    }
  }
  const lines = filledLines(draft)
  return {
    input: {
      slug,
      id,
      expectedUpdatedAt,
      kind: draft.kind,
      name: draft.name,
      category: draft.category || null,
      description: draft.description || null,
      yieldQty: draft.yieldQty,
      yieldUnit: isSold(draft.kind) ? 'u' : draft.yieldUnit,
      yieldLabel: draft.yieldLabel || null,
      gPerU: draft.gPerU,
      mlPerU: draft.mlPerU,
      kgPerL: draft.kgPerL,
      steps: draft.steps.map((s) => s.text.trim()).filter((s) => s !== ''),
      notes: draft.notes || null,
      lines: lines.map((line) => {
        const engine = toEngineLine(line, 0)
        // Sin texto propio, el renglón se llama como aquello a lo que apunta.
        const label =
          line.label.trim() ||
          (line.target ? options.get(line.target)?.name : undefined) ||
          'Ingrediente'
        return {
          itemId: engine.itemId,
          subRecipeId: engine.subRecipeId,
          label,
          qty: line.qty,
          unit: line.unit,
          qtyText: line.qtyText,
          note: line.note,
          noCost: line.noCost,
        }
      }),
      products: isSold(draft.kind) ? draft.products.filter((p) => p.portions > 0) : [],
    },
  }
}

/** La unidad en la que conviene escribir cuando se elige a qué apunta: gramos para lo que se compra por kilo. */
export function defaultUnitFor(option: TargetOption): Unit {
  if (option.base === 'kg') return 'g'
  if (option.base === 'L') return 'ml'
  return 'u'
}
