'use server'

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { enqueueJob } from '@/lib/jobs/queue'
import { isFeatureEnabled } from '@/lib/platform/features'
import type { ActionResult } from '@/lib/pos/actions'
import { sendDocToComandera } from '@/lib/pos/print/broadcast'
import { closedShiftSlip } from '@/lib/pos/print/shift'
import { createClient } from '@/lib/supabase/server'
import {
  type AccessNeed,
  RoleRequiredError,
  requireNeed,
  requireTenantAccess,
  TenantNotFoundError,
  type TenantRole,
  UnauthenticatedError,
} from '@/lib/tenant'
import { percentToBp } from './bill'
import {
  type BlindCloseResult,
  blindCloseResult,
  blindOpenResult,
  blindSnapshot,
  openingMatches,
  seesSalonNumbers,
} from './blind'
import { toCashError } from './errors'
import { SHIFT_CLOSED_JOB } from './notice-job'
import { getApprovalsInbox, getBill, getShiftSnapshot } from './queries'
import { countTotal } from './shift'
import { shiftTakings } from './takings'
import { CASH_PURPOSES, type CashTargets, isIsoDay, moveProblem, parseCashTargets } from './targets'
import type {
  ApprovalsInbox,
  Bill,
  CashMovementResult,
  CloseShiftResult,
  CloseTableResult,
  DecideApprovalResult,
  DiscountResult,
  EditPaymentResult,
  OpenShiftResult,
  PayResult,
  RemoveDiscountResult,
  RequestVoidResult,
  SessionResult,
  ShiftSnapshot,
  ShiftSummary,
  VoidPaymentResult,
} from './types'

/**
 * Acciones de cobro y caja. Mismo orden que el resto del punto de venta:
 *   1. quién sos y si tu rol puede (y si el bar tiene el punto de venta prendido);
 *   2. validar lo que llega (la plata siempre en centavos enteros);
 *   3. una RPC `pos_*`, que vuelve a chequear el rol contra el bar DE LA FILA,
 *      decide lo que no se le puede creer al celular (recargo, lo que falta, si
 *      hace falta aprobación) y avisa en vivo a las demás pantallas;
 *   4. dejar rastro en la auditoría de todo lo que mueve plata;
 *   5. un mensaje que se pueda resolver si algo falla.
 * No revalidan rutas: cada pantalla vuelve a leer cuando le llega el aviso en vivo.
 */

type Denied = { ok: false; message: string; code: string }
type Access = {
  tenantId: string
  barName: string
  timeZone: string
  role: TenantRole
  userId: string
  supabase: SupabaseClient
  /** Ve los números del salón (es socio). Si no, la caja le llega a ciegas. */
  numbers: boolean
}

/**
 * Lo que pide cada cosa, igual que las RPC `pos_*` (`private.pos_require_role`), que son las que mandan: acá solo se corta
 * antes para no hacer el viaje.
 *
 *   · `floor` (cobrar): ver la cuenta, cobrar una parte, cerrar la mesa, pedir un descuento o una baja y seguir su
 *     pedido. Es todo el salón.
 *   · `cash` (la caja): abrir y cerrar el turno, anotar retiros e ingresos, ver los números y la lista de cobros, anular y
 *     corregir un cobro.
 *
 * Quién aplica un descuento directo o da el OK a un pedido NO sale de acá: lo decide el bar en
 * `pos_settings.approver_roles` y lo resuelve la base (la cuenta lo informa en `can`).
 */
