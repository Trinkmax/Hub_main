/**
 * Los renglones de la cuenta, como se leen en un papel — PURO.
 *
 * La base devuelve un renglón por cada vez que algo se pidió («2 Mojito» en la primera tanda, «2
 * Mojito» en la tercera). La cuenta del bar no se escribe así: dice «4 Mojito». Acá se juntan los
 * renglones que son lo mismo al mismo precio, sin perder de cuál tanda salió cada unidad: dividir por
 * producto y dar de baja siguen trabajando sobre los renglones de verdad.
 *
 * Las aclaraciones sin precio y las notas («sin hielo») son cosa de cocina: no separan renglones ni
 * se imprimen. Las que cambian el precio sí.
 *
 * Una promo con precio propio (docs/features/promos.md) es UN renglón, «2 Lomito + fernet libre», aunque
 * adentro sean varios productos de verdad, cada uno con su estación.
 */
import type { ProductPick } from '@/lib/pos/cash/bill'
import type { BillDiscount, BillLine } from '@/lib/pos/cash/types'

export type LineGroup = {
  /** Estable entre lecturas mientras el producto y su precio no cambien. */
  key: string
  name: string
  /** Aclaraciones con precio: «Extra cheddar» + $ 1.500. */
  extras: { label: string; delta_cents: number }[]
  quantity: number
  /** Unidades que ya cubrió algún cobro por producto. */
  paidUnits: number
  /** Las que todavía se pueden cobrar por producto. */
  freeUnits: number
  /** Lo que vale una unidad. */
  unitCents: number
  totalCents: number
  /** Los renglones de verdad, en el orden en que se pidieron. */
  lines: BillLine[]
  /** Es una promo con precio propio. */
  promo?: LinePromo
}

/** Una de las veces que se cargó una promo: sus partes van juntas y en la misma cantidad. */
export type PromoUseLines = { use: string; quantity: number; paidUnits: number; lines: BillLine[] }

export type LinePromo = {
  id: string
  uses: PromoUseLines[]
  /** «Lomo del Chef · 4 Branca y Cola»: lo que llevó, con las vueltas sin cargo. */
  detail: string
}

function unitOf(line: BillLine): number {
  return line.quantity > 0 ? Math.round(line.line_total_cents / line.quantity) : 0
}

