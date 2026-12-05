'use server'

import type { SupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import {
  BRANCH_COOKIE_MAX_AGE,
  nextBranchCookie,
  parseBranchCookie,
  serializeBranchCookie,
} from '@/lib/branches/cookie'
import { isFeatureEnabled } from '@/lib/platform/features'
import { restoreReleasedReservation } from '@/lib/salon/open-account'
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
import type { Bill } from './cash/types'
import type { CounterBoard } from './counter/types'
import { toPosError } from './errors'
import { broadcastToBranch } from './print/broadcast'
import { parsePrintDoc } from './print/doc'
import {
  branchCookieName,
  getCounterBoard,
  getFloorSnapshot,
  getKitchenQueue,
  getPaperQueue,
  getPosMenu,
  getSessionDetail,
} from './queries'
import type { FloorSnapshot, KitchenQueue, PosMenu, SessionDetail } from './types'

/**
 * Acciones del punto de venta. Todas hacen lo mismo en el mismo orden:
 *   1. quién sos y si tu rol puede (y si el bar tiene el punto de venta prendido);
 *   2. validar lo que llega;
 *   3. una RPC `pos_*`, que vuelve a chequear el rol contra el bar DE LA FILA y
 *      avisa en vivo a las demás pantallas;
 *   4. un mensaje que se pueda resolver si algo falla.
 * No revalidan rutas: cada pantalla vuelve a leer cuando le llega el aviso en vivo.
 */

type Ok<T> = T extends undefined ? { ok: true } : { ok: true; data: T }
export type ActionResult<T = undefined> = Ok<T> | { ok: false; message: string; code: string }

type Access = { tenantId: string; role: TenantRole; userId: string; supabase: SupabaseClient }

/**
 * Lo que pide cada cosa, igual que las RPC `pos_*` (`private.pos_require_role`): mirar el salón es de quien atiende y de la
 * cocina; avanzar comandas también (el mozo, en el bar sin pantalla de cocina).
 */
const VIEW: AccessNeed = ['floor', 'kitchen']
const KITCHEN: AccessNeed = ['kitchen', 'floor']

async function authorize(
  slug: string,
  need: AccessNeed,
): Promise<Access | { ok: false; message: string; code: string }> {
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
      role: access.role,
      userId: access.user.id,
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

function isDenied(
  access: Access | { ok: false },
): access is { ok: false; message: string; code: string } {
  return 'ok' in access
}

async function call<T>(
  access: Access,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: T } | { ok: false; message: string; code: string }> {
  const { data, error } = await access.supabase.rpc(fn, args)
  if (error) {
    const parsed = toPosError(error)
    if (parsed.code === 'unknown') console.error(`[pos.${fn}]`, error.code, error.message)
    return { ok: false, message: parsed.message, code: parsed.code }
  }
  return { ok: true, data: data as T }
}

const invalid = { ok: false as const, message: 'Faltan datos o hay alguno mal.', code: 'invalid' }

const id = z.uuid()

/**
 * La cuenta en papel por la comandera de la red (la de la barra), en vez de la impresora de esta compu.
 * El programa «HUB Impresoras» la recibe por el canal en vivo de la sucursal y la imprime de a un tique,
 * en la fila de esa impresora. Si el programa no está andando, la cuenta no sale: la pantalla lo dice como
 * «mandada», no «impresa».
 */
export async function sendBillToComandera(
  slug: string,
  sessionId: string,
  doc: unknown,
): Promise<ActionResult> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  const parsed = parsePrintDoc(doc)
  if (!parsed) return { ok: false, message: 'La cuenta no se pudo armar.', code: 'invalid' }
  // La mesa tiene que ser del bar de quien manda (la política de la tabla lo asegura).
  const { data: session, error } = await access.supabase
    .from('table_sessions')
    .select('id, branch_id, tenant_id')
    .eq('id', sessionId)
    .eq('tenant_id', access.tenantId)
    .maybeSingle()
  if (error || !session?.branch_id) {
    return { ok: false, message: 'No encontré esa mesa.', code: 'not_found' }
  }
  try {
    const sent = await broadcastToBranch(session.branch_id as string, 'print', {
      id: crypto.randomUUID(),
      kind: 'bill',
      doc: parsed,
    })
    if (!sent) throw new Error('broadcast')
    return { ok: true }
  } catch (cause) {
    console.error('[pos.print.bill]', cause instanceof Error ? cause.message : 'unknown')
    return {
      ok: false,
      message: 'No pude mandar la cuenta a la comandera.',
      code: 'unavailable',
    }
  }
}
const partySize = z.number().int().min(1).max(100)

// ─── Sucursal ───────────────────────────────────────────────────────────────

/** «¿Dónde trabajás hoy?»: queda guardado en este dispositivo por un año. */
export async function setActiveBranch(slug: string, branchId: string): Promise<ActionResult> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const { data } = await access.supabase
    .from('branches')
    .select('id')
    .eq('id', branchId)
    .eq('tenant_id', access.tenantId)
    .eq('active', true)
    .maybeSingle()
  if (!data) return { ok: false, message: 'No encontré esa sucursal.', code: 'branch_not_found' }
  // El dispositivo pasa a trabajar en esta sucursal; si el panel estaba mirando «Todas», sigue en «Todas».
  const store = await cookies()
  const name = branchCookieName(access.tenantId)
  const next = nextBranchCookie(parseBranchCookie(store.get(name)?.value), branchId, 'device')
  store.set(name, serializeBranchCookie(next), {
    path: '/',
    maxAge: BRANCH_COOKIE_MAX_AGE,
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  })
  return { ok: true }
}