async function authorize(slug: string, need: AccessNeed): Promise<Access | Denied> {
  try {
    const access = await requireTenantAccess(slug)
    requireNeed(access, need)
    if (!isFeatureEnabled(access.tenant, 'pos') && !access.isPlatformAdmin) {
      return {
        ok: false,
        message: 'El punto de venta no está prendido en este bar.',
        code: 'disabled',
      }
    }
    return {
      tenantId: access.tenant.id,
      barName: access.tenant.name,
      timeZone: access.tenant.timezone || 'America/Argentina/Cordoba',
      role: access.role,
      userId: access.user.id,
      supabase: (await createClient()) as unknown as SupabaseClient,
      numbers: seesSalonNumbers(access),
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

async function call<T>(
  access: Access,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: T } | Denied> {
  const { data, error } = await access.supabase.rpc(fn, args)
  if (error) {
    const parsed = toCashError(error)
    if (parsed.code === 'unknown') console.error(`[pos.${fn}]`, error.code, error.message)
    return { ok: false, message: parsed.message, code: parsed.code }
  }
  return { ok: true, data: data as T }
}

const invalid: Denied = { ok: false, message: 'Faltan datos o hay alguno mal.', code: 'invalid' }

const MAX_CENTS = 100_000_000_000
const id = z.uuid()
const cents = z.number().int().min(0).max(MAX_CENTS)
const positiveCents = z.number().int().min(1).max(MAX_CENTS)
const method = z.enum(['cash', 'transfer', 'qr', 'debit', 'credit', 'other'])
const reason = z.string().trim().min(1).max(200)
/** La arma el celular una vez por toque: reintentar sin señal nunca cobra dos veces. */
const idempotencyKey = z.string().trim().min(8).max(80)

// ─── Lecturas que las pantallas vuelven a pedir en vivo ─────────────────────

export async function refreshBill(slug: string, sessionId: string): Promise<ActionResult<Bill>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  const result = await getBill(sessionId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

const shiftViewSchema = z.object({
  branchId: id,
  /** Un turno puntual (historial). Sin dato: el abierto, o el último que se cerró. */
  shiftId: id.nullish(),
  /** El carril de práctica. */
  practice: z.boolean().optional(),
})

export async function refreshShift(
  slug: string,
  branchId: string,
  options: { shiftId?: string | null; practice?: boolean } = {},
): Promise<ActionResult<ShiftSnapshot>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = shiftViewSchema.safeParse({ branchId, ...(options ?? {}) })
  if (!parsed.success) return invalid
  const result = await getShiftSnapshot(parsed.data.branchId, {
    shiftId: parsed.data.shiftId ?? null,
    practice: parsed.data.practice === true,
  })
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  // Quien no es socio recibe la caja sin los números: lo que no viaja no se puede mostrar ni copiar.
  return { ok: true, data: access.numbers ? result.data : blindSnapshot(result.data) }
}

const countCheckSchema = z.object({ branchId: id, shiftId: id, countedCents: cents })

/**
 * El cierre a ciegas no dice cuánto tenía que haber. Para no dejar pasar un fajo mal contado, antes
 * de cerrar se puede preguntar UNA cosa: ¿lo contado coincide? La respuesta es sí o no, sin montos
 * ni para qué lado: alcanza para pedir que cuenten de nuevo y no le dice nada a nadie.
 */
export async function checkShiftCount(
  slug: string,
  input: z.input<typeof countCheckSchema>,
): Promise<ActionResult<{ matches: boolean }>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = countCheckSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await getShiftSnapshot(parsed.data.branchId, { shiftId: parsed.data.shiftId })
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  const expected = result.data.live?.expected_cash_cents
  if (result.data.shift?.status !== 'open' || expected === undefined) {
    return { ok: false, message: 'Ese turno ya se cerró.', code: 'shift_not_open' }
  }
  return { ok: true, data: { matches: expected === parsed.data.countedCents } }
}

const openingCheckSchema = z.object({
  branchId: id,
  registerId: id.nullish(),
  countedCents: cents,
  practice: z.boolean().optional(),
})

/**
 * Abrir a ciegas no dice cuánto dejó el turno anterior. Igual que al cerrar, antes de abrir se puede
 * preguntar UNA cosa: ¿lo contado coincide con lo que quedó? Sí o no, sin montos ni para qué lado.
 */
export async function checkOpeningCount(
  slug: string,
  input: z.input<typeof openingCheckSchema>,
): Promise<ActionResult<{ matches: boolean }>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = openingCheckSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await getShiftSnapshot(parsed.data.branchId, {
    shiftId: null,
    practice: parsed.data.practice === true,
  })
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  const registers = result.data.registers
  const register =
    (parsed.data.registerId
      ? registers.find((candidate) => candidate.id === parsed.data.registerId)
      : undefined) ??
    registers[0] ??
    null
  return {
    ok: true,
    data: {
      matches: openingMatches(register?.last_closed?.leave_float_cents, parsed.data.countedCents),
    },
  }
}

export async function refreshApprovals(
  slug: string,
  branchId: string,
): Promise<ActionResult<ApprovalsInbox>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getApprovalsInbox(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

// ─── Cobrar ─────────────────────────────────────────────────────────────────

const paySchema = z
  .object({
    sessionId: id,
    method,
    /** Lo que se cobra. El recargo de crédito lo suma la base. */
    amountCents: positiveCents,
    /**
     * Cuánto de eso es por pagar una promo con un medio que no es el suyo (`lib/promos/methods.ts`). La base hace la misma
     * cuenta: si no da lo mismo, no cobra.
     */
    promoLostCents: cents.default(0),
    idempotencyKey,
    /** Efectivo: con cuánto paga. Sin dato = paga justo. */
    tenderedCents: positiveCents.nullish(),
    tipCents: cents.default(0),
    /** Sin dato = lo que el bar tiene puesto para ese medio. */
    invoice: z.boolean().nullish(),
    /** «Juan», «Parte 2 de 4». */
    payerLabel: z.string().trim().max(60).nullish(),
    /** División por producto: el renglón repetido una vez por unidad (`picksToItemIds`). */
    itemIds: z.array(id).max(400).optional(),
    /** Una de varias partes iguales: cada una pierde la misma porción de las promos. */
    even: z.boolean().default(false),
    reference: z.string().trim().max(80).nullish(),
    /** Solo si hay más de una caja abierta en la sucursal. */
    shiftId: id.nullish(),
    /** La seña que se le descuenta en este cobro (05/12/2026). */
    depositCents: cents.default(0),
    /**
     * Una seña que no figuraba y se carga con este cobro, con el medio con que la dejaron (la carga quien puede aprobar un
     * descuento: la base lo vuelve a mirar).
     */
    depositNewCents: cents.default(0),
    depositMethod: method.nullish(),
    /** La parte del descuento fijo de la mesa que se lleva este cobro (12/12/2026). */
    discountCents: cents.default(0),
  })
  .refine((data) => data.depositNewCents > 0 === (data.depositMethod != null))
export type PayInput = z.input<typeof paySchema>

export async function pay(slug: string, input: PayInput): Promise<ActionResult<PayResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = paySchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data

  const result = await call<PayResult>(access, 'pos_charge', {
    p_session_id: data.sessionId,
    p_method: data.method,
    p_amount_cents: data.amountCents,
    p_promo_lost_cents: data.promoLostCents,
    p_idempotency_key: data.idempotencyKey,
    p_tendered_cents: data.method === 'cash' ? (data.tenderedCents ?? null) : null,
    p_tip_cents: data.tipCents,
    p_invoice: data.invoice ?? null,
    p_payer_label: data.payerLabel || null,
    p_item_ids: data.itemIds?.length ? data.itemIds : null,
    p_reference: data.reference || null,
    p_shift_id: data.shiftId ?? null,
    p_even: data.even,
    // Solo cuando hay seña: un cobro sin seña entra igual en una base que todavía no tiene la migración.
    ...(data.depositCents > 0 || data.depositNewCents > 0
      ? {
          p_deposit_cents: data.depositCents,
          p_deposit_new_cents: data.depositNewCents,
          p_deposit_method: data.depositMethod ?? null,
        }
      : {}),
    // Igual con el descuento: solo cuando hay uno.
    ...(data.discountCents > 0 ? { p_discount_cents: data.discountCents } : {}),
  })
  if (!result.ok) return result

  const { payment, closed, points, duplicate } = result.data
  if (!duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.payment_taken',
      entity: 'pos_payment',
      entityId: payment.id,
      payload: {
        session_id: payment.session_id,
        shift_id: payment.shift_id,
        method: payment.method,
        amount_cents: payment.amount_cents,
        promo_lost_cents: data.promoLostCents,
        deposit_cents: payment.deposit_cents ?? 0,
        deposit_new: data.depositNewCents,
        discount_cents: payment.discount_cents ?? 0,
        deposit_method: data.depositMethod ?? null,
        surcharge_cents: payment.surcharge_cents,
        tip_cents: payment.tip_cents,
        invoice: payment.invoice,
        practice: payment.is_practice,
      },
    })
    if (closed) {
      await logAudit({
        tenantId: access.tenantId,
        userId: access.userId,
        action: 'pos.table_paid',
        entity: 'table_session',
        entityId: payment.session_id,
        payload: {
          due_cents: result.data.bill.due_cents,
          discount_cents: result.data.bill.discount_cents,
          deposit_cents: result.data.bill.deposit_cents,
          points_awarded: points?.awarded ?? 0,
          points_failed: points?.failed ?? false,
          practice: payment.is_practice,
        },
      })
    }
  }
  return { ok: true, data: result.data }
}

