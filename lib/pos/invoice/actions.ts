'use server'

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { isValidCuit, normalizeCuit } from '@/lib/fiscal'
import { isFeatureEnabled } from '@/lib/platform/features'
import type { ActionResult } from '@/lib/pos/actions'
import { POS_CHARGE_ROLES } from '@/lib/pos/cash/roles'
import { broadcastToBranch } from '@/lib/pos/print/broadcast'
import { type PrintDoc, parsePrintDoc } from '@/lib/pos/print/doc'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  type TenantRole,
  UnauthenticatedError,
} from '@/lib/tenant'
import { lookupSalonCuit, type SalonCuitLookup } from './lookup'
import { parseSessionInvoices, type SessionInvoices } from './model'

/**
 * Lo que hace la cuenta con las facturas del salón (migración `pos_facturacion`): verlas, decir a nombre de
 * quién va (Factura A), reintentar una que ARCA rechazó y reimprimirla por la comandera de la barra.
 *
 * Igual que el resto del punto de venta: sesión + rol del salón + el punto de venta prendido → zod → una RPC
 * `pos_invoice_*` que vuelve a chequear el rol contra el bar de la fila y avisa en vivo. Pedir el CAE no pasa
 * nunca por acá: lo hace el servidor solo (`worker.ts`).
 */

type Denied = { ok: false; message: string; code: string }
type Access = { tenantId: string; role: TenantRole; supabase: SupabaseClient }

async function authorize(slug: string, roles: ReadonlyArray<TenantRole>): Promise<Access | Denied> {
  try {
    const access = await requireTenantAccess(slug)
    requireRole(access.role, roles)
    if (!isFeatureEnabled(access.tenant, 'pos') && !access.isPlatformAdmin) {
      return {
        ok: false,
        message: 'El punto de venta no está prendido en este bar.',
        code: 'disabled',
      }
    }
    return {
      tenantId: access.tenant.id,
      role: access.role,
      supabase: (await createClient()) as unknown as SupabaseClient,
    }
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return { ok: false, message: 'Se cerró tu sesión. Volvé a entrar.', code: 'unauthenticated' }
    }
    if (error instanceof RoleRequiredError || error instanceof TenantNotFoundError) {
      return { ok: false, message: 'No tenés permiso para hacer esto.', code: 'forbidden' }
    }
    throw error
  }
}

function isDenied(access: Access | Denied): access is Denied {
  return 'ok' in access
}

const MESSAGES: Readonly<Record<string, string>> = {
  invalid_receiver: 'Revisá los datos: el documento o la condición no cierran.',
  invoice_in_flight: 'La factura se está pidiendo en este momento. Esperá unos segundos.',
  payment_voided: 'Ese cobro está anulado.',
  not_printable: 'Esa factura todavía no está lista para imprimir.',
  invalid_state: 'Esa factura ya cambió. Actualizá la cuenta.',
  not_found: 'No encontré esa factura.',
  forbidden: 'No tenés permiso para hacer esto.',
  pos_disabled: 'El punto de venta no está prendido en este bar.',
}

async function call<T>(
  access: Access,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: T } | Denied> {
  const { data, error } = await access.supabase.rpc(fn, args)
  if (error) {
    const key = Object.keys(MESSAGES).find((k) => (error.message ?? '').includes(k))
    if (!key) console.error(`[pos.invoice.${fn}]`, error.code)
    return {
      ok: false,
      message: key ? (MESSAGES[key] as string) : 'No se pudo completar. Probá de nuevo.',
      code: key ?? 'unknown',
    }
  }
  return { ok: true, data: data as T }
}

const invalid: Denied = { ok: false, message: 'Faltan datos o hay alguno mal.', code: 'invalid' }
const id = z.uuid()

const receiverSchema = z.union([
  z.object({}).strict(),
  z.object({
    doc_tipo: z.union([z.literal(80), z.literal(86), z.literal(96)]),
    doc_nro: z.string().trim().min(6).max(13),
    condicion: z.number().int().min(1).max(16),
    name: z.string().trim().max(120).optional(),
    address: z.string().trim().max(200).optional(),
  }),
])

// ─── Ver ─────────────────────────────────────────────────────────────────────

/** Las facturas de una mesa y si su sucursal factura sola. */
export async function readSessionInvoices(
  slug: string,
  sessionId: string,
): Promise<ActionResult<SessionInvoices>> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  const result = await call<unknown>(access, 'pos_session_invoices', { p_session_id: sessionId })
  if (!result.ok) return result
  return { ok: true, data: parseSessionInvoices(result.data) }
}

// ─── A nombre de quién ───────────────────────────────────────────────────────

/**
 * Antes de cobrar: «esta va con Factura A a tal CUIT». Se guarda con la clave del cobro que viene; la base la
 * toma cuando entra el cobro (en la misma transacción), así la factura nace con su receptor.
 */