// ─── Lecturas que las pantallas vuelven a pedir en vivo ─────────────────────

export async function refreshFloor(
  slug: string,
  branchId: string,
): Promise<ActionResult<FloorSnapshot>> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getFloorSnapshot(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

export async function refreshSession(
  slug: string,
  sessionId: string,
): Promise<ActionResult<SessionDetail>> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  const result = await getSessionDetail(sessionId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

export async function refreshMenu(slug: string, branchId: string): Promise<ActionResult<PosMenu>> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getPosMenu(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

export async function refreshKitchen(
  slug: string,
  branchId: string,
): Promise<ActionResult<KitchenQueue>> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getKitchenQueue(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

/** La cocina para la comandera de esta compu (`getPaperQueue`). */
export async function refreshPaperQueue(
  slug: string,
  branchId: string,
): Promise<ActionResult<KitchenQueue>> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getPaperQueue(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

// ─── La mesa ────────────────────────────────────────────────────────────────

const openTableSchema = z.object({
  tableId: id,
  partySize,
  reservationId: id.nullish(),
  customerId: id.nullish(),
  alias: z.string().trim().max(60).nullish(),
})
export type OpenTableInput = z.input<typeof openTableSchema>

export async function openTable(
  slug: string,
  input: OpenTableInput,
): Promise<ActionResult<{ sessionId: string; alreadyOpen: boolean }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = openTableSchema.safeParse(input)
  if (!parsed.success) return invalid

  const result = await call<{ session_id: string; already_open: boolean }>(
    access,
    'pos_open_table',
    {
      p_table_id: parsed.data.tableId,
      p_party_size: parsed.data.partySize,
      p_reservation_id: parsed.data.reservationId ?? null,
      p_customer_id: parsed.data.customerId ?? null,
      p_alias: parsed.data.alias || null,
      // Una mesa «de práctica» no llega a la caja ni a los reportes: no la decide el celular. Va apagado
      // hasta que el modo práctica sea de la sucursal y lo prenda el dueño (docs/features/pos.md).
      p_practice: false,
    },
  )
  if (!result.ok) return result

  if (!result.data.already_open) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_opened',
      entity: 'table_session',
      entityId: result.data.session_id,
      payload: {
        table_id: parsed.data.tableId,
        party_size: parsed.data.partySize,
        reservation_id: parsed.data.reservationId ?? null,
      },
    })
  }
  return {
    ok: true,
    data: { sessionId: result.data.session_id, alreadyOpen: result.data.already_open },
  }
}

/** A nombre de quién va una venta de mostrador (la cuenta la conecta con su sesión ya puesta). */
export async function renameSale(
  slug: string,
  sessionId: string,
  name: string,
): Promise<ActionResult> {
  return updateTable(slug, { sessionId, alias: name })
}

const updateTableSchema = z.object({
  sessionId: id,
  partySize: partySize.optional(),
  alias: z.string().trim().max(60).optional(),
  customerId: id.optional(),
  clearCustomer: z.boolean().optional(),
})

export async function updateTable(
  slug: string,
  input: z.input<typeof updateTableSchema>,
): Promise<ActionResult> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = updateTableSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call(access, 'pos_update_table', {
    p_session_id: parsed.data.sessionId,
    p_party_size: parsed.data.partySize ?? null,
    p_alias: parsed.data.alias ?? null,
    p_customer_id: parsed.data.customerId ?? null,
    p_clear_customer: parsed.data.clearCustomer ?? false,
  })
  if (!result.ok) return result
  // De quién es la mesa decide a quién le van los puntos al cobrar: queda quién lo cambió.
  if (parsed.data.customerId || parsed.data.clearCustomer) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_customer_changed',
      entity: 'table_session',
      entityId: parsed.data.sessionId,
      payload: {
        customer_id: parsed.data.clearCustomer ? null : (parsed.data.customerId ?? null),
        cleared: parsed.data.clearCustomer ?? false,
      },
    })
  }
  return { ok: true }
}

