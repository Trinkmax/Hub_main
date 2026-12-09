/**
 * La tanda que el mozo está armando — PURO.
 *
 * Un borrador es una lista de renglones (producto + aclaraciones + nota + cantidad) y una clave que
 * nace con el primer renglón y viaja con la tanda hasta que el servidor la confirma: reintentar sin
 * señal nunca duplica.
 *
 * Dos renglones son el mismo si piden lo mismo de la misma forma (producto, aclaraciones y nota): se
 * juntan sumando cantidades. Todo lo que hace falta inventar (claves) llega en la acción, así el
 * reductor no tiene azar adentro.
 */
import type { PayMethod } from '@/lib/pos/cash/types'
import type { OrderLineInput, OrderPromo, OrderRefill } from '@/lib/pos/types'
import { comboListCents, comboRegularCents, manualPriceCents } from '@/lib/promos/combo'
import { type MenuIndex, missingRequired } from './menu-index'

export const MAX_QUANTITY = 99
/** De una promo (o de una vuelta de lo libre) van hasta 20 juntas, como en la base. */
export const MAX_PROMO_QUANTITY = 20
export const MAX_LINES = 80
export const MAX_OPTIONS = 12
export const MAX_NOTE = 200

export type DraftLine = {
  /** Identidad local del renglón (para editarlo); no viaja al servidor. */
  key: string
  /** El producto. En una promo, el id de la promo. */
  menu_item_id: string
  quantity: number
  option_ids: string[]
  notes: string | null
  /** Es una promo con precio propio: qué lleva cada una. */
  promo?: OrderPromo
  /** Es una vuelta de lo «libre» de una promo que la mesa ya tiene: sin cargo. */
  refill?: OrderRefill
}

export type Draft = {
  /** Clave de idempotencia de la tanda. Vacía mientras no hay renglones. */
  key: string | null
  lines: DraftLine[]
}

export const EMPTY_DRAFT: Draft = { key: null, lines: [] }

export type NewLine = {
  menu_item_id: string
  quantity?: number
  option_ids?: readonly string[]
  notes?: string | null
  promo?: OrderPromo
  refill?: OrderRefill
  /** Clave para el renglón si hace falta crear uno. */
  lineKey: string
}

export type CartAction =
  | ({ type: 'add'; draftKey: string } & NewLine)
  | { type: 'add_many'; draftKey: string; lines: readonly NewLine[] }
  | { type: 'inc'; lineKey: string }
  | { type: 'dec'; lineKey: string }
  /** El «−» de la carta: saca uno del último renglón cargado de ese producto. */
  | { type: 'dec_item'; menu_item_id: string }
  | { type: 'set_quantity'; lineKey: string; quantity: number }
  | { type: 'set_options'; lineKey: string; option_ids: readonly string[] }
  | { type: 'set_note'; lineKey: string; notes: string | null }
  /** Lo que confirma la hoja de aclaraciones, de una. */
  | {
      type: 'edit'
      lineKey: string
      quantity?: number
      option_ids?: readonly string[]
      notes?: string | null
      promo?: OrderPromo
    }
  | { type: 'remove'; lineKey: string }
  | { type: 'clear' }
  | { type: 'restore'; draft: Draft }

export function cleanNote(notes: string | null | undefined): string | null {
  const text = (notes ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE).trim()
  return text || null
}

export function cleanOptions(optionIds: readonly string[] | undefined): string[] {
  return [...new Set(optionIds ?? [])].slice(0, MAX_OPTIONS)
}

/** Hasta cuántas de ese renglón van juntas. */
export function maxQuantityOf(line: Pick<DraftLine, 'promo' | 'refill'>): number {
  return line.promo || line.refill ? MAX_PROMO_QUANTITY : MAX_QUANTITY
}

function clampQuantity(quantity: number, max = MAX_QUANTITY): number {
  if (!Number.isFinite(quantity)) return 1
  return Math.min(max, Math.max(0, Math.trunc(quantity)))
}

