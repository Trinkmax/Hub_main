/**
 * La factura de un cobro del salón — PURO (sin red ni base).
 *
 * Lo usan el servidor que la pide a ARCA (`worker.ts`), la cuenta (el talón y la ficha del cobro), la
 * configuración y las pruebas. La base guarda la fila en `pos_invoices` (migración `pos_facturacion`): un
 * cobro «con factura» deja su factura pendiente y el servidor la pide sola.
 *
 * Reglas fiscales (decididas para el salón, cambiables):
 *   · Todo con IVA 21 % incluido en el precio (la carta del bar): neto e IVA se separan una sola vez sobre
 *     el total, con «mitad al par» como ARCA (`splitGrossHalfEven`), así el total cuadra exacto.
 *   · Concepto 1 (productos): sin fechas de servicio.
 *   · Factura A a un responsable inscripto o monotributista con CUIT (RG 5003/2021); B a todos los demás.
 *   · La propina y la seña no van en la factura: la factura es lo que ese cobro bajó de la cuenta más el
 *     recargo de crédito.
 */
import { AFIP_ALIQUOT_ID } from '@/lib/accounting/iva'
import type { AfipDocType, IsoDate } from '@/lib/accounting/types'
import { splitGrossHalfEven, type WsfeAmounts } from '@/lib/arca/importes'
import { type CbteTipo, condicionIvaReceptor } from '@/lib/arca/vouchers'
import type { CaeAssociated, CaeRequest } from '@/lib/arca/wsfe'
import { formatCuit, formatVoucherNumber } from '@/lib/fiscal'

/** La alícuota de todo lo que vende el salón. */
export const POS_VAT_RATE_BP = 2100 as const

export type PosInvoiceKind = 'invoice' | 'credit_note'
export type PosInvoiceStatus =
  | 'pending'
  | 'emitting'
  | 'checking'
  | 'authorized'
  | 'failed'
  | 'cancelled'
export type PosInvoiceCbte = 1 | 3 | 6 | 8
export type PosEnvironment = 'produccion' | 'homologacion'

// ─── Con qué conexión ────────────────────────────────────────────────────────

type ConnectionLike = { readonly status: string; readonly representedCuit: string | null } | null

/**
 * El ambiente con el que factura el bar: producción si está conectada (o si no hay uno de prueba); si no, el
 * de prueba (homologación, el bar de ejemplo).
 */
export function invoicingEnvironment(
  connections: Readonly<Record<PosEnvironment, ConnectionLike>>,
): PosEnvironment {
  return connections.produccion?.status === 'connected' || !connections.homologacion
    ? 'produccion'
    : 'homologacion'
}

/**
 * La CUIT con la que sale la factura: la conectada con ARCA, que es la que emite (igual que Administración);
 * la de los datos fiscales solo si todavía no hay conexión. El QR, la CUIT impresa y la de la nota de crédito
 * tienen que ser la misma que la del pedido a ARCA, o el QR no encuentra el comprobante.
 */
export function emitterCuit(representedCuit: string | null, settingsCuit: string | null): string {
  return (representedCuit || settingsCuit || '').replace(/\D/g, '')
}

// ─── A quién ─────────────────────────────────────────────────────────────────

/** Los documentos que pide ARCA: 80 CUIT · 86 CUIL · 96 DNI · 99 sin identificar. */
export type ReceiverDocType = 80 | 86 | 96 | 99

/** A quién se le factura, como lo guarda la base. Vacío = consumidor final sin identificar. */
export type InvoiceReceiver = {
  readonly doc_tipo?: ReceiverDocType
  readonly doc_nro?: string
  /** Condición frente al IVA (RG 5616): 1 inscripto · 4 exento · 5 consumidor final · 6 monotributo… */
  readonly condicion?: number
  readonly name?: string
  readonly address?: string
}

export const FINAL_CONSUMER: InvoiceReceiver = {}

