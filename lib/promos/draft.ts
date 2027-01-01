/**
 * El armador de promos — PURO y testeado (`tests/lib/promo-draft.test.ts`).
 *
 * Lo que se está armando (el borrador), qué le falta para guardarse, el nombre que se propone solo y el ejemplo con productos
 * de verdad que muestra cómo queda una cuenta. La base vuelve a validar todo (`save_promo`).
 */
import { fromDrafts, toDrafts, type WindowDraft } from '@/lib/menu/availability'
import { formatCentsShort } from '@/lib/money/format'
import type { PayMethod } from '@/lib/pos/cash/types'
import { bpLabel } from '@/lib/pos/pay/charge'
import { comboRegularCents } from './combo'
import { promoRuleCents } from './rule'
import { type ScopeItem, type ScopeMenu, scopeItemIds, scopeLabel } from './scope'
import {
  EMPTY_SCOPE,
  type Promo,
  type PromoKind,
  type PromoPart,
  type PromoPays,
  type PromoScope,
} from './types'
import { methodsWords, nxmLabel } from './words'

export type EditorItem = ScopeItem & { price_cents: number; active: boolean }
export type EditorMenu = { categories: ScopeMenu['categories']; items: ReadonlyArray<EditorItem> }

export type PartDraft = {
  /** Para dibujar la lista mientras se la ordena. */
  key: string
  label: string
  qty: number
  scope: PromoScope
  free: boolean
  freeMax: number | null
}

export type PromoDraft = {
  kind: PromoKind
  name: string
  /** Lo escribió una persona: deja de proponerse solo. */
  named: boolean
  description: string
  priceCents: number | null
  /** Con otro medio. `null` = lo que suma la carta con lo que elijan. */
  otherPriceCents: number | null
  take: number
  bp: number
  pays: PromoPays
  parts: PartDraft[]
  scope: PromoScope
  needs: { scope: PromoScope; per: number } | null
  methods: PayMethod[] | null
  windows: WindowDraft[] | null
  startsOn: string
  endsOn: string
  branchIds: string[] | null
  loadedBy: 'floor' | 'cash'
  /** Una rebaja que no se aplica sola: la carga quien atiende desde Promociones. */
  manual: boolean
  /** Una rebaja que se aplica sola, pero solo en la mesa de una reserva de quien ya vino a una función. */
  returningOnly: boolean
  inMenu: boolean
}

export const MAX_PARTS = 6

export function newPart(key: string, label = ''): PartDraft {
  return { key, label, qty: 1, scope: EMPTY_SCOPE, free: false, freeMax: null }
}

const BLANK: Omit<PromoDraft, 'kind'> = {
  name: '',
  named: false,
  description: '',
  priceCents: null,
  otherPriceCents: null,
  take: 2,
  bp: 10_000,
  pays: 'highest',
  parts: [],
  scope: EMPTY_SCOPE,
  needs: null,
  methods: null,
  windows: null,
  startsOn: '',
  endsOn: '',
  branchIds: null,
  loadedBy: 'floor',
  manual: false,
  returningOnly: false,
  inMenu: false,
}

/** Por dónde se arranca con cada clase. */
export function newDraft(kind: PromoKind): PromoDraft {
  if (kind === 'combo') return { ...BLANK, kind, parts: [newPart('a'), newPart('b')] }
  if (kind === 'percent') return { ...BLANK, kind, bp: 2_000, scope: { ...EMPTY_SCOPE, all: true } }
  return { ...BLANK, kind }
}

export function draftOf(promo: Promo): PromoDraft {
  return {
    ...BLANK,
    kind: promo.kind,
    name: promo.name,
    named: true,
    description: promo.description ?? '',
    priceCents: promo.price_cents,
    otherPriceCents: promo.other_price_cents,
    take: promo.take ?? 2,
    bp: promo.bp ?? 10_000,
    pays: promo.pays,
    parts: promo.parts.map((part, index) => ({
      key: `p${index}`,
      label: part.label,
      qty: part.qty,
      scope: part.scope,
      free: part.free,
      freeMax: part.free_max,
    })),
    scope: promo.scope,
    needs: promo.needs,
    methods: promo.methods,
    windows: promo.schedule === null ? null : toDrafts(promo.schedule),
    startsOn: promo.starts_on ?? '',
    endsOn: promo.ends_on ?? '',
    branchIds: promo.branch_ids,
    loadedBy: promo.loaded_by,
    manual: promo.manual,
    returningOnly: promo.returning_only,
    inMenu: promo.in_menu,
  }
}