/**
 * Cerrar una mesa a la que no le queda nada por cobrar (la seña o un descuento
 * cubrían todo). Si nunca se le cobró nada, la cierra quien puede aprobar: la
 * cuenta lo avisa en `can.close_without_payment`.
 */
export async function closeTable(
  slug: string,
  sessionId: string,
): Promise<ActionResult<CloseTableResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  const result = await call<CloseTableResult>(access, 'pos_close_table', {
    p_session_id: sessionId,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_paid',
      entity: 'table_session',
      entityId: sessionId,
      payload: {
        due_cents: result.data.bill.due_cents,
        discount_cents: result.data.bill.discount_cents,
        deposit_cents: result.data.bill.deposit_cents,
        points_awarded: result.data.points?.awarded ?? 0,
        points_failed: result.data.points?.failed ?? false,
        without_payment: true,
      },
    })
  }
  return { ok: true, data: result.data }
}

/** Anular un cobro mientras la mesa sigue abierta. Siempre con motivo. */
export async function voidPayment(
  slug: string,
  paymentId: string,
  why: string,
): Promise<ActionResult<VoidPaymentResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = z.object({ paymentId: id, why: reason }).safeParse({ paymentId, why })
  if (!parsed.success) {
    return id.safeParse(paymentId).success
      ? { ok: false, message: 'Contame por qué se anula.', code: 'reason_required' }
      : invalid
  }
  const result = await call<VoidPaymentResult>(access, 'pos_void_payment', {
    p_payment_id: parsed.data.paymentId,
    p_reason: parsed.data.why,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.payment_voided',
      entity: 'pos_payment',
      entityId: parsed.data.paymentId,
      payload: {
        session_id: result.data.payment.session_id,
        method: result.data.payment.method,
        amount_cents: result.data.payment.amount_cents,
        reason: parsed.data.why,
      },
    })
  }
  return { ok: true, data: result.data }
}

const editPaymentSchema = z
  .object({
    paymentId: id,
    /** El medio correcto. */
    method: method.optional(),
    invoice: z.boolean().optional(),
    note: z.string().trim().max(200).nullish(),
    /**
     * Solo cuando el cobro queda en crédito: `true` = el recargo se cobró,
     * `false` = no se cobró. Sin dato, la base lo calcula si el cobro PASA a
     * crédito y no lo toca si ya lo era.
     */
    surcharge: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.method !== undefined || value.invoice !== undefined || value.surcharge !== undefined,
  )
export type EditPaymentInput = z.input<typeof editPaymentSchema>

/**
 * Corregir un cobro: el medio y/o si se factura. No cambia el monto ni borra
 * nada; cada cambio queda escrito con quién y cuándo. Con el turno cerrado solo
 * lo hace un dueño (lo decide la base).
 */
export async function editPayment(
  slug: string,
  input: EditPaymentInput,
): Promise<ActionResult<EditPaymentResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = editPaymentSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<EditPaymentResult>(access, 'pos_edit_payment', {
    p_payment_id: parsed.data.paymentId,
    p_method: parsed.data.method ?? null,
    p_invoice: parsed.data.invoice ?? null,
    p_note: parsed.data.note || null,
    p_surcharge: parsed.data.surcharge ?? null,
  })
  if (!result.ok) return result
  if (result.data.changed) {
    const { payment } = result.data
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.payment_corrected',
      entity: 'pos_payment',
      entityId: payment.id,
      payload: {
        session_id: payment.session_id,
        amount_cents: payment.amount_cents,
        method: payment.method,
        invoice: payment.invoice,
        surcharge_cents: payment.surcharge_cents,
        requested: {
          method: parsed.data.method ?? null,
          invoice: parsed.data.invoice ?? null,
          surcharge: parsed.data.surcharge ?? null,
        },
      },
    })
  }
  return { ok: true, data: result.data }
}

