import { costableKey, type Evaluation, type LineIssue, targetOf } from './engine'
import { daysBetween } from './format'
import { type Candidate, labelKey, type Suggestion, suggestTargets } from './suggest'
import { type CostCatalog, type LineTarget, usableItems } from './types'
import type { EquivField } from './units'

/**
 * Lo que falta para que los números cierren, juntado por lo que resuelve más de una vez: el mismo texto sin
 * vincular en nueve fichas es UNA decisión, no nueve. Puro.
 */

export type UnlinkedGroup = {
  key: string
  /** Como aparece escrito (la forma más usada). */
  label: string
  lineIds: string[]
  recipes: Array<{ id: string; name: string }>
  suggestions: Suggestion[]
}

export type MissingPrice = {
  itemId: string
  name: string
  supplierName: string | null
  /** Fichas que lo llevan, directo. */
  recipes: number
}

export type MissingEquiv = {
  target: LineTarget
  name: string
  field: EquivField
  recipes: Array<{ id: string; name: string }>
}

export type EmptyPrep = { recipeId: string; name: string; usedIn: number }

export type MissingQty = { recipeId: string; recipeName: string; lineId: string; label: string }

export type Pending = {
  unlinked: UnlinkedGroup[]
  missingPrices: MissingPrice[]
  missingEquivs: MissingEquiv[]
  emptyPreps: EmptyPrep[]
  missingQty: MissingQty[]
  /** Precios en uso que alguien tiene que confirmar o que quedaron viejos. */
  toConfirm: number
  stale: number
  /** Cuántas decisiones quedan (cada grupo cuenta una). */
  total: number
}

const BLOCKING: ReadonlySet<LineIssue> = new Set(['unlinked', 'missing'])

export function buildPending(catalog: CostCatalog, evaluation: Evaluation, today: string): Pending {
  const itemById = new Map(catalog.items.map((i) => [i.id, i]))
  const recipeById = new Map(catalog.recipes.map((r) => [r.id, r]))
  const costByItem = new Map(catalog.costs.map((c) => [c.itemId, c]))
  const candidates: Candidate[] = [
    ...catalog.recipes
      .filter((r) => r.kind === 'prep')
      .map((r) => ({ target: { kind: 'recipe' as const, id: r.id }, name: r.name })),
    ...usableItems(catalog).map((i) => ({
      target: { kind: 'item' as const, id: i.id },
      name: i.name,
    })),
  ]

  const unlinked = new Map<string, UnlinkedGroup & { labels: Map<string, number> }>()
  const priceUses = new Map<string, Set<string>>()
  const equivs = new Map<string, MissingEquiv>()
  const prepUses = new Map<string, Set<string>>()
  const missingQty: MissingQty[] = []
  const usedItems = new Set<string>()

  for (const recipe of catalog.recipes) {
    const cost = evaluation.recipes.get(recipe.id)
    if (!cost) continue
    recipe.lines.forEach((line, index) => {
      const result = cost.lines[index]
      const ref = targetOf(line)
      if (ref?.kind === 'item') usedItems.add(ref.id)
      if (ref?.kind === 'recipe') {
        const set = prepUses.get(ref.id) ?? new Set<string>()
        set.add(recipe.id)
        prepUses.set(ref.id, set)
      }
      if (!result || result.issue === null) return
      if (BLOCKING.has(result.issue)) {
        const key = labelKey(line.label) || line.label.toLowerCase()
        const group = unlinked.get(key) ?? {
          key,
          label: line.label,
          lineIds: [],
          recipes: [],
          suggestions: [],
          labels: new Map<string, number>(),
        }
        group.lineIds.push(line.id)
        if (!group.recipes.some((r) => r.id === recipe.id))
          group.recipes.push({ id: recipe.id, name: recipe.name })
        group.labels.set(line.label, (group.labels.get(line.label) ?? 0) + 1)
        unlinked.set(key, group)
      } else if (result.issue === 'no_price' && ref?.kind === 'item') {
        const set = priceUses.get(ref.id) ?? new Set<string>()
        set.add(recipe.id)
        priceUses.set(ref.id, set)
      } else if (result.issue === 'unit_mismatch' && result.needs) {
        const { target, field } = result.needs
        const key = `${costableKey(target)}:${field}`
        const name =
          target.kind === 'item' ? itemById.get(target.id)?.name : recipeById.get(target.id)?.name
        const entry = equivs.get(key) ?? { target, name: name ?? line.label, field, recipes: [] }
        if (!entry.recipes.some((r) => r.id === recipe.id))
          entry.recipes.push({ id: recipe.id, name: recipe.name })
        equivs.set(key, entry)
      } else if (result.issue === 'no_qty') {
        missingQty.push({
          recipeId: recipe.id,
          recipeName: recipe.name,
          lineId: line.id,
          label: line.label,
        })
      }
    })
  }

  const unlinkedGroups = [...unlinked.values()]
    .map(({ labels, ...group }) => {
      const label = [...labels.entries()].sort(
        (a, b) => b[1] - a[1] || a[0].length - b[0].length,
      )[0]?.[0]
      return {
        ...group,
        label: label ?? group.label,
        suggestions: suggestTargets(label ?? group.label, candidates),
      }
    })
    .sort((a, b) => b.lineIds.length - a.lineIds.length || a.label.localeCompare(b.label, 'es'))

  const missingPrices = [...priceUses.entries()]
    .map(([itemId, uses]) => {
      const item = itemById.get(itemId)
      return {
        itemId,
        name: item?.name ?? 'Insumo',
        supplierName: item?.supplierName ?? null,
        recipes: uses.size,
      }
    })
    .sort((a, b) => b.recipes - a.recipes || a.name.localeCompare(b.name, 'es'))

  const emptyPreps = catalog.recipes
    .filter((r) => r.kind === 'prep' && r.lines.length === 0)
    .map((r) => ({ recipeId: r.id, name: r.name, usedIn: prepUses.get(r.id)?.size ?? 0 }))
    .sort((a, b) => b.usedIn - a.usedIn || a.name.localeCompare(b.name, 'es'))

  let toConfirm = 0
  let stale = 0
  for (const itemId of usedItems) {
    const cost = costByItem.get(itemId)
    if (!cost || cost.priceCents === null) continue
    if (cost.needsReview) toConfirm += 1
    else if (daysBetween(cost.pricedOn, today) > catalog.settings.priceStaleDays) stale += 1
  }

  const missingEquivs = [...equivs.values()].sort(
    (a, b) => b.recipes.length - a.recipes.length || a.name.localeCompare(b.name, 'es'),
  )

  return {
    unlinked: unlinkedGroups,
    missingPrices,
    missingEquivs,
    emptyPreps,
    missingQty,
    toConfirm,
    stale,
    total:
      unlinkedGroups.length +
      missingPrices.length +
      missingEquivs.length +
      emptyPreps.length +
      missingQty.length,
  }
}

/** En cuántas fichas aparece cada insumo y cada preparación (directo). */
export function usageCounts(catalog: Pick<CostCatalog, 'recipes'>): Map<string, number> {
  const sets = new Map<string, Set<string>>()
  for (const recipe of catalog.recipes) {
    for (const line of recipe.lines) {
      const ref = targetOf(line)
      if (!ref) continue
      const key = costableKey(ref)
      const set = sets.get(key) ?? new Set<string>()
      set.add(recipe.id)
      sets.set(key, set)
    }
  }
  return new Map([...sets.entries()].map(([key, set]) => [key, set.size]))
}
