/**
 * La factura del salón en papel de comandera (80 mm) — PURO y testeado (`tests/lib/pos-invoice-ticket.test.ts`).
 *
 * Pedido de Nacho (28/11/2026): «que la factura se pueda imprimir desde la comandera 2 que está en la barra,
 * en conjunto con la cuenta». Es UN solo papel: la factura lleva el detalle de la cuenta (lo que se
 * consumió, los descuentos, el recargo) y todo lo que pide ARCA (RG 1415, RG 4892, Ley 27.743):
 *   · quién la emite (razón social, domicilio comercial de la sucursal, CUIT, condición frente al IVA,
 *     Ingresos Brutos, inicio de actividades);
 *   · la letra y el código bien grandes, «ORIGINAL», punto de venta, número, fecha;
 *   · a quién (consumidor final, o nombre, CUIT y condición);
 *   · el detalle, el total (en la A, neto e IVA discriminados);
 *   · a un consumidor final, el «Régimen de Transparencia Fiscal al Consumidor» con el IVA contenido;
 *   · el QR de ARCA, el CAE y su vencimiento.
 *
 * Lo arma el servidor cuando ARCA la autoriza y queda guardado (`pos_invoices.print_doc`): la comandera de la
 * barra lo imprime tal cual (`parsePrintDoc`), y la compu de la caja también, si la comandera no anda.
 */
import type { IsoDate } from '@/lib/accounting/types'
import { invoiceLegends, invoiceQr, invoiceQrData } from '@/lib/arca/print'
import type { CbteTipo } from '@/lib/arca/vouchers'
import type { CaeRequest } from '@/lib/arca/wsfe'
import { formatIsoDay } from '@/lib/dates'
import { formatCuit, formatVoucherNumber } from '@/lib/fiscal'
import { METHOD_LABEL, type PayMethod } from '@/lib/pos/cash/types'
import { type PrintDoc, type PrintLine, p, ticketDateTime, ticketMoney } from '@/lib/pos/print/doc'
import {
  type InvoiceReceiver,
  invoiceKindLabel,
  isAnonymous,
  letterOf,
  type PosEnvironment,
  type PosInvoiceCbte,
  type PosInvoiceKind,
  posInvoiceAmounts,
  receiverCondicion,
  receiverConditionText,
  receiverDocText,
} from './model'

// ─── El detalle ──────────────────────────────────────────────────────────────

/** Un renglón de la cuenta como lo manda `pos_invoice_context`. */
export type ContextLine = {
  readonly id: string
  readonly name: string
  readonly quantity: number
  readonly unit_price_cents: number
  readonly line_total_cents: number
  readonly modifiers: readonly { readonly label: string; readonly delta_cents: number }[]
  /** Parte de una promo con precio propio (docs/features/promos.md): en la factura va la promo, no sus partes. */
  readonly promo_use?: string | null
  readonly promo_name?: string | null
  readonly promo_refill?: boolean
  readonly promo_broken?: boolean
}

export type DetailRow = {
  /** `null`: un renglón suelto («Consumo · Mesa 12»). */
  readonly quantity: number | null
  readonly name: string
  readonly cents: number
  /** Precio de una unidad, si hay más de una. */
  readonly unitCents: number | null
  /** Agregados con precio («+ Extra cheddar»). */
  readonly extras: readonly string[]
}

export type DetailAdjustment = { readonly label: string; readonly cents: number }

/** Lo que dice la factura que se compró. Siempre suma el total: renglones + ajustes = total. */
export type InvoiceDetail = {
  readonly rows: readonly DetailRow[]
  readonly adjustments: readonly DetailAdjustment[]
  /** `true` si es el detalle de lo consumido; `false`, un renglón suelto (pago parcial o nota). */
  readonly itemized: boolean
}

export type DetailInput = {
  readonly kind: PosInvoiceKind
  /** El total de la factura (lo que bajó el cobro de la cuenta + el recargo). */
  readonly totalCents: number
  readonly lines: readonly ContextLine[]
  readonly discounts: readonly { readonly reason: string; readonly amount_cents: number }[]
  readonly bill: {
    readonly subtotal_cents: number
    readonly discount_cents: number
    readonly deposit_cents: number
    readonly due_cents: number
  }
  readonly payment: {
    readonly amount_cents: number
    readonly surcharge_cents: number
    readonly item_ids: readonly string[]
  }
  /** Cuántos cobros vigentes tiene la mesa. */
  readonly paymentsOk: number
  /** «Mesa 12», «Mostrador 205 · Martín». */
  readonly place: string
}