/** Condiciones que reciben Factura A de un responsable inscripto. */
const LETTER_A_CONDITIONS: ReadonlySet<number> = new Set([1, 6, 13, 16])

export function isAnonymous(receiver: InvoiceReceiver): boolean {
  return !receiver.doc_tipo || receiver.doc_tipo === 99 || !receiver.doc_nro
}

/** La letra que le toca a este receptor. */
export function receiverLetter(receiver: InvoiceReceiver): 'A' | 'B' {
  return receiver.doc_tipo === 80 &&
    receiver.condicion !== undefined &&
    LETTER_A_CONDITIONS.has(receiver.condicion)
    ? 'A'
    : 'B'
}

export function cbteTipoFor(receiver: InvoiceReceiver, kind: PosInvoiceKind): PosInvoiceCbte {
  const a = receiverLetter(receiver) === 'A'
  if (kind === 'credit_note') return a ? 3 : 8
  return a ? 1 : 6
}

/** La condición frente al IVA que va en el pedido (5 = consumidor final). */
export function receiverCondicion(receiver: InvoiceReceiver): number {
  if (isAnonymous(receiver)) return 5
  return receiver.condicion ?? 5
}

/** «CUIT 30-71963445-8», «DNI 30.123.456», o `null` sin identificar. */
export function receiverDocText(receiver: InvoiceReceiver): string | null {
  if (isAnonymous(receiver) || !receiver.doc_nro) return null
  if (receiver.doc_tipo === 96) {
    return `DNI ${receiver.doc_nro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`
  }
  return `${receiver.doc_tipo === 86 ? 'CUIL' : 'CUIT'} ${formatCuit(receiver.doc_nro)}`
}

/** «Consumidor final», «Hub bar SAS», «DNI 30.123.456». */
export function receiverName(receiver: InvoiceReceiver): string {
  if (isAnonymous(receiver)) return 'Consumidor final'
  return receiver.name?.trim() || receiverDocText(receiver) || 'Consumidor final'
}

/** «Responsable inscripto», «Monotributo»… (la corta, para la pantalla). */
export function receiverConditionText(receiver: InvoiceReceiver): string {
  return condicionIvaReceptor(receiverCondicion(receiver))?.short ?? 'Consumidor final'
}

/** El receptor tal como lo manda la pantalla a la base (sin claves vacías). */
export function receiverPayload(receiver: InvoiceReceiver): Record<string, unknown> {
  if (isAnonymous(receiver)) return {}
  const out: Record<string, unknown> = {
    doc_tipo: receiver.doc_tipo,
    doc_nro: (receiver.doc_nro ?? '').replace(/\D/g, ''),
    condicion: receiverCondicion(receiver),
  }
  if (receiver.name?.trim()) out.name = receiver.name.trim().slice(0, 120)
  if (receiver.address?.trim()) out.address = receiver.address.trim().slice(0, 200)
  return out
}

// ─── Importes y pedido a ARCA ────────────────────────────────────────────────

/** Los importes de WSFE de un precio final con IVA incluido: neto + IVA = total, exacto. */
export function posInvoiceAmounts(totalCents: number, rateBp = POS_VAT_RATE_BP): WsfeAmounts {
  const { net, vat } = splitGrossHalfEven(totalCents, rateBp)
  return {
    totalCents,
    nonTaxedCents: 0,
    netCents: net,
    exemptCents: 0,
    tributesCents: 0,
    vatCents: vat,
    unsupportedCents: 0,
    iva: [{ id: AFIP_ALIQUOT_ID[rateBp], rateBp, baseCents: net, vatCents: vat }],
  }
}

export type PosCaeInput = {
  readonly pointOfSale: number
  readonly cbteTipo: PosInvoiceCbte
  readonly number: number
  readonly receiver: InvoiceReceiver
  readonly totalCents: number
  /** El día de hoy en Córdoba. */
  readonly issueDate: IsoDate
  /** Nota de crédito: la factura que anula (la nuestra). */
  readonly associated?: CaeAssociated | null
}

