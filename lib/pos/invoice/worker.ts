import 'server-only'

import {
  type ArcaVoucherRow,
  CAE_MIN_START_MS,
  type EmissionOutcome,
  type EmissionPlan,
  type EmitDeps,
  type NotStartedCause,
  notStartedKey,
  parseVoucherRow,
  type ReconcileOutcome,
  reconcileVoucher,
  runEmission,
  ULTIMO_TIMEOUT_MIN_MS,
  VOUCHER_COLUMNS,
} from '@/lib/arca/emit'
import { ARCA_SERVICE, type ArcaEnvironment } from '@/lib/arca/endpoints'
import { ARCA_ERRORS, type ArcaErrorKey, describeArcaErrorKey } from '@/lib/arca/errors'
import { isArcaSecretsKeyError, secretsKey } from '@/lib/arca/secrets'
import {
  arcaDeadline,
  createArcaSession,
  isTicketRejection,
  ticketRejectedBy,
  withDeadline,
} from '@/lib/arca/session'
import { rpcOf } from '@/lib/arca/store'
import { getTransport } from '@/lib/arca/transport'
import { todayInCordoba } from '@/lib/dates'
import { isPayMethod } from '@/lib/pos/cash/types'
import { placeTitle, placeWithName } from '@/lib/pos/place'
import { broadcastToBranch } from '@/lib/pos/print/broadcast'
import { createServiceClient } from '@/lib/supabase/service'
import {
  emitterCuit,
  type InvoiceReceiver,
  invoiceLabel,
  isTransientKey,
  type PosEnvironment,
  type PosInvoiceCbte,
  type PosInvoiceKind,
  parseReceiver,
  posCaeRequest,
} from './model'
import { type ContextLine, invoiceDetail, invoiceTicketDoc } from './ticket'

/**
 * El servidor que pide las facturas del salón a ARCA (migración `pos_facturacion`).
 *
 * Corre con la clave de servicio, solo desde `/api/cron/pos-invoices` (la base lo despierta con cada cobro
 * «con factura», y la barrida de cada minuto lo vuelve a llamar). Nunca desde una pantalla.
 *
 * Por cada factura de la fila:
 *   1. la toma (`pos_invoice_claim`: nadie más la toca mientras tanto);
 *   2. si ya tenía un comprobante en camino (se cortó a mitad), lo VERIFICA con ARCA antes de cualquier cosa:
 *      nunca se pide dos veces (la saga de `lib/arca/emit.ts`, regla 1);
 *   3. si no, pide el CAE con la saga de siempre: ticket → reserva (atada a esta factura en la base) → último
 *      número → `FECAESolicitar` una sola vez. La base deja la factura autorizada en la misma transacción que
 *      guarda el CAE (`acc_arca_voucher_update`);
 *   4. arma el tique, lo guarda y lo manda a la comandera de la barra (`print`, como la cuenta);
 *   5. cierra (`pos_invoice_settle`): autorizada, a reintentar (ARCA no contestó), a verificar (no se sabe si
 *      salió) o rechazada (necesita a alguien). Si el cobro cambió mientras tanto, la base devuelve la nota de
 *      crédito o la factura nueva que hagan falta y se piden en la misma corrida.
 *
 * Los logs llevan el paso, la clave y el código: nunca el pedido, el ticket ni datos del cliente.
 */

type Service = ReturnType<typeof createServiceClient>

/** El tope de una corrida: la ruta tiene `maxDuration = 60`. */
export const WORKER_BUDGET_MS = 52_000
/** Lo mínimo para empezar con una factura (ticket + número + CAE + verificación). */
const START_MIN_MS = CAE_MIN_START_MS + ULTIMO_TIMEOUT_MIN_MS + 3_000
/** Cuántas toma de una vez. */
const CLAIM_BATCH = 3

/** Cuánto esperar para reintentar según cuántas veces se probó: 15 s, 30 s, 1 min, 2 min… hasta 10 min. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(600, 15 * 2 ** Math.max(0, attempts - 1))
}

/** La fila como la devuelve `pos_invoice_claim`. */
export type ClaimedInvoice = {
  readonly id: string
  readonly tenant_id: string
  readonly branch_id: string
  readonly payment_id: string
  readonly session_id: string
  readonly kind: PosInvoiceKind
  readonly environment: PosEnvironment
  readonly point_of_sale: number
  readonly cbte_tipo: PosInvoiceCbte
  readonly amount_cents: number
  readonly receiver: InvoiceReceiver
  readonly voucher_id: string | null
  readonly attempts: number
  readonly print_wanted: boolean
}

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : null
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && /^-?\d+$/.test(v)
      ? Number(v)
      : null