// ─── Descuentos, bajas y pedidos ────────────────────────────────────────────

const discountSchema = z.discriminatedUnion('kind', [
  z.object({
    sessionId: id,
    kind: z.literal('percent'),
    /** En por ciento, como se escribe: 10, 12.5. */
    percent: z.number().gt(0).max(100),
    reason,
  }),
  z.object({ sessionId: id, kind: z.literal('amount'), amountCents: positiveCents, reason }),
])
export type AddDiscountInput = z.input<typeof discountSchema>

/**
 * Un descuento a la mesa. Quien puede dar el OK lo aplica directo; el resto
 * deja un pedido (`applied: false`) que alguien aprueba desde su celular.
 */
export async function addDiscount(
  slug: string,
  input: AddDiscountInput,
): Promise<ActionResult<DiscountResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = discountSchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data
  const value = data.kind === 'percent' ? percentToBp(data.percent) : data.amountCents
  if (value < 1) return invalid

  const result = await call<DiscountResult>(access, 'pos_add_discount', {
    p_session_id: data.sessionId,
    p_kind: data.kind,
    p_value: value,
    p_reason: data.reason,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: result.data.applied ? 'pos.discount_applied' : 'pos.discount_requested',
      entity: result.data.applied ? 'pos_discount' : 'pos_approval',
      entityId: result.data.discount_id ?? result.data.approval_id,
      payload: {
        session_id: data.sessionId,
        kind: data.kind,
        value,
        reason: data.reason,
        // Un descuento por mesa: los que este reemplazó.
        replaced: (result.data.replaced ?? []).map((item) => item.id),
      },
    })
  }
  return { ok: true, data: result.data }
}

const itemDiscountSchema = z
  .object({
    sessionId: id,
    /** Los renglones de los productos elegidos: uno, varios o un grupo entero de la carta. */
    itemIds: z.array(id).min(1).max(400),
    /**
     * Unas unidades de un producto repetido (05/12/2026): el renglón repetido una vez por unidad, y la base pasa esas
     * unidades a un renglón propio. Sin esto, renglones enteros.
     */
    units: z.boolean().optional(),
    rule: z.enum(['percent', '2x1']),
    /** En por ciento, como se escribe: 10, 12.5. Solo con `percent`. */
    percent: z.number().gt(0).max(100).optional(),
    /** Con `2x1` puede faltar: queda «Promo 2x1». */
    reason: z.string().trim().max(200).optional(),
  })
  .refine(
    (data) => data.rule === '2x1' || (data.percent !== undefined && (data.reason ?? '').length > 0),
  )
export type AddItemDiscountInput = z.input<typeof itemDiscountSchema>

/**
 * Un descuento a productos de la cuenta (01/12/2026; a varios juntos, 02/12): un porcentaje o el 2x1. Los de
 * productos distintos se suman; uno nuevo reemplaza al que tenían esos productos, y los que lo compartían
 * conservan el suyo. Como el de la mesa, quien puede dar el OK lo aplica directo y el resto lo pide.
 */
export async function addItemDiscount(
  slug: string,
  input: AddItemDiscountInput,
): Promise<ActionResult<DiscountResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = itemDiscountSchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data
  const bp =
    data.rule === 'percent' && data.percent !== undefined ? percentToBp(data.percent) : null
  if (data.rule === 'percent' && (bp === null || bp < 1)) return invalid

  const result = await call<DiscountResult>(access, 'pos_add_item_discount', {
    p_session_id: data.sessionId,
    p_item_ids: data.itemIds,
    p_rule: data.rule,
    p_bp: bp,
    p_reason: data.reason && data.reason.length > 0 ? data.reason : null,
    // Solo por unidades: un descuento a renglones enteros entra igual en una base sin la migración.
    ...(data.units ? { p_units: true } : {}),
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: result.data.applied ? 'pos.discount_applied' : 'pos.discount_requested',
      entity: result.data.applied ? 'pos_discount' : 'pos_approval',
      entityId: result.data.discount_id ?? result.data.approval_id,
      payload: {
        session_id: data.sessionId,
        item_ids: data.itemIds,
        units: data.units ?? false,
        rule: data.rule,
        bp,
        reason: data.reason ?? null,
        replaced: (result.data.replaced ?? []).map((item) => item.id),
        trimmed: (result.data.trimmed ?? []).map((item) => item.id),
      },
    })
  }
  return { ok: true, data: result.data }
}