function unitOf(line: ContextLine): number {
  return line.quantity > 0 ? Math.round(line.line_total_cents / line.quantity) : 0
}

function extrasOf(line: ContextLine): string[] {
  return line.modifiers
    .filter((m) => m.delta_cents !== 0)
    .map((m) => m.label)
    .sort((a, b) => a.localeCompare(b, 'es'))
}

/** Junta lo igual al mismo precio («4 Mojito»), como la cuenta de la pantalla. */
function groupRows(
  units: readonly { line: ContextLine; quantity: number; cents: number }[],
): DetailRow[] {
  const groups = new Map<
    string,
    { quantity: number; name: string; cents: number; unit: number; extras: string[] }
  >()
  for (const { line, quantity, cents } of units) {
    if (quantity < 1) continue
    const extras = extrasOf(line)
    const unit = unitOf(line)
    const key = [line.name, unit, ...extras].join('|')
    const group = groups.get(key)
    if (group) {
      group.quantity += quantity
      group.cents += cents
    } else {
      groups.set(key, { quantity, name: line.name, cents, unit, extras })
    }
  }
  return [...groups.values()].map((g) => ({
    quantity: g.quantity,
    name: g.name,
    cents: g.cents,
    unitCents: g.quantity > 1 ? g.unit : null,
    extras: g.extras,
  }))
}

function sum(values: readonly number[]): number {
  return values.reduce((acc, value) => acc + value, 0)
}

/**
 * Los renglones con las promos juntas: «2 Lomito + fernet libre», no un lomo y un fernet a precios que no están en ninguna
 * carta. Las vueltas sin cargo no se facturan.
 */
function withPromos(
  units: readonly { line: ContextLine; quantity: number; cents: number }[],
): { line: ContextLine; quantity: number; cents: number }[] {
  const out: { line: ContextLine; quantity: number; cents: number }[] = []
  const promos = new Map<string, { line: ContextLine; quantity: number; cents: number }>()
  for (const unit of units) {
    const { line } = unit
    if (line.promo_refill && line.line_total_cents === 0) continue
    if (!line.promo_use || line.promo_broken || line.promo_refill) {
      out.push(unit)
      continue
    }
    const found = promos.get(line.promo_use)
    if (found) {
      found.cents += unit.cents
      found.line = { ...found.line, line_total_cents: found.cents }
      continue
    }
    const row = {
      ...unit,
      line: {
        ...line,
        id: line.promo_use,
        name: line.promo_name ?? 'Promo',
        quantity: unit.quantity,
        line_total_cents: unit.cents,
        modifiers: [],
      },
    }
    promos.set(line.promo_use, row)
    out.push(row)
  }
  return out
}

/**
 * El detalle de la factura de un cobro:
 *   · cobro por producto → esos productos;
 *   · un solo cobro que paga toda la cuenta → todo lo consumido, los descuentos y la seña;
 *   · cualquier otra cosa (una parte, una nota de crédito) → un renglón «Consumo · Mesa 12».
 * Siempre con el recargo de crédito aparte, y siempre sumando el total: si algo no cierra, va el renglón suelto.
 */