/** Lo que hace que dos renglones sean el mismo pedido. */
export function lineSignature(
  line: Pick<DraftLine, 'menu_item_id' | 'option_ids' | 'notes' | 'promo' | 'refill'>,
): string {
  const ask = (item: string, optionIds: readonly string[], notes: string | null) =>
    `${item}|${[...new Set(optionIds)].sort().join(',')}|${(cleanNote(notes) ?? '').toLowerCase()}`
  if (line.promo) {
    const picks = line.promo.picks.map(
      (pick) => `${pick.part}:${ask(pick.menu_item_id, pick.option_ids, pick.notes)}`,
    )
    return `promo:${line.promo.id}|${picks.sort().join(';')}`
  }
  const own = ask(line.menu_item_id, line.option_ids, line.notes)
  return line.refill ? `vuelta:${line.refill.use}|${own}` : own
}

function finish(key: string | null, lines: DraftLine[]): Draft {
  // Sin renglones no hay tanda: la próxima nace con su propia clave.
  return lines.length === 0 ? EMPTY_DRAFT : { key, lines }
}

function addLine(lines: DraftLine[], incoming: NewLine): DraftLine[] {
  const max = maxQuantityOf(incoming)
  const quantity = clampQuantity(incoming.quantity ?? 1, max)
  if (quantity < 1) return lines
  const candidate: DraftLine = {
    key: incoming.lineKey,
    menu_item_id: incoming.menu_item_id,
    quantity,
    option_ids: cleanOptions(incoming.option_ids),
    notes: cleanNote(incoming.notes),
    ...(incoming.promo ? { promo: incoming.promo } : {}),
    ...(incoming.refill ? { refill: incoming.refill } : {}),
  }
  const signature = lineSignature(candidate)
  // Se suma al renglón igual si todavía le entra; si no, va aparte (nunca se pierde una unidad).
  const twin = lines.findIndex(
    (line) => lineSignature(line) === signature && line.quantity + quantity <= max,
  )
  if (twin >= 0) {
    return lines.map((line, i) =>
      i === twin ? { ...line, quantity: line.quantity + quantity } : line,
    )
  }
  if (lines.length >= MAX_LINES) return lines
  return [...lines, candidate]
}

/** Después de editar un renglón: si quedó igual a otro, se juntan (en el lugar del que estaba antes). */
function mergeTwin(lines: DraftLine[], lineKey: string): DraftLine[] {
  const at = lines.findIndex((line) => line.key === lineKey)
  const edited = lines[at]
  if (!edited) return lines
  const signature = lineSignature(edited)
  const twinAt = lines.findIndex(
    (line, i) =>
      i !== at &&
      lineSignature(line) === signature &&
      line.quantity + edited.quantity <= maxQuantityOf(edited),
  )
  const twin = lines[twinAt]
  if (!twin) return lines
  const keep = Math.min(at, twinAt)
  const drop = Math.max(at, twinAt)
  const kept = lines[keep]
  if (!kept) return lines
  return lines
    .map((line, i) => (i === keep ? { ...kept, quantity: edited.quantity + twin.quantity } : line))
    .filter((_, i) => i !== drop)
}

function patchLine(
  draft: Draft,
  lineKey: string,
  patch: (line: DraftLine) => DraftLine | null,
): Draft {
  if (!draft.lines.some((line) => line.key === lineKey)) return draft
  const lines: DraftLine[] = []
  for (const line of draft.lines) {
    if (line.key !== lineKey) {
      lines.push(line)
      continue
    }
    const next = patch(line)
    if (next && next.quantity >= 1) lines.push(next)
  }
  return finish(draft.key, mergeTwin(lines, lineKey))
}