export function parseClaimed(raw: unknown): ClaimedInvoice | null {
  const r = rec(raw)
  if (!r) return null
  const id = str(r.id)
  const tenant = str(r.tenant_id)
  const branch = str(r.branch_id)
  const payment = str(r.payment_id)
  const session = str(r.session_id)
  const pv = num(r.point_of_sale)
  const cbte = num(r.cbte_tipo)
  const amount = num(r.amount_cents)
  if (!id || !tenant || !branch || !payment || !session || pv === null || amount === null)
    return null
  if (cbte !== 1 && cbte !== 3 && cbte !== 6 && cbte !== 8) return null
  return {
    id,
    tenant_id: tenant,
    branch_id: branch,
    payment_id: payment,
    session_id: session,
    kind: r.kind === 'credit_note' ? 'credit_note' : 'invoice',
    environment: r.environment === 'homologacion' ? 'homologacion' : 'produccion',
    point_of_sale: pv,
    cbte_tipo: cbte,
    amount_cents: amount,
    receiver: parseReceiver(r.receiver),
    voucher_id: str(r.voucher_id),
    attempts: num(r.attempts) ?? 1,
    print_wanted: r.print_wanted !== false,
  }
}

/** Lo que manda `pos_invoice_context`. */
type InvoiceContext = {
  tenant: { name: string; timezone: string }
  branch: { name: string | null; address: string | null }
  issuer: {
    legal_name: string
    cuit: string | null
    iva_condition: string
    iibb_number: string | null
    activity_start_date: string | null
    fiscal_address: string | null
  } | null
  connection: { status: string; represented_cuit: string; emission_enabled: boolean } | null
  credited: {
    cbte_tipo: PosInvoiceCbte
    point_of_sale: number
    number: number | null
    issued_on: string | null
    voucher_id: string | null
    status: string
  } | null
  payment: {
    method: string
    amount_cents: number
    surcharge_cents: number
    item_ids: string[]
    created_at: string
  }
  session: {
    kind: string
    alias: string | null
    table_label: string | null
    /** El número de una venta de mostrador (no tiene mesa). */
    counter_number: number | null
    waiter: string | null
  }
  bill: { subtotal_cents: number; discount_cents: number; deposit_cents: number; due_cents: number }
  payments_ok: number
  lines: ContextLine[]
  discounts: { reason: string; amount_cents: number }[]
}