export function invoiceDetail(input: DetailInput): InvoiceDetail {
  const surcharge: DetailAdjustment[] =
    input.payment.surcharge_cents > 0
      ? [{ label: 'Recargo por pago con crédito', cents: input.payment.surcharge_cents }]
      : []
  const single = (label: string): InvoiceDetail => ({
    rows: [
      {
        quantity: null,
        name: label,
        cents: input.totalCents - sum(surcharge.map((a) => a.cents)),
        unitCents: null,
        extras: [],
      },
    ],
    adjustments: surcharge,
    itemized: false,
  })
  if (input.kind === 'credit_note') return single(`Anulación del cobro · ${input.place}`)

  // Por producto: cada id repetido es una unidad.
  if (input.payment.item_ids.length > 0) {
    const byId = new Map(input.lines.map((line) => [line.id, line]))
    const units: { line: ContextLine; quantity: number; cents: number }[] = []
    for (const id of input.payment.item_ids) {
      const line = byId.get(id)
      if (!line) return single(`Consumo · ${input.place}`)
      units.push({ line, quantity: 1, cents: unitOf(line) })
    }
    const rows = groupRows(units)
    if (sum(rows.map((r) => r.cents)) + sum(surcharge.map((a) => a.cents)) === input.totalCents) {
      return { rows, adjustments: surcharge, itemized: true }
    }
    return single(`Consumo · ${input.place}`)
  }

  // Toda la cuenta de una vez.
  if (input.paymentsOk === 1 && input.payment.amount_cents === input.bill.due_cents) {
    const rows = groupRows(
      withPromos(
        input.lines.map((line) => ({
          line,
          quantity: line.quantity,
          cents: line.line_total_cents,
        })),
      ),
    )
    const adjustments: DetailAdjustment[] = []
    const discounts = input.discounts.filter((d) => d.amount_cents > 0)
    if (input.bill.discount_cents > 0) {
      if (sum(discounts.map((d) => d.amount_cents)) === input.bill.discount_cents) {
        for (const d of discounts)
          adjustments.push({ label: `Descuento · ${d.reason}`, cents: -d.amount_cents })
      } else {
        adjustments.push({ label: 'Descuentos', cents: -input.bill.discount_cents })
      }
    }
    if (input.bill.deposit_cents > 0) {
      adjustments.push({ label: 'Seña (ya pagada)', cents: -input.bill.deposit_cents })
    }
    adjustments.push(...surcharge)
    if (
      rows.length > 0 &&
      sum(rows.map((r) => r.cents)) + sum(adjustments.map((a) => a.cents)) === input.totalCents
    ) {
      return { rows, adjustments, itemized: true }
    }
  }
  return single(`Consumo · ${input.place}`)
}

/**
 * Lleva importes con IVA a importes netos que suman exacto `netTotal` (Factura A: los precios van sin IVA).
 * Proporcional; lo que sobra del redondeo lo absorbe el renglón más grande.
 */
export function toNet(gross: readonly number[], grossTotal: number, netTotal: number): number[] {
  if (grossTotal === 0) return gross.map(() => 0)
  const out = gross.map((g) => Math.round((g * netTotal) / grossTotal))
  const diff = netTotal - sum(out)
  if (diff !== 0 && out.length > 0) {
    let biggest = 0
    for (let i = 1; i < gross.length; i++) {
      if (Math.abs(gross[i] ?? 0) > Math.abs(gross[biggest] ?? 0)) biggest = i
    }
    out[biggest] = (out[biggest] ?? 0) + diff
  }
  return out
}

// ─── El tique ────────────────────────────────────────────────────────────────

export type InvoiceIssuerData = {
  /** Cómo se llama el bar (el membrete grande). */
  readonly tradeName: string
  /** Razón social. */
  readonly legalName: string
  readonly cuit: string
  /** `acc_settings.iva_condition`. */
  readonly ivaCondition: string
  readonly iibbNumber: string | null
  readonly activityStartDate: IsoDate | null
  /** Domicilio comercial: el de la sucursal (es el del punto de venta en ARCA). */
  readonly address: string | null
}

export type InvoiceTicketInput = {
  readonly environment: PosEnvironment
  readonly kind: PosInvoiceKind
  readonly cbteTipo: PosInvoiceCbte
  readonly pointOfSale: number
  readonly number: number
  readonly issueDate: IsoDate
  /** Cuándo se autorizó (la hora del tique). */
  readonly issuedAt: string
  readonly cae: string
  readonly caeDue: IsoDate
  readonly totalCents: number
  readonly receiver: InvoiceReceiver
  readonly issuer: InvoiceIssuerData
  /** «Mesa 12», «Mostrador 205 · Martín». */
  readonly place: string
  readonly waiter: string | null
  readonly method: PayMethod | null
  readonly detail: InvoiceDetail
  /** Nota de crédito: la factura que anula. */
  readonly credited: {
    readonly cbteTipo: PosInvoiceCbte
    readonly pointOfSale: number
    readonly number: number
    readonly issueDate: IsoDate | null
  } | null
  readonly timeZone: string
}

