/**
 * El descuento a productos de la cuenta — PURO y testeado (`tests/lib/pos-pay-item-discount.test.ts`).
 *
 * Nacho, 01/12/2026, con «2x1 en hamburguesas esta semana» en el Cerro: «que se pueda aplicar descuento por
 * items, en porcentajes, como pasa cuando apretás el botón descuento». Y el 02/12: «por items o grupos, no que
 * sea solo por mesa». El descuento de la mesa es uno solo (28/11/2026) y la caja terminaba dando de baja
 * hamburguesas y volviéndolas a cargar.
 *
 * Se elige a qué va (un producto, varios o un grupo entero de la carta) y un 2x1 o un porcentaje. Cada producto
 * tiene un solo descuento: uno nuevo reemplaza al que tenía, y los que lo compartían conservan el suyo. Los de
 * productos distintos se suman, y el de la mesa va sobre lo que queda. La base hace las mismas cuentas
 * (`pos_add_item_discount`); esto es para mostrar antes cómo queda.
 */
import { joinNames } from '@/lib/menu/prices/batch'
import {
  type BillDiscountLike,
  type DiscountLine,
  isItemDiscount,
  itemDiscountCents,
  itemRuleCents,
  percentToBp,
} from '@/lib/pos/cash/bill'
import type { BillDiscount, BillLine } from '@/lib/pos/cash/types'
import { bpLabel } from '@/lib/pos/pay/charge'
import { groupLines, type LineGroup } from '@/lib/pos/pay/lines'
import { promoRuleCents, type RuleLine } from '@/lib/promos/rule'
import type { PromoRule } from '@/lib/promos/types'

export type ItemDiscountChoice =
  | { rule: '2x1' }
  | { rule: 'percent'; percent: number; reason: string }

/** Lo que importa para la cuenta: el motivo no la cambia. */
type Rule = { rule: '2x1' } | { rule: 'percent'; percent: number }

const ruleBp = (choice: Rule): number | null =>
  choice.rule === '2x1' ? null : percentToBp(choice.percent)

/** Los renglones de verdad de esos productos (los que viajan a la base). */
export function groupLineIds(
  groups: ReadonlyArray<{ lines: ReadonlyArray<{ id: string }> }>,
): string[] {
  return groups.flatMap((group) => group.lines.map((line) => line.id))
}

/** Lo que bajaría ese descuento sobre esos productos: lo mismo que calcula la base al ponerlo. */
export function itemDiscountPreview(
  groups: ReadonlyArray<{ lines: ReadonlyArray<DiscountLine> }>,
  choice: Rule,
): number {
  return itemRuleCents(
    groups.flatMap((group) => [...group.lines]),
    ruleBp(choice),
  )
}

/**
 * Cómo quedan los descuentos de la mesa si se pone ese en esos renglones, igual que la base: el nuevo reemplaza
 * al que tenían, y los productos que compartían descuento con ellos conservan el suyo (recalculado: un 2x1 que
 * queda con una sola unidad se va).
 */
export function discountsWithItems(
  lines: ReadonlyArray<DiscountLine>,
  discounts: ReadonlyArray<BillDiscountLike>,
  itemIds: ReadonlyArray<string>,
  choice: Rule,
): BillDiscountLike[] {
  const taken = new Set(itemIds)
  const after: BillDiscountLike[] = []
  for (const discount of discounts) {
    const ids = discount.item_ids ?? []
    if (!isItemDiscount(discount) || !ids.some((id) => taken.has(id))) {
      after.push(discount)
      continue
    }
    const rest = { ...discount, item_ids: ids.filter((id) => !taken.has(id)) }
    // Una promo del bar se acomoda sola a lo que le queda (la base la vuelve a calcular al aplicar).
    if (discount.promo_rule) {
      const left = new Set(rest.item_ids)
      const cents = promoRuleCents(
        lines.flatMap((line): RuleLine[] =>
          left.has(line.id)
            ? [{ ...line, unit_price_cents: Math.floor(line.line_total_cents / line.quantity) }]
            : [],
        ),
        discount.promo_rule as PromoRule,
      )
      if (cents > 0) after.push({ ...rest, value: cents, amount_cents: cents })
      continue
    }
    const value = itemDiscountCents(lines, rest)
    if (value > 0) after.push({ ...rest, value })
  }
  const bp = ruleBp(choice)
  const value = itemRuleCents(
    lines.filter((line) => taken.has(line.id)),
    bp,
  )
  if (value > 0) after.push({ kind: 'amount', value, item_ids: [...taken], item_bp: bp })
  return after
}