/** El pedido de CAE de una factura o nota del salón. `caeRequestRecord` lo valida antes de mandarlo. */
export function posCaeRequest(input: PosCaeInput): CaeRequest {
  const anonymous = isAnonymous(input.receiver)
  const docTipo: AfipDocType = anonymous ? 99 : (input.receiver.doc_tipo as AfipDocType)
  return {
    ptoVta: input.pointOfSale,
    cbteTipo: input.cbteTipo as CbteTipo,
    number: input.number,
    concepto: 1,
    docTipo,
    docNro: anonymous ? '0' : (input.receiver.doc_nro ?? '').replace(/\D/g, ''),
    cbteFch: input.issueDate,
    amounts: posInvoiceAmounts(input.totalCents),
    condicionIvaReceptorId: receiverCondicion(input.receiver),
    serviceFrom: null,
    serviceTo: null,
    paymentDue: null,
    associated: input.associated ? [input.associated] : [],
  }
}

// ─── La fila como la ve la cuenta ────────────────────────────────────────────

/** Una factura o nota del salón (`pos_session_invoices`). */
export type PosInvoice = {
  readonly id: string
  readonly payment_id: string
  readonly kind: PosInvoiceKind
  readonly status: PosInvoiceStatus
  readonly environment: PosEnvironment
  readonly point_of_sale: number
  readonly cbte_tipo: PosInvoiceCbte
  readonly number: number | null
  readonly cae: string | null
  readonly cae_due: string | null
  readonly amount_cents: number
  readonly receiver: InvoiceReceiver
  readonly credits_id: string | null
  readonly credited_by_id: string | null
  readonly attempts: number
  readonly next_attempt_at: string | null
  readonly last_error_key: string | null
  readonly last_error: string | null
  readonly printable: boolean
  readonly print_wanted: boolean
  readonly print_requested_at: string | null
  readonly printed_at: string | null
  readonly printed_on: string | null
  readonly authorized_at: string | null
  readonly created_at: string
}

/** Si la sucursal factura sola y si la conexión con ARCA está lista. */
export type InvoicingState = {
  readonly enabled: boolean
  readonly ready: boolean
  readonly environment: PosEnvironment | null
  readonly point_of_sale: number | null
  readonly auto_print: boolean
}

export type SessionInvoices = {
  readonly invoicing: InvoicingState
  readonly items: readonly PosInvoice[]
}

export const NO_INVOICING: SessionInvoices = {
  invoicing: {
    enabled: false,
    ready: false,
    environment: null,
    point_of_sale: null,
    auto_print: true,
  },
  items: [],
}

type Rec = Record<string, unknown>
const rec = (value: unknown): Rec | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : null
const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : typeof value === 'string' && /^-?\d{1,15}$/.test(value)
      ? Number(value)
      : null

const STATUSES: readonly PosInvoiceStatus[] = [
  'pending',
  'emitting',
  'checking',
  'authorized',
  'failed',
  'cancelled',
]

export function parseReceiver(raw: unknown): InvoiceReceiver {
  const r = rec(raw)
  if (!r) return FINAL_CONSUMER
  const docTipo = int(r.doc_tipo)
  if (docTipo !== 80 && docTipo !== 86 && docTipo !== 96) return FINAL_CONSUMER
  const docNro = text(r.doc_nro)?.replace(/\D/g, '') ?? ''
  if (!docNro) return FINAL_CONSUMER
  return {
    doc_tipo: docTipo,
    doc_nro: docNro,
    condicion: int(r.condicion) ?? 5,
    ...(text(r.name) ? { name: text(r.name) as string } : {}),
    ...(text(r.address) ? { address: text(r.address) as string } : {}),
  }
}