function parseContext(raw: unknown): InvoiceContext | null {
  const r = rec(raw)
  if (!r) return null
  const tenant = rec(r.tenant)
  const payment = rec(r.payment)
  const session = rec(r.session)
  const bill = rec(r.bill)
  if (!tenant || !payment || !session || !bill) return null
  const issuer = rec(r.issuer)
  const connection = rec(r.connection)
  const credited = rec(r.credited)
  const branch = rec(r.branch)
  const creditedCbte = num(credited?.cbte_tipo)
  const lines: ContextLine[] = Array.isArray(r.lines)
    ? r.lines.flatMap((raw) => {
        const line = rec(raw)
        const id = str(line?.id)
        const quantity = num(line?.quantity)
        const total = num(line?.line_total_cents)
        if (!line || !id || quantity === null || total === null) return []
        return [
          {
            id,
            name: str(line.name) ?? 'Producto',
            quantity,
            unit_price_cents: num(line.unit_price_cents) ?? 0,
            line_total_cents: total,
            promo_use: str(line.promo_use),
            promo_name: str(line.promo_name),
            promo_refill: line.promo_refill === true,
            promo_broken: line.promo_broken === true,
            modifiers: Array.isArray(line.modifiers)
              ? line.modifiers.flatMap((m) => {
                  const mod = rec(m)
                  const label = str(mod?.label)
                  return label ? [{ label, delta_cents: num(mod?.delta_cents) ?? 0 }] : []
                })
              : [],
          },
        ]
      })
    : []
  return {
    tenant: {
      name: str(tenant.name) ?? 'Bar',
      timezone: str(tenant.timezone) ?? 'America/Argentina/Cordoba',
    },
    branch: { name: str(branch?.name), address: str(branch?.address) },
    issuer: issuer
      ? {
          legal_name: str(issuer.legal_name) ?? '',
          cuit: str(issuer.cuit),
          iva_condition: str(issuer.iva_condition) ?? 'responsable_inscripto',
          iibb_number: str(issuer.iibb_number),
          activity_start_date: str(issuer.activity_start_date),
          fiscal_address: str(issuer.fiscal_address),
        }
      : null,
    connection: connection
      ? {
          status: str(connection.status) ?? 'draft',
          represented_cuit: str(connection.represented_cuit) ?? '',
          emission_enabled: connection.emission_enabled === true,
        }
      : null,
    credited:
      credited &&
      (creditedCbte === 1 || creditedCbte === 6 || creditedCbte === 3 || creditedCbte === 8)
        ? {
            cbte_tipo: creditedCbte,
            point_of_sale: num(credited.point_of_sale) ?? 0,
            number: num(credited.number),
            issued_on: str(credited.issued_on),
            voucher_id: str(credited.voucher_id),
            status: str(credited.status) ?? '',
          }
        : null,
    payment: {
      method: str(payment.method) ?? 'other',
      amount_cents: num(payment.amount_cents) ?? 0,
      surcharge_cents: num(payment.surcharge_cents) ?? 0,
      item_ids: Array.isArray(payment.item_ids)
        ? payment.item_ids.filter((x): x is string => typeof x === 'string')
        : [],
      created_at: str(payment.created_at) ?? new Date().toISOString(),
    },
    session: {
      kind: str(session.kind) ?? 'table',
      alias: str(session.alias),
      table_label: str(session.table_label),
      counter_number: num(session.counter_number),
      waiter: str(session.waiter),
    },
    bill: {
      subtotal_cents: num(bill.subtotal_cents) ?? 0,
      discount_cents: num(bill.discount_cents) ?? 0,
      deposit_cents: num(bill.deposit_cents) ?? 0,
      due_cents: num(bill.due_cents) ?? 0,
    },
    payments_ok: num(r.payments_ok) ?? 1,
    lines,
    discounts: Array.isArray(r.discounts)
      ? r.discounts.flatMap((raw) => {
          const d = rec(raw)
          const amount = num(d?.amount_cents)
          return d && amount !== null
            ? [{ reason: str(d.reason) ?? 'Descuento', amount_cents: amount }]
            : []
        })
      : [],
  }
}

/** «Mesa 12», «Mostrador 205 · Martín». */
function placeOf(session: InvoiceContext['session']): string {
  if (session.table_label) return placeTitle(session)
  if (session.kind === 'quick') return placeWithName(session)
  return session.alias ?? (session.kind === 'delivery' ? 'Delivery' : 'Salón')
}

// ─── Cerrar una factura ──────────────────────────────────────────────────────

type Settle =
  | {
      readonly status: 'retry'
      readonly key: string
      readonly text: string
      readonly delay: number
    }
  | { readonly status: 'checking'; readonly text: string; readonly delay: number }
  | { readonly status: 'failed'; readonly key: string; readonly text: string }

async function settle(
  db: Service,
  id: string,
  status: 'authorized' | Settle['status'],
  patch: Record<string, unknown>,
): Promise<string[]> {
  const { data, error } = await db.rpc('pos_invoice_settle', {
    p_id: id,
    p_status: status,
    p_patch: patch,
  })
  if (error) {
    console.error('[pos.invoice] settle', status, error.code ?? 'error')
    return []
  }
  return Array.isArray(data) ? data.filter((x): x is string => typeof x === 'string') : []
}

async function settleWith(db: Service, id: string, how: Settle): Promise<string[]> {
  if (how.status === 'retry') {
    return settle(db, id, 'retry', {
      delay_seconds: how.delay,
      error_key: how.key,
      error: how.text,
    })
  }
  if (how.status === 'checking') {
    return settle(db, id, 'checking', { delay_seconds: how.delay, error: how.text })
  }
  return settle(db, id, 'failed', { error_key: how.key, error: how.text })
}