export async function moveTable(
  slug: string,
  sessionId: string,
  tableId: string,
): Promise<ActionResult<{ moved: boolean }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success || !id.safeParse(tableId).success) return invalid
  const result = await call<{ moved: boolean }>(access, 'pos_move_table', {
    p_session_id: sessionId,
    p_table_id: tableId,
  })
  if (!result.ok) return result
  if (result.data.moved) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_moved',
      entity: 'table_session',
      entityId: sessionId,
      payload: { to_table_id: tableId },
    })
  }
  return { ok: true, data: { moved: result.data.moved } }
}

export async function requestBill(
  slug: string,
  sessionId: string,
  on = true,
): Promise<ActionResult> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  // `on` llega del navegador: un texto «false» sería verdadero para la base.
  if (!id.safeParse(sessionId).success || typeof on !== 'boolean') return invalid
  const result = await call(access, 'pos_request_bill', { p_session_id: sessionId, p_on: on })
  return result.ok ? { ok: true } : result
}

/** Quién puede atender una mesa en esta sucursal: nombres y rol, para «Pasar la mesa». */
export type FloorTeamMember = { id: string; name: string; role: TenantRole }

export async function floorTeam(
  slug: string,
  branchId: string,
): Promise<ActionResult<FloorTeamMember[]>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await call<FloorTeamMember[]>(access, 'pos_floor_team', { p_branch_id: branchId })
  if (!result.ok) return result
  return { ok: true, data: Array.isArray(result.data) ? result.data : [] }
}

/**
 * Cambiar quién atiende una mesa. El encargado (dueño, caja, anfitriona) la pasa a quien haga falta, o
 * la deja sin nadie (`userId: null`). Un mozo toma una que no tiene a nadie o le pasa la suya a un
 * compañero; la de otro no la toca (lo decide la base: `pos_assign_waiter`).
 */
export async function assignWaiter(
  slug: string,
  sessionId: string,
  userId: string | null,
): Promise<ActionResult<{ waiterId: string | null; waiter: string | null }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success || (userId !== null && !id.safeParse(userId).success)) {
    return invalid
  }
  const result = await call<{
    waiter_id: string | null
    waiter: string | null
    previous_id: string | null
    changed: boolean
  }>(access, 'pos_assign_waiter', { p_session_id: sessionId, p_user_id: userId })
  if (!result.ok) return result
  if (result.data.changed) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_waiter_changed',
      entity: 'table_session',
      entityId: sessionId,
      payload: { waiter_id: result.data.waiter_id, previous_id: result.data.previous_id },
    })
  }
  return { ok: true, data: { waiterId: result.data.waiter_id, waiter: result.data.waiter } }
}

/**
 * Juntar dos mesas: todo lo de `fromSessionId` (lo pedido, lo cobrado, los descuentos) pasa a la
 * cuenta de `intoSessionId`, y la primera queda libre. No tiene vuelta: la pantalla pregunta antes.
 */