/** Esos productos ya tienen exactamente ese descuento: la base no lo pone otra vez. */
export function hasItemDiscount(
  discounts: ReadonlyArray<Pick<BillDiscount, 'item_ids' | 'item_bp'>>,
  itemIds: ReadonlyArray<string>,
  choice: Rule,
): boolean {
  const wanted = new Set(itemIds)
  const bp = ruleBp(choice)
  return discounts.some((discount) => {
    const ids = discount.item_ids ?? []
    return (
      isItemDiscount(discount) &&
      (discount.item_bp ?? null) === bp &&
      ids.length === wanted.size &&
      ids.every((id) => wanted.has(id))
    )
  })
}

/** El descuento que ya tiene ese producto (uno que va a alguno de sus renglones), si tiene. */
export function groupDiscount<T extends Pick<BillDiscount, 'item_ids'>>(
  discounts: ReadonlyArray<T>,
  group: { lines: ReadonlyArray<{ id: string }> },
): T | null {
  const ids = new Set(group.lines.map((line) => line.id))
  return (
    discounts.find(
      (discount) =>
        isItemDiscount(discount) && (discount.item_ids ?? []).some((itemId) => ids.has(itemId)),
    ) ?? null
  )
}

// ─── Los grupos de la carta ──────────────────────────────────────────────────

/** Un grupo de la carta que está en la cuenta: «Hamburguesas», con sus productos. */
export type LineCategory = {
  key: string
  name: string
  groups: LineGroup[]
  totalCents: number
}

/**
 * Los grupos de la carta que hay en la cuenta, en el orden en que se pidieron. Los productos ya cobrados por
 * completo no cuentan: no hay nada que descontarles.
 */
export function lineCategories(groups: ReadonlyArray<LineGroup>): LineCategory[] {
  const found = new Map<string, LineCategory>()
  for (const group of groups) {
    // Una promo con precio propio no lleva otro descuento encima.
    if (group.freeUnits < 1 || group.promo) continue
    const line = group.lines[0]
    const name = line?.category?.trim()
    if (!name) continue
    const key = line?.category_id ?? name
    const category = found.get(key)
    if (category) {
      category.groups.push(group)
      category.totalCents += group.totalCents
    } else {
      found.set(key, { key, name, groups: [group], totalCents: group.totalCents })
    }
  }
  return [...found.values()]
}

// ─── Cómo se lee ─────────────────────────────────────────────────────────────

/** «2x1» / «50 %»: cómo se lee el descuento de unos productos. */
export function itemDiscountLabel(
  discount: Pick<BillDiscount, 'item_bp'> & Partial<Pick<BillDiscount, 'promo_rule' | 'reason'>>,
): string {
  if (discount.promo_rule && discount.reason) return `la promo «${discount.reason}»`
  return discount.item_bp ? bpLabel(discount.item_bp) : '2x1'
}

type NamedLine = Pick<BillLine, 'id' | 'name' | 'category_id' | 'category'> &
  Partial<Pick<BillLine, 'quantity'>>

/**
 * A qué productos va, como se lee en la cuenta: «Bacon burger TRIPLE», «Hamburguesas» (si están todas las que se
 * pidieron y son más de una), «Papas cheddar, Nachos y 2 más».
 */