const partOf = (part: PartDraft): PromoPart => ({
  label: part.label.trim(),
  qty: part.qty,
  scope: part.scope,
  free: part.free,
  free_max: part.free ? part.freeMax : null,
})

/** Lo que se está armando, como si ya fuera una promo: para mostrarla y probarla. */
export function draftPromo(draft: PromoDraft, menu: EditorMenu): Promo {
  const { kind } = draft
  return {
    id: 'borrador',
    name: draft.name.trim() || suggestName(draft, menu) || 'Promo sin nombre',
    description: draft.description.trim() || null,
    kind,
    price_cents: kind === 'combo' || kind === 'price' ? draft.priceCents : null,
    other_price_cents: kind === 'combo' && draft.methods !== null ? draft.otherPriceCents : null,
    take: kind === 'nxm' ? draft.take : null,
    bp: kind === 'nxm' || kind === 'percent' ? draft.bp : null,
    pays: kind === 'nxm' ? draft.pays : 'highest',
    parts: kind === 'combo' ? draft.parts.map(partOf) : [],
    scope: kind === 'combo' ? EMPTY_SCOPE : draft.scope,
    needs: kind === 'percent' || kind === 'price' ? draft.needs : null,
    methods: draft.methods,
    schedule: draft.windows === null ? null : fromDrafts(draft.windows),
    starts_on: draft.startsOn || null,
    ends_on: draft.endsOn || null,
    branch_ids: draft.branchIds,
    loaded_by: kind === 'combo' ? draft.loadedBy : 'floor',
    manual: kind !== 'combo' && draft.manual,
    returning_only: kind !== 'combo' && !draft.manual && draft.returningOnly,
    in_menu: draft.inMenu,
    active: true,
    position: 0,
  }
}

// ─── Lo que se propone solo ──────────────────────────────────────────────────

const usable = (menu: EditorMenu): EditorMenu => ({
  ...menu,
  items: menu.items.filter((item) => item.active),
})

function itemsOf(scope: PromoScope, menu: EditorMenu): EditorItem[] {
  const ids = scopeItemIds(scope, menu)
  return usable(menu).items.filter((item) => ids.has(item.id))
}

/** Los precios de la carta que puede sumar una promo con precio propio: la más barata y la más cara que se puede armar. */
export function comboListRange(
  draft: Pick<PromoDraft, 'parts'>,
  menu: EditorMenu,
): { min: number; max: number } | null {
  let min = 0
  let max = 0
  for (const part of draft.parts) {
    const prices = itemsOf(part.scope, menu).map((item) => item.price_cents)
    if (prices.length === 0) return null
    min += Math.min(...prices) * part.qty
    max += Math.max(...prices) * part.qty
  }
  return draft.parts.length === 0 ? null : { min, max }
}

/**
 * Lo que salen hoy en la carta los productos de un precio especial, y a cuántos no les baja nada (ya salen eso o menos).
 * `null` = no hay ninguno elegido.
 */
export function priceRange(
  promo: Pick<Promo, 'scope' | 'price_cents'>,
  menu: EditorMenu,
): { min: number; max: number; count: number; same: number } | null {
  const prices = itemsOf(promo.scope, menu).map((item) => item.price_cents)
  if (prices.length === 0) return null
  const special = promo.price_cents ?? 0
  return {
    min: Math.min(...prices),
    max: Math.max(...prices),
    count: prices.length,
    same: special > 0 ? prices.filter((price) => price <= special).length : 0,
  }
}

/**
 * Por qué un precio especial no baja nada: nada de lo que abarca sale más que eso en la carta. `null` = algo baja. La noche de
 * Año Nuevo una se armó con el mismo precio de la carta, y recién se notó a la hora de cobrar.
 *
 * Avisa y no prohíbe: una opción que se cobra aparte sale más que la carta, y ahí el precio especial sí baja.
 */