export async function removeDiscount(
  slug: string,
  discountId: string,
): Promise<ActionResult<RemoveDiscountResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(discountId).success) return invalid
  const result = await call<RemoveDiscountResult>(access, 'pos_remove_discount', {
    p_discount_id: discountId,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.discount_removed',
      entity: 'pos_discount',
      entityId: discountId,
    })
  }
  return { ok: true, data: result.data }
}

const depositSchema = z.object({
  sessionId: id,
  amountCents: z.number().int().min(0).max(100_000_000_000),
  method: z.enum(['cash', 'transfer', 'qr', 'debit', 'credit', 'other']).nullable(),
})

/**
 * La seña de una cuenta cuya reserva no se anotó (Nacho, 04/12/2026): poner, cambiar o sacar (con 0). No es un descuento: es
 * plata que ya entró, así que en la caja y en Administración figura como seña.
 */
export async function setSessionDeposit(
  slug: string,
  session: string,
  cents: number,
  payMethod: string | null,
): Promise<ActionResult<SessionResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = depositSchema.safeParse({
    sessionId: session,
    amountCents: cents,
    method: payMethod,
  })
  if (!parsed.success) return invalid
  const { sessionId, amountCents, method } = parsed.data
  const result = await call<SessionResult & { previous_cents: number }>(access, 'pos_set_deposit', {
    p_session_id: sessionId,
    p_cents: amountCents,
    p_method: method,
  })
  if (!result.ok) return result
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: amountCents > 0 ? 'pos.deposit_set' : 'pos.deposit_removed',
    entity: 'table_session',
    entityId: sessionId,
    payload: { amount_cents: amountCents, method, previous_cents: result.data.previous_cents },
  })
  return { ok: true, data: result.data }
}

/** Deshacer que alguien le haya quitado una promo a la mesa: vuelve a aplicarse. */
export async function restorePromo(
  slug: string,
  discountId: string,
): Promise<ActionResult<SessionResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(discountId).success) return invalid
  const result = await call<SessionResult>(access, 'pos_restore_promo', {
    p_discount_id: discountId,
  })
  if (!result.ok) return result
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: 'pos.promo_restored',
    entity: 'pos_discount',
    entityId: discountId,
  })
  return { ok: true, data: result.data }
}

const voidPromoSchema = z.object({
  sessionId: id,
  /** Cuál de las veces que se cargó (`promo_use`). */
  use: id,
  reason: z.string().trim().max(200).nullish(),
})

/**
 * Dar de baja una promo con precio propio, entera: todas sus partes y las vueltas que no se sirvieron. Como una baja
 * común, quien puede la da ahí mismo y el resto la pide.
 */
export async function voidPromo(
  slug: string,
  input: z.input<typeof voidPromoSchema>,
): Promise<ActionResult<RequestVoidResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = voidPromoSchema.safeParse(input)
  if (!parsed.success) return invalid
  const { sessionId, use, reason: why } = parsed.data
  const result = await call<RequestVoidResult>(access, 'pos_void_promo', {
    p_session_id: sessionId,
    p_promo_use: use,
    p_reason: why || null,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: result.data.applied ? 'pos.promo_cancelled' : 'pos.void_requested',
      entity: result.data.applied ? 'table_session' : 'pos_approval',
      entityId: result.data.applied ? sessionId : result.data.approval_id,
      payload: { session_id: sessionId, promo_use: use, reason: why || null },
    })
  }
  return { ok: true, data: result.data }
}

/**
 * Dar de baja un renglón pidiendo permiso si hace falta: si quien llama puede
 * (o cocina todavía no lo empezó) se da de baja ahí mismo; si no, queda el
 * pedido (`applied: false`). El motivo es obligatorio cuando cocina ya empezó.
 */
export async function requestVoid(
  slug: string,
  itemId: string,
  why: string | null,
): Promise<ActionResult<RequestVoidResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(itemId).success) return invalid
  const cleaned = (typeof why === 'string' ? why : '').trim().slice(0, 200)
  const result = await call<RequestVoidResult>(access, 'pos_request_void', {
    p_item_id: itemId,
    p_reason: cleaned || null,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: result.data.applied ? 'pos.item_cancelled' : 'pos.void_requested',
      entity: result.data.applied ? 'ticket_item' : 'pos_approval',
      entityId: result.data.applied ? itemId : result.data.approval_id,
      payload: { item_id: itemId, reason: cleaned || null },
    })
  }
  return { ok: true, data: result.data }
}

const decideSchema = z.object({
  approvalId: id,
  approve: z.boolean(),
  note: z.string().trim().max(200).nullish(),
})

/**
 * El OK (o el no) a un pedido. Aprobar aplica el descuento o la baja en el mismo
 * movimiento. Quien pidió puede retirar lo suyo mandando `approve: false`.
 */
export async function decideApproval(
  slug: string,
  input: z.input<typeof decideSchema>,
): Promise<ActionResult<DecideApprovalResult>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = decideSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<DecideApprovalResult>(access, 'pos_decide_approval', {
    p_approval_id: parsed.data.approvalId,
    p_approve: parsed.data.approve,
    p_note: parsed.data.note || null,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: `pos.approval_${result.data.status}`,
      entity: 'pos_approval',
      entityId: parsed.data.approvalId,
      payload: { kind: result.data.kind, note: parsed.data.note || null },
    })
  }
  return { ok: true, data: result.data }
}

// ─── La caja ────────────────────────────────────────────────────────────────