/** Lo que ve quien cobra cuando algo de ARCA frena la factura (corto y con qué hacer). */
export function salonErrorText(key: ArcaErrorKey | string, environment: ArcaEnvironment): string {
  if (key === 'arca_not_connected') {
    return 'La conexión con ARCA no está lista. Un socio la revisa en Administración › ARCA.'
  }
  if (key === 'arca_emission_disabled') {
    return 'La facturación con ARCA está apagada. Un socio la prende en Administración › ARCA.'
  }
  if (key === 'issuer_missing') {
    return 'Faltan los datos fiscales del bar (la CUIT). Un socio los carga en Administración › Ajustes.'
  }
  if (key === 'secrets_key_missing')
    return 'Falta una clave del servidor. Avisanos y lo arreglamos.'
  if (isTransientKey(key)) return 'ARCA no contestó. Se reintenta sola.'
  if (key === 'arca_receiver_document' || key === 'arca_receiver_condition') {
    // Lo arregla quien cobra: los datos del cliente están en la misma tarjeta.
    return `${describeArcaErrorKey(key, { environment }).title}. Tocá «Cambiar datos» para corregirlo.`
  }
  const known = (Object.keys(ARCA_ERRORS) as string[]).includes(key)
  if (!known) return 'ARCA no la aceptó. Un socio lo revisa en Administración › ARCA.'
  const view = describeArcaErrorKey(key as ArcaErrorKey, { environment })
  return `${view.title}. Un socio lo revisa en Administración › ARCA.`
}

/** Lo que frenó la emisión antes de pedir el CAE → reintentar o rechazar. */
export function notStartedSettle(
  cause: NotStartedCause,
  attempts: number,
  environment: ArcaEnvironment,
): Settle {
  if (cause.kind === 'timeout') {
    return {
      status: 'retry',
      key: 'arca_unavailable',
      text: salonErrorText('arca_unavailable', environment),
      delay: retryDelaySeconds(attempts),
    }
  }
  if (cause.kind === 'stuck') {
    return {
      status: 'retry',
      key: 'arca_in_flight',
      text: salonErrorText('arca_in_flight', environment),
      delay: 30,
    }
  }
  if (cause.kind === 'store') {
    const key = cause.error.key ?? cause.error.pgCode ?? 'store'
    if (key === 'arca_voucher_in_flight') {
      // Otra factura del mismo punto de venta está pidiendo su número: unos segundos y sale.
      return {
        status: 'retry',
        key: 'arca_in_flight',
        text: 'Esperando su turno con ARCA.',
        delay: 4,
      }
    }
    if (key === 'arca_not_connected' || key === 'arca_emission_disabled') {
      return { status: 'retry', key, text: salonErrorText(key, environment), delay: 600 }
    }
    if (key === 'offline' || key === 'retry' || key === 'timeout') {
      return {
        status: 'retry',
        key: 'arca_unavailable',
        text: 'Sin conexión con la base. Se reintenta sola.',
        delay: retryDelaySeconds(attempts),
      }
    }
    console.error('[pos.invoice] store', cause.error.op, key)
    return {
      status: 'retry',
      key: 'store',
      text: 'No se pudo guardar. Se reintenta sola.',
      delay: retryDelaySeconds(attempts),
    }
  }
  if (cause.kind === 'request') {
    console.error('[pos.invoice] request', cause.error.name)
    return {
      status: 'failed',
      key: 'arca_internal',
      text: 'La factura no se pudo armar. Avisanos.',
    }
  }
  if (isArcaSecretsKeyError(cause.error)) {
    return {
      status: 'retry',
      key: 'secrets_key_missing',
      text: salonErrorText('secrets_key_missing', environment),
      delay: 600,
    }
  }
  const key = notStartedKey(cause) ?? 'arca_internal'
  const retry = ARCA_ERRORS[key]?.retry ?? 'later'
  if (retry === 'after_fix') {
    // Algo de la configuración en ARCA (certificado, permiso, punto de venta): se reintenta cada 10 minutos,
    // así sale sola apenas lo arreglan, y mientras tanto la cuenta lo dice.
    return { status: 'retry', key, text: salonErrorText(key, environment), delay: 600 }
  }
  return {
    status: 'retry',
    key,
    text: salonErrorText(key, environment),
    delay: retryDelaySeconds(attempts),
  }
}