export async function mergeTables(
  slug: string,
  fromSessionId: string,
  intoSessionId: string,
): Promise<ActionResult<{ duplicate: boolean }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (
    !id.safeParse(fromSessionId).success ||
    !id.safeParse(intoSessionId).success ||
    fromSessionId === intoSessionId
  ) {
    return invalid
  }
  const result = await call<{ merged: boolean; duplicate: boolean }>(access, 'pos_merge_tables', {
    p_from: fromSessionId,
    p_into: intoSessionId,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.tables_merged',
      entity: 'table_session',
      entityId: intoSessionId,
      payload: { from_session_id: fromSessionId },
    })
  }
  return { ok: true, data: { duplicate: result.data.duplicate } }
}

/**
 * Liberar una mesa que se abrió por error. La base solo deja si no tiene nada vivo cargado ni
 * cobros: lo demás se da de baja o se cobra.
 */
export async function releaseTable(
  slug: string,
  sessionId: string,
): Promise<ActionResult<{ duplicate: boolean }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(sessionId).success) return invalid
  // Con qué reserva se abrió: al liberarla, la reserva vuelve a como estaba.
  const { data: opened } = await access.supabase
    .from('table_sessions')
    .select('reservation_id, opened_at, is_practice')
    .eq('tenant_id', access.tenantId)
    .eq('id', sessionId)
    .maybeSingle()
  const result = await call<{ released: boolean; duplicate: boolean }>(
    access,
    'pos_release_table',
    { p_session_id: sessionId },
  )
  if (!result.ok) return result
  if (!result.data.duplicate) {
    if (opened?.reservation_id && !opened.is_practice) {
      await restoreReleasedReservation(access.supabase, access.tenantId, {
        reservation_id: opened.reservation_id,
        opened_at: opened.opened_at,
      })
    }
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.table_released',
      entity: 'table_session',
      entityId: sessionId,
    })
  }
  return { ok: true, data: { duplicate: result.data.duplicate } }
}

/**
 * Prender o apagar el modo práctica de una sucursal (solo un dueño). Prendido dura hasta las 5 de la
 * mañana; al apagarlo, la base levanta las mesas de práctica que hayan quedado abiertas.
 */
export async function setPractice(
  slug: string,
  branchId: string,
  on: boolean,
): Promise<ActionResult<{ practiceUntil: string | null; cleared: number }>> {
  const access = await authorize(slug, 'owner')
  if (isDenied(access)) return access
  // `on` llega del navegador: un texto «false» sería verdadero para la base.
  if (!id.safeParse(branchId).success || typeof on !== 'boolean') return invalid
  const result = await call<{ practice_until: string | null; cleared: number }>(
    access,
    'pos_set_practice',
    { p_branch_id: branchId, p_on: on },
  )
  if (!result.ok) return result
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: on ? 'pos.practice_on' : 'pos.practice_off',
    entity: 'branch',
    entityId: branchId,
    payload: { until: result.data.practice_until, cleared: result.data.cleared },
  })
  return {
    ok: true,
    data: { practiceUntil: result.data.practice_until, cleared: result.data.cleared },
  }
}

// ─── Las tandas ─────────────────────────────────────────────────────────────

const orderItemsSchema = z
  .array(
    z.object({
      menu_item_id: id,
      quantity: z.number().int().min(1).max(99),
      option_ids: z.array(id).max(12).default([]),
      notes: z.string().trim().max(200).nullish(),
      /** Una promo con precio propio, con lo que se eligió para cada una. */
      promo: z
        .object({
          id,
          picks: z
            .array(
              z.object({
                part: z.number().int().min(0).max(5),
                menu_item_id: id,
                option_ids: z.array(id).max(12).default([]),
                notes: z.string().trim().max(200).nullish(),
              }),
            )
            .min(1)
            .max(36),
        })
        .optional(),
      /** Una vuelta de lo «libre» de una promo que la mesa ya tiene. */
      refill: z.object({ use: id }).optional(),
    }),
  )
  .min(1)
  .max(80)

/** Los renglones como los recibe la base (`pos_send_order`, `pos_counter_order`). */
function rpcItems(items: z.output<typeof orderItemsSchema>) {
  return items.map((item) =>
    item.promo
      ? {
          promo_id: item.promo.id,
          quantity: item.quantity,
          picks: item.promo.picks.map((pick) => ({ ...pick, notes: pick.notes || null })),
        }
      : {
          ...(item.refill ? { promo_use: item.refill.use } : {}),
          menu_item_id: item.menu_item_id,
          quantity: item.quantity,
          option_ids: item.option_ids,
          notes: item.notes || null,
        },
  )
}