export function itemScopeLabel(
  itemIds: ReadonlyArray<string>,
  lines: ReadonlyArray<NamedLine>,
): string {
  const ids = new Set(itemIds)
  const byCategory = new Map<string, { names: Set<string>; whole: boolean }>()
  const keyOf = (line: NamedLine): string | null => line.category_id ?? line.category ?? null
  for (const line of lines) {
    const key = keyOf(line)
    if (!key) continue
    const entry = byCategory.get(key) ?? { names: new Set<string>(), whole: true }
    entry.names.add(line.name)
    if (!ids.has(line.id)) entry.whole = false
    byCategory.set(key, entry)
  }
  // De cada producto, cuántas unidades lleva el descuento y cuántas hay: si son algunas, se dice cuántas
  // («1 Bacon burger TRIPLE», 05/12/2026), para que se sepa cuál de las iguales lo tiene.
  const covered = new Map<string, number>()
  const total = new Map<string, number>()
  for (const line of lines) {
    const units = line.quantity ?? 1
    total.set(line.name, (total.get(line.name) ?? 0) + units)
    if (ids.has(line.id)) covered.set(line.name, (covered.get(line.name) ?? 0) + units)
  }
  const names = new Set<string>()
  for (const line of lines) {
    if (!ids.has(line.id)) continue
    const entry = byCategory.get(keyOf(line) ?? '')
    if (entry?.whole && entry.names.size > 1 && line.category) {
      names.add(line.category)
      continue
    }
    const some = covered.get(line.name) ?? 0
    names.add(some < (total.get(line.name) ?? 0) ? `${some} ${line.name}` : line.name)
  }
  return joinNames([...names], 3)
}

/** «Descuento 10 %», «Descuento», «Descuento 2x1 · Hamburguesas»: el título en la cuenta. */
export function discountTitle(
  discount: Pick<BillDiscount, 'kind' | 'value' | 'item_ids' | 'item_bp'> &
    Partial<Pick<BillDiscount, 'promo_rule' | 'reason'>>,
  lines: ReadonlyArray<NamedLine>,
): string {
  // Una promo del bar se llama como le puso el dueño: «2x1 en hamburguesas».
  if (discount.promo_rule && discount.reason) return discount.reason
  if (isItemDiscount(discount)) {
    const scope = itemScopeLabel(discount.item_ids ?? [], lines)
    return `Descuento ${itemDiscountLabel(discount)}${scope ? ` · ${scope}` : ''}`
  }
  return `Descuento${discount.kind === 'percent' ? ` ${bpLabel(discount.value)}` : ''}`
}

// ─── Unas unidades de un producto repetido (05/12/2026) ────────────────────────

/**
 * HUB, Cerro: «cuando en una misma mesa tenemos el mismo producto repetido no te permite aplicarle un descuento a solo 1
 * producto, sino que se lo aplica a la totalidad». Se elige cuántas unidades de cada producto; si un renglón se toma en
 * parte, la base pasa esas unidades a un renglón propio (`private.pos_take_units`) y el descuento va ahí. Acá se arma lo
 * mismo, para mostrar antes cómo queda.
 */
export type UnitPick = { group: LineGroup; units: number }

export type UnitSelection = {
  /** Lo elegido como productos de la cuenta, solo con las unidades elegidas: para mostrarlo y para calcular el descuento. */
  groups: LineGroup[]
  /** La cuenta como quedaría: un renglón tomado en parte, partido en dos (como lo deja la base). */
  lines: BillLine[]
  /** Los renglones elegidos, en esa cuenta. */
  itemIds: string[]
  /** Lo que viaja a la base por unidades: el renglón repetido una vez por unidad. */
  unitIds: string[]
  /** Algún renglón se toma en parte: viaja por unidades. Si no, como siempre, por renglones enteros. */
  partial: boolean
}