const openShiftSchema = z.object({
  branchId: id,
  /** Lo que hay en el cajón al abrir (lo que quien abre confirmó o contó). */
  openingFloatCents: cents,
  /** «Mediodía», «Noche». */
  label: z.string().trim().max(30).nullish(),
  note: z.string().trim().max(300).nullish(),
  /** Solo si la sucursal tiene más de una caja. */
  registerId: id.nullish(),
  practice: z.boolean().optional(),
})
export type OpenShiftInput = z.input<typeof openShiftSchema>

export async function openShift(
  slug: string,
  input: OpenShiftInput,
): Promise<ActionResult<OpenShiftResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = openShiftSchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data
  const result = await call<OpenShiftResult>(access, 'pos_open_shift', {
    p_branch_id: data.branchId,
    p_opening_float_cents: data.openingFloatCents,
    p_label: data.label || null,
    p_note: data.note || null,
    p_register_id: data.registerId ?? null,
    p_practice: data.practice ?? false,
  })
  if (!result.ok) return result
  if (!result.data.already_open) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.shift_opened',
      entity: 'pos_shift',
      entityId: result.data.shift_id,
      payload: {
        branch_id: data.branchId,
        register_id: result.data.register_id,
        opening_float_cents: result.data.opening_float_cents,
        opening_expected_cents: result.data.opening_expected_cents,
        practice: data.practice ?? false,
        blind: !access.numbers,
      },
    })
  }
  // Quien no es socio no recibe cuánto había dejado el turno anterior: abrió contando.
  return { ok: true, data: access.numbers ? result.data : blindOpenResult(result.data) }
}

const isoDay = z.string().refine((value) => isIsoDay(value))

const cashMovementSchema = z.object({
  shiftId: id,
  kind: z.enum(['in', 'out']),
  amountCents: positiveCents,
  /**
   * El texto libre. Sin destino es el motivo (obligatorio, como siempre). Con destino es la nota
   * (el N.º de factura o remito), o el nombre del proveedor que no está en la lista.
   */
  reason: z.string().trim().max(200).nullish(),
  /** Para qué sale: un proveedor, un adelanto, horas extra, el sueldo. Vacío = texto libre. */
  purpose: z.enum(CASH_PURPOSES).nullish(),
  /** El proveedor de la lista de Administración. */
  partyId: id.nullish(),
  /** A quién del equipo se le paga. */
  employeeId: id.nullish(),
  /** Qué fechas cubre el pago de un sueldo (`yyyy-MM-dd`). */
  periodFrom: isoDay.nullish(),
  periodTo: isoDay.nullish(),
  /** Ruta de la foto del comprobante dentro del bucket, bajo la carpeta del bar. */
  photoPath: z.string().trim().max(300).nullish(),
  /**
   * Horas extra: cuántas horas fueron (audios de un socio, 14/12/2026). Con ellas, el retiro queda también en Horas
   * extra (`acc_overtime_save` con el turno), que es lo que los socios controlan cada mes.
   */
  hours: z.number().positive().max(24).nullish(),
  idempotencyKey,
})
export type CashMovementInput = z.input<typeof cashMovementSchema>

/**
 * ¿El retiro con horas no pudo ir por Horas extra y se anota como siempre (sin horas)? Cuando quien saca plata no carga
 * horas extra (su rol no lo tiene), cuando la base todavía no tiene la función (la app sale antes que la migración), o
 * en el carril de práctica (sus retiros no llegan a Administración).
 */
function overtimeFallsBack(error: {
  code?: string | null
  message?: string | null
  details?: string | null
}): boolean {
  const code = error.code ?? ''
  if (code === '42501' || code === 'PGRST202' || code === '42883') return true
  return /invalid_payload/.test(error.message ?? '') && /shift_id/.test(error.details ?? '')
}

/**
 * Plata que entra o sale del cajón sin ser un cobro (sacar para pagar el hielo, sumar cambio). Al
 * sacar se puede decir para qué: a qué proveedor, o a quién del equipo (adelanto, horas extra,
 * sueldo). Queda anotado para que Administración lo levante (`pos_cash_move`).
 */