export function cartReducer(draft: Draft, action: CartAction): Draft {
  switch (action.type) {
    case 'add': {
      const lines = addLine(draft.lines, action)
      if (lines === draft.lines) return draft
      return { key: draft.key ?? action.draftKey, lines }
    }
    case 'add_many': {
      let lines = draft.lines
      for (const line of action.lines) lines = addLine(lines, line)
      if (lines === draft.lines) return draft
      return { key: draft.key ?? action.draftKey, lines }
    }
    case 'inc':
      return patchLine(draft, action.lineKey, (line) => ({
        ...line,
        quantity: Math.min(maxQuantityOf(line), line.quantity + 1),
      }))
    case 'dec':
      return patchLine(draft, action.lineKey, (line) => ({ ...line, quantity: line.quantity - 1 }))
    case 'dec_item': {
      const last = [...draft.lines]
        .reverse()
        .find((line) => line.menu_item_id === action.menu_item_id)
      if (!last) return draft
      return patchLine(draft, last.key, (line) => ({ ...line, quantity: line.quantity - 1 }))
    }
    case 'set_quantity':
      return patchLine(draft, action.lineKey, (line) => ({
        ...line,
        quantity: clampQuantity(action.quantity, maxQuantityOf(line)),
      }))
    case 'set_options':
      return patchLine(draft, action.lineKey, (line) => ({
        ...line,
        option_ids: cleanOptions(action.option_ids),
      }))
    case 'set_note':
      return patchLine(draft, action.lineKey, (line) => ({
        ...line,
        notes: cleanNote(action.notes),
      }))
    case 'edit':
      return patchLine(draft, action.lineKey, (line) => ({
        ...line,
        quantity:
          action.quantity === undefined
            ? line.quantity
            : clampQuantity(action.quantity, maxQuantityOf(line)),
        option_ids:
          action.option_ids === undefined ? line.option_ids : cleanOptions(action.option_ids),
        notes: action.notes === undefined ? line.notes : cleanNote(action.notes),
        ...(action.promo && line.promo ? { promo: action.promo } : {}),
      }))
    case 'remove':
      return patchLine(draft, action.lineKey, () => null)
    case 'clear':
      return EMPTY_DRAFT
    case 'restore':
      return finish(action.draft.key, action.draft.lines)
  }
}

/** Cuántas unidades de cada producto hay en el borrador (la cantidad que muestra la carta). */
export function quantityByItem(draft: Draft): Map<string, number> {
  const out = new Map<string, number>()
  for (const line of draft.lines) {
    out.set(line.menu_item_id, (out.get(line.menu_item_id) ?? 0) + line.quantity)
  }
  return out
}

/** Una cosa de las que trae una promo, con su nombre de la carta. */
export type PricedPart = {
  menu_item_id: string
  name: string
  modifiers: { id: string; label: string; delta_cents: number }[]
  notes: string | null
  /** Falta elegir algo obligatorio de esto («punto de cocción»): sin eso no se puede mandar. */
  needs?: string | null
}

export type PricedLine = {
  line: DraftLine
  name: string
  /** Precio de una unidad con sus aclaraciones, en centavos. En una promo, su precio. */
  unit_cents: number
  total_cents: number
  modifiers: { id: string; label: string; delta_cents: number }[]
  /** En una promo: qué lleva cada una. */
  parts?: PricedPart[]
  /** En una promo atada a algún medio: con cuáles vale y cuánto sale cada una con otro. */
  methods?: PayMethod[] | null
  regular_cents?: number
  /** Ya no está en la carta (lo sacaron mientras se armaba el pedido). */
  missing: boolean
  sold_out: boolean
  /** Solo se cobra (un evento por persona): no va a cocina. */
  charge_only?: boolean
}

/** A dónde va el pedido: a cocina, solo a la cuenta (eventos por persona), o un poco de cada cosa. */
export type DraftGoes = 'kitchen' | 'bill' | 'both'

export type DraftTotals = {
  lines: PricedLine[]
  /** Unidades en total: lo que cuenta el botón que manda. */
  units: number
  goes: DraftGoes
  total_cents: number
  /** Hay algo que el servidor va a rebotar: un agotado o un producto que ya no está. */
  blocked: boolean
  /** Si lo único que falta es elegir algo de una promo («¿Qué punto?»), qué es. */
  blocked_by: string | null
}