const ISSUER_IVA: Readonly<Record<string, string>> = {
  responsable_inscripto: 'IVA Responsable Inscripto',
  monotributo: 'Responsable Monotributo',
  exento: 'IVA Sujeto Exento',
}

/** Lo que va en el QR (la dirección de ARCA con los datos del comprobante). */
export function invoiceQrUrl(input: {
  readonly issuerCuit: string
  readonly cbteTipo: PosInvoiceCbte
  readonly pointOfSale: number
  readonly number: number
  readonly issueDate: IsoDate
  readonly totalCents: number
  readonly receiver: InvoiceReceiver
  readonly cae: string
}): string {
  const anonymous = isAnonymous(input.receiver)
  const request: CaeRequest = {
    ptoVta: input.pointOfSale,
    cbteTipo: input.cbteTipo as CbteTipo,
    number: input.number,
    concepto: 1,
    docTipo: anonymous ? 99 : (input.receiver.doc_tipo as 80 | 86 | 96),
    docNro: anonymous ? '0' : (input.receiver.doc_nro ?? '0'),
    cbteFch: input.issueDate,
    amounts: posInvoiceAmounts(input.totalCents),
    condicionIvaReceptorId: receiverCondicion(input.receiver),
  }
  return invoiceQr(invoiceQrData({ issuerCuit: input.issuerCuit, request, cae: input.cae })).url
}

