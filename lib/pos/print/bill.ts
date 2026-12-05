/**
 * La cuenta de una mesa, en papel — PURO.
 *
 * Es lo que se le lleva a la mesa cuando la piden: los productos juntos como en la cuenta de la
 * pantalla («4 Mojito»), lo que se descuenta, el total y, si ya se cobró una parte, cuánto falta.
 * No es una factura y lo dice.
 *
 * Con una promo que vale con algunos medios (docs/features/promos.md), el papel dice cuánto es con cada
 * uno: el cliente elige cómo paga mirando la cuenta, y nadie se entera en la caja.
 */
import { isItemDiscount } from '@/lib/pos/cash/bill'
import type { Bill } from '@/lib/pos/cash/types'
import { METHOD_LABEL } from '@/lib/pos/cash/types'
import { depositState } from '@/lib/pos/pay/deposit'
import { discountTitle } from '@/lib/pos/pay/item-discount'
import {
  groupLines,
  groupPriceCents,
  isComboDiscount,
  shownSubtotalCents,
} from '@/lib/pos/pay/lines'
import { resumeParts } from '@/lib/pos/pay/plan'
import { placeTitle, placeWithName } from '@/lib/pos/place'
import { methodPrices } from '@/lib/promos/methods'
import { priceGroups, priceGroupWords } from '@/lib/promos/prices'
import { type PrintDoc, type PrintLine, p, ticketDateTime, ticketMoney } from './doc'

export type BillPrintContext = {
  /** El nombre del bar, como va en el membrete. */
  barName: string
  branch: string | null
  timeZone: string
  /** Quién atiende la mesa, si se sabe. */
  waiter?: string | null
}

type BillLike = Pick<
  Bill,
  'now' | 'session' | 'bill' | 'lines' | 'discounts' | 'payments' | 'reservation' | 'settings'
>

/** «Mesa 12» (el nombre va en su renglón) o «Mostrador 205 · Martín». */
function who(session: BillLike['session']): string {
  return session.table_label ? placeTitle(session) : placeWithName(session)
}