function parseInvoice(raw: unknown): PosInvoice | null {
  const r = rec(raw)
  if (!r) return null
  const id = text(r.id)
  const paymentId = text(r.payment_id)
  const kind = r.kind === 'credit_note' ? 'credit_note' : r.kind === 'invoice' ? 'invoice' : null
  const status = (STATUSES as readonly unknown[]).includes(r.status)
    ? (r.status as PosInvoiceStatus)
    : null
  const cbte = int(r.cbte_tipo)
  const pv = int(r.point_of_sale)
  const amount = int(r.amount_cents)
  if (!id || !paymentId || !kind || !status || pv === null || amount === null) return null
  if (cbte !== 1 && cbte !== 3 && cbte !== 6 && cbte !== 8) return null
  return {
    id,
    payment_id: paymentId,
    kind,
    status,
    environment: r.environment === 'homologacion' ? 'homologacion' : 'produccion',
    point_of_sale: pv,
    cbte_tipo: cbte,
    number: int(r.number),
    cae: text(r.cae),
    cae_due: text(r.cae_due),
    amount_cents: amount,
    receiver: parseReceiver(r.receiver),
    credits_id: text(r.credits_id),
    credited_by_id: text(r.credited_by_id),
    attempts: int(r.attempts) ?? 0,
    next_attempt_at: text(r.next_attempt_at),
    last_error_key: text(r.last_error_key),
    last_error: text(r.last_error),
    printable: r.printable === true,
    print_wanted: r.print_wanted !== false,
    print_requested_at: text(r.print_requested_at),
    printed_at: text(r.printed_at),
    printed_on: text(r.printed_on),
    authorized_at: text(r.authorized_at),
    created_at: text(r.created_at) ?? '',
  }
}

/** Lo que devuelve `pos_session_invoices`, leído sin confiar en su forma. */
export function parseSessionInvoices(raw: unknown): SessionInvoices {
  const r = rec(raw)
  if (!r) return NO_INVOICING
  const inv = rec(r.invoicing)
  const env = inv?.environment
  return {
    invoicing: {
      enabled: inv?.enabled === true,
      ready: inv?.ready === true,
      environment: env === 'produccion' || env === 'homologacion' ? env : null,
      point_of_sale: int(inv?.point_of_sale),
      auto_print: inv?.auto_print !== false,
    },
    items: Array.isArray(r.items)
      ? r.items.map(parseInvoice).filter((x): x is PosInvoice => x !== null)
      : [],
  }
}

// ─── Cómo se dice ────────────────────────────────────────────────────────────

export function letterOf(cbte: PosInvoiceCbte): 'A' | 'B' {
  return cbte === 1 || cbte === 3 ? 'A' : 'B'
}

/** «Factura B», «Nota de crédito A». */
export function invoiceKindLabel(cbte: PosInvoiceCbte): string {
  return `${cbte === 3 || cbte === 8 ? 'Nota de crédito' : 'Factura'} ${letterOf(cbte)}`
}

/** «Factura B 0003-00000045» (sin número todavía: «Factura B»). */
export function invoiceLabel(
  invoice: Pick<PosInvoice, 'cbte_tipo' | 'point_of_sale' | 'number'>,
): string {
  const kind = invoiceKindLabel(invoice.cbte_tipo)
  return invoice.number
    ? `${kind} ${formatVoucherNumber(invoice.point_of_sale, invoice.number)}`
    : kind
}

/** Claves de error que se arreglan solas (ARCA caído, ocupado, sin tiempo): la fila reintenta. */
const TRANSIENT_KEYS: ReadonlySet<string> = new Set([
  'arca_unavailable',
  'arca_busy',
  'arca_in_flight',
  'arca_already_authenticated',
  'arca_unknown_state',
  'arca_token_rejected',
  'arca_number_mismatch',
])

export function isTransientKey(key: string | null | undefined): boolean {
  return key !== null && key !== undefined && TRANSIENT_KEYS.has(key)
}