export async function rememberInvoiceReceiver(
  slug: string,
  input: { branchId: string; key: string; receiver: unknown },
): Promise<ActionResult> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  const parsed = z
    .object({ branchId: id, key: z.string().min(8).max(100), receiver: receiverSchema })
    .safeParse(input)
  if (!parsed.success) return invalid
  const result = await call(access, 'pos_invoice_set_receiver', {
    p_branch_id: parsed.data.branchId,
    p_receiver: parsed.data.receiver,
    p_key: parsed.data.key,
    p_payment_id: null,
  })
  if (!result.ok) return result
  return { ok: true }
}

/**
 * Con el cobro hecho: cambiar a quién va la factura («¿me la hacés A?»). Si ya tenía CAE, la base hace la nota
 * de crédito de la anterior y la factura nueva, solas.
 */
export async function changeInvoiceReceiver(
  slug: string,
  input: { branchId: string; paymentId: string; receiver: unknown },
): Promise<ActionResult<{ created: number }>> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  const parsed = z
    .object({ branchId: id, paymentId: id, receiver: receiverSchema })
    .safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ created?: unknown }>(access, 'pos_invoice_set_receiver', {
    p_branch_id: parsed.data.branchId,
    p_receiver: parsed.data.receiver,
    p_key: null,
    p_payment_id: parsed.data.paymentId,
  })
  if (!result.ok) return result
  const created = Array.isArray(result.data?.created) ? result.data.created.length : 0
  return { ok: true, data: { created } }
}

/** Buscar una CUIT en ARCA (nombre, condición frente al IVA, domicilio) para hacerle Factura A. */
export async function lookupInvoiceCuit(
  slug: string,
  rawCuit: string,
): Promise<ActionResult<{ lookup: SalonCuitLookup }>> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  const cuit = normalizeCuit(typeof rawCuit === 'string' ? rawCuit : '')
  if (!isValidCuit(cuit)) {
    return {
      ok: false,
      message: 'Esa CUIT no es válida: revisá los números.',
      code: 'invalid_cuit',
    }
  }
  try {
    rateLimit({ key: `pos-cuit:${access.tenantId}`, limit: 30, windowMs: 60_000 })
  } catch (e) {
    if (e instanceof RateLimitedError) {
      return {
        ok: false,
        message: 'Muchas búsquedas seguidas. Esperá un minuto.',
        code: 'rate_limited',
      }
    }
    throw e
  }
  return { ok: true, data: { lookup: await lookupSalonCuit(access.tenantId, cuit) } }
}

// ─── Reintentar e imprimir ───────────────────────────────────────────────────

/** Volver a pedir una factura que ARCA rechazó (después de arreglar lo que faltaba). */
export async function retryInvoice(slug: string, invoiceId: string): Promise<ActionResult> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  if (!id.safeParse(invoiceId).success) return invalid
  const result = await call(access, 'pos_invoice_retry', { p_id: invoiceId })
  if (!result.ok) return result
  return { ok: true }
}

/**
 * Reimprimir una factura por la comandera de la barra (el programa «HUB Impresoras»). Devuelve el tique, para
 * imprimirlo en la compu si la comandera no está andando.
 */
export async function printInvoice(
  slug: string,
  invoiceId: string,
): Promise<ActionResult<{ doc: PrintDoc; sent: boolean }>> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  if (!id.safeParse(invoiceId).success) return invalid
  const result = await call<{ branch_id?: unknown; doc?: unknown; key?: unknown }>(
    access,
    'pos_invoice_request_print',
    { p_id: invoiceId },
  )
  if (!result.ok) return result
  const doc = parsePrintDoc(result.data?.doc)
  const branchId = typeof result.data?.branch_id === 'string' ? result.data.branch_id : null
  const key = typeof result.data?.key === 'string' ? result.data.key : crypto.randomUUID()
  if (!doc || !branchId)
    return { ok: false, message: 'Esa factura no tiene tique.', code: 'not_printable' }
  let sent = false
  try {
    // La comandera también la va a encontrar en su fila (`pos_invoice_print_queue`): esto es para que salga ya.
    sent = await broadcastToBranch(branchId, 'print', {
      id: `factura:${key}`,
      kind: 'invoice',
      invoice_id: invoiceId,
      doc,
    })
  } catch {
    sent = false
  }
  return { ok: true, data: { doc, sent } }
}

/** El tique de una factura, para imprimirlo en esta compu (si la comandera de la barra no anda). */
export async function invoiceDoc(
  slug: string,
  invoiceId: string,
): Promise<ActionResult<{ doc: PrintDoc }>> {
  const access = await authorize(slug, POS_CHARGE_ROLES)
  if (isDenied(access)) return access
  if (!id.safeParse(invoiceId).success) return invalid
  const { data, error } = await access.supabase
    .from('pos_invoices')
    .select('print_doc')
    .eq('id', invoiceId)
    .eq('tenant_id', access.tenantId)
    .maybeSingle()
  const doc = error ? null : parsePrintDoc((data as { print_doc?: unknown } | null)?.print_doc)
  if (!doc)
    return { ok: false, message: 'Esa factura todavía no tiene tique.', code: 'not_printable' }
  return { ok: true, data: { doc } }
}