export function billDoc(bill: BillLike, context: BillPrintContext): PrintDoc {
  const lines: PrintLine[] = []
  const { session } = bill
  lines.push(p.center(context.barName, { size: 'xl', upper: true }))
  if (context.branch) lines.push(p.center(context.branch, { size: 'sm', upper: true }))
  lines.push(p.space())

  const people = session.party_size ?? bill.reservation?.guests ?? null
  const head = [who(session), people ? `${people} ${people === 1 ? 'persona' : 'personas'}` : null]
    .filter(Boolean)
    .join(' · ')
  lines.push(p.center(head, { size: 'lg', bold: true }))
  if (session.table_label && session.alias) lines.push(p.center(session.alias))
  const meta = [
    ticketDateTime(bill.now, context.timeZone),
    context.waiter ? `Atendió ${context.waiter}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  lines.push(p.center(meta, { size: 'sm' }))
  if (session.is_practice) lines.push(p.banner('Práctica · no es una cuenta de verdad'))
  lines.push(p.rule('double'))

  for (const group of groupLines(bill.lines, bill.discounts)) {
    const cents = groupPriceCents(group, bill.discounts)
    lines.push(p.row(`${group.quantity} ${group.name}`, ticketMoney(cents), { dots: true }))
    for (const extra of group.extras) {
      lines.push(p.text(`+ ${extra.label}`, { size: 'sm', indent: true }))
    }
    if (group.promo) lines.push(p.text(group.promo.detail, { size: 'sm', indent: true }))
    // Si una se pagó con un medio y otra con otro, no hay un precio «cada una» que decir.
    const ids = new Set(group.lines.map((line) => line.id))
    const mixed = bill.discounts.some(
      (discount) =>
        isComboDiscount(discount) &&
        (discount.lost_cents ?? 0) > 0 &&
        discount.item_ids?.some((id) => ids.has(id)),
    )
    if (group.quantity > 1 && !mixed && cents % group.quantity === 0) {
      lines.push(p.text(`${ticketMoney(cents / group.quantity)} c/u`, { size: 'sm', indent: true }))
    }
  }
  lines.push(p.rule('solid'))

  const { bill: numbers } = bill
  // El precio de una promo ya está en su renglón: no es un descuento aparte.
  const shown = shownSubtotalCents(numbers.subtotal_cents, bill.discounts)
  const off = numbers.discount_cents - (numbers.subtotal_cents - shown)
  const reductions = off > 0 || numbers.deposit_cents > 0
  if (reductions) lines.push(p.row('Consumo', ticketMoney(shown)))
  // Cada descuento con su motivo, si la suma da lo que se descontó; si no, una sola línea que no mienta.
  const applied = bill.discounts.filter(
    (discount) => discount.amount_cents > 0 && !isComboDiscount(discount),
  )
  const itemized = applied.reduce((sum, discount) => sum + discount.amount_cents, 0)
  if (off > 0 && itemized === off) {
    for (const discount of applied) {
      // El de un producto dice a cuál va: «Descuento 2x1 · Bacon burger TRIPLE», y abajo por qué, si no lo dice ya.
      const onItems = isItemDiscount(discount)
      const title = onItems ? discountTitle(discount, bill.lines) : `Descuento · ${discount.reason}`
      lines.push(p.row(title, ticketMoney(-discount.amount_cents)))
      const why = discount.reason?.trim()
      if (onItems && !discount.promo_rule && why && why !== 'Promo 2x1') {
        lines.push(p.text(why, { size: 'sm', indent: true }))
      }
    }
  } else if (off > 0) {
    lines.push(p.row('Descuentos', ticketMoney(-off)))
  }
  if (numbers.deposit_cents > 0) {
    lines.push(p.row('Seña (ya pagada)', ticketMoney(-numbers.deposit_cents)))
  }
  const paid = bill.payments.filter((payment) => payment.status === 'ok')
  // Si ya venían pagando en partes iguales, lo que falta sigue ese plan (igual que en la pantalla).
  const even = resumeParts(bill.payments, numbers.remaining_cents) !== null
  const prices =
    numbers.remaining_cents > 0
      ? methodPrices({ ...bill }, numbers.remaining_cents, {
          even,
          depositCents: depositState(bill).leftCents,
        })
      : null
  const tiers = prices ? priceGroupWords(priceGroups(prices)) : []
  if (tiers.length > 1 && paid.length === 0) {
    // Dos precios: ninguno es «el» total. El más bajo primero y grande, con qué se consigue.
    tiers.forEach((tier, i) => {
      lines.push(
        p.row(
          i === 0
            ? `TOTAL ${tier.words}`
            : tier.words.charAt(0).toUpperCase() + tier.words.slice(1),
          ticketMoney(tier.cents),
          i === 0 ? { bold: true, size: 'lg' } : { bold: true },
        ),
      )
    })
  } else {
    lines.push(p.row('TOTAL', ticketMoney(numbers.due_cents), { bold: true, size: 'lg' }))
  }

  if (paid.length > 0) {
    lines.push(p.rule('dashed'))
    for (const payment of paid) {
      const label = payment.payer_label
        ? `${METHOD_LABEL[payment.method]} · ${payment.payer_label}`
        : METHOD_LABEL[payment.method]
      lines.push(p.row(`Pagado · ${label}`, ticketMoney(payment.amount_cents), { size: 'sm' }))
      // La seña que se le descontó a ese cobro ya está en «Seña», arriba: acá se dice a quién.
      if ((payment.deposit_cents ?? 0) > 0) {
        lines.push(
          p.text(`con ${ticketMoney(payment.deposit_cents ?? 0)} de su seña`, {
            size: 'sm',
            indent: true,
          }),
        )
      }
    }
    if (numbers.remaining_cents > 0) {
      lines.push(
        p.row(
          tiers.length > 1 && tiers[0] ? `FALTA ${tiers[0].words}` : 'FALTA',
          // Con promos que no comparten un medio no hay forma de pagar todas a su precio: vale el más bajo de verdad.
          ticketMoney(tiers.length > 1 && tiers[0] ? tiers[0].cents : numbers.remaining_cents),
          { bold: true, size: 'lg' },
        ),
      )
      for (const tier of tiers.slice(1)) {
        lines.push(
          p.row(tier.words.charAt(0).toUpperCase() + tier.words.slice(1), ticketMoney(tier.cents)),
        )
      }
    } else {
      lines.push(p.center('Cuenta paga', { bold: true, upper: true }))
    }
  }

  const toSplit = numbers.remaining_cents > 0 ? numbers.remaining_cents : numbers.due_cents
  if (people && people > 1 && toSplit > 0 && paid.length === 0) {
    lines.push(
      p.row(`Entre ${people}`, `${ticketMoney(Math.ceil(toSplit / people / 100) * 100)} c/u`, {
        size: 'sm',
      }),
    )
  }

  if (numbers.remaining_cents > 0 && bill.settings.transfer_alias) {
    lines.push(p.rule('dashed'))
    lines.push(p.text('Para transferir', { size: 'sm', upper: true, bold: true }))
    lines.push(p.text(`Alias: ${bill.settings.transfer_alias}`, { bold: true }))
    if (bill.settings.transfer_holder) {
      lines.push(p.text(bill.settings.transfer_holder, { size: 'sm' }))
    }
  }

  lines.push(p.rule('double'))
  lines.push(p.center('Documento no válido como factura', { size: 'sm' }))
  lines.push(p.center('¡Gracias por venir!', { bold: true }))
  return { title: `Cuenta ${who(session)}`, lines }
}