const orderSchema = z.object({
  sessionId: id,
  items: orderItemsSchema,
  /** true = sale a cocina ahora; false = queda esperando («después»). */
  fire: z.boolean().default(true),
  course: z.number().int().min(1).max(9).default(1),
  /** Lo arma el celular una vez por pedido: reintentar sin señal nunca duplica. */
  idempotencyKey: z.string().trim().min(8).max(80),
})
export type SendOrderInput = z.input<typeof orderSchema>

export async function sendOrder(
  slug: string,
  input: SendOrderInput,
): Promise<
  ActionResult<{ ticketId: string; totalCents: number; fired: boolean; duplicate: boolean }>
> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = orderSchema.safeParse(input)
  if (!parsed.success) return invalid

  const result = await call<{
    ticket_id: string
    total_cents: number
    fired: boolean
    duplicate: boolean
  }>(access, 'pos_send_order', {
    p_session_id: parsed.data.sessionId,
    p_items: rpcItems(parsed.data.items),
    p_fire: parsed.data.fire,
    p_course: parsed.data.course,
    p_idempotency_key: parsed.data.idempotencyKey,
  })
  if (!result.ok) return result
  return {
    ok: true,
    data: {
      ticketId: result.data.ticket_id,
      totalCents: result.data.total_cents,
      fired: result.data.fired,
      duplicate: result.data.duplicate,
    },
  }
}

/** Marchar una tanda que estaba esperando. */
export async function fireTicket(slug: string, ticketId: string): Promise<ActionResult> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(ticketId).success) return invalid
  const result = await call(access, 'pos_fire_ticket', { p_ticket_id: ticketId })
  return result.ok ? { ok: true } : result
}

const servedSchema = z.object({
  sessionId: id,
  /** Sin productos = toda la mesa. */
  itemIds: z.array(id).max(200).optional(),
  /** false = servir también lo que cocina no marcó listo (bar sin pantalla de cocina). */
  onlyReady: z.boolean().default(true),
})

export async function markServed(
  slug: string,
  input: z.input<typeof servedSchema>,
): Promise<ActionResult<{ served: number }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = servedSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ served: number }>(access, 'pos_mark_served', {
    p_session_id: parsed.data.sessionId,
    p_item_ids: parsed.data.itemIds?.length ? parsed.data.itemIds : null,
    p_only_ready: parsed.data.onlyReady,
  })
  if (!result.ok) return result
  return { ok: true, data: { served: result.data.served } }
}

export async function cancelItem(
  slug: string,
  itemId: string,
  reason: string | null,
): Promise<ActionResult> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const cleaned = (reason ?? '').trim().slice(0, 200)
  if (!id.safeParse(itemId).success) return invalid
  const result = await call<{ duplicate: boolean }>(access, 'pos_cancel_item', {
    p_item_id: itemId,
    p_reason: cleaned || null,
  })
  if (!result.ok) return result
  if (!result.data.duplicate) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.item_cancelled',
      entity: 'ticket_item',
      entityId: itemId,
      payload: { reason: cleaned || null },
    })
  }
  return { ok: true }
}

// ─── Cocina ─────────────────────────────────────────────────────────────────

const moveSchema = z
  .object({
    /** Los renglones que se mueven (los de una comanda entera, o uno suelto). */
    itemIds: z.array(id).min(1).max(400),
    /** El paso al que van. */
    to: z.enum(['queued', 'preparing', 'ready']).optional(),
    /** La estación a la que pasan (lo que cambia de estación llega como nuevo). */
    stationId: id.optional(),
  })
  .refine((value) => value.to !== undefined || value.stationId !== undefined)

/**
 * El pase: avanzar, volver atrás o cambiar de estación los renglones de una comanda, en un solo viaje
 * (`pos_kitchen_move`). Es lo que usan las pantallas de cocina: una comanda es una mesa, puede traer
 * varias tandas, y así el mozo recibe UN aviso por estación y no uno por tanda.
 */