export function invoiceTicketDoc(input: InvoiceTicketInput): PrintDoc {
  const lines: PrintLine[] = []
  const letter = letterOf(input.cbteTipo)
  const credit = input.kind === 'credit_note'
  const amounts = posInvoiceAmounts(input.totalCents)
  const number = formatVoucherNumber(input.pointOfSale, input.number)
  const test = input.environment === 'homologacion'

  // Quién la emite.
  lines.push({ kind: 'logo' })
  lines.push(p.center(input.issuer.tradeName, { size: 'xl', upper: true }))
  if (input.issuer.legalName.trim().toLowerCase() !== input.issuer.tradeName.trim().toLowerCase()) {
    lines.push(p.center(input.issuer.legalName, { bold: true }))
  }
  if (input.issuer.address) lines.push(p.center(input.issuer.address, { size: 'sm' }))
  lines.push(
    p.center(
      `CUIT ${formatCuit(input.issuer.cuit)} · ${ISSUER_IVA[input.issuer.ivaCondition] ?? 'IVA Responsable Inscripto'}`,
      { size: 'sm' },
    ),
  )
  const iibb = [
    `Ingresos Brutos ${input.issuer.iibbNumber?.trim() || '—'}`,
    input.issuer.activityStartDate
      ? `Inicio de actividades ${formatIsoDay(input.issuer.activityStartDate)}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
  lines.push(p.center(iibb, { size: 'sm' }))
  if (test) lines.push(p.banner('Prueba · sin validez fiscal'))

  // Qué es: la letra bien a la vista.
  lines.push(p.banner(`${credit ? 'Nota de crédito' : 'Factura'} ${letter}`))
  lines.push(p.center(`Cód. ${String(input.cbteTipo).padStart(3, '0')} · ORIGINAL`, { size: 'sm' }))
  lines.push(p.center(`N° ${number}`, { size: 'lg', bold: true }))
  lines.push(p.center(ticketDateTime(input.issuedAt, input.timeZone), { size: 'sm' }))
  if (credit && input.credited) {
    const of = `${invoiceKindLabel(input.credited.cbteTipo)} ${formatVoucherNumber(input.credited.pointOfSale, input.credited.number)}`
    const when = input.credited.issueDate ? ` del ${formatIsoDay(input.credited.issueDate)}` : ''
    lines.push(p.center(`Anula la ${of}${when}`, { size: 'sm', bold: true }))
  }
  lines.push(p.rule('solid'))

  // A quién.
  if (isAnonymous(input.receiver)) {
    lines.push(p.text('A: Consumidor final', { bold: true }))
  } else {
    lines.push(
      p.text(`A: ${input.receiver.name?.trim() || receiverDocText(input.receiver) || ''}`, {
        bold: true,
      }),
    )
    const doc = receiverDocText(input.receiver)
    if (doc) lines.push(p.text(doc, { size: 'sm' }))
    lines.push(p.text(receiverConditionText(input.receiver), { size: 'sm' }))
    if (input.receiver.address) lines.push(p.text(input.receiver.address, { size: 'sm' }))
  }
  const where = [input.place, input.waiter ? `Atendió ${input.waiter}` : null]
    .filter(Boolean)
    .join(' · ')
  if (where) lines.push(p.text(where, { size: 'sm' }))
  lines.push(p.rule('solid'))

  // El detalle. En la A, los precios van sin IVA.
  const rowsGross = input.detail.rows.map((r) => r.cents)
  const adjGross = input.detail.adjustments.map((a) => a.cents)
  const net =
    letter === 'A'
      ? toNet([...rowsGross, ...adjGross], input.totalCents, amounts.netCents)
      : [...rowsGross, ...adjGross]
  input.detail.rows.forEach((row, index) => {
    const cents = net[index] ?? row.cents
    const name = row.quantity === null ? row.name : `${row.quantity} ${row.name}`
    lines.push(p.row(name, ticketMoney(cents), { dots: true }))
    for (const extra of row.extras) lines.push(p.text(`+ ${extra}`, { size: 'sm', indent: true }))
    if (row.unitCents !== null && row.quantity !== null && row.quantity > 1) {
      const unit = letter === 'A' ? Math.round(cents / row.quantity) : row.unitCents
      lines.push(p.text(`${ticketMoney(unit)} c/u`, { size: 'sm', indent: true }))
    }
  })
  if (input.detail.adjustments.length > 0) lines.push(p.rule('dashed'))
  input.detail.adjustments.forEach((adj, index) => {
    const cents = net[input.detail.rows.length + index] ?? adj.cents
    lines.push(p.row(adj.label, `${cents > 0 ? '+ ' : ''}${ticketMoney(cents)}`))
  })

  // Los importes.
  lines.push(p.rule('double'))
  if (letter === 'A') {
    lines.push(p.row('Neto gravado 21 %', ticketMoney(amounts.netCents)))
    lines.push(p.row('IVA 21 %', ticketMoney(amounts.vatCents)))
  }
  lines.push(p.row('TOTAL', ticketMoney(input.totalCents), { bold: true, size: 'xl' }))
  if (input.method && !credit)
    lines.push(p.text(`Pagó con ${METHOD_LABEL[input.method]}`, { size: 'sm' }))

  // Las leyendas.
  const legends = invoiceLegends({
    cbteTipo: input.cbteTipo as CbteTipo,
    condicionIvaReceptorId: receiverCondicion(input.receiver),
    vatCents: amounts.vatCents,
  })
  if (legends.transparency) {
    lines.push(p.rule('dashed'))
    lines.push(p.text(legends.transparency.title, { size: 'sm', bold: true }))
    lines.push(p.row('IVA contenido', ticketMoney(amounts.vatCents), { size: 'sm' }))
    lines.push(p.row('Otros impuestos nacionales indirectos', ticketMoney(0), { size: 'sm' }))
  }
  for (const legend of legends.lines) {
    lines.push(p.rule('dashed'))
    lines.push(p.text(legend, { size: 'sm' }))
  }

  // ARCA.
  lines.push(p.rule('solid'))
  lines.push({
    kind: 'qr',
    data: invoiceQrUrl({
      issuerCuit: input.issuer.cuit,
      cbteTipo: input.cbteTipo,
      pointOfSale: input.pointOfSale,
      number: input.number,
      issueDate: input.issueDate,
      totalCents: input.totalCents,
      receiver: input.receiver,
      cae: input.cae,
    }),
  })
  lines.push(p.center(`CAE ${input.cae}`, { bold: true }))
  lines.push(p.center(`Vence ${formatIsoDay(input.caeDue)}`, { size: 'sm' }))
  lines.push(p.center('Comprobante autorizado por ARCA', { size: 'sm' }))
  if (test) lines.push(p.banner('Prueba · sin validez fiscal'))
  if (!credit) {
    lines.push(p.space())
    lines.push(p.center('¡Gracias por venir!', { bold: true }))
  }
  return { title: `${invoiceKindLabel(input.cbteTipo)} ${number}`, lines }
}