export async function cashMovement(
  slug: string,
  input: CashMovementInput,
): Promise<ActionResult<CashMovementResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = cashMovementSchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data
  const purpose = data.purpose ?? null
  const text = data.reason?.trim() || null
  // Las mismas reglas que la base, para avisar sin hacer el viaje.
  const problem = moveProblem({ ...data, purpose, reason: text })
  if (problem)
    return { ok: false, message: toCashError({ message: problem }).message, code: problem }

  // Horas extra con sus horas: el retiro y el renglón de Horas extra juntos, en una sola vuelta a la base.
  let overtime: CashMovementResult | null = null
  const hours = purpose === 'overtime' && data.kind === 'out' ? (data.hours ?? null) : null
  if (hours !== null && data.employeeId) {
    const { data: saved, error } = await access.supabase.rpc('acc_overtime_save', {
      p_tenant_id: access.tenantId,
      p_entry: {
        employee_id: data.employeeId,
        hours,
        amount_cents: data.amountCents,
        note: text,
        shift_id: data.shiftId,
        idempotency_key: data.idempotencyKey,
      },
    })
    if (!error) {
      const row = (saved ?? {}) as { movement_id?: unknown; duplicate?: unknown }
      // Con el turno, la base siempre anota el retiro: si no vino, no se sigue por otro lado (sacaría dos veces).
      if (typeof row.movement_id !== 'string') {
        console.error('[pos.acc_overtime_save]', 'sin retiro')
        return {
          ok: false,
          message:
            'No pude confirmar el retiro. Mirá la cinta de la caja antes de volver a anotarlo.',
          code: 'unknown',
        }
      }
      overtime = { movement_id: row.movement_id, duplicate: row.duplicate === true, overtime: true }
    } else if (!overtimeFallsBack(error)) {
      const parsed = toCashError(error)
      if (parsed.code === 'unknown')
        console.error('[pos.acc_overtime_save]', error.code, error.message)
      return { ok: false, message: parsed.message, code: parsed.code }
    }
  }

  const result: { ok: true; data: CashMovementResult } | Denied = overtime
    ? { ok: true, data: overtime }
    : await call<CashMovementResult>(access, 'pos_cash_move', {
        p_shift_id: data.shiftId,
        p_kind: data.kind,
        p_amount_cents: data.amountCents,
        p_reason: text,
        p_purpose: purpose,
        p_party_id: data.partyId ?? null,
        p_employee_id: data.employeeId ?? null,
        p_period_from: data.periodFrom ?? null,
        p_period_to: data.periodTo ?? null,
        p_photo_path: data.photoPath || null,
        p_idempotency_key: data.idempotencyKey,
      })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: data.kind === 'out' ? 'pos.cash_out' : 'pos.cash_in',
      entity: 'pos_cash_movement',
      entityId: result.data.movement_id,
      payload: {
        shift_id: data.shiftId,
        amount_cents: data.amountCents,
        // Con destino el texto puede traer el nombre de una persona o de un proveedor: en el
        // registro van solo el destino y los ids.
        ...(purpose === null
          ? { reason: text }
          : {
              purpose,
              party_id: data.partyId ?? null,
              employee_id: data.employeeId ?? null,
              period_from: data.periodFrom ?? null,
              period_to: data.periodTo ?? null,
              has_note: text !== null,
              ...(overtime && hours !== null ? { hours } : {}),
            }),
        has_photo: Boolean(data.photoPath),
      },
    })
  }
  return { ok: true, data: result.data }
}

/**
 * A quién se le puede pagar desde el cajón: los proveedores y el equipo, SOLO nombres. La pide la hoja
 * de «Sacar plata» al abrirse. Si el bar no usa Administración, las dos listas vienen vacías.
 */
export async function cashTargets(
  slug: string,
  branchId: string,
): Promise<ActionResult<CashTargets>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = id.safeParse(branchId)
  if (!parsed.success) return invalid
  const result = await call<unknown>(access, 'pos_cash_targets', { p_branch_id: parsed.data })
  if (!result.ok) return result
  return { ok: true, data: parseCashTargets(result.data) }
}

export async function voidCashMovement(
  slug: string,
  movementId: string,
  why: string,
): Promise<ActionResult<CashMovementResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = z.object({ movementId: id, why: reason }).safeParse({ movementId, why })
  if (!parsed.success) {
    return id.safeParse(movementId).success
      ? { ok: false, message: 'Contame por qué se anula.', code: 'reason_required' }
      : invalid
  }
  const result = await call<CashMovementResult>(access, 'pos_void_cash_movement', {
    p_movement_id: parsed.data.movementId,
    p_reason: parsed.data.why,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.cash_movement_voided',
      entity: 'pos_cash_movement',
      entityId: parsed.data.movementId,
      payload: { reason: parsed.data.why },
    })
  }
  return { ok: true, data: result.data }
}

const closeShiftSchema = z.object({
  shiftId: id,
  /** Lo contado, en centavos. Con conteo billete por billete, tiene que ser su suma. */
  countedCents: cents,
  breakdown: z
    .object({
      /** `value` en pesos. */
      bills: z
        .array(
          z.object({
            value: z.number().int().min(1).max(10_000_000),
            count: z.number().int().min(0).max(100_000),
          }),
        )
        .max(40),
      other_cents: cents.optional(),
    })
    .nullish(),
  /** Lo que queda de cambio para el turno que sigue. */
  leaveFloatCents: cents,
  note: z.string().trim().max(300).nullish(),
})
export type CloseShiftInput = z.input<typeof closeShiftSchema>

/**
 * Cerrar el turno: lo contado contra lo que tenía que haber. La pantalla pide el
 * conteo ANTES de mostrar el esperado; acá vuelve la diferencia y el resumen.
 */