/**
 * Lo que ve quien cobra de una factura: un tono, una frase corta y, si hace falta, qué hacer.
 *   · `ok` emitida (y si salió por la comandera) · `busy` en camino · `wait` ARCA no contestó y se reintenta
 *   · `error` no se pudo y necesita a alguien · `muted` anulada.
 */
export type InvoiceTone = 'ok' | 'busy' | 'wait' | 'error' | 'muted'

export type InvoiceView = {
  readonly tone: InvoiceTone
  readonly title: string
  readonly detail: string | null
}

export function invoiceView(invoice: PosInvoice, credit: PosInvoice | null = null): InvoiceView {
  const label = invoiceLabel(invoice)
  const test = invoice.environment === 'homologacion' ? ' · de prueba' : ''
  if (invoice.status === 'authorized') {
    if (credit && credit.status === 'authorized') {
      return { tone: 'muted', title: `${label} anulada`, detail: `Con la ${invoiceLabel(credit)}.` }
    }
    if (credit) {
      return {
        tone: 'busy',
        title: `Anulando la ${label}`,
        detail: 'Se hace la nota de crédito sola.',
      }
    }
    const printed = invoice.printed_at
      ? `Salió por ${invoice.printed_on ?? 'la comandera'}.`
      : invoice.print_wanted && invoice.printable
        ? 'Saliendo por la comandera de la barra…'
        : null
    return { tone: 'ok', title: `${label}${test}`, detail: printed }
  }
  if (invoice.status === 'pending' || invoice.status === 'emitting') {
    const key = invoice.attempts > 0 ? invoice.last_error_key : null
    if (key && key !== 'arca_in_flight' && isTransientKey(key)) {
      return {
        tone: 'wait',
        title: `${invoiceKindLabel(invoice.cbte_tipo)}: ARCA no contestó`,
        detail: 'Se reintenta sola. El cobro ya está guardado.',
      }
    }
    if (key && key !== 'arca_in_flight') {
      // Algo que se arregla en la conexión (certificado, permiso, datos): el motivo lo escribió el servidor.
      return {
        tone: 'wait',
        title: `${invoiceKindLabel(invoice.cbte_tipo)} en espera`,
        detail: `${invoice.last_error ?? 'Falta algo en la conexión con ARCA.'} El cobro ya está guardado.`,
      }
    }
    return {
      tone: 'busy',
      title: `Haciendo la ${invoiceKindLabel(invoice.cbte_tipo)}…`,
      detail: null,
    }
  }
  if (invoice.status === 'checking') {
    return {
      tone: 'wait',
      title: `${invoiceKindLabel(invoice.cbte_tipo)}: confirmando con ARCA`,
      detail: 'No la vuelvas a hacer: se verifica sola en unos minutos.',
    }
  }
  if (invoice.status === 'failed') {
    return {
      tone: 'error',
      title: `No se pudo hacer la ${invoiceKindLabel(invoice.cbte_tipo)}`,
      detail: invoice.last_error ?? 'ARCA la rechazó. Avisale a un socio.',
    }
  }
  return { tone: 'muted', title: `${invoiceKindLabel(invoice.cbte_tipo)} cancelada`, detail: null }
}

/** La factura viva de un cobro y su nota, si la tiene. */
export function invoiceOfPayment(
  items: readonly PosInvoice[],
  paymentId: string,
): { invoice: PosInvoice | null; credit: PosInvoice | null } {
  const mine = items.filter((item) => item.payment_id === paymentId && item.status !== 'cancelled')
  const invoices = mine.filter((item) => item.kind === 'invoice')
  // La viva: la que no tiene nota; si todas la tienen, la última (para mostrar que quedó anulada).
  const invoice =
    invoices.find((item) => item.credited_by_id === null) ?? invoices[invoices.length - 1] ?? null
  const credit = invoice?.credited_by_id
    ? (mine.find((item) => item.id === invoice.credited_by_id) ?? null)
    : null
  return { invoice, credit }
}