export async function kitchenMove(
  slug: string,
  input: z.input<typeof moveSchema>,
): Promise<ActionResult<{ moved: number }>> {
  const access = await authorize(slug, KITCHEN)
  if (isDenied(access)) return access
  const parsed = moveSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ moved: number; tickets: number }>(access, 'pos_kitchen_move', {
    p_item_ids: parsed.data.itemIds,
    p_to: parsed.data.to ?? null,
    p_station_id: parsed.data.stationId ?? null,
  })
  if (!result.ok) return result
  // Cambiar algo de estación es corregir a dónde salió un pedido: queda quién fue.
  if (parsed.data.stationId) {
    await logAudit({
      tenantId: access.tenantId,
      userId: access.userId,
      action: 'pos.kitchen_rerouted',
      entity: 'kitchen_station',
      entityId: parsed.data.stationId,
      payload: { items: parsed.data.itemIds.length, moved: result.data.moved },
    })
  }
  return { ok: true, data: { moved: result.data.moved } }
}

const callSchema = z.object({
  /** Las tandas de la mesa donde espera lo que se avisa. */
  ticketIds: z.array(id).min(1).max(50),
  /** La estación a la que se avisa (la pizzería, la barra). */
  stationId: id,
  /** Deshacer el aviso recién dado: lo que nadie empezó vuelve a esperar. */
  undo: z.boolean().optional(),
  /** El café de qué combos (los de la comanda que avisa). Vacío = lo de toda la tanda. */
  parentIds: z.array(id).max(400).optional(),
})

/**
 * «Preparar pizza» / «Preparar café» (pedido de Nacho, 28/11/2026): la cocina avisa a otra estación que
 * arranque lo que esperaba para salir junto con el resto. Ver `pos_kitchen_call`.
 */
export async function kitchenCall(
  slug: string,
  input: z.input<typeof callSchema>,
): Promise<ActionResult<{ called: number; parts: number }>> {
  const access = await authorize(slug, KITCHEN)
  if (isDenied(access)) return access
  const parsed = callSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ called: number; parts: number }>(access, 'pos_kitchen_call', {
    p_ticket_ids: parsed.data.ticketIds,
    p_station_id: parsed.data.stationId,
    p_undo: parsed.data.undo ?? false,
    p_parent_ids:
      parsed.data.parentIds && parsed.data.parentIds.length > 0 ? parsed.data.parentIds : null,
  })
  if (!result.ok) return result
  return { ok: true, data: { called: result.data.called, parts: result.data.parts } }
}

const companionMoveSchema = z.object({
  /** El café de los combos (`ticket_item_companions`), no renglones de la cuenta. */
  ids: z.array(id).min(1).max(400),
  to: z.enum(['queued', 'preparing', 'ready']),
})

/** El paso del café de un combo en la barra (en cola → en preparación → listo), como `kitchenMove`. */
export async function kitchenCompanionMove(
  slug: string,
  input: z.input<typeof companionMoveSchema>,
): Promise<ActionResult<{ moved: number }>> {
  const access = await authorize(slug, KITCHEN)
  if (isDenied(access)) return access
  const parsed = companionMoveSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ moved: number }>(access, 'pos_kitchen_companion_move', {
    p_ids: parsed.data.ids,
    p_to: parsed.data.to,
  })
  if (!result.ok) return result
  return { ok: true, data: { moved: result.data.moved } }
}

/** «Cocina lo vio»: una pantalla mostró estas tandas por primera vez. */
export async function kitchenSeen(slug: string, ticketIds: string[]): Promise<ActionResult> {
  const access = await authorize(slug, KITCHEN)
  if (isDenied(access)) return access
  const parsed = z.array(id).min(1).max(200).safeParse(ticketIds)
  if (!parsed.success) return invalid
  const result = await call(access, 'pos_kitchen_seen', { p_ticket_ids: parsed.data })
  return result.ok ? { ok: true } : result
}

// ─── El mostrador: vender sin mesa ──────────────────────────────────────────

export async function refreshCounter(
  slug: string,
  branchId: string,
): Promise<ActionResult<CounterBoard>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(branchId).success) return invalid
  const result = await getCounterBoard(branchId)
  if (!result.ok) return { ok: false, message: result.error.message, code: result.error.code }
  return { ok: true, data: result.data }
}