/** El borrador con nombres y precios de la carta de hoy. La plata, siempre en centavos enteros. */
export function priceDraft(draft: Draft, index: MenuIndex): DraftTotals {
  let units = 0
  let total = 0
  let blocked = false
  let gone = false
  let needs: string | null = null
  const modifiersOf = (optionIds: readonly string[]) =>
    optionIds.flatMap((id) => {
      const found = index.options.get(id)
      return found ? [{ id, label: found.option.label, delta_cents: found.option.delta_cents }] : []
    })
  const extrasOf = (modifiers: readonly { delta_cents: number }[]) =>
    modifiers.reduce((sum, m) => sum + m.delta_cents, 0)

  const lines = draft.lines.map((line): PricedLine => {
    if (line.promo) {
      const promo = index.promos.get(line.promo.id)
      const parts = line.promo.picks.map(
        (pick): PricedPart => ({
          menu_item_id: pick.menu_item_id,
          name: index.items.get(pick.menu_item_id)?.name ?? 'Producto que ya no está en la carta',
          modifiers: modifiersOf(pick.option_ids),
          notes: pick.notes,
          needs: missingRequired(index, pick.menu_item_id, pick.option_ids)[0]?.name ?? null,
        }),
      )
      const picked = line.promo.picks.map((pick) => index.items.get(pick.menu_item_id))
      const extras = parts.reduce((sum, part) => sum + extrasOf(part.modifiers), 0)
      const priceOf = (id: string) => index.items.get(id)?.price_cents ?? 0
      const list = comboListCents(line.promo.picks, priceOf)
      // Una rebaja que se carga (un 2x1 desde Promociones) no tiene precio propio: lo elegido menos lo que baja su regla, y
      // con otro medio, lo de la carta.
      const manual = promo !== undefined && promo.kind !== 'combo' && promo.manual
      const unit =
        (manual
          ? manualPriceCents(promo, [{ quantity: 1, picks: line.promo.picks }], priceOf)
          : (promo?.price_cents ?? 0)) + extras
      const regular = promo
        ? manual
          ? promo.methods
            ? list + extras
            : unit
          : comboRegularCents(promo, list) + extras
        : unit
      const missing = !promo || picked.some((item) => item === undefined)
      const soldOut = picked.some((item) => item?.sold_out)
      units += line.quantity
      total += unit * line.quantity
      const open = parts.find((part) => part.needs)
      if (missing || soldOut) gone = true
      if (open) needs ??= `Falta elegir «${open.needs}» en ${open.name}. Tocalo en el pedido.`
      if (missing || soldOut || open) blocked = true
      return {
        line,
        name: promo?.name ?? 'Promo que ya no está',
        unit_cents: unit,
        total_cents: unit * line.quantity,
        modifiers: [],
        parts,
        methods: promo?.methods ?? null,
        regular_cents: regular,
        missing,
        sold_out: soldOut,
      }
    }

    const item = index.items.get(line.menu_item_id)
    const modifiers = modifiersOf(line.option_ids)
    // Una vuelta de lo libre no se cobra (sí una aclaración con precio).
    const unit = (line.refill ? 0 : (item?.price_cents ?? 0)) + extrasOf(modifiers)
    const lineTotal = unit * line.quantity
    units += line.quantity
    total += lineTotal
    const missing = !item
    const soldOut = item?.sold_out ?? false
    if (missing || soldOut) {
      blocked = true
      gone = true
    }
    return {
      line,
      name: item?.name ?? 'Producto que ya no está en la carta',
      unit_cents: unit,
      total_cents: lineTotal,
      modifiers,
      missing,
      sold_out: soldOut,
      ...(item && index.chargeCategories.has(item.category_id) ? { charge_only: true } : {}),
    }
  })
  const charges = lines.filter((line) => line.charge_only).length
  const goes: DraftGoes = charges === 0 ? 'kitchen' : charges === lines.length ? 'bill' : 'both'
  return { lines, units, goes, total_cents: total, blocked, blocked_by: gone ? null : needs }
}

/** Lo que viaja al servidor. */
export function toOrderLines(draft: Draft): OrderLineInput[] {
  return draft.lines.map((line) => ({
    menu_item_id: line.menu_item_id,
    quantity: line.quantity,
    option_ids: [...line.option_ids],
    notes: line.notes,
    ...(line.promo ? { promo: line.promo } : {}),
    ...(line.refill ? { refill: line.refill } : {}),
  }))
}