function pricedExtras(line: BillLine): { label: string; delta_cents: number }[] {
  return line.modifiers
    .filter((modifier) => modifier.delta_cents !== 0)
    .map(({ label, delta_cents }) => ({ label, delta_cents }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es') || a.delta_cents - b.delta_cents)
}

/** El renglón es de una promo con precio propio que sigue entera. */
function ofPromo(line: BillLine, broken: ReadonlySet<string>): string | null {
  return line.promo_use && !broken.has(line.promo_use) ? line.promo_use : null
}

/** Las promos con precio propio: las iguales al mismo precio van juntas. */
function promoGroups(
  lines: ReadonlyArray<BillLine>,
  broken: ReadonlySet<string>,
): Map<string, LineGroup> {
  const uses = new Map<string, BillLine[]>()
  for (const line of lines) {
    const use = ofPromo(line, broken)
    if (!use) continue
    const list = uses.get(use)
    if (list) list.push(line)
    else uses.set(use, [line])
  }
  const groups = new Map<string, LineGroup>()
  /** De cada vez que se la cargó, en qué renglón de la cuenta cayó. */
  const byUse = new Map<string, LineGroup>()
  for (const [use, all] of uses) {
    const main = all.filter((line) => !line.promo_refill)
    const head = main[0]
    if (!head) continue
    const quantity = head.quantity
    const cents = all.reduce((sum, line) => sum + line.line_total_cents, 0)
    const unitCents = Math.round(cents / quantity)
    const paidUnits = Math.min(...main.map((line) => Math.min(line.paid_units, line.quantity)))
    const key = `promo:${head.promo_id ?? use}|${unitCents}`
    const group = groups.get(key) ?? {
      key,
      name: head.promo_name ?? 'Promo',
      extras: [],
      quantity: 0,
      paidUnits: 0,
      freeUnits: 0,
      unitCents,
      totalCents: 0,
      lines: [],
      promo: { id: head.promo_id ?? use, uses: [], detail: '' },
    }
    group.quantity += quantity
    group.paidUnits += paidUnits
    group.freeUnits += quantity - paidUnits
    group.totalCents += cents
    group.lines.push(...all)
    group.promo?.uses.push({ use, quantity, paidUnits, lines: main })
    groups.set(key, group)
    byUse.set(use, group)
  }
  for (const group of groups.values()) {
    if (!group.promo) continue
    const units = new Map<string, number>()
    for (const line of group.lines)
      units.set(line.name, (units.get(line.name) ?? 0) + line.quantity)
    group.promo.detail = [...units]
      .map(([name, count]) => (count > 1 ? `${count} ${name}` : name))
      .join(' · ')
  }
  return byUse
}

/**
 * Junta los renglones iguales, en el orden en que aparecieron por primera vez.
 *
 * Con `discounts`, lo que tiene un descuento a mano no se junta con lo que no lo tiene (05/12/2026): «4 Bacon» con
 * una al 10 % se lee «3 Bacon» y «1 Bacon», así al cobrar por producto se elige la que corresponde.
 */
export function groupLines(
  lines: ReadonlyArray<BillLine>,
  discounts: ReadonlyArray<Pick<BillDiscount, 'id' | 'item_ids' | 'promo_rule'>> = [],
): LineGroup[] {
  const groups = new Map<string, LineGroup>()
  // De cada renglón, el descuento a mano que lo cubre (las promos del bar no separan: son de todos los iguales).
  const discountOf = new Map<string, string>()
  for (const discount of discounts) {
    if (discount.promo_rule || !discount.item_ids) continue
    for (const id of discount.item_ids) discountOf.set(id, discount.id)
  }
  const broken = new Set(
    lines.flatMap((line) => (line.promo_use && line.promo_broken ? [line.promo_use] : [])),
  )
  const promos = promoGroups(lines, broken)
  for (const line of lines) {
    const use = ofPromo(line, broken)
    const promo = use ? promos.get(use) : undefined
    if (promo) {
      groups.set(promo.key, promo)
      continue
    }
    if (line.quantity < 1) continue
    const extras = pricedExtras(line)
    const unitCents = unitOf(line)
    const off = discountOf.get(line.id)
    const key = [
      line.menu_item_id,
      unitCents,
      ...extras.map((extra) => `${extra.label}:${extra.delta_cents}`),
      ...(off ? [`d:${off}`] : []),
    ].join('|')
    const free = Math.max(0, line.quantity - line.paid_units)
    const group = groups.get(key)
    if (group) {
      group.quantity += line.quantity
      group.paidUnits += Math.min(line.paid_units, line.quantity)
      group.freeUnits += free
      group.totalCents += line.line_total_cents
      group.lines.push(line)
    } else {
      groups.set(key, {
        key,
        name: line.name,
        extras,
        quantity: line.quantity,
        paidUnits: Math.min(line.paid_units, line.quantity),
        freeUnits: free,
        unitCents,
        totalCents: line.line_total_cents,
        lines: [line],
      })
    }
  }
  return [...groups.values()]
}

/** Lo elegido para cobrar por producto: cuántas unidades de cada renglón de la cuenta (por `key`). */
export type Chosen = Readonly<Record<string, number>>

function wanted(chosen: Chosen, key: string): number {
  const units = chosen[key]
  return typeof units === 'number' && Number.isFinite(units) ? Math.max(0, Math.floor(units)) : 0
}

/**
 * Reparte las unidades elegidas de un renglón de la cuenta entre sus renglones de verdad, llenando
 * primero los más viejos y salteando lo que ya está cobrado.
 */
export function picksForGroup(group: LineGroup, units: number): ProductPick[] {
  let left = Math.min(Math.max(0, Math.floor(units)), group.freeUnits)
  const picks: ProductPick[] = []
  // Una promo se paga entera: cada una que se elige se lleva todas sus partes.
  if (group.promo) {
    for (const use of group.promo.uses) {
      const take = Math.min(left, use.quantity - use.paidUnits)
      if (take <= 0) continue
      picks.push(...use.lines.map((line) => ({ lineId: line.id, units: take })))
      left -= take
    }
    return picks
  }
  for (const line of group.lines) {
    if (left <= 0) break
    const take = Math.min(left, Math.max(0, line.quantity - line.paid_units))
    if (take > 0) {
      picks.push({ lineId: line.id, units: take })
      left -= take
    }
  }
  return picks
}

/** Todo lo elegido, como lo espera `byProductAmount` y como viaja con el cobro. */
export function expandChosen(groups: ReadonlyArray<LineGroup>, chosen: Chosen): ProductPick[] {
  return groups.flatMap((group) => picksForGroup(group, wanted(chosen, group.key)))
}

/** Cuántas unidades hay elegidas (contando solo lo que todavía se puede cobrar). */
export function chosenUnits(groups: ReadonlyArray<LineGroup>, chosen: Chosen): number {
  return groups.reduce(
    (sum, group) => sum + Math.min(wanted(chosen, group.key), group.freeUnits),
    0,
  )
}

/**
 * Lo que sale ese renglón de la cuenta. Una promo con precio propio se lee con su precio: lo que baja por pagarla con sus
 * medios ya está restado, y si alguien pagó la suya con otro, sube sola.
 */
export function groupPriceCents(
  group: LineGroup,
  discounts: ReadonlyArray<Pick<BillDiscount, 'item_ids' | 'promo_rule' | 'amount_cents'>>,
): number {
  return group.totalCents - comboOffCents(group, discounts)
}

function comboOffCents(
  group: LineGroup,
  discounts: ReadonlyArray<Pick<BillDiscount, 'item_ids' | 'promo_rule' | 'amount_cents'>>,
): number {
  if (!group.promo) return 0
  const ids = new Set(group.lines.map((line) => line.id))
  return discounts.reduce(
    (sum, discount) =>
      isComboDiscount(discount) && (discount.item_ids ?? []).some((id) => ids.has(id))
        ? sum + discount.amount_cents
        : sum,
    0,
  )
}

/** El descuento que hace que una promo salga su precio: en la cuenta ya está adentro de su renglón. */
export function isComboDiscount(discount: Pick<BillDiscount, 'promo_rule'>): boolean {
  return discount.promo_rule?.kind === 'combo'
}

/** El consumo como se lee en la cuenta: con las promos con precio propio a su precio. */
export function shownSubtotalCents(
  subtotalCents: number,
  discounts: ReadonlyArray<Pick<BillDiscount, 'promo_rule' | 'amount_cents'>>,
): number {
  return discounts.reduce(
    (sum, discount) => (isComboDiscount(discount) ? sum - discount.amount_cents : sum),
    subtotalCents,
  )
}

/** Cuántas unidades de la mesa quedan sin cobrar por producto. */
export function freeUnits(groups: ReadonlyArray<LineGroup>): number {
  return groups.reduce((sum, group) => sum + group.freeUnits, 0)
}

/**
 * Lo elegido, puesto al día con una cuenta nueva: fuera lo que ya no está y lo que otro celular
 * cobró mientras tanto. Devuelve el mismo objeto si no cambió nada.
 */
export function pruneChosen(groups: ReadonlyArray<LineGroup>, chosen: Chosen): Chosen {
  const byKey = new Map(groups.map((group) => [group.key, group]))
  const next: Record<string, number> = {}
  let changed = false
  for (const [key, raw] of Object.entries(chosen)) {
    const group = byKey.get(key)
    const units = Math.min(wanted(chosen, key), group?.freeUnits ?? 0)
    if (units > 0) next[key] = units
    if (units !== raw) changed = true
  }
  return changed ? next : chosen
}

/**
 * Un toque sobre el renglón: uno más. Cuando ya están todas las que quedan, el toque que sigue lo
 * deja en cero (con un solo producto, tocar marca y desmarca).
 */
export function tapChosen(group: LineGroup, chosen: Chosen): Chosen {
  if (group.freeUnits < 1) return chosen
  const current = Math.min(wanted(chosen, group.key), group.freeUnits)
  return setChosen(group, chosen, current >= group.freeUnits ? 0 : current + 1)
}

export function setChosen(group: LineGroup, chosen: Chosen, units: number): Chosen {
  const clamped = Math.min(Math.max(0, Math.floor(units)), group.freeUnits)
  const { [group.key]: _dropped, ...rest } = chosen
  return clamped > 0 ? { ...rest, [group.key]: clamped } : rest
}

/**
 * «2 Mojito + 1 Lomito»: de quién es ese cobro en la lista, cuando se dividió por producto. Entra en
 * los 60 caracteres del rótulo; si no entra, se corta con puntos suspensivos.
 */
export function chosenLabel(groups: ReadonlyArray<LineGroup>, chosen: Chosen, max = 60): string {
  const parts: string[] = []
  for (const group of groups) {
    const units = Math.min(wanted(chosen, group.key), group.freeUnits)
    if (units > 0) parts.push(`${units} ${group.name}`)
  }
  const text = parts.join(' + ')
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}