const counterSchema = z.object({
  branchId: id,
  /** El id con el que nace la venta: lo elige el dispositivo, así reintentar nunca abre dos. */
  saleId: id,
  items: orderItemsSchema,
  /** A nombre de quién, si hace falta llamarlo. */
  name: z.string().trim().max(60).nullish(),
  /** true = sale a cocina ya («Cobrar después»); false = sale sola cuando se cobra. */
  fire: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(8).max(80),
})
export type CounterOrderInput = z.input<typeof counterSchema>

/**
 * Arma una venta de mostrador (o la rehace, si todavía nadie pagó y nada salió a cocina) y devuelve su cuenta,
 * lista para cobrar.
 */
export async function counterOrder(
  slug: string,
  input: CounterOrderInput,
): Promise<ActionResult<{ sessionId: string; number: number | null; bill: Bill }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  const parsed = counterSchema.safeParse(input)
  if (!parsed.success) return invalid
  const result = await call<{ session_id: string; number: number | null; bill: Bill }>(
    access,
    'pos_counter_order',
    {
      p_branch_id: parsed.data.branchId,
      p_session_id: parsed.data.saleId,
      p_items: rpcItems(parsed.data.items),
      p_alias: parsed.data.name || null,
      p_fire: parsed.data.fire,
      p_idempotency_key: parsed.data.idempotencyKey,
    },
  )
  if (!result.ok) return saleError(result)
  return {
    ok: true,
    data: {
      sessionId: result.data.session_id,
      number: result.data.number,
      bill: result.data.bill,
    },
  }
}

/**
 * «Cobrar después» con una venta que ya está guardada tal como se ve: sale a preparar así. Rehacerla perdería los
 * descuentos que se le hayan puesto a un producto.
 */
export async function fireCounter(
  slug: string,
  saleId: string,
): Promise<ActionResult<{ number: number | null }>> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(saleId).success) return invalid
  const detail = await getSessionDetail(saleId)
  if (!detail.ok) {
    return saleError({ ok: false, message: detail.error.message, code: detail.error.code })
  }
  const { session, tickets } = detail.data
  if (session.kind !== 'quick') return saleError(gone('session_not_found'))
  if (session.status !== 'open') {
    return saleError(gone(session.status === 'abandoned' ? 'counter_gone' : 'session_not_open'))
  }
  for (const ticket of tickets) {
    if (ticket.fired_at !== null || ticket.status === 'cancelled') continue
    const fired = await call(access, 'pos_fire_ticket', { p_ticket_id: ticket.id })
    if (!fired.ok) return saleError(fired)
  }
  return { ok: true, data: { number: session.counter_number ?? null } }
}

/** «No la llevan»: una venta que no salió a cocina ni se cobró. */
export async function discardCounter(slug: string, saleId: string): Promise<ActionResult> {
  const access = await authorize(slug, 'floor')
  if (isDenied(access)) return access
  if (!id.safeParse(saleId).success) return invalid
  const result = await call(access, 'pos_counter_discard', { p_session_id: saleId })
  return result.ok ? { ok: true } : saleError(result)
}

const gone = (code: string) => ({
  ok: false as const,
  message: toPosError({ message: code }).message,
  code,
})

/** Los avisos de una cuenta hablan de «mesa»: acá no hay ninguna. */
function saleError(error: { ok: false; message: string; code: string }) {
  if (error.code === 'session_not_open') return { ...error, message: 'Esa venta ya se cerró.' }
  if (error.code === 'session_not_found') return { ...error, message: 'No encontré esa venta.' }
  return error
}

// ─── Carta ──────────────────────────────────────────────────────────────────

/** Agotado hoy en esta sucursal (se levanta solo al día siguiente). */
export async function setStockout(
  slug: string,
  branchId: string,
  menuItemId: string,
  on: boolean,
): Promise<ActionResult> {
  const access = await authorize(slug, VIEW)
  if (isDenied(access)) return access
  if (
    !id.safeParse(branchId).success ||
    !id.safeParse(menuItemId).success ||
    typeof on !== 'boolean'
  ) {
    return invalid
  }
  const result = await call(access, 'pos_set_stockout', {
    p_branch_id: branchId,
    p_menu_item_id: menuItemId,
    p_on: on,
  })
  if (!result.ok) return result
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: on ? 'pos.item_sold_out' : 'pos.item_back',
    entity: 'menu_item',
    entityId: menuItemId,
    payload: { branch_id: branchId },
  })
  return { ok: true }
}