/** Cuántas unidades se toman de cada renglón: enteros los que entran sin partir y, del resto, uno que se parte. */
function unitsByLine(picks: ReadonlyArray<UnitPick>): Map<string, number> {
  const take = new Map<string, number>()
  for (const { group, units } of picks) {
    const want = Math.max(1, Math.min(Math.floor(units), group.quantity))
    // Todas: los renglones enteros, como siempre (también lo ya cobrado).
    if (want >= group.quantity) {
      for (const line of group.lines) take.set(line.id, line.quantity)
      continue
    }
    let left = Math.min(want, group.freeUnits)
    const open = group.lines.filter((line) => line.quantity - line.paid_units > 0)
    // Primero los que entran enteros y no tienen nada cobrado (no hace falta partirlos), de los más chicos a los más grandes.
    for (const line of [...open].sort((a, b) => a.quantity - b.quantity)) {
      if (left <= 0) break
      if (line.paid_units === 0 && line.quantity <= left) {
        take.set(line.id, line.quantity)
        left -= line.quantity
      }
    }
    // Lo que falta, de los que tienen más sin cobrar.
    for (const line of [...open].sort(
      (a, b) => b.quantity - b.paid_units - (a.quantity - a.paid_units),
    )) {
      if (left <= 0) break
      if (take.has(line.id)) continue
      const units = Math.min(line.quantity - line.paid_units, left)
      take.set(line.id, units)
      left -= units
    }
  }
  return take
}

export function selectUnits(
  lines: ReadonlyArray<BillLine>,
  picks: ReadonlyArray<UnitPick>,
): UnitSelection {
  const take = unitsByLine(picks)
  const out: BillLine[] = []
  const itemIds: string[] = []
  const unitIds: string[] = []
  let partial = false
  for (const line of lines) {
    const units = take.get(line.id) ?? 0
    if (units <= 0) {
      out.push(line)
      continue
    }
    for (let i = 0; i < units; i++) unitIds.push(line.id)
    if (units >= line.quantity) {
      out.push(line)
      itemIds.push(line.id)
      continue
    }
    // Se parte: lo cobrado se queda en el de origen, como en la base.
    partial = true
    const unit = line.quantity > 0 ? line.line_total_cents / line.quantity : 0
    const rest = line.quantity - units
    out.push({ ...line, quantity: rest, line_total_cents: Math.round(unit * rest) })
    const id = `${line.id}:${units}`
    out.push({
      ...line,
      id,
      quantity: units,
      line_total_cents: Math.round(unit * units),
      paid_units: 0,
    })
    itemIds.push(id)
  }
  const chosen = new Set(itemIds)
  return {
    groups: groupLines(out.filter((line) => chosen.has(line.id))),
    lines: out,
    itemIds,
    unitIds,
    partial,
  }
}

/**
 * Si se le puede descontar a unas unidades y no a todas (revisión del 05/12/2026). No: si está en una promo del bar (la promo se
 * volvería a calcular sobre menos unidades) o tiene una baja pedida (quedaría a medias). La base hace lo mismo
 * (`private.pos_take_units`); lo que todavía se está preparando lo dice ella.
 */
export function splitBlock(
  group: Pick<LineGroup, 'lines' | 'promo'>,
  discounts: ReadonlyArray<Pick<BillDiscount, 'item_ids' | 'promo_rule' | 'reason'>>,
  pendingVoids: ReadonlySet<string>,
): string | null {
  if (group.promo) return 'Es una promo con precio propio.'
  const ids = new Set(group.lines.map((line) => line.id))
  const promo = discounts.find(
    (discount) => discount.promo_rule && (discount.item_ids ?? []).some((id) => ids.has(id)),
  )
  if (promo) return `Está en la promo «${promo.reason}»: el descuento va a todas.`
  if (group.lines.some((line) => pendingVoids.has(line.id))) {
    return 'Tiene una baja pedida: el descuento va a todas.'
  }
  return null
}