export function flatPriceWords(
  promo: Pick<Promo, 'kind' | 'scope' | 'price_cents'>,
  menu: EditorMenu,
): string | null {
  if (promo.kind !== 'price' || !promo.price_cents) return null
  const range = priceRange(promo, menu)
  if (range === null || range.same < range.count) return null
  const price = formatCentsShort(range.max)
  if (range.min !== range.max) return `No baja nada: en la carta, lo más caro sale ${price}.`
  return range.max === promo.price_cents
    ? `No baja nada: en la carta ya sale ${price}.`
    : `No baja nada: en la carta sale ${price}.`
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

/**
 * Cómo se llama una cosa de la promo, según lo que se eligió: un producto solo, con su nombre («Branca y Cola»); un grupo que
 * se cuenta, en singular («Hamburguesas» → «Hamburguesa»). Con varios sueltos no hay un nombre que proponer.
 */
export function suggestLabel(scope: PromoScope, menu: EditorMenu): string {
  const items = itemsOf(scope, menu)
  if (items.length === 1) return (items[0]?.name ?? '').trim().slice(0, 40)
  if (scope.categories.length !== 1 || scope.items.length > 0) return ''
  const name = scopeLabel({ ...scope, except: [] }, menu)
  return /^\p{Lu}\p{Ll}*[aeoé]s$/u.test(name) ? name.slice(0, -1) : ''
}

/** «Lomito + fernet libre», «2x1 en Hamburguesas», «20 % en efectivo»: como la diría el dueño. Vacío = falta algo. */
export function suggestName(draft: PromoDraft, menu: EditorMenu): string {
  const scope = scopeLabel(draft.scope, menu, 2)
  if (draft.kind === 'combo') {
    const names = draft.parts.flatMap((part, index) => {
      const label = part.label.trim()
      if (!label) return []
      const text = `${part.qty > 1 ? `${part.qty} ` : ''}${label}${part.free ? ' libre' : ''}`
      return [index === 0 ? text : lowerFirst(text)]
    })
    return names.join(' + ').slice(0, 60)
  }
  const where = draft.scope.all ? '' : scope ? ` en ${scope}` : ''
  if (draft.kind === 'nxm')
    return where ? `${nxmLabel(draft.take, draft.bp)}${where}`.slice(0, 60) : ''
  if (draft.kind === 'percent') {
    const how = draft.methods && draft.scope.all ? ` ${methodsWords(draft.methods)}` : ''
    return draft.bp > 0 && (where || draft.scope.all)
      ? `${bpLabel(draft.bp)}${where}${how}`.slice(0, 60)
      : ''
  }
  return scope && draft.priceCents
    ? `${scope} a ${formatCentsShort(draft.priceCents)}`.slice(0, 60)
    : ''
}

/** Cuánto menos es que pidiéndolo suelto: «18 % menos». `null` si no es menos. */
export function savingWords(priceCents: number | null, listCents: number | null): string | null {
  if (!priceCents || !listCents || priceCents >= listCents) return null
  const percent = Math.round(((listCents - priceCents) * 100) / listCents)
  return percent < 1 ? null : `${percent}\u00a0% menos`
}

// ─── Qué falta ───────────────────────────────────────────────────────────────

export type DraftField =
  | 'name'
  | 'parts'
  | 'price'
  | 'other'
  | 'scope'
  | 'needs'
  | 'amount'
  | 'dates'
  | 'branches'
export type DraftIssue = { field: DraftField; message: string; part?: string }

export function draftIssues(draft: PromoDraft, menu: EditorMenu): DraftIssue[] {
  const issues: DraftIssue[] = []
  const add = (field: DraftField, message: string, part?: string) =>
    issues.push({ field, message, ...(part ? { part } : {}) })

  if (draft.kind === 'combo') {
    if (draft.parts.length === 0) add('parts', 'Agregá qué trae la promo.')
    for (const part of draft.parts) {
      if (itemsOf(part.scope, menu).length === 0) {
        add(
          'parts',
          `Elegí qué productos entran${part.label.trim() ? ` en «${part.label.trim()}»` : ''}.`,
          part.key,
        )
      } else if (!part.label.trim()) {
        add('parts', 'Ponele un nombre a cada cosa que trae: «Lomito», «Fernet».', part.key)
      }
    }
    if (!draft.priceCents) add('price', 'Falta el precio de la promo.')
    const other = draft.otherPriceCents
    if (draft.methods && draft.priceCents && other !== null && other < draft.priceCents) {
      add('other', 'Con otro medio no puede salir menos que la promo.')
    }
  } else {
    if (itemsOf(draft.scope, menu).length === 0) add('scope', 'Elegí a qué productos va.')
    if (draft.kind === 'percent' && (draft.bp < 100 || draft.bp > 9_000)) {
      add('amount', 'El porcentaje va de 1 a 90.')
    }
    if (draft.kind === 'nxm' && (draft.bp < 100 || draft.bp > 10_000)) {
      add('amount', 'El descuento va de 1 a 100 %.')
    }
    if (draft.kind === 'price' && !draft.priceCents) add('amount', 'Falta el precio especial.')
    if (draft.needs && itemsOf(draft.needs.scope, menu).length === 0) {
      add('needs', 'Elegí con qué tiene que venir, o sacá la condición.')
    }
  }
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) {
    add('dates', 'La última fecha es antes que la primera.')
  }
  if (draft.branchIds !== null && draft.branchIds.length === 0) {
    add('branches', 'Elegí en qué sucursal corre.')
  }
  const name = draft.name.trim() || suggestName(draft, menu)
  if (name.length < 2) add('name', 'Ponele un nombre.')
  return issues
}