/** El resultado de la saga (sin la autorización, que se cierra aparte) → cómo queda la factura. */
export function outcomeSettle(
  outcome: Exclude<EmissionOutcome, { kind: 'authorized' }>,
  attempts: number,
  environment: ArcaEnvironment,
): Settle {
  switch (outcome.kind) {
    case 'not_started':
      return notStartedSettle(outcome.cause, attempts, environment)
    case 'number_changed':
      return {
        status: 'retry',
        key: 'arca_number_mismatch',
        text: salonErrorText('arca_number_mismatch', environment),
        delay: 2,
      }
    case 'not_emitted':
      return {
        status: 'retry',
        key: 'arca_unavailable',
        text: salonErrorText('arca_unavailable', environment),
        delay: retryDelaySeconds(attempts),
      }
    case 'unknown':
      return {
        status: 'checking',
        text: 'No se sabe si ARCA la autorizó: se verifica sola.',
        delay: 120,
      }
    case 'rejected': {
      if (isTransientKey(outcome.errorKey)) {
        return {
          status: 'retry',
          key: outcome.errorKey,
          text: salonErrorText(outcome.errorKey, environment),
          delay: retryDelaySeconds(attempts),
        }
      }
      const code = outcome.messages[0]?.code
      const text = salonErrorText(outcome.errorKey, environment)
      return {
        status: 'failed',
        key: outcome.errorKey,
        text: code ? `${text} (código ${code})` : text,
      }
    }
  }
}

/** Una verificación con ARCA de un comprobante que quedó en camino → cómo queda la factura. */
export function reconcileSettle(
  outcome: ReconcileOutcome,
  attempts: number,
): Settle | 'authorized' | 'emit' {
  switch (outcome.kind) {
    case 'authorized':
      return outcome.persisted
        ? 'authorized'
        : { status: 'checking', text: 'Confirmando con ARCA.', delay: 60 }
    case 'not_emitted':
      // ARCA no la tiene: el número quedó libre y se pide de nuevo.
      return 'emit'
    case 'too_soon':
    case 'in_progress':
      return {
        status: 'checking',
        text: 'No se sabe si ARCA la autorizó: se verifica sola.',
        delay: 60,
      }
    case 'unreachable':
      return {
        status: 'checking',
        text: 'ARCA no contestó la verificación: se reintenta sola.',
        delay: retryDelaySeconds(attempts),
      }
    case 'mismatch':
      return {
        status: 'failed',
        key: 'arca_number_mismatch',
        text: 'ARCA tiene otro comprobante con ese número. Avisanos para revisarlo.',
      }
    case 'unchanged':
      return outcome.status === 'authorized' || outcome.status === 'posted' ? 'authorized' : 'emit'
    case 'unreadable':
    case 'store_failed':
      return { status: 'checking', text: 'Se verifica sola en un rato.', delay: 120 }
  }
}

// ─── La corrida ──────────────────────────────────────────────────────────────