export async function closeShift(
  slug: string,
  input: CloseShiftInput,
): Promise<ActionResult<CloseShiftResult | BlindCloseResult>> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  const parsed = closeShiftSchema.safeParse(input)
  if (!parsed.success) return invalid
  const data = parsed.data
  if (data.breakdown && countTotal(data.breakdown) !== data.countedCents) {
    return {
      ok: false,
      message: 'El conteo no suma el total: revisá los billetes.',
      code: 'count_mismatch',
    }
  }
  if (data.leaveFloatCents > data.countedCents) {
    return {
      ok: false,
      message: 'No podés dejar de cambio más de lo que contaste.',
      code: 'leave_float_invalid',
    }
  }

  const result = await call<CloseShiftResult>(access, 'pos_close_shift', {
    p_shift_id: data.shiftId,
    p_counted_cents: data.countedCents,
    p_breakdown: data.breakdown
      ? { bills: data.breakdown.bills, other_cents: data.breakdown.other_cents ?? 0 }
      : null,
    p_leave_float_cents: data.leaveFloatCents,
    p_note: data.note || null,
  })
  if (!result.ok) return result
  if (!result.data.already_closed) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.shift_closed',
      entity: 'pos_shift',
      entityId: data.shiftId,
      payload: {
        expected_cash_cents: result.data.expected_cash_cents,
        counted_cash_cents: result.data.counted_cash_cents,
        difference_cents: result.data.difference_cents,
        leave_float_cents: result.data.leave_float_cents,
        sales_cents: result.data.summary.sales_cents,
        blind: !access.numbers,
      },
    })
    // El resumen les llega a los socios por mail, armado por el sistema: quien cierra no lo redacta
    // ni lo reenvía. Va por la cola (lo manda el despachador, con reintentos): si la cola falla, el
    // turno ya quedó cerrado y el resumen sigue en la caja para los socios.
    try {
      await enqueueJob({
        tenantId: access.tenantId,
        kind: SHIFT_CLOSED_JOB,
        payload: { shift_id: data.shiftId },
        maxAttempts: 4,
      })
    } catch (error) {
      console.error(
        '[pos.shift_closed.notice]',
        error instanceof Error ? error.message : 'no se pudo encolar',
      )
    }
  }
  // Quien no es socio recibe solo lo que dice su ticket: el resumen les llega a los socios.
  if (access.numbers) return { ok: true, data: result.data }
  return { ok: true, data: blindCloseResult(result.data) }
}

/**
 * El comprobante del cierre, por la comandera de la red: el mismo camino que la cuenta de una mesa
 * (`sendBillToComandera`). Hasta el 18/12/2026 salía solo por la impresora de la compu: en el Cerro no hay
 * ninguna enchufada, así que se cerraba el turno y el papel para firmar no salía por ningún lado.
 *
 * El navegador manda solo QUÉ turno: el papel se arma acá con lo que dice la base, y es siempre el ticket (lo cobrado
 * por cada medio, lo contado, lo que queda y lo que se retira), nunca el resumen. El canal de las comanderas lo escuchan
 * todas las pantallas del salón, también las de quien cierra a ciegas: por ahí no va cuánto tenía que haber ni la
 * diferencia. Quien no es socio imprime solo el turno que cerró.
 */
export async function sendCloseToComandera(slug: string, shiftId: string): Promise<ActionResult> {
  const access = await authorize(slug, 'cash')
  if (isDenied(access)) return access
  if (!id.safeParse(shiftId).success) return invalid
  const notFound = {
    ok: false,
    message: 'No encontré ese turno cerrado.',
    code: 'not_found',
  } as const
  const { data, error } = await access.supabase
    .from('pos_shifts')
    .select(
      'id, branch_id, register_id, service_day, label, is_practice, closed_at, closed_by, closed_by_name, counted_cash_cents, leave_float_cents, summary',
    )
    .eq('id', shiftId)
    .eq('tenant_id', access.tenantId)
    .eq('status', 'closed')
    .maybeSingle()
  const row = data as ClosedShiftRow | null
  if (error || !row?.branch_id) return notFound
  if (!access.numbers && row.closed_by !== access.userId) {
    return { ok: false, message: 'Ese turno lo cerró otra persona.', code: 'forbidden' }
  }
  const [branch, registers] = await Promise.all([
    access.supabase
      .from('branches')
      .select('name')
      .eq('id', row.branch_id)
      .eq('tenant_id', access.tenantId)
      .maybeSingle(),
    access.supabase
      .from('pos_registers')
      .select('id, name')
      .eq('branch_id', row.branch_id)
      .eq('tenant_id', access.tenantId)
      .eq('active', true),
  ])
  if (branch.error || !branch.data) return notFound
  const registerList = (registers.data ?? []) as Array<{ id: string; name: string }>
  const doc = closedShiftSlip(
    {
      register: registerList.find((register) => register.id === row.register_id)?.name ?? 'Caja',
      label: row.label,
      service_day: row.service_day,
      closed_at: row.closed_at,
      closed_by_name: row.closed_by_name,
      takings: shiftTakings(row.summary),
      countedCents: Number(row.counted_cash_cents ?? 0),
      leaveFloatCents: Number(row.leave_float_cents ?? 0),
    },
    {
      barName: access.barName,
      branchName: (branch.data as { name: string }).name,
      registersCount: Math.max(1, registerList.length),
      timeZone: access.timeZone,
      printedAt: Date.now(),
      practice: row.is_practice,
    },
  )
  try {
    const sent = await sendDocToComandera(row.branch_id, doc)
    if (!sent) throw new Error('broadcast')
    return { ok: true }
  } catch (cause) {
    console.error('[pos.print.close]', cause instanceof Error ? cause.message : 'unknown')
    return {
      ok: false,
      message: 'No pude mandar el cierre a la comandera.',
      code: 'unavailable',
    }
  }
}

type ClosedShiftRow = {
  branch_id: string | null
  register_id: string | null
  service_day: string
  label: string
  is_practice: boolean
  closed_at: string | null
  closed_by: string | null
  closed_by_name: string | null
  counted_cash_cents: number | null
  leave_float_cents: number | null
  /** La foto que quedó al cerrar: de acá salen solo los medios de pago. */
  summary: ShiftSummary | null
}