/** Lo que viaja a guardar. Los campos que no son de esa clase van vacíos. */
export type PromoPayload = {
  name: string
  description: string | null
  kind: PromoKind
  price_cents: number | null
  other_price_cents: number | null
  take: number | null
  bp: number | null
  pays: PromoPays
  parts: PromoPart[]
  scope: PromoScope
  needs: { scope: PromoScope; per: number } | null
  methods: PayMethod[] | null
  schedule: Promo['schedule']
  starts_on: string | null
  ends_on: string | null
  branch_ids: string[] | null
  loaded_by: 'floor' | 'cash'
  manual: boolean
  returning_only: boolean
  in_menu: boolean
}

export function draftPayload(draft: PromoDraft, menu: EditorMenu): PromoPayload {
  const { id: _id, active: _active, position: _position, ...payload } = draftPromo(draft, menu)
  return payload
}

// ─── El ejemplo: cómo queda una cuenta ───────────────────────────────────────

export type ExampleLine = { quantity: number; name: string; cents: number; detail?: string }
export type PromoExample = {
  lines: ExampleLine[]
  /** Lo que baja la promo, si no es un precio propio. */
  off: { label: string; cents: number } | null
  /** Lo que paga, con qué. El primero es el de la promo. */
  totals: { words: string | null; cents: number }[]
  /** Lo que conviene saber de este ejemplo. */
  note: string | null
}

/** De una lista ordenada de más caro a más barato, dos que cuesten distinto (si hay), según la vuelta del ejemplo. */
function twoDifferent(items: EditorItem[], turn: number): [EditorItem, EditorItem] | null {
  const sorted = [...items].sort((a, b) => b.price_cents - a.price_cents)
  const first = sorted[turn % Math.max(1, sorted.length)]
  if (!first) return null
  const second =
    sorted.find((item) => item.price_cents < first.price_cents) ??
    sorted.find((item) => item.id !== first.id) ??
    first
  return [first, second]
}

/**
 * Una mesa de ejemplo con productos de la carta: lo que pide, lo que baja y lo que paga con cada medio. `turn` cambia el
 * ejemplo («probá con otros»). `null` = todavía falta elegir algo.
 */