async function loadVoucher(
  db: Service,
  tenantId: string,
  id: string,
): Promise<ArcaVoucherRow | null> {
  const { data, error } = await db
    .from('acc_arca_vouchers')
    .select(VOUCHER_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(`acc_arca_vouchers ${error.code ?? 'error'}`)
  return parseVoucherRow(data)
}

export type WorkerResult = {
  processed: number
  authorized: number
  retried: number
  failed: number
}

/**
 * Pide a ARCA las facturas de la fila. `ids`: las recién creadas (las primeras que se toman); después sigue con
 * lo que esté listo hasta que se acabe el tiempo.
 */
export async function processPosInvoices(
  options: { ids?: readonly string[] | null; budgetMs?: number } = {},
): Promise<WorkerResult> {
  const startedAt = Date.now()
  const deadlineAt = startedAt + (options.budgetMs ?? WORKER_BUDGET_MS)
  const db = createServiceClient()
  const result: WorkerResult = { processed: 0, authorized: 0, retried: 0, failed: 0 }
  let hint: string[] | null = options.ids?.length ? [...options.ids] : null
  const extra: string[] = []
  const transport = getTransport()

  while (deadlineAt - Date.now() > START_MIN_MS) {
    const ids = extra.length > 0 ? extra.splice(0, extra.length) : hint
    hint = null
    const { data, error } = await db.rpc('pos_invoice_claim', {
      p_ids: ids,
      p_limit: CLAIM_BATCH,
    })
    if (error) {
      console.error('[pos.invoice] claim', error.code ?? 'error')
      break
    }
    const claimed = (Array.isArray(data) ? data : [])
      .map(parseClaimed)
      .filter((x): x is ClaimedInvoice => x !== null)
    if (claimed.length === 0) {
      // Lo nuevo que se pidió puede no estar listo (lo tomó otra corrida): se mira la fila entera una vez.
      if (ids !== null) continue
      break
    }
    for (const invoice of claimed) {
      if (deadlineAt - Date.now() < START_MIN_MS) {
        // Sin tiempo: vuelve a la fila enseguida (la próxima corrida la toma).
        await settleWith(db, invoice.id, {
          status: 'retry',
          key: 'no_time',
          text: 'Se pide en unos segundos.',
          delay: 2,
        })
        continue
      }
      const out = await processOne(db, transport, invoice, deadlineAt)
      result.processed += 1
      if (out.kind === 'authorized') result.authorized += 1
      else if (out.kind === 'failed') result.failed += 1
      else result.retried += 1
      extra.push(...out.next)
    }
  }
  return result
}

type OneResult = { kind: 'authorized' | 'retry' | 'checking' | 'failed'; next: string[] }

async function processOne(
  db: Service,
  transport: ReturnType<typeof getTransport>,
  invoice: ClaimedInvoice,
  deadlineAt: number,
): Promise<OneResult> {
  const env: ArcaEnvironment = invoice.environment
  const fail = async (how: Settle): Promise<OneResult> => ({
    kind: how.status,
    next: await settleWith(db, invoice.id, how),
  })

  const { data: rawContext, error: contextError } = await db.rpc('pos_invoice_context', {
    p_id: invoice.id,
  })
  const context = contextError ? null : parseContext(rawContext)
  if (!context) {
    console.error('[pos.invoice] context', contextError?.code ?? 'unreadable')
    return fail({
      status: 'retry',
      key: 'store',
      text: 'No se pudo leer la cuenta. Se reintenta sola.',
      delay: retryDelaySeconds(invoice.attempts),
    })
  }
  if (!context.connection || context.connection.status !== 'connected') {
    return fail({
      status: 'retry',
      key: 'arca_not_connected',
      text: salonErrorText('arca_not_connected', env),
      delay: 600,
    })
  }
  if (env === 'produccion' && !context.connection.emission_enabled) {
    return fail({
      status: 'retry',
      key: 'arca_emission_disabled',
      text: salonErrorText('arca_emission_disabled', env),
      delay: 600,
    })
  }
  const issuerCuit = emitterCuit(context.connection.represented_cuit, context.issuer?.cuit ?? null)
  if (!context.issuer || issuerCuit.length !== 11) {
    return fail({
      status: 'retry',
      key: 'issuer_missing',
      text: salonErrorText('issuer_missing', env),
      delay: 600,
    })
  }

  let secretKey: string
  try {
    secretKey = secretsKey()
  } catch {
    console.error('[pos.invoice] secrets_key_missing')
    return fail({
      status: 'retry',
      key: 'secrets_key_missing',
      text: salonErrorText('secrets_key_missing', env),
      delay: 600,
    })
  }
  const rpc = rpcOf(db)
  const deadline = arcaDeadline(Math.max(0, deadlineAt - Date.now()))
  const session = createArcaSession({
    rpc,
    tenantId: invoice.tenant_id,
    environment: env,
    representedCuit: context.connection.represented_cuit,
    secretKey,
    transport,
    loginTimeoutMs: Math.max(
      5_000,
      Math.min(15_000, deadline.remaining() - CAE_MIN_START_MS - 2_000),
    ),
    deadline,
  })
  const deps: EmitDeps = {
    rpc,
    tenantId: invoice.tenant_id,
    environment: env,
    transport: withDeadline(transport, deadline),
    auth: () => session.auth(ARCA_SERVICE.wsfe),
    now: Date.now,
    deadline: deadline.at,
    loadVoucher: (id) => loadVoucher(db, invoice.tenant_id, id),
  }

  // 2. ¿Quedó un comprobante en camino? Primero se verifica con ARCA.
  if (invoice.voucher_id) {
    let row: ArcaVoucherRow | null = null
    try {
      row = await loadVoucher(db, invoice.tenant_id, invoice.voucher_id)
    } catch (e) {
      console.error('[pos.invoice] voucher', e instanceof Error ? e.message : 'error')
    }
    if (row && (row.status === 'requesting' || row.status === 'needs_reconcile')) {
      const how = reconcileSettle(await reconcileVoucher(deps, row), invoice.attempts)
      if (how === 'authorized') return finishAuthorized(db, invoice, context, issuerCuit)
      if (how !== 'emit') return fail(how)
    } else if (row && (row.status === 'authorized' || row.status === 'posted')) {
      return finishAuthorized(db, invoice, context, issuerCuit)
    }
  }

  // 3. Pedir el CAE.
  if (invoice.kind === 'credit_note') {
    const credited = context.credited
    if (
      !credited ||
      credited.status !== 'authorized' ||
      !credited.voucher_id ||
      credited.number === null
    ) {
      return fail({
        status: 'failed',
        key: 'arca_internal',
        text: 'No se encontró la factura que hay que anular. Avisanos.',
      })
    }
  }
  const credited = context.credited
  const issueDate = todayInCordoba()
  const place = placeOf(context.session)
  const plan: EmissionPlan = {
    pointOfSale: invoice.point_of_sale,
    cbteTipo: invoice.cbte_tipo,
    predictedNumber: null,
    request: (number) =>
      posCaeRequest({
        pointOfSale: invoice.point_of_sale,
        cbteTipo: invoice.cbte_tipo,
        number,
        receiver: invoice.receiver,
        totalCents: invoice.amount_cents,
        issueDate,
        associated:
          invoice.kind === 'credit_note' && credited && credited.number !== null
            ? {
                cbteTipo: credited.cbte_tipo,
                ptoVta: credited.point_of_sale,
                number: credited.number,
                cuit: issuerCuit,
                cbteFch: credited.issued_on,
              }
            : null,
      }),
    payload: {
      form: {
        v: 1,
        kind: 'pos',
        posInvoiceId: invoice.id,
        paymentId: invoice.payment_id,
        detail:
          invoice.kind === 'credit_note' ? `Anulación del cobro · ${place}` : `Consumo · ${place}`,
      },
      total_cents: invoice.amount_cents,
      issue_date: issueDate,
      related_voucher_id: invoice.kind === 'credit_note' ? (credited?.voucher_id ?? null) : null,
      pos_invoice_id: invoice.id,
    },
  }
  const outcome = await runEmission(deps, plan)
  // ARCA rechazó el ticket: se descarta para que la próxima pida otro.
  if (
    (outcome.kind === 'rejected' && ticketRejectedBy(outcome.messages)) ||
    (outcome.kind === 'not_started' &&
      outcome.cause.kind === 'arca' &&
      isTicketRejection(outcome.cause.error))
  ) {
    await session.dropTicket(ARCA_SERVICE.wsfe)
  }
  if (outcome.kind === 'authorized') {
    if (!outcome.persisted) {
      return fail({ status: 'checking', text: 'Confirmando con ARCA.', delay: 150 })
    }
    return finishAuthorized(db, invoice, context, issuerCuit)
  }
  return fail(outcomeSettle(outcome, invoice.attempts, env))
}

/** La factura quedó autorizada: se arma el tique, se guarda y sale por la comandera de la barra. */
async function finishAuthorized(
  db: Service,
  invoice: ClaimedInvoice,
  context: InvoiceContext,
  issuerCuit: string,
): Promise<OneResult> {
  const { data: row, error } = await db
    .from('pos_invoices')
    .select('number, cae, cae_due, issued_on, authorized_at, status, print_wanted')
    .eq('id', invoice.id)
    .maybeSingle()
  const authorized = rec(row)
  const number = num(authorized?.number)
  const cae = str(authorized?.cae)
  const caeDue = str(authorized?.cae_due)
  const issuedOn = str(authorized?.issued_on)
  if (
    error ||
    !authorized ||
    authorized.status !== 'authorized' ||
    number === null ||
    !cae ||
    !caeDue ||
    !issuedOn
  ) {
    console.error('[pos.invoice] finish', error?.code ?? 'not_authorized')
    return {
      kind: 'checking',
      next: await settleWith(db, invoice.id, {
        status: 'checking',
        text: 'Confirmando con ARCA.',
        delay: 60,
      }),
    }
  }
  const place = placeOf(context.session)
  let printDoc: unknown = null
  try {
    const detail = invoiceDetail({
      kind: invoice.kind,
      totalCents: invoice.amount_cents,
      lines: context.lines,
      discounts: context.discounts,
      bill: context.bill,
      payment: context.payment,
      paymentsOk: context.payments_ok,
      place,
    })
    const credited = context.credited
    printDoc = invoiceTicketDoc({
      environment: invoice.environment,
      kind: invoice.kind,
      cbteTipo: invoice.cbte_tipo,
      pointOfSale: invoice.point_of_sale,
      number,
      issueDate: issuedOn,
      issuedAt: str(authorized.authorized_at) ?? new Date().toISOString(),
      cae,
      caeDue,
      totalCents: invoice.amount_cents,
      receiver: invoice.receiver,
      issuer: {
        tradeName: context.tenant.name,
        legalName: context.issuer?.legal_name || context.tenant.name,
        cuit: issuerCuit,
        ivaCondition: context.issuer?.iva_condition ?? 'responsable_inscripto',
        iibbNumber: context.issuer?.iibb_number ?? null,
        activityStartDate: context.issuer?.activity_start_date ?? null,
        address: context.branch.address ?? context.issuer?.fiscal_address ?? null,
      },
      place,
      waiter: context.session.waiter,
      method: isPayMethod(context.payment.method) ? context.payment.method : null,
      detail,
      credited:
        invoice.kind === 'credit_note' && credited && credited.number !== null
          ? {
              cbteTipo: credited.cbte_tipo,
              pointOfSale: credited.point_of_sale,
              number: credited.number,
              issueDate: credited.issued_on,
            }
          : null,
      timeZone: context.tenant.timezone,
    })
  } catch (e) {
    // Sin tique la factura igual vale (tiene CAE): se puede reimprimir cuando se arregle.
    console.error('[pos.invoice] ticket', e instanceof Error ? e.name : 'error')
  }
  const next = await settle(db, invoice.id, 'authorized', printDoc ? { print_doc: printDoc } : {})
  if (printDoc && authorized.print_wanted !== false) {
    try {
      await broadcastToBranch(invoice.branch_id, 'print', {
        id: `factura:${invoice.id}:0`,
        kind: 'invoice',
        invoice_id: invoice.id,
        label: invoiceLabel({
          cbte_tipo: invoice.cbte_tipo,
          point_of_sale: invoice.point_of_sale,
          number,
        }),
        doc: printDoc,
      })
    } catch {
      // La comandera la toma igual de su fila (`pos_invoice_print_queue`) en menos de 15 segundos.
    }
  }
  return { kind: 'authorized', next }
}

/**
 * La barrida de cada minuto (la llama el despachador): concilia lo que haya quedado suelto, rearma los tiques
 * que falten, borra los receptores guardados que ya no sirven y, si hay facturas para pedir, las pide.
 */
export async function sweepPosInvoices(
  budgetMs = 40_000,
): Promise<{ due: number; result: WorkerResult | null }> {
  const db = createServiceClient()
  const { data, error } = await db.rpc('pos_invoice_heal')
  if (error) {
    // Antes de la migración la función no existe: no hay nada que barrer.
    if (error.code !== 'PGRST202' && error.code !== '42883')
      console.error('[pos.invoice] heal', error.code ?? 'error')
    return { due: 0, result: null }
  }
  const heal = rec(data)
  const created = Array.isArray(heal?.created)
    ? heal.created.filter((x): x is string => typeof x === 'string')
    : []
  const due = (num(heal?.due) ?? 0) + created.length
  // Receptores guardados de hace más de 3 días: ya no se van a usar.
  const old = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString()
  await db.from('pos_invoice_receivers').delete().lt('created_at', old)
  if (due === 0) return { due: 0, result: null }
  return {
    due,
    result: await processPosInvoices({ ids: created.length > 0 ? created : null, budgetMs }),
  }
}