export function promoExample(promo: Promo, menu: EditorMenu, turn = 0): PromoExample | null {
  const items = itemsOf(promo.scope, menu)
  const totals = (promoCents: number, regularCents: number): PromoExample['totals'] =>
    promo.methods && regularCents > promoCents
      ? [
          { words: methodsWords(promo.methods), cents: promoCents },
          { words: 'con otro medio', cents: regularCents },
        ]
      : [{ words: null, cents: promoCents }]

  if (promo.kind === 'combo') {
    if (!promo.price_cents) return null
    const picks: EditorItem[] = []
    for (const part of promo.parts) {
      const options = itemsOf(part.scope, menu).sort((a, b) => b.price_cents - a.price_cents)
      const item = options[turn % Math.max(1, options.length)]
      if (!item) return null
      for (let i = 0; i < part.qty; i++) picks.push(item)
    }
    if (picks.length === 0) return null
    const list = picks.reduce((sum, item) => sum + item.price_cents, 0)
    const free = promo.parts.find((part) => part.free)
    const pour = free ? itemsOf(free.scope, menu)[0] : undefined
    const rounds = free ? Math.min(2, (free.free_max ?? 3) - free.qty) : 0
    return {
      lines: [
        {
          quantity: 1,
          name: promo.name,
          cents: promo.price_cents,
          detail: picks.map((item) => item.name).join(' + '),
        },
        ...(pour && rounds > 0
          ? [{ quantity: rounds, name: pour.name, cents: 0, detail: 'Otra vuelta, sin cargo' }]
          : []),
      ],
      off: null,
      totals: totals(promo.price_cents, comboRegularCents(promo, list)),
      note:
        savingWords(promo.price_cents, list) === null
          ? null
          : `Suelto, en la carta, suma ${formatCentsShort(list)}: la promo es ${savingWords(promo.price_cents, list)}.`,
    }
  }

  if (items.length === 0) return null
  const ordered: { item: EditorItem; quantity: number }[] = []
  if (promo.kind === 'nxm') {
    const take = promo.take ?? 2
    const pair = twoDifferent(items, turn)
    if (!pair) return null
    if (promo.pays === 'same' || pair[0].id === pair[1].id)
      ordered.push({ item: pair[0], quantity: take })
    else ordered.push({ item: pair[0], quantity: take - 1 }, { item: pair[1], quantity: 1 })
  } else {
    const dearer = [...items].sort((a, b) => b.price_cents - a.price_cents)
    const able =
      promo.kind === 'price'
        ? dearer.filter((item) => item.price_cents > (promo.price_cents ?? 0))
        : dearer
    // Con media carta adentro, el ejemplo arranca por algo de precio normal y no por lo más caro de la barra.
    const from = able.length > 12 ? Math.floor(able.length / 3) : 0
    const item = able[(from + turn) % Math.max(1, able.length)]
    if (!item) return null
    if (promo.needs) {
      const withItem = itemsOf(promo.needs.scope, menu)[0]
      if (!withItem) return null
      ordered.push({ item: withItem, quantity: promo.needs.per })
    }
    ordered.push({ item, quantity: 1 })
  }
  const inScope = new Set(items.map((item) => item.id))
  const ruleLines = ordered
    .filter(({ item }) => inScope.has(item.id))
    // Con una condición, el descuento es de lo que acompaña: el último que se agregó.
    .slice(promo.needs ? -1 : 0)
    .map(({ item, quantity }) => ({
      id: item.id,
      menu_item_id: item.id,
      quantity,
      unit_price_cents: item.price_cents,
      line_total_cents: item.price_cents * quantity,
    }))
  const off = promoRuleCents(ruleLines, {
    kind: promo.kind,
    ...(promo.take ? { take: promo.take } : {}),
    ...(promo.bp ? { bp: promo.bp } : {}),
    ...(promo.price_cents ? { price_cents: promo.price_cents } : {}),
    pays: promo.pays,
  })
  if (off <= 0) return null
  const regular = ordered.reduce((sum, { item, quantity }) => sum + item.price_cents * quantity, 0)
  return {
    lines: ordered.map(({ item, quantity }) => ({
      quantity,
      name: item.name,
      cents: item.price_cents * quantity,
    })),
    off: { label: promo.name, cents: off },
    totals: totals(regular - off, regular),
    note: null,
  }
}

/** Cuántos productos entran hoy, y si alguno no se vende. */
export function scopeCount(scope: PromoScope, menu: EditorMenu): number {
  return itemsOf(scope, menu).length
}
