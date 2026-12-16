'use server'

import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { logAudit } from '@/lib/audit'
import {
  applyBranchFilter,
  type BranchFilter,
  branchErrorMessage,
  branchForWrite,
  clampBranchFilter,
} from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import type { BranchScope } from '@/lib/branches/types'
import { formatARS } from '@/lib/commissions/calculate'
import { payableUpperBound, resolveCommissionPeriod } from '@/lib/commissions/period'
import { findCustomerIdByPhone } from '@/lib/customers/phone-lookup'
import { tryNormalizePhone } from '@/lib/phone'
import { createClient } from '@/lib/supabase/server'
import {
  type AccessNeed,
  RoleRequiredError,
  requireNeed,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { CurrentUser } from '@/lib/tenant/current'
import type { Tenant, TenantRole } from '@/lib/tenant/types'
import {
  mergeProfileAlerts,
  parseServiceAlerts,
  personScopedAlerts,
  type ServiceAlert,
} from './alerts'
import { branchHasFloors } from './branch-scope'
import { isRealIsoDay, todayInCordoba } from './date-presets'
import { depositMethodForSave } from './deposit-method'
import {
  eventMenuSchema,
  menuHasChoices,
  parseEventMenu,
  removedInUse,
  resolveMenuChoices,
  usageByMenuId,
} from './event-menu'
import { getEventMenus, listTemplateMenuChoices } from './event-menu-queries'
import { resolveGuestPrice } from './guest-price'
import { getEventPriceOption } from './guest-price-queries'
import { eventDateMismatchCode, humanizeSalonError } from './humanize'
import { LAST_MANAGER_COOKIE_MAX_AGE, lastManagerCookieName } from './managers'
import { moveOpenAccount } from './open-account'
import { listUnpaidCommissionLedgerIds } from './queries'
import {
  actualGuestsSchema,
  bonusRuleSchema,
  bulkActualGuestsSchema,
  cakeOptionSchema,
  cancelReservationSchema,
  createSalonReservationSchema,
  idOnlySchema,
  managerSchema,
  markPaidRangeSchema,
  markPaidSchema,
  moveScheduledEventSchema,
  quickTemplateSchema,
  rateTierSchema,
  reservationTableLabelSchema,
  scheduledEventSchema,
  scheduledTemplateSchema,
  transitionStatusSchema,
  updateSalonReservationSchema,
  zoneCapacityDefaultsSchema,
  zoneCapacityOverrideSchema,
} from './schemas'
import { uniqueSlugFrom } from './slug-dedupe'
import type { SalonReservationStatus, SalonZone } from './types'

// ──────────────────────────────────────────────────────────
// Tipos comunes
// ──────────────────────────────────────────────────────────

export type ActionState =
  | { ok: true; message?: string; data?: Record<string, unknown> }
  | { ok: false; message: string; code?: string; field?: string }

// biome-ignore lint/suspicious/noExplicitAny: pending generated types
type SBAny = any

// ──────────────────────────────────────────────────────────
// Authorize helpers
// ──────────────────────────────────────────────────────────

// `user` viaja además de tenant/role porque hay mutaciones que tienen que
// asentar QUIÉN las hizo (la liquidación de comisiones es plata). Es un
// ensanchamiento del tipo: los consumidores que solo destructuran tenant/role
// siguen igual.
async function authorize(
  slug: string,
  need: AccessNeed,
): Promise<{ tenant: Tenant; role: TenantRole; user: CurrentUser } | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireNeed(access, need)
    return access
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    )
      return null
    throw error
  }
}

// Cargar una reserva y marcar lo que pasa con ella (llegó, mesa, cuántos fueron) es el mismo permiso desde el 01/12/2026
// («no le demos tanta vuelta a lo que es mozo, encargados»). Los nombres dicen qué hace cada action.
const STAFF: AccessNeed = 'reservations'
const OPERATORS: AccessNeed = 'reservations'
const TEMPLATE_EDITORS: AccessNeed = 'event_formats'
const OWNER_ONLY: AccessNeed = 'owner'

function noAccess(): ActionState {
  return { ok: false, message: 'No tenés permiso para esa acción.' }
}

function badInput(msg: string, field?: string): ActionState {
  return { ok: false, message: msg, field }
}

function asObject(input: FormData | Record<string, unknown>): Record<string, unknown> {
  if (input instanceof FormData) {
    const obj: Record<string, unknown> = {}
    for (const [key, value] of input.entries()) {
      // Si la key se repite (multi-select), convertirla en array
      if (key in obj) {
        const cur = obj[key]
        obj[key] = Array.isArray(cur) ? [...cur, value] : [cur, value]
      } else {
        obj[key] = value
      }
    }
    return obj
  }
  return input
}

// ──────────────────────────────────────────────────────────
// Helpers de reservas
// ──────────────────────────────────────────────────────────

/**
 * Primera fila de una RPC `returns table(...)`.
 *
 * PostgREST devuelve un array para esas funciones y un objeto para las que
 * devuelven un row compuesto: normalizamos acá para no repetir el ternario en
 * cada llamada.
 */
function firstRpcRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null
  return (data as T | null) ?? null
}

/**
 * ¿El error es "la función todavía no existe en esta base"?
 *
 * `set_reservation_table_label` nace con la migración 20260923130000. Si un
 * deploy lleva el código pero todavía no la migración, PostgREST contesta
 * `PGRST202` (no encuentra la función en el schema cache) y Postgres `42883`.
 * Sin esto el mozo veía "No pudimos completar la acción" y nadie podía saber
 * que lo que faltaba era aplicar la migración.
 */
function missingTableLabelRpc(error: { code?: string | null } | null): boolean {
  const code = error?.code ?? ''
  return code === 'PGRST202' || code === '42883'
}

/**
 * Marca al cliente como "adquirido por reserva".
 *
 * La pestaña Personas → Reservas filtra por `customers.acquisition_channel =
 * 'reservation'`, y ese canal solo se escribía cuando la reserva CREABA el
 * cliente. Si la reserva reusaba un cliente que ya existía (alta por QR del
 * club, walk-in, import), el canal quedaba en el viejo y el cliente nunca
 * aparecía ahí aunque tuviera reservas.
 *
 * Best-effort igual que el insert del cliente: si falla, la reserva se guarda
 * igual. Pero lo logueamos con contexto (sin PII: solo ids) — antes se tragaba
 * el error en silencio y por eso nadie vio el bug durante meses.
 */
async function markCustomerAcquiredByReservation(
  supabase: SBAny,
  tenantId: string,
  customerId: string,
): Promise<void> {
  const { data: current, error: readError } = await supabase
    .from('customers')
    .select('acquisition_channel')
    .eq('tenant_id', tenantId)
    .eq('id', customerId)
    .maybeSingle()

  if (readError) {
    console.error('[salon.reservation] no pudimos leer acquisition_channel', {
      tenantId,
      customerId,
      error: readError.message,
    })
    return
  }
  if (
    !current ||
    (current as { acquisition_channel: string | null }).acquisition_channel === 'reservation'
  ) {
    return
  }

  const { error: updateError } = await supabase
    .from('customers')
    .update({ acquisition_channel: 'reservation' })
    .eq('tenant_id', tenantId)
    .eq('id', customerId)

  if (updateError) {
    console.error('[salon.reservation] no pudimos marcar acquisition_channel=reservation', {
      tenantId,
      customerId,
      error: updateError.message,
    })
  }
}

/**
 * Sube a la ficha del cliente los avisos que son de la PERSONA (celíaca,
 * alérgica, vegana, movilidad reducida) — no los de la noche (silla de bebé).
 *
 * Es lo que hace que nadie tenga que acordarse de recargar "celíaca" en cada
 * reserva: el que la carga se entera una vez y el CRM lo recuerda. Aditivo a
 * propósito: desmarcar el chip en la reserva del viernes NO borra la ficha, o
 * un descuido dejaría sin aviso a las otras veinte reservas de esa persona.
 * Para sacarlo de verdad se edita la ficha.
 *
 * Best-effort, igual que el link del cliente: si falla, la reserva se guarda
 * igual con SUS avisos (que es lo que el mozo va a ver esa noche). Se loguea
 * sin PII: solo ids.
 */
async function syncCustomerServiceAlerts(
  supabase: SBAny,
  tenantId: string,
  customerId: string,
  alerts: ReadonlyArray<ServiceAlert> | undefined,
  userId: string,
): Promise<void> {
  const incoming = personScopedAlerts(alerts ?? [])
  if (incoming.length === 0) return

  const { data: current, error: readError } = await supabase
    .from('customers')
    .select('service_alerts')
    .eq('tenant_id', tenantId)
    .eq('id', customerId)
    .maybeSingle()

  if (readError || !current) {
    if (readError) {
      console.error('[salon.reservation] no pudimos leer service_alerts del cliente', {
        tenantId,
        customerId,
        error: readError.message,
      })
    }
    return
  }

  const merged = mergeProfileAlerts(
    (current as { service_alerts: unknown }).service_alerts,
    incoming,
  )
  const before = parseServiceAlerts((current as { service_alerts: unknown }).service_alerts)
  if (merged.length === before.length) return // ya los sabía

  const { error: updateError } = await supabase
    .from('customers')
    .update({ service_alerts: merged })
    .eq('tenant_id', tenantId)
    .eq('id', customerId)

  if (updateError) {
    console.error('[salon.reservation] no pudimos guardar los avisos en la ficha', {
      tenantId,
      customerId,
      error: updateError.message,
    })
    return
  }

  // Es un dato de salud y queda pegado a la persona: cuando aparezca el primer
  // "¿quién marcó a este señor como celíaco?" tiene que haber respuesta.
  // Guardamos las claves del aviso, nunca el nombre ni el teléfono.
  await logAudit({
    tenantId,
    userId,
    action: 'customer.service_alerts.updated',
    entity: 'customer',
    entityId: customerId,
    payload: { added: merged.filter((a) => !before.includes(a)), source: 'reservation' },
  })
}

/**
 * Chequea que el evento programado sea de este bar, de la MISMA fecha que la
 * reserva y de una sucursal que la persona ve. El trigger
 * `trg_validate_reservation_event_date` es la garantía dura de la fecha; esto lo
 * adelanta para devolver un error de campo (se pinta abajo del combo de evento)
 * en vez de una excepción cruda de Postgres.
 *
 * Con `expectedBranchId` (la sucursal que eligió el form), el evento tiene que
 * ser de esa sucursal: el disparador de la base pondría la reserva en la
 * sucursal del evento y la anfitriona vería su reserva aparecer en otro lado.
 *
 * Devuelve el `ActionState` de error (o `null` si está todo bien) y la sucursal
 * del evento (`null` si no se pudo leer).
 */
async function checkEventMatchesDate(
  supabase: SBAny,
  tenantId: string,
  eventId: string,
  reservationDate: string,
  branch: { scope: Pick<BranchScope, 'branches'>; expectedBranchId: string | null },
): Promise<{ state: ActionState | null; branchId: string | null }> {
  const { data, error } = await supabase
    .from('scheduled_events')
    .select('event_date, tenant_id, branch_id')
    .eq('id', eventId)
    .maybeSingle()

  if (error) {
    console.error('[salon.reservation] no pudimos validar la fecha del evento', {
      tenantId,
      eventId,
      error: error.message,
    })
    // Sin lectura no bloqueamos: el trigger sigue cubriendo el caso.
    return { state: null, branchId: null }
  }
  if (!data) {
    return {
      state: badInput(humanizeSalonError('reservation_event_not_found'), 'scheduled_event_id'),
      branchId: null,
    }
  }

  const row = data as { event_date: string; tenant_id: string; branch_id: string | null }
  if (row.tenant_id !== tenantId) {
    return {
      state: badInput(
        humanizeSalonError('reservation_event_tenant_mismatch'),
        'scheduled_event_id',
      ),
      branchId: null,
    }
  }
  if (row.event_date !== reservationDate) {
    return {
      state: badInput(
        humanizeSalonError(eventDateMismatchCode(row.event_date)),
        'scheduled_event_id',
      ),
      branchId: row.branch_id,
    }
  }
  if (row.branch_id && !branch.scope.branches.some((b) => b.id === row.branch_id)) {
    return {
      state: badInput('Ese evento es de una sucursal que no es tuya.', 'scheduled_event_id'),
      branchId: row.branch_id,
    }
  }
  if (branch.expectedBranchId && row.branch_id && row.branch_id !== branch.expectedBranchId) {
    return {
      state: badInput(
        'Ese evento es de otra sucursal. Elegí un evento de esta sucursal o cambiá la sucursal.',
        'scheduled_event_id',
      ),
      branchId: row.branch_id,
    }
  }
  return { state: null, branchId: row.branch_id }
}

/**
 * La sucursal de una reserva que se escribe (`branchForWrite`), o el error en castellano para el campo
 * «Sucursal» del form.
 */
function resolveWriteBranch(
  scope: BranchScope,
  requested: string | null | undefined,
): { ok: true; branchId: string } | { ok: false; state: ActionState } {
  try {
    return { ok: true, branchId: branchForWrite(scope, requested) }
  } catch (error) {
    const message = branchErrorMessage(error)
    if (message) return { ok: false, state: badInput(message, 'branch_id') }
    throw error
  }
}

/**
 * La planta que se guarda según la sucursal: en una sucursal sin plantas, ninguna (aunque el pedido traiga una);
 * en una con plantas, la pedida, la de «Sin definir» si es de evento, o el pedido de elegirla.
 */
function zoneForBranchWrite(
  scope: Pick<BranchScope, 'branches'>,
  branchId: string,
  zone: SalonZone | null,
  hasEvent: boolean,
): { ok: true; zone: SalonZone | null } | { ok: false; state: ActionState } {
  const branch = scope.branches.find((b) => b.id === branchId)
  if (branch && !branchHasFloors(branch)) return { ok: true, zone: null }
  if (zone) return { ok: true, zone }
  if (hasEvent) return { ok: true, zone: 'event_floating' }
  return { ok: false, state: badInput('Elegí en qué planta se sientan.', 'zone') }
}

/**
 * El sector del plano que se guarda (docs/reservas.md › «El sector del plano»):
 * - en una sucursal con plantas (Alta Córdoba), ninguno: ahí manda la planta;
 * - sin sector pedido, ninguno («A definir»: la reserva queda sin ubicar);
 * - uno pedido tiene que ser un sector del plano de ESA sucursal y de este bar. La base también lo exige (FK con la
 *   sucursal); acá se dice en castellano y en el campo. No hace falta que esté «para reservar»: una reserva vieja
 *   conserva el suyo aunque después lo apaguen.
 */
async function sectorForBranchWrite(
  supabase: SBAny,
  scope: Pick<BranchScope, 'branches'>,
  tenantId: string,
  branchId: string,
  areaId: string | null,
): Promise<{ ok: true; areaId: string | null } | { ok: false; state: ActionState }> {
  if (!areaId) return { ok: true, areaId: null }
  const branch = scope.branches.find((b) => b.id === branchId)
  if (branch && branchHasFloors(branch)) return { ok: true, areaId: null }
  const { data, error } = await supabase
    .from('floor_plan_areas')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('branch_id', branchId)
    .eq('id', areaId)
    .maybeSingle()
  if (error) return { ok: false, state: { ok: false, message: humanizeSalonError(error.message) } }
  if (!data) {
    return {
      ok: false,
      state: badInput('Ese sector no es del plano de esta sucursal. Elegí otro.', 'area_id'),
    }
  }
  return { ok: true, areaId }
}

/**
 * Guarda el sector donde se sientan los que llegaron (docs/reservas.md › «Al llegar»), con la misma regla que el alta:
 * un sector del plano de la sucursal de la reserva, y ninguno donde mandan las plantas. Devuelve lo que quedó, o
 * `null` si no se pudo: quien llama avisa, pero no deshace la llegada.
 */
async function saveArrivalSector(
  supabase: SBAny,
  scope: Pick<BranchScope, 'branches'>,
  tenantId: string,
  reservationId: string,
  areaId: string,
): Promise<{ row: Record<string, unknown> } | null> {
  const { data: current } = await supabase
    .from('salon_reservations')
    .select('branch_id')
    .eq('tenant_id', tenantId)
    .eq('id', reservationId)
    .maybeSingle()
  const branchId = (current as { branch_id: string | null } | null)?.branch_id
  if (!branchId) return null
  const sector = await sectorForBranchWrite(supabase, scope, tenantId, branchId, areaId)
  if (!sector.ok) return null
  if (!sector.areaId) return { row: {} }
  const { data, error } = await supabase
    .from('salon_reservations')
    .update({ area_id: sector.areaId })
    .eq('tenant_id', tenantId)
    .eq('id', reservationId)
    .select('area_id, updated_at')
    .maybeSingle()
  if (error || !data) return null
  return { row: data as Record<string, unknown> }
}

// ──────────────────────────────────────────────────────────
// Reservas — CRUD
// ──────────────────────────────────────────────────────────

export async function createSalonReservation(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = createSalonReservationSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  // 'hub_event' es un servicio legacy SIN tarifa de comisión: una reserva
  // guardada así cobraba 0 y el cupo por servicio la cuenta como cena igual.
  // Toda alta nueva que llegue con ese valor (un link viejo, un form cacheado)
  // se guarda como 'dinner'. Solo en el ALTA: editar una reserva legacy no le
  // cambia el servicio ni la comisión en silencio.
  const mealType = parsed.data.meal_type === 'hub_event' ? 'dinner' : parsed.data.meal_type

  const supabase = (await createClient()) as SBAny

  // Un customer_id que venga del form tiene que ser de ESTE bar (la FK no lo
  // garantiza). Si no lo es, se ignora y se sigue por teléfono.
  let customerId = parsed.data.customer_id ?? null
  if (customerId) {
    const { data: owned } = await supabase
      .from('customers')
      .select('id')
      .eq('tenant_id', access.tenant.id)
      .eq('id', customerId)
      .is('deleted_at', null)
      .maybeSingle()
    if (!owned) customerId = null
  }

  // Auto-link cliente existente si el phone matchea uno del tenant (con o sin el 9).
  if (!customerId && parsed.data.guest_phone) {
    customerId = await findCustomerIdByPhone(supabase, access.tenant.id, parsed.data.guest_phone)
  }

  // Si no existe el cliente, lo creamos desde la reserva (acquisition='reservation')
  // para que la gente que SOLO reservó aparezca en Personas → Reservas. Best-effort:
  // si falla (RLS/constraint), la reserva igual se crea con customer_id null.
  if (!customerId && parsed.data.guest_phone && parsed.data.guest_name?.trim()) {
    const parts = parsed.data.guest_name.trim().split(/\s+/)
    const firstName = parts[0] ?? parsed.data.guest_name.trim()
    const lastName = parts.slice(1).join(' ') || '—'
    const { data: created } = await supabase
      .from('customers')
      .insert({
        tenant_id: access.tenant.id,
        phone: parsed.data.guest_phone,
        first_name: firstName,
        last_name: lastName,
        source: 'manual',
        acquisition_channel: 'reservation',
      })
      .select('id')
      .maybeSingle()
    if (created) customerId = (created as { id: string }).id
  }

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // La sucursal (docs/features/sucursales.md): la que eligió el form. Si no mandó
  // ninguna (Tex, un pedido viejo), la del evento elegido o la que se está
  // mirando; en «Todas» sin evento hay que elegir. Nunca se guarda sin sucursal.
  const scope = await getBranchScope(slug)
  let branchId: string | null = null
  if (parsed.data.branch_id) {
    const chosen = resolveWriteBranch(scope, parsed.data.branch_id)
    if (!chosen.ok) return chosen.state
    branchId = chosen.branchId
  }

  // Reserva especial pidiendo un formato calendarizado (ej. Pizza Libre en una
  // recibida del martes sin pizza libre programada): aseguramos que exista
  // una scheduled_event ese día via helper SQL. Pisa cualquier scheduled_event_id
  // del input — la prioridad de las reservas especiales es el formato pedido.
  // La fecha se busca (y si no está, se crea) en la sucursal de la reserva.
  let scheduledEventIdFinal = parsed.data.scheduled_event_id ?? null
  const usesRequestedTemplate = Boolean(
    parsed.data.requested_template_id && parsed.data.kind !== 'normal',
  )
  if (usesRequestedTemplate && !branchId) {
    const fallback = resolveWriteBranch(scope, null)
    if (!fallback.ok) return fallback.state
    branchId = fallback.branchId
  }
  if (usesRequestedTemplate && parsed.data.requested_template_id) {
    const { data: ensuredId, error: ensureErr } = await supabase.rpc(
      'ensure_scheduled_event_for_template',
      {
        p_template_id: parsed.data.requested_template_id,
        p_event_date: parsed.data.reservation_date,
        p_starts_at_local: parsed.data.reservation_time_local,
        p_capacity: null,
        p_branch_id: branchId,
      },
    )
    if (ensureErr) {
      return { ok: false, message: humanizeSalonError(ensureErr.message), code: ensureErr.message }
    }
    scheduledEventIdFinal = ensuredId as string
  }

  if (scheduledEventIdFinal) {
    const check = await checkEventMatchesDate(
      supabase,
      access.tenant.id,
      scheduledEventIdFinal,
      parsed.data.reservation_date,
      { scope, expectedBranchId: branchId },
    )
    if (check.state) return check.state
    // Sin sucursal elegida, la reserva es de la sucursal de su evento.
    if (!branchId && check.branchId) branchId = check.branchId
  }
  if (!branchId) {
    const fallback = resolveWriteBranch(scope, null)
    if (!fallback.ok) return fallback.state
    branchId = fallback.branchId
  }

  const zone = zoneForBranchWrite(scope, branchId, parsed.data.zone, Boolean(scheduledEventIdFinal))
  if (!zone.ok) return zone.state
  const area = await sectorForBranchWrite(
    supabase,
    scope,
    access.tenant.id,
    branchId,
    parsed.data.area_id ?? null,
  )
  if (!area.ok) return area.state

  // El precio del cine (docs/reservas.md › «Precio del cine»): el de quien vuelve tiene que ser el de la película de
  // ESTA función. Solo se lee la película si pidieron ese precio.
  const guestPrice = resolveGuestPrice({
    requested: parsed.data.guest_price_cents,
    option:
      typeof parsed.data.guest_price_cents === 'number' && scheduledEventIdFinal
        ? await getEventPriceOption(supabase, access.tenant.id, scheduledEventIdFinal)
        : null,
    mode: 'create',
  })
  if (!guestPrice.ok) return badInput(guestPrice.message, 'guest_price_cents')

  // Qué come cada uno (docs/reservas.md › «El menú de cada comensal»): cada plato tiene que ser del menú del formato de
  // ESTE evento, y los nombres los pone el servidor. Solo se lee el menú si mandaron algo.
  let menuChoices: Awaited<ReturnType<typeof resolveMenuChoices>>
  try {
    menuChoices = resolveMenuChoices({
      requested: parsed.data.menu_choices,
      menu:
        parsed.data.menu_choices?.length && scheduledEventIdFinal
          ? ((await getEventMenus(supabase, access.tenant.id, [scheduledEventIdFinal])).get(
              scheduledEventIdFinal,
            )?.menu ?? null)
          : null,
      guests: parsed.data.estimated_guests,
      mode: 'create',
    })
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'No pudimos leer el menú.' }
  }
  if (!menuChoices.ok) return badInput(menuChoices.message, 'menu_choices')

  const depositMethod = depositMethodForSave(parsed.data.deposit_cents, parsed.data.deposit_method)
  const { data, error } = await supabase
    .from('salon_reservations')
    .insert({
      tenant_id: access.tenant.id,
      branch_id: branchId,
      customer_id: customerId,
      guest_name: parsed.data.guest_name,
      guest_phone: parsed.data.guest_phone ?? null,
      guest_email: parsed.data.guest_email ?? null,
      guest_instagram: parsed.data.guest_instagram ?? null,
      kind: parsed.data.kind,
      meal_type: mealType,
      reservation_date: parsed.data.reservation_date,
      reservation_time_local: parsed.data.reservation_time_local,
      reservation_end_time_local: parsed.data.reservation_end_time_local ?? null,
      zone: zone.zone,
      area_id: area.areaId,
      scheduled_event_id: scheduledEventIdFinal,
      estimated_guests: parsed.data.estimated_guests,
      cake_count: parsed.data.cake_count,
      // Elegir torta sin decir que traen torta deja a la cocina sin cantidad, y
      // la DB lo rechaza con un check. Manda `cake_count`: si es 0, no hay torta
      // y tampoco sabor — así "saqué la torta" limpia las dos cosas de una.
      cake_option_id: parsed.data.cake_count > 0 ? (parsed.data.cake_option_id ?? null) : null,
      champagne_count: parsed.data.champagne_count,
      deposit_cents: parsed.data.deposit_cents,
      // Con qué se cobró la seña. Solo viaja si hay algo que guardar (sin seña no hay medio).
      ...(depositMethod ? { deposit_method: depositMethod } : {}),
      // El precio de quien vuelve. El de siempre no viaja (la columna queda vacía).
      ...(guestPrice.value != null ? { guest_price_cents: guestPrice.value } : {}),
      // Sin nada elegido no viaja (la columna queda vacía: «a definir»).
      ...(menuChoices.value ? { menu_choices: menuChoices.value } : {}),
      origin: parsed.data.origin,
      primary_manager_id: parsed.data.primary_manager_id,
      assistant_manager_id: parsed.data.assistant_manager_id ?? null,
      comments: parsed.data.comments ?? null,
      service_alerts: parsed.data.service_alerts ?? [],
      highlight_comment: parsed.data.highlight_comment ?? false,
      created_by: user?.id ?? null,
    })
    .select('id')
    .single()

  if (error) return { ok: false, message: humanizeSalonError(error.message), code: error.message }

  const newId = (data as { id: string }).id

  // Recién ahora que la reserva existe: el cliente preexistente (elegido en el
  // combo o matcheado por teléfono) pasa a contarse como adquirido por reserva,
  // así aparece en Personas → Reservas. Va DESPUÉS del insert a propósito — si
  // se marcaba antes, una reserva rechazada (fecha que no coincide con el
  // evento) dejaba al cliente reetiquetado sin tener ninguna reserva.
  if (customerId) {
    await markCustomerAcquiredByReservation(supabase, access.tenant.id, customerId)
    await syncCustomerServiceAlerts(
      supabase,
      access.tenant.id,
      customerId,
      parsed.data.service_alerts,
      access.user.id,
    )
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: user?.id ?? null,
    action: 'salon_reservation.created',
    entity: 'salon_reservation',
    entityId: newId,
    payload: {
      kind: parsed.data.kind,
      meal_type: mealType,
      estimated_guests: parsed.data.estimated_guests,
      manager: parsed.data.primary_manager_id,
      origin: parsed.data.origin,
      branch_id: branchId,
      area_id: area.areaId,
      ...(guestPrice.value != null ? { guest_price_cents: guestPrice.value } : {}),
      ...(menuChoices.value ? { menu_choices: menuChoices.value } : {}),
    },
  })

  // Memoria del combo de gestores para la próxima carga en este dispositivo.
  // La escribe el server (httpOnly) y la lee /reservas/nuevo, así el default
  // llega resuelto en el HTML y no parpadea al hidratar.
  ;(await cookies()).set(lastManagerCookieName(slug), parsed.data.primary_manager_id, {
    path: '/',
    maxAge: LAST_MANAGER_COOKIE_MAX_AGE,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  // El calendario (mes y vista del día) cuenta el cupo por servicio con estas
  // mismas reservas: sin esto, al volver quedaba el número viejo.
  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true, message: 'Reserva creada.', data: { id: newId } }
}

export async function updateSalonReservation(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = updateSalonReservationSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const { id, ...patch } = parsed.data

  // La sucursal: solo cambia si el pedido la trae (el form completo). La edición
  // rápida y Tex no la mandan y no la tocan: con evento nuevo, la base la pone en
  // la del evento (disparador `salon_reservations_branch`).
  const scope = await getBranchScope(slug)
  let branchId: string | null = null
  if (patch.branch_id) {
    const chosen = resolveWriteBranch(scope, patch.branch_id)
    if (!chosen.ok) return chosen.state
    branchId = chosen.branchId
  }

  let eventBranchId: string | null = null
  if (patch.scheduled_event_id) {
    const check = await checkEventMatchesDate(
      supabase,
      access.tenant.id,
      patch.scheduled_event_id,
      patch.reservation_date,
      { scope, expectedBranchId: branchId },
    )
    if (check.state) return check.state
    eventBranchId = check.branchId
  }

  // Cómo está hoy la reserva: su sucursal, su evento, su sector y el precio pactado del cine.
  const { data: currentRow } = await supabase
    .from('salon_reservations')
    .select('branch_id, area_id, scheduled_event_id, guest_price_cents, menu_choices')
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .maybeSingle()
  const current = currentRow as {
    branch_id: string | null
    area_id: string | null
    scheduled_event_id: string | null
    guest_price_cents: number | null
    menu_choices: unknown
  } | null

  // El precio del cine: el de quien vuelve de ESTA función, o el que ya tenía si sigue en la misma. Si la reserva se va
  // de la función con la que se pactó, vuelve al de siempre (ver `resolveGuestPrice`).
  const guestPrice = resolveGuestPrice({
    requested: patch.guest_price_cents,
    option:
      typeof patch.guest_price_cents === 'number' && patch.scheduled_event_id
        ? await getEventPriceOption(supabase, access.tenant.id, patch.scheduled_event_id)
        : null,
    mode: 'update',
    current: current?.guest_price_cents ?? null,
    sameEvent: (patch.scheduled_event_id ?? null) === (current?.scheduled_event_id ?? null),
  })
  if (!guestPrice.ok) return badInput(guestPrice.message, 'guest_price_cents')

  // Qué come cada uno: lo que mandan tiene que ser del menú del evento con el que queda. Si no lo mandan (la edición
  // rápida, Tex) no se toca, salvo que la reserva se vaya a un evento de otro formato (o a ninguno): lo elegido era de
  // otro menú y se vacía. Un evento del mismo formato (la otra sucursal) tiene el mismo menú.
  const nextEventId = patch.scheduled_event_id ?? null
  const currentEventId = current?.scheduled_event_id ?? null
  const hadChoices = current?.menu_choices != null
  const needsMenu =
    (patch.menu_choices?.length ?? 0) > 0 || (hadChoices && nextEventId !== currentEventId)
  let menuChoices: Awaited<ReturnType<typeof resolveMenuChoices>>
  try {
    const menus = needsMenu
      ? await getEventMenus(
          supabase,
          access.tenant.id,
          [nextEventId, currentEventId].filter((e): e is string => Boolean(e)),
        )
      : null
    const nextInfo = nextEventId ? (menus?.get(nextEventId) ?? null) : null
    const currentInfo = currentEventId ? (menus?.get(currentEventId) ?? null) : null
    menuChoices = resolveMenuChoices({
      requested: patch.menu_choices,
      menu: nextInfo?.menu ?? null,
      guests: patch.estimated_guests,
      mode: 'update',
      sameMenu:
        nextEventId === currentEventId ||
        Boolean(nextInfo?.templateId && nextInfo.templateId === currentInfo?.templateId),
      hadChoices,
    })
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'No pudimos leer el menú.' }
  }
  if (!menuChoices.ok) return badInput(menuChoices.message, 'menu_choices')

  // La planta se acomoda a la sucursal de la reserva (sin plantas, ninguna):
  // la elegida en el pedido o, si no vino (la edición rápida, Tex), la que ya
  // tiene. Así una pantalla vieja no le pone planta a una reserva del Cerro.
  const zoneBranchId = branchId ?? current?.branch_id ?? null
  let zone: SalonZone | null = patch.zone
  if (zoneBranchId) {
    const fixed = zoneForBranchWrite(
      scope,
      zoneBranchId,
      patch.zone,
      Boolean(patch.scheduled_event_id),
    )
    if (!fixed.ok) return fixed.state
    zone = fixed.zone
  }

  // El sector del plano. La sucursal con la que queda la reserva: la elegida en el pedido, la del evento nuevo (la
  // base mueve la reserva con su evento) o la que ya tenía. Ausente ≠ vacío: la edición rápida de otra cosa y Tex no
  // lo mandan y no lo tocan; pero si la reserva cambia de sucursal, el sector que tenía era de la otra y se vacía.
  const eventChanged =
    Boolean(patch.scheduled_event_id) && patch.scheduled_event_id !== current?.scheduled_event_id
  const finalBranchId =
    branchId ?? (eventChanged && eventBranchId ? eventBranchId : (current?.branch_id ?? null))
  let areaPatch: { area_id: string | null } | null = null
  if (patch.area_id !== undefined) {
    if (finalBranchId) {
      const area = await sectorForBranchWrite(
        supabase,
        scope,
        access.tenant.id,
        finalBranchId,
        patch.area_id,
      )
      if (!area.ok) return area.state
      areaPatch = { area_id: area.areaId }
    } else {
      areaPatch = { area_id: null }
    }
  } else if (current?.area_id && finalBranchId && finalBranchId !== current.branch_id) {
    areaPatch = { area_id: null }
  }

  // El socio vinculado tiene que ser de ESTE bar: la FK no lo garantiza y un
  // id ajeno enlazaría (y acreditaría puntos de evento a) un cliente de otro
  // tenant.
  if (patch.customer_id) {
    const { data: owned } = await supabase
      .from('customers')
      .select('id')
      .eq('tenant_id', access.tenant.id)
      .eq('id', patch.customer_id)
      .is('deleted_at', null)
      .maybeSingle()
    if (!owned) return badInput('El cliente no pertenece a este bar.', 'customer_id')
  }

  // Si este cambio le pone otra mesa, la cuenta abierta va con ellos.
  if (patch.table_label) {
    const moved = await moveOpenAccount(
      supabase,
      { tenantId: access.tenant.id, userId: access.user.id },
      id,
      patch.table_label,
    )
    if (!moved.ok) return moved
  }

  // Solo las reservas de las sucursales que la persona ve (un dueño, todas).
  const { data: updatedRows, error } = await applyBranchFilter(
    supabase.from('salon_reservations').update({
      ...(branchId ? { branch_id: branchId } : {}),
      customer_id: patch.customer_id ?? null,
      guest_name: patch.guest_name,
      guest_phone: patch.guest_phone ?? null,
      guest_email: patch.guest_email ?? null,
      // Ausente ≠ vacío: una pantalla que edita otra cosa y no manda el
      // Instagram no tiene por qué borrarlo.
      ...(patch.guest_instagram !== undefined ? { guest_instagram: patch.guest_instagram } : {}),
      kind: patch.kind,
      meal_type: patch.meal_type,
      reservation_date: patch.reservation_date,
      reservation_time_local: patch.reservation_time_local,
      // Solo si el payload la trae. Ausente ≠ vacía: una edición parcial (el
      // quick-view mueve la hora o las personas) no tiene por qué borrar el fin.
      ...(patch.reservation_end_time_local !== undefined
        ? { reservation_end_time_local: patch.reservation_end_time_local }
        : {}),
      zone,
      ...(areaPatch ?? {}),
      scheduled_event_id: patch.scheduled_event_id ?? null,
      estimated_guests: patch.estimated_guests,
      // Ausente ≠ vacío, igual que los avisos y el horario de fin. El form de
      // edición valida con `createSalonReservationSchema`, que NO tiene este
      // campo, así que zod lo strippea del payload: con `?? null`, guardar
      // cualquier cambio de una reserva borraba la asistencia ya registrada y
      // volvía a facturarle al gestor por el estimado.
      ...(patch.actual_guests !== undefined ? { actual_guests: patch.actual_guests } : {}),
      cake_count: patch.cake_count,
      // Ausente ≠ vacío, igual que los avisos: el popup del listado manda un
      // payload completo cada vez que se mueve la hora, y sin esta guarda cada
      // toque borraría qué torta hay que hacer. Con `cake_count` en 0 se limpia
      // siempre (dejaron de traer torta ⇒ no hay sabor que guardar).
      ...(patch.cake_count === 0
        ? { cake_option_id: null }
        : patch.cake_option_id !== undefined
          ? { cake_option_id: patch.cake_option_id }
          : {}),
      champagne_count: patch.champagne_count,
      deposit_cents: patch.deposit_cents,
      // Ausente ≠ vacío, igual que la torta: una pantalla que edita otra cosa y no manda el medio no
      // lo borra. Si viene, manda el monto: sin seña no hay medio que guardar.
      ...(patch.deposit_method !== undefined
        ? { deposit_method: depositMethodForSave(patch.deposit_cents, patch.deposit_method) }
        : {}),
      // Ausente ≠ el de siempre: lo decide `resolveGuestPrice` (undefined = no se toca).
      ...(guestPrice.value !== undefined ? { guest_price_cents: guestPrice.value } : {}),
      // Ausente ≠ sin elegir: lo decide `resolveMenuChoices` (undefined = no se toca).
      ...(menuChoices.value !== undefined ? { menu_choices: menuChoices.value } : {}),
      origin: patch.origin,
      primary_manager_id: patch.primary_manager_id,
      assistant_manager_id: patch.assistant_manager_id ?? null,
      comments: patch.comments ?? null,
      // Ausente ≠ vacío, igual que el horario de fin: una edición parcial no
      // puede borrar el aviso de que la mesa es celíaca.
      ...(patch.service_alerts !== undefined ? { service_alerts: patch.service_alerts } : {}),
      ...(patch.highlight_comment !== undefined
        ? { highlight_comment: patch.highlight_comment }
        : {}),
      // Ausente ≠ vacío: la mesa se asigna en el servicio, desde la pantalla
      // operativa. Editar la reserva desde el form no tiene por qué borrarla.
      ...(patch.table_label !== undefined ? { table_label: patch.table_label } : {}),
    }),
    clampBranchFilter(null, scope),
  )
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .select('id')
  if (error) return { ok: false, message: humanizeSalonError(error.message) }
  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    return { ok: false, message: 'No encontramos esa reserva en tus sucursales.' }
  }

  // Re-vincular un cliente desde la edición cuenta igual que vincularlo al
  // crear: si no, la reserva queda linkeada pero el cliente sigue fuera de
  // Personas → Reservas.
  if (patch.customer_id) {
    await markCustomerAcquiredByReservation(supabase, access.tenant.id, patch.customer_id)
    await syncCustomerServiceAlerts(
      supabase,
      access.tenant.id,
      patch.customer_id,
      patch.service_alerts,
      access.user.id,
    )
  }

  // Si cambió gestor / actual_guests / meal_type, recalc.
  await supabase.rpc('recalc_reservation_commission', { p_reservation_id: id })

  const auditPayload = {
    ...(areaPatch && areaPatch.area_id !== (current?.area_id ?? null)
      ? { area_id: areaPatch.area_id }
      : {}),
    ...(guestPrice.value !== undefined && guestPrice.value !== (current?.guest_price_cents ?? null)
      ? { guest_price_cents: guestPrice.value }
      : {}),
    ...(menuChoices.value !== undefined &&
    JSON.stringify(menuChoices.value) !== JSON.stringify(current?.menu_choices ?? null)
      ? { menu_choices: menuChoices.value }
      : {}),
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'salon_reservation.updated',
    entity: 'salon_reservation',
    entityId: id,
    // El sector que quedó, el precio del cine y el menú, si este cambio los tocó (quién y a cuál).
    ...(Object.keys(auditPayload).length > 0 ? { payload: auditPayload } : {}),
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/reservas/${id}`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true, message: 'Reserva actualizada.' }
}

export async function cancelSalonReservation(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = cancelReservationSchema.safeParse(asObject(input))
  if (!parsed.success) return badInput('ID inválido')

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase
    .from('salon_reservations')
    .update({
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
      cancelled_reason: parsed.data.reason ?? null,
    })
    .eq('tenant_id', access.tenant.id)
    .eq('id', parsed.data.id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await supabase.rpc('recalc_reservation_commission', { p_reservation_id: parsed.data.id })

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'salon_reservation.cancelled',
    entity: 'salon_reservation',
    entityId: parsed.data.id,
    payload: { reason: parsed.data.reason ?? null },
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/eventos`)
  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true, message: 'Reserva cancelada.' }
}

// ──────────────────────────────────────────────────────────
// Reservas — transiciones operativas (waiter incluido)
// ──────────────────────────────────────────────────────────

export async function transitionStatus(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OPERATORS)
  if (!access) return noAccess()

  const parsed = transitionStatusSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }
  // Cancelar es decisión del cliente y tiene su propia action (STAFF, con
  // motivo): la máquina de estados del pase de lista no cancela.
  if (parsed.data.to === 'cancelled') {
    return badInput('Para cancelar usá "Cancelar reserva".', 'to')
  }

  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase.rpc('transition_reservation_status', {
    p_reservation_id: parsed.data.id,
    p_to: parsed.data.to,
    p_actual_guests: parsed.data.actual_guests ?? null,
  })
  if (error) return { ok: false, message: humanizeSalonError(error.message), code: error.message }

  let row = data as unknown as Record<string, unknown>
  let warning: string | undefined

  // La mesa viaja en el mismo gesto que "Llegó" (contar + ubicar es un solo
  // momento con la gente adelante). Va DESPUÉS de la transición y por su propia
  // RPC: la máquina de estados no tiene por qué saber de mesas, y el UPDATE
  // directo que había acá no servía para el mozo — la RLS `sr_staff_write` es
  // owner/cashier/host, así que al waiter le devolvía 0 filas en silencio y
  // siempre veía el aviso de abajo. Si este paso falla, la llegada ya quedó
  // registrada —que es lo que importa para la comisión— y se avisa.
  if (parsed.data.table_label !== undefined) {
    const { data: updated, error: tableError } = await supabase.rpc('set_reservation_table_label', {
      p_reservation_id: parsed.data.id,
      p_table_label: parsed.data.table_label,
      // El tenant del slug, no el de la fila (CLAUDE.md §4): quien es miembro de
      // dos bares no puede escribir en el otro mandando un id ajeno.
      p_tenant_id: access.tenant.id,
    })
    const tableRow = firstRpcRow<{ table_label: string | null }>(updated)
    if (tableError || !tableRow) {
      warning = missingTableLabelRpc(tableError)
        ? 'Se marcó la llegada, pero falta actualizar el sistema para guardar la mesa. Avisale al dueño.'
        : 'Se marcó la llegada, pero no pudimos guardar la mesa. Asignala de nuevo.'
    } else {
      row = { ...row, table_label: tableRow.table_label }
    }
  }
  // El sector va después y por su cuenta, por lo mismo que la mesa: la llegada ya quedó.
  if (parsed.data.area_id) {
    const saved = await saveArrivalSector(
      supabase,
      await getBranchScope(slug),
      access.tenant.id,
      parsed.data.id,
      parsed.data.area_id,
    )
    if (saved) row = { ...row, ...saved.row }
    else warning ??= 'Se marcó la llegada, pero no pudimos guardar el sector. Elegilo de nuevo.'
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: `salon_reservation.${parsed.data.to}`,
    entity: 'salon_reservation',
    entityId: parsed.data.id,
    payload: {
      actual_guests: parsed.data.actual_guests ?? null,
      ...(parsed.data.table_label !== undefined ? { table_label: parsed.data.table_label } : {}),
      ...(parsed.data.area_id ? { area_id: parsed.data.area_id } : {}),
    },
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/reservas/${parsed.data.id}`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true, message: warning, data: { row } }
}

// Wrappers cómodos para llamar desde botones
/**
 * Marca la llegada y, si se lo pasan, registra de una la cantidad real.
 *
 * El `actualGuests` es opcional porque no todos los caminos lo saben: el panel
 * de mozos ahora sí lo pregunta (es el único momento en que alguien tiene la
 * gente adelante), pero el tablero del dueño marca llegadas sueltas. Cuando no
 * viene, `actual_guests` queda en null — que significa "nadie contó", distinto
 * de "vinieron los que reservaron".
 */
export async function markArrived(
  slug: string,
  id: string,
  actualGuests?: number,
  tableLabel?: string | null,
  areaId?: string,
): Promise<ActionState> {
  return transitionStatus(slug, {
    id,
    to: 'arrived' as SalonReservationStatus,
    ...(typeof actualGuests === 'number' ? { actual_guests: actualGuests } : {}),
    ...(tableLabel !== undefined ? { table_label: tableLabel } : {}),
    ...(areaId ? { area_id: areaId } : {}),
  })
}
export async function markSeated(slug: string, id: string): Promise<ActionState> {
  return transitionStatus(slug, { id, to: 'seated' as SalonReservationStatus })
}
export async function markNoShow(slug: string, id: string): Promise<ActionState> {
  return transitionStatus(slug, { id, to: 'no_show' as SalonReservationStatus })
}
export async function markClosed(
  slug: string,
  id: string,
  actualGuests: number,
): Promise<ActionState> {
  return transitionStatus(slug, {
    id,
    to: 'closed' as SalonReservationStatus,
    actual_guests: actualGuests,
  })
}
export async function revertStatus(
  slug: string,
  id: string,
  to: SalonReservationStatus,
): Promise<ActionState> {
  return transitionStatus(slug, { id, to })
}

export async function updateActualGuests(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OPERATORS)
  if (!access) return noAccess()

  const parsed = actualGuestsSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase.rpc('update_reservation_actual_guests', {
    p_reservation_id: parsed.data.id,
    p_actual_guests: parsed.data.actual_guests,
  })
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'salon_reservation.actual_guests_updated',
    entity: 'salon_reservation',
    entityId: parsed.data.id,
    payload: { actual_guests: parsed.data.actual_guests },
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true }
}

/**
 * "Cerrar mesa" desde el tablero: en un bar llegó ≈ sentado, así que el dueño
 * ve UN botón. Como la RPC exige arrived → seated → closed, si la reserva está
 * en `arrived` se encadenan las dos transiciones acá, en el server, en vez de
 * pedirle al dueño que "siente" primero. La cantidad real viaja en el cierre
 * (es cuando se sabe de verdad).
 */
export async function closeTable(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OPERATORS)
  if (!access) return noAccess()

  const parsed = actualGuestsSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const { data: current, error: loadError } = await supabase
    .from('salon_reservations')
    .select('status')
    .eq('tenant_id', access.tenant.id)
    .eq('id', parsed.data.id)
    .maybeSingle()
  if (loadError) return { ok: false, message: humanizeSalonError(loadError.message) }
  if (!current) return { ok: false, message: 'La reserva no existe.' }

  const status = (current as { status: SalonReservationStatus }).status
  if (status === 'arrived') {
    const seated = await transitionStatus(slug, { id: parsed.data.id, to: 'seated' })
    if (!seated.ok) return seated
  } else if (status !== 'seated') {
    return { ok: false, message: 'Solo se cierra una mesa que ya llegó.' }
  }

  const closed = await transitionStatus(slug, {
    id: parsed.data.id,
    to: 'closed',
    actual_guests: parsed.data.actual_guests,
  })
  if (!closed.ok) return closed
  return { ok: true, message: 'Mesa cerrada.', data: closed.data }
}

/**
 * Asigna, cambia o quita la mesa de una reserva sin tocar nada más.
 *
 * Es la única edición "chica" que se hace decenas de veces por noche, así que
 * no pasa por `updateSalonReservation` (payload completo + recalc de comisión
 * por un dato que no afecta comisiones).
 *
 * Va por RPC `SECURITY DEFINER` y no por UPDATE directo porque desde el
 * 23/09/2026 la mesa también la carga el MOZO al sentar a la gente, y la RLS
 * `sr_staff_write` deja escribir solo a owner/cashier/host: al waiter el UPDATE
 * le devolvía 0 filas en silencio. Mismo camino que `transition_reservation_status`.
 */
export async function updateReservationTableLabel(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OPERATORS)
  if (!access) return noAccess()

  const parsed = reservationTableLabelSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const label = parsed.data.table_label ?? null
  const supabase = (await createClient()) as SBAny
  // La cuenta abierta va con ellos. Primero eso: si la mesa nueva está ocupada, no se guarda nada.
  const moved = await moveOpenAccount(
    supabase,
    { tenantId: access.tenant.id, userId: access.user.id },
    parsed.data.id,
    label,
  )
  if (!moved.ok) return moved
  // Después el sector: si no se puede, se dice antes de tocar la etiqueta.
  let sectorRow: Record<string, unknown> = {}
  if (parsed.data.area_id) {
    const saved = await saveArrivalSector(
      supabase,
      await getBranchScope(slug),
      access.tenant.id,
      parsed.data.id,
      parsed.data.area_id,
    )
    if (!saved) return { ok: false, message: 'No pudimos guardar el sector. Probá de nuevo.' }
    sectorRow = saved.row
  }
  const { data: rpcData, error } = await supabase.rpc('set_reservation_table_label', {
    p_reservation_id: parsed.data.id,
    p_table_label: label,
    // El tenant del slug, no el de la fila (CLAUDE.md §4).
    p_tenant_id: access.tenant.id,
  })
  if (error) {
    return {
      ok: false,
      message: missingTableLabelRpc(error)
        ? 'Falta actualizar el sistema para cargar la mesa desde acá. Avisale al dueño.'
        : humanizeSalonError(error.message),
      code: error.code ?? undefined,
    }
  }
  // La RPC levanta `reservation_not_found` / `forbidden` (los traduce
  // `humanizeSalonError`), así que acá siempre vuelve la fila; la guarda es por
  // si algún día devuelve vacío.
  const data = firstRpcRow<{ id: string; table_label: string | null; updated_at: string }>(rpcData)
  if (!data) return { ok: false, message: 'No pudimos guardar la mesa.' }

  const row = { ...sectorRow, ...(data as unknown as Record<string, unknown>) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'salon_reservation.table_assigned',
    entity: 'salon_reservation',
    entityId: parsed.data.id,
    payload: {
      table_label: label,
      ...(parsed.data.area_id ? { area_id: parsed.data.area_id } : {}),
    },
  })

  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/reservas/${parsed.data.id}`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  return {
    ok: true,
    message: label ? `Mesa ${label} asignada.` : 'Mesa quitada.',
    data: { row },
  }
}

/**
 * Vincula la reserva a un socio del club, creándolo si hace falta.
 *
 * Es el paso previo a acreditar puntos desde la pantalla operativa cuando la
 * reserva entró sin socio (cargada antes de que existiera el vínculo, o con un
 * teléfono que no matcheaba). Misma lógica que el alta de reserva: busca por
 * teléfono dentro del tenant y, si no existe, crea el cliente con
 * `acquisition_channel = 'reservation'` — pero acá SÍ se chequea el error del
 * insert, porque el usuario está esperando el resultado para seguir.
 */
export async function linkReservationCustomer(slug: string, id: string): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = idOnlySchema.safeParse({ id })
  if (!parsed.success) return badInput('Reserva inválida')

  const supabase = (await createClient()) as SBAny
  const { data: reservation, error: loadError } = await supabase
    .from('salon_reservations')
    .select('id, customer_id, guest_name, guest_phone, service_alerts')
    .eq('tenant_id', access.tenant.id)
    .eq('id', parsed.data.id)
    .maybeSingle()
  if (loadError) return { ok: false, message: humanizeSalonError(loadError.message) }
  if (!reservation) return { ok: false, message: 'La reserva no existe.' }

  const row = reservation as {
    id: string
    customer_id: string | null
    guest_name: string
    guest_phone: string | null
    service_alerts: ServiceAlert[] | null
  }

  const loadCustomer = async (customerId: string) => {
    // La pantalla necesita la ficha completa para seguir de una (saldo,
    // nivel): mismo select que el join de las reservas, así el estado local
    // queda igual que si hubiera venido del server.
    const { data: customerRow } = await supabase
      .from('customers')
      .select(
        'id, first_name, last_name, phone, service_alerts, points_balance, tier:loyalty_tiers!customers_current_tier_id_fkey(name, color)',
      )
      .eq('tenant_id', access.tenant.id)
      .eq('id', customerId)
      .maybeSingle()
    const tierRaw = (customerRow as { tier?: unknown } | null)?.tier
    return customerRow
      ? {
          ...(customerRow as Record<string, unknown>),
          tier: Array.isArray(tierRaw) ? (tierRaw[0] ?? null) : (tierRaw ?? null),
        }
      : null
  }

  if (row.customer_id) {
    return {
      ok: true,
      message: 'La reserva ya está vinculada.',
      data: {
        customer_id: row.customer_id,
        created: false,
        customer: await loadCustomer(row.customer_id),
      },
    }
  }
  if (!row.guest_phone) {
    return {
      ok: false,
      message:
        'La reserva no tiene teléfono. Cargalo desde la edición completa o escaneá el QR del socio.',
      code: 'no_phone',
    }
  }

  // Reservas viejas pueden tener el teléfono sin normalizar: el índice único
  // de customers es sobre E.164, así que se compara y se guarda en E.164.
  const phone = tryNormalizePhone(row.guest_phone) ?? row.guest_phone
  // Con o sin el 9: las fichas viejas de reservas quedaron sin él.
  let customerId: string | null = await findCustomerIdByPhone(supabase, access.tenant.id, phone)

  let created = false
  if (!customerId) {
    const parts = row.guest_name.trim().split(/\s+/)
    const firstName = parts[0] ?? row.guest_name.trim()
    const lastName = parts.slice(1).join(' ') || '—'
    const { data: inserted, error: insertError } = await supabase
      .from('customers')
      .insert({
        tenant_id: access.tenant.id,
        phone,
        first_name: firstName,
        last_name: lastName,
        source: 'manual',
        acquisition_channel: 'reservation',
      })
      .select('id')
      .maybeSingle()
    if (insertError || !inserted) {
      return {
        ok: false,
        message: insertError
          ? humanizeSalonError(insertError.message)
          : 'No pudimos crear el socio. Probá de nuevo.',
      }
    }
    customerId = (inserted as { id: string }).id
    created = true
  }

  const { error: linkError } = await supabase
    .from('salon_reservations')
    .update({ customer_id: customerId })
    .eq('tenant_id', access.tenant.id)
    .eq('id', row.id)
  if (linkError) return { ok: false, message: humanizeSalonError(linkError.message) }

  await markCustomerAcquiredByReservation(supabase, access.tenant.id, customerId)
  await syncCustomerServiceAlerts(
    supabase,
    access.tenant.id,
    customerId,
    row.service_alerts ?? [],
    access.user.id,
  )

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: created ? 'customer.created' : 'salon_reservation.customer_linked',
    entity: created ? 'customer' : 'salon_reservation',
    entityId: created ? customerId : row.id,
    payload: created
      ? { source: 'reservation', reservation_id: row.id }
      : { customer_id: customerId },
  })

  const customer = await loadCustomer(customerId)

  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/reservas/${row.id}`)
  revalidatePath(`/${slug}/clientes`)
  return {
    ok: true,
    message: created ? 'Socio creado y vinculado.' : 'Reserva vinculada al socio.',
    data: { customer_id: customerId, created, customer },
  }
}

/**
 * Guarda de una pasada la asistencia real de varias reservas: es el "Pasar
 * lista" del cierre de la noche.
 *
 * Una reserva en `pending` además pasa a `arrived`: si alguien anota que
 * vinieron 18, vinieron, y dejarla en "pendiente" haría que el registro se
 * contradiga solo. Marcarlas una por una y después contar era justo la fricción
 * que dejó 111 de 137 reservas sin registrar.
 *
 * No mueve comisiones: desde 20260903124825 la liquidación se calcula sobre
 * `estimated_guests`. Ver esa migración para el porqué — en dos palabras, quien
 * escribe el número no puede ser quien lo paga.
 *
 * Va fila por fila y NO aborta al primer error: en un cierre de noche, que se
 * caiga todo el guardado porque una reserva se canceló mientras tanto sería
 * peor que guardar 19 de 20 y decir cuál falló. Devuelve el conteo y los ids
 * que no entraron.
 */
export async function bulkUpdateActualGuests(
  slug: string,
  input: Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OPERATORS)
  if (!access) return noAccess()

  const parsed = bulkActualGuestsSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny

  // Estados actuales en UNA lectura: decide por fila si hay que transicionar a
  // 'arrived' o solo corregir el número. Pedirlos de a uno serían N hops.
  const ids = parsed.data.entries.map((e) => e.id)
  const { data: rows, error: readError } = await supabase
    .from('salon_reservations')
    .select('id, status')
    .eq('tenant_id', access.tenant.id)
    .in('id', ids)
  if (readError) return { ok: false, message: humanizeSalonError(readError.message) }

  const statusById = new Map(
    ((rows ?? []) as Array<{ id: string; status: SalonReservationStatus }>).map((r) => [
      r.id,
      r.status,
    ]),
  )

  let saved = 0
  const failed: string[] = []

  for (const entry of parsed.data.entries) {
    const status = statusById.get(entry.id)
    // No está en este tenant, o se canceló mientras pasaban lista.
    if (!status || status === 'cancelled' || status === 'no_show') {
      failed.push(entry.id)
      continue
    }

    const { error } =
      status === 'pending'
        ? await supabase.rpc('transition_reservation_status', {
            p_reservation_id: entry.id,
            p_to: 'arrived',
            p_actual_guests: entry.actual_guests,
          })
        : await supabase.rpc('update_reservation_actual_guests', {
            p_reservation_id: entry.id,
            p_actual_guests: entry.actual_guests,
          })

    if (error) {
      console.error('[salon.reservation] pasar lista: fila que falló', {
        tenantId: access.tenant.id,
        reservationId: entry.id,
        error: error.message,
      })
      failed.push(entry.id)
    } else {
      saved += 1
    }
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'salon_reservation.attendance_roll_call',
    entity: 'salon_reservation',
    entityId: null,
    payload: { saved, failed: failed.length },
  })

  revalidatePath(`/${slug}/reservas`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  revalidatePath(`/${slug}/operativo`)
  revalidatePath(`/${slug}/eventos/programados`)

  if (saved === 0) {
    return { ok: false, message: 'No pudimos guardar ninguna. Recargá y probá de nuevo.' }
  }
  return {
    ok: true,
    message:
      failed.length === 0
        ? `Asistencia guardada en ${saved} ${saved === 1 ? 'reserva' : 'reservas'}.`
        : `Guardamos ${saved}. ${failed.length} quedaron afuera (cancelada o modificada mientras tanto).`,
    data: { saved, failed },
  }
}

// ──────────────────────────────────────────────────────────
// Eventos programados + templates
// ──────────────────────────────────────────────────────────

export async function upsertScheduledEvent(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = scheduledEventSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny

  // Grupo privado (02/10). En el alta, si el pedido no lo trae (arrastrar un
  // formato al calendario), manda el default del formato. En la edición, sin el
  // campo no se toca: un cliente viejo no puede destildar una fecha sin querer.
  let privateGroup = parsed.data.private_group
  if (!parsed.data.id && privateGroup === undefined) {
    const { data: tpl, error: tplError } = await supabase
      .from('scheduled_event_templates')
      .select('default_private_group')
      .eq('tenant_id', access.tenant.id)
      .eq('id', parsed.data.template_id)
      .maybeSingle()
    if (tplError) return { ok: false, message: humanizeSalonError(tplError.message) }
    if (!tpl) return badInput('Ese formato no es de este bar.', 'template_id')
    privateGroup = (tpl as { default_private_group: boolean }).default_private_group === true
  }

  // La sucursal de la fecha (docs/features/sucursales.md). En el alta, la que
  // eligió el form o la que se mira (en «Todas» hay que elegir). En la edición
  // solo cambia si el pedido la trae, y solo sin reservas: las reservas de una
  // fecha son de su sucursal y no se mudan solas.
  const scope = await getBranchScope(slug)
  let branchId: string | null = null
  if (!parsed.data.id || parsed.data.branch_id) {
    const target = resolveWriteBranch(scope, parsed.data.branch_id)
    if (!target.ok) return target.state
    branchId = target.branchId
  }
  if (parsed.data.id && branchId) {
    const { data: current, error: currentError } = await supabase
      .from('scheduled_events')
      .select('branch_id')
      .eq('tenant_id', access.tenant.id)
      .eq('id', parsed.data.id)
      .maybeSingle()
    if (currentError) return { ok: false, message: humanizeSalonError(currentError.message) }
    if (!current) return badInput('Ese evento no es de este bar.', 'id')
    const currentBranch = (current as { branch_id: string }).branch_id
    if (!scope.branches.some((b) => b.id === currentBranch)) {
      return badInput('Ese evento es de una sucursal que no es tuya.', 'branch_id')
    }
    if (currentBranch === branchId) {
      branchId = null
    } else {
      const { count: linked, error: linkedError } = await supabase
        .from('salon_reservations')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', access.tenant.id)
        .eq('scheduled_event_id', parsed.data.id)
      if (linkedError) return { ok: false, message: humanizeSalonError(linkedError.message) }
      if ((linked ?? 0) > 0) {
        return badInput(
          'Esta fecha ya tiene reservas: no se puede pasar a otra sucursal. Creala de nuevo en la otra sucursal.',
          'branch_id',
        )
      }
    }
  }

  const payload = {
    tenant_id: access.tenant.id,
    ...(branchId ? { branch_id: branchId } : {}),
    template_id: parsed.data.template_id,
    name_override: parsed.data.name_override ?? null,
    event_date: parsed.data.event_date,
    starts_at_local: parsed.data.starts_at_local,
    ends_at_local: parsed.data.ends_at_local,
    capacity: parsed.data.capacity,
    meal_type: parsed.data.meal_type,
    full_bonus_active: parsed.data.full_bonus_active,
    attendance_points: parsed.data.attendance_points,
    notes: parsed.data.notes ?? null,
    ...(privateGroup === undefined ? {} : { private_group: privateGroup }),
  }

  let id = parsed.data.id
  if (id) {
    const { error } = await supabase
      .from('scheduled_events')
      .update(payload)
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
  } else {
    const { data, error } = await supabase
      .from('scheduled_events')
      .insert(payload)
      .select('id')
      .single()
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    id = (data as { id: string }).id
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: id === parsed.data.id ? 'scheduled_event.updated' : 'scheduled_event.created',
    entity: 'scheduled_event',
    entityId: id ?? null,
    // Sacar una fecha de los reportes del dueño queda registrado, y quién. El cupo también: decide cuándo está llena, y de eso sale
    // el extra de quien reserva.
    payload: {
      capacity: parsed.data.capacity,
      full_bonus_active: parsed.data.full_bonus_active,
      ...(privateGroup === undefined ? {} : { private_group: privateGroup, role: access.role }),
      ...(branchId ? { branch_id: branchId } : {}),
    },
  })

  revalidatePath(`/${slug}/eventos/programados`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  return { ok: true, data: { id } }
}

export async function moveScheduledEvent(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = moveScheduledEventSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny

  // Si hay reservas activas atadas, no se puede mover — quedarían huérfanas
  // en su fecha original mientras el evento vive en otra.
  const { count: linked } = await supabase
    .from('salon_reservations')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', access.tenant.id)
    .eq('scheduled_event_id', parsed.data.id)
    .not('status', 'in', '(cancelled,no_show)')

  if ((linked ?? 0) > 0) {
    return {
      ok: false,
      message: `No se puede mover: el evento tiene ${linked} ${
        linked === 1 ? 'reserva activa' : 'reservas activas'
      } atadas. Cancelalas o reasignalas primero.`,
    }
  }

  const { error } = await supabase
    .from('scheduled_events')
    .update({ event_date: parsed.data.event_date })
    .eq('tenant_id', access.tenant.id)
    .eq('id', parsed.data.id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'scheduled_event.moved',
    entity: 'scheduled_event',
    entityId: parsed.data.id,
    payload: { event_date: parsed.data.event_date },
  })

  revalidatePath(`/${slug}/eventos/programados`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  return { ok: true, message: 'Evento movido.' }
}

export async function deleteScheduledEvent(slug: string, id: string): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = idOnlySchema.safeParse({ id })
  if (!parsed.success) return badInput('ID inválido')

  const supabase = (await createClient()) as SBAny
  // Verificar que no haya reservas activas atadas.
  const { count: linked } = await supabase
    .from('salon_reservations')
    .select('id', { count: 'exact', head: true })
    .eq('scheduled_event_id', id)
    .not('status', 'in', '(cancelled,no_show)')

  if ((linked ?? 0) > 0) {
    return {
      ok: false,
      message: 'No se puede borrar: hay reservas activas atadas a este evento.',
    }
  }

  const { error } = await supabase
    .from('scheduled_events')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
  if (error) {
    // La pauta de «Cómo nos fue» apunta a la fecha con una FK SIN cascade, a
    // propósito: un anfitrión o un cajero pueden borrar fechas del calendario
    // pero no ven `scheduled_event_marketing`, y un cascade les borraría datos
    // de plata sin enterarse. Postgres frena el borrado con un 23503 (la FK se
    // chequea sin RLS) y acá se dice quién lo destraba.
    if (
      error.code === '23503' &&
      String(error.message ?? '').includes('scheduled_event_marketing')
    ) {
      return {
        ok: false,
        message:
          'No se puede borrar: esta fecha tiene pauta cargada en «Cómo nos fue». Un dueño tiene que borrarla primero.',
      }
    }
    return { ok: false, message: humanizeSalonError(error.message) }
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'scheduled_event.deleted',
    entity: 'scheduled_event',
    entityId: id,
  })

  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true }
}

/**
 * Alta y edición del catálogo de formatos. Con el permiso de formatos (`event_formats`):
 * el anfitrión arma la agenda, así que también define los formatos que después
 * arrastra al calendario. Las policies `set_staff_insert` (insert) y
 * `set_host_update` (update) enforcean lo mismo en la DB.
 */
export async function upsertScheduledTemplate(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, TEMPLATE_EDITORS)
  if (!access) return noAccess()

  const parsed = scheduledTemplateSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const payload = {
    tenant_id: access.tenant.id,
    name: parsed.data.name,
    slug: parsed.data.slug,
    consume_special_reservations: parsed.data.consume_special_reservations,
    default_capacity: parsed.data.default_capacity ?? null,
    default_meal_type: parsed.data.default_meal_type,
    color_hex: parsed.data.color_hex,
    active: parsed.data.active,
    // Sin el campo no se pisa (un editor viejo destildaría Merienda Libre).
    ...(parsed.data.default_private_group === undefined
      ? {}
      : { default_private_group: parsed.data.default_private_group }),
  }

  let id = parsed.data.id
  const isUpdate = Boolean(id)
  if (id) {
    const { error } = await supabase
      .from('scheduled_event_templates')
      .update(payload)
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
  } else {
    const { data, error } = await supabase
      .from('scheduled_event_templates')
      .insert(payload)
      .select('id')
      .single()
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    id = (data as { id: string }).id
  }

  // El catálogo ya no lo toca solo el dueño: dejamos rastro de quién lo cambió.
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: isUpdate ? 'scheduled_event_template.updated' : 'scheduled_event_template.created',
    entity: 'scheduled_event_template',
    entityId: id,
    payload: {
      name: parsed.data.name,
      slug: parsed.data.slug,
      role: access.role,
      default_private_group: parsed.data.default_private_group ?? null,
    },
  })

  revalidatePath(`/${slug}/eventos/programados`)
  return { ok: true, data: { id } }
}

/**
 * Alta rápida de formato desde el alta de reservas. A diferencia de
 * `upsertScheduledTemplate` (owner + host), esta la puede usar todo el staff de
 * reservas (owner + cashier + host) — RLS lo permite vía la policy
 * `set_staff_insert`. Solo inserta (nunca edita), genera slug único y devuelve
 * la fila completa para que el form la agregue al combo y la seleccione.
 */
export async function quickCreateScheduledTemplate(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, STAFF)
  if (!access) return noAccess()

  const parsed = quickTemplateSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny

  const { data: existingRows } = await supabase
    .from('scheduled_event_templates')
    .select('slug')
    .eq('tenant_id', access.tenant.id)
  const existing = ((existingRows ?? []) as Array<{ slug: string }>).map((r) => r.slug)
  const finalSlug = uniqueSlugFrom(parsed.data.name, existing)

  const { data, error } = await supabase
    .from('scheduled_event_templates')
    .insert({
      tenant_id: access.tenant.id,
      name: parsed.data.name,
      slug: finalSlug,
      consume_special_reservations: false,
      default_capacity: parsed.data.default_capacity,
      default_meal_type: parsed.data.default_meal_type,
      color_hex: parsed.data.color_hex,
      active: true,
    })
    .select('*')
    .single()

  if (error) return { ok: false, message: humanizeSalonError(error.message), code: error.message }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'scheduled_event_template.created',
    entity: 'scheduled_event_template',
    entityId: (data as { id: string }).id,
    payload: { name: parsed.data.name, source: 'quick_create' },
  })

  revalidatePath(`/${slug}/eventos/programados`)
  return {
    ok: true,
    message: 'Formato creado.',
    data: { template: data as Record<string, unknown> },
  }
}

/**
 * El menú a elegir de un formato (docs/reservas.md › «El menú de cada comensal»). Lo arma quien edita formatos
 * (`event_formats`), igual que el resto del formato. `menu: null` lo saca.
 *
 * Renombrar platos y pasos se puede siempre (las reservas guardan el id). Sacar un plato o un paso que alguien ya eligió
 * en una fecha que viene, no: la cocina se quedaría sin saber qué hacer con esa gente.
 */
export async function saveTemplateMenu(
  slug: string,
  input: { template_id: unknown; menu: unknown },
): Promise<ActionState> {
  const access = await authorize(slug, TEMPLATE_EDITORS)
  if (!access) return noAccess()

  const templateId = idOnlySchema.shape.id.safeParse(input?.template_id)
  if (!templateId.success) return badInput('Formato inválido.')
  let menu: ReturnType<typeof parseEventMenu> = null
  if (input?.menu !== null) {
    const parsed = eventMenuSchema.safeParse(input?.menu)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      return badInput(first?.message ?? 'Revisá el menú.', 'menu')
    }
    menu = parsed.data
  }

  const supabase = (await createClient()) as SBAny
  const { data: row, error: readError } = await supabase
    .from('scheduled_event_templates')
    .select('id, name, menu')
    .eq('tenant_id', access.tenant.id)
    .eq('id', templateId.data)
    .maybeSingle()
  if (readError) return { ok: false, message: humanizeSalonError(readError.message) }
  if (!row) return { ok: false, message: 'No encontramos ese formato.' }
  const before = parseEventMenu((row as { menu: unknown }).menu)

  let usage: Map<string, number>
  try {
    usage = usageByMenuId(
      await listTemplateMenuChoices(supabase, access.tenant.id, templateId.data),
    )
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'No pudimos revisar las reservas.',
    }
  }
  const blocked = removedInUse(before, menuHasChoices(menu) ? menu : null, usage)
  if (blocked.length > 0) {
    const list = blocked
      .map((b) => `«${b.name}» (${b.qty} ${b.qty === 1 ? 'persona' : 'personas'})`)
      .join(', ')
    return {
      ok: false,
      message: `Ya lo eligieron en reservas que vienen: ${list}. Podés cambiarle el nombre, pero para sacarlo primero pasá esas reservas a otro plato.`,
    }
  }

  const { data: updated, error } = await supabase
    .from('scheduled_event_templates')
    .update({ menu })
    .eq('tenant_id', access.tenant.id)
    .eq('id', templateId.data)
    .select('id')
  if (error) return { ok: false, message: humanizeSalonError(error.message) }
  if (!Array.isArray(updated) || updated.length === 0) {
    return { ok: false, message: 'No tenés permiso para cambiar este formato.' }
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'scheduled_event_template.menu_updated',
    entity: 'scheduled_event_template',
    entityId: templateId.data,
    payload: {
      name: (row as { name: string }).name,
      role: access.role,
      courses: menu?.courses.map((c) => ({ name: c.name, options: c.options.length })) ?? null,
      included: menu?.included.length ?? 0,
    },
  })

  revalidatePath(`/${slug}/eventos/programados`, 'layout')
  revalidatePath(`/${slug}/reservas`, 'layout')
  revalidatePath(`/${slug}/operativo`)
  return { ok: true, message: menu ? 'Menú guardado.' : 'Menú sacado.' }
}

// ──────────────────────────────────────────────────────────
// Gestores
// ──────────────────────────────────────────────────────────

export async function upsertManager(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = managerSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const payload = {
    tenant_id: access.tenant.id,
    user_id: parsed.data.user_id ?? null,
    display_name: parsed.data.display_name,
    phone: parsed.data.phone ?? null,
    email: parsed.data.email ?? null,
    commission_eligible: parsed.data.commission_eligible,
    active: parsed.data.active,
    notes: parsed.data.notes ?? null,
  }

  let id = parsed.data.id
  if (id) {
    const { error } = await supabase
      .from('reservation_managers')
      .update(payload)
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
  } else {
    const { data, error } = await supabase
      .from('reservation_managers')
      .insert(payload)
      .select('id')
      .single()
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    id = (data as { id: string }).id
  }

  revalidatePath(`/${slug}/configuracion/comisiones`)
  return { ok: true, data: { id } }
}

// ──────────────────────────────────────────────────────────
// Comisiones — tarifas, bonus, pagos
// ──────────────────────────────────────────────────────────

export async function upsertRateTier(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = rateTierSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const payload = {
    tenant_id: access.tenant.id,
    meal_type: parsed.data.meal_type,
    min_guests: parsed.data.min_guests,
    max_guests: parsed.data.max_guests,
    rate_per_guest_cents: parsed.data.rate_per_guest_cents,
    active: parsed.data.active,
  }

  let id = parsed.data.id
  if (id) {
    const { error } = await supabase
      .from('commission_rate_tiers')
      .update(payload)
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
  } else {
    const { data, error } = await supabase
      .from('commission_rate_tiers')
      .insert(payload)
      .select('id')
      .single()
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    id = (data as { id: string }).id
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'commission.tier_changed',
    entity: 'commission_rate_tier',
    entityId: id ?? null,
    payload: {
      meal_type: parsed.data.meal_type,
      min_guests: parsed.data.min_guests,
      rate_cents: parsed.data.rate_per_guest_cents,
    },
  })

  revalidatePath(`/${slug}/configuracion/comisiones`)
  return { ok: true, data: { id } }
}

export async function removeRateTier(slug: string, id: string): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  const parsed = idOnlySchema.safeParse({ id })
  if (!parsed.success) return badInput('ID inválido')

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase
    .from('commission_rate_tiers')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  revalidatePath(`/${slug}/configuracion/comisiones`)
  return { ok: true }
}

export async function upsertBonusRule(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  const parsed = bonusRuleSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const { online } = parsed.data
  // Sin ninguna condición tildada no queda fecha: así «no valen» se dice de una sola manera.
  const conditioned = Boolean(online && (online.requires_ads || online.max_direct_pct !== null))
  // Idempotente: upsert por (tenant, scope) único.
  const { error } = await supabase.from('commission_bonus_rules').upsert(
    {
      tenant_id: access.tenant.id,
      scope: parsed.data.scope,
      bonus_per_guest_cents: parsed.data.bonus_per_guest_cents,
      active: parsed.data.active,
      ...(online
        ? {
            online_requires_ads: online.requires_ads,
            online_max_direct_pct: online.max_direct_pct,
            online_from: conditioned ? online.from : null,
          }
        : {}),
    },
    { onConflict: 'tenant_id,scope' },
  )
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'commission_bonus_rule.saved',
    entity: 'commission_bonus_rule',
    payload: {
      bonus_per_guest_cents: parsed.data.bonus_per_guest_cents,
      active: parsed.data.active,
      ...(online ? { online } : {}),
    },
  })
  revalidatePath(`/${slug}/configuracion/comisiones`)
  if (online) {
    // Las condiciones cambian el extra de lo que todavía no se pagó.
    revalidatePath(`/${slug}/ventas-online/funciones`)
    revalidatePath(`/${slug}/estadisticas/comisiones`, 'layout')
    revalidatePath(`/${slug}/mis-numeros`)
  }
  return { ok: true }
}

export async function markCommissionPaid(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = markPaidSchema.safeParse(asObject(input))
  if (!parsed.success) return badInput('IDs inválidos')

  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase.rpc('mark_commission_paid', {
    p_ledger_ids: parsed.data.ledger_ids,
    p_paid_at: parsed.data.paid_at ?? new Date().toISOString(),
  })
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'commission.paid',
    entity: 'commission_ledger',
    payload: { count: data, ledger_ids: parsed.data.ledger_ids },
  })

  revalidatePath(`/${slug}/estadisticas/comisiones`)
  // "Mis números" es donde la gestora ve si ya le pagaron: también tiene que
  // quedar al día. (El detalle del gestor se re-renderiza solo: es la pantalla
  // desde la que se tilda y la Server Action devuelve su árbol actualizado.)
  revalidatePath(`/${slug}/mis-numeros`)
  const count = Number(data ?? 0)
  return {
    ok: true,
    message: `${count} ${count === 1 ? 'reserva marcada' : 'reservas marcadas'} como ${count === 1 ? 'pagada' : 'pagadas'}.`,
  }
}

/**
 * La RPC `mark_commission_paid` recibe un array de ids y `markPaidSchema` topea
 * en 500: mandamos de a 500 para no armar un statement gigante ni pasarnos del
 * límite que ya está probado.
 */
const MARK_PAID_BATCH = 500

/**
 * Marca como pagado TODO lo pendiente de un gestor en un rango de fechas.
 *
 * Es el botón de la liquidación ("del 15 al 15", o del 1 al 15 cuando el ciclo
 * se corrió). No recibe ids del cliente a propósito: con el rango vuelve a
 * preguntarle a la DB quién está impago, así el browser no puede colar la entry
 * de otro gestor ni una de un mes que el dueño no está mirando. La RPC ya es
 * idempotente (solo toca `paid_at is null`), así que un doble click no paga dos
 * veces.
 */
export async function markCommissionRangePaid(
  slug: string,
  input: FormData | Record<string, unknown>,
  /**
   * El filtro con el que se dibujó la liquidación (`useBranchScope().filter`): mirando una sucursal se paga lo de
   * esa sucursal y nada más. Se recorta a las sucursales de la persona; sin él, todo lo que ve.
   */
  branch?: BranchFilter | null,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  const branchFilter = clampBranchFilter(branch ?? null, await getBranchScope(slug))

  const parsed = markPaidRangeSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  // `dateField` solo mira la forma: `2026-02-31` la pasa y Postgres lo rechaza
  // con un 22008. Acá cortamos antes — y NO caemos a un default: si la fecha es
  // basura, marcar "el mes en curso" sería pagar un período que nadie pidió.
  const { manager_id: managerId } = parsed.data
  if (!isRealIsoDay(parsed.data.from) || !isRealIsoDay(parsed.data.to)) {
    return badInput('Fechas inválidas.', 'from')
  }
  // Mismo resolvedor que la pantalla: ordena el rango si vino al revés y aplica
  // el tope de días, para que el botón nunca abarque más de lo que se ve.
  const today = todayInCordoba()
  const period = resolveCommissionPeriod({ from: parsed.data.from, to: parsed.data.to }, today)
  // El tope contra hoy se decide ACÁ, en el server: la pantalla ya no ofrece
  // pagar el futuro, pero un `?to=2062-09-15` (typo de 2026) o un POST armado a
  // mano llegarían igual hasta esta línea.
  const payableTo = payableUpperBound(period.to, today)

  const pending = await listUnpaidCommissionLedgerIds({
    tenantId: access.tenant.id,
    managerId,
    from: period.from,
    to: payableTo,
    branch: branchFilter,
  })
  if (pending.ids.length === 0) {
    return { ok: true, message: 'No había nada pendiente en ese período.' }
  }

  const supabase = (await createClient()) as SBAny
  // Un solo `paid_at` para toda la liquidación: es un pago, no N pagos.
  const paidAt = new Date().toISOString()
  let marked = 0
  for (let i = 0; i < pending.ids.length; i += MARK_PAID_BATCH) {
    const batch = pending.ids.slice(i, i + MARK_PAID_BATCH)
    const { data, error } = await supabase.rpc('mark_commission_paid', {
      p_ledger_ids: batch,
      p_paid_at: paidAt,
    })
    if (error) {
      // Las tandas anteriores ya quedaron pagadas: no se puede volver atrás
      // solo, así que lo decimos en vez de mostrar un error limpio que haría
      // pensar que no se tocó nada.
      const partial = marked > 0 ? ` Quedaron ${marked} marcadas antes del error.` : ''
      return { ok: false, message: `${humanizeSalonError(error.message)}${partial}` }
    }
    marked += Number(data ?? 0)
  }

  await logAudit({
    tenantId: access.tenant.id,
    // Es plata: tiene que quedar QUIÉN liquidó, no solo cuánto.
    userId: access.user.id,
    action: 'commission.paid_range',
    entity: 'commission_ledger',
    // Cada campo dice lo que es: `count_marked` sale de la RPC y `count_read` /
    // `cents_read` de la lectura previa, que pueden diferir si el ledger se
    // movió en el medio. Un solo `cents` hacía pasar lo leído por lo pagado.
    payload: {
      manager_id: managerId,
      from: period.from,
      to: period.to,
      // Solo cuando el borde de arriba se topeó contra hoy: así se lee de una
      // hasta dónde se pagó de verdad, sin tener que deducirlo de la fecha.
      ...(payableTo !== period.to ? { to_effective: payableTo } : {}),
      // Qué sucursales se liquidaron (null = todo el bar).
      branch_ids: branchFilter.ids,
      count_marked: marked,
      count_read: pending.ids.length,
      cents_read: pending.totalCents,
    },
  })

  revalidatePath(`/${slug}/estadisticas/comisiones`)
  revalidatePath(`/${slug}/estadisticas/comisiones/${managerId}`)
  revalidatePath(`/${slug}/mis-numeros`)

  // Si la RPC marcó menos de lo que leímos, NO inferimos la causa: además del
  // pago en paralelo, un recalc de la reserva borra la entry impaga y la
  // reinserta con otro id, y entonces "el resto ya figuraba pagado" sería
  // mentira sobre plata que sigue sin cobrar. Volvemos a preguntar qué quedó.
  const after =
    marked === pending.ids.length
      ? null
      : await listUnpaidCommissionLedgerIds({
          tenantId: access.tenant.id,
          managerId,
          from: period.from,
          to: payableTo,
          branch: branchFilter,
        })

  const truncated = pending.truncated
    ? ' Quedaron más comisiones pendientes en ese período: repetí la acción para terminar.'
    : ''
  const leftover =
    after && after.ids.length > 0
      ? ` Quedan ${after.ids.length} sin pagar por ${formatARS(after.totalCents)}: revisá la lista.`
      : ''
  if (marked === 0) {
    // "Marqué 0 reservas como pagadas" se lee como si el botón no hubiera
    // hecho nada mal; decimos qué pasó de verdad.
    return {
      ok: true,
      message: leftover
        ? `No marqué ninguna: la lista cambió mientras liquidaba.${leftover}${truncated}`
        : `Ya figuraban pagadas las ${pending.ids.length} comisiones de ese período.${truncated}`,
    }
  }
  const noun = marked === 1 ? 'reserva' : 'reservas'
  const part = marked === 1 ? 'pagada' : 'pagadas'
  // El monto solo se muestra cuando se marcó exactamente lo que se leyó: si el
  // conjunto se movió, `pending.totalCents` ya no es lo que se acaba de pagar.
  // Y "el resto ya figuraba pagado" solo se afirma si el re-chequeo lo confirma.
  let amount = ` por ${formatARS(pending.totalCents)}`
  if (marked !== pending.ids.length) {
    amount = leftover
      ? ` (de ${pending.ids.length})`
      : ` (de ${pending.ids.length}; el resto ya figuraba pagado)`
  }
  const message = `Marqué ${marked} ${noun} como ${part}${amount}.${leftover}${truncated}`
  return { ok: true, message }
}

// ──────────────────────────────────────────────────────────
// Capacidades por zona
// ──────────────────────────────────────────────────────────

export async function setZoneCapacityDefaults(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = zoneCapacityDefaultsSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  // Leemos settings actuales y mergeamos.
  const { data: current } = await supabase
    .from('tenants')
    .select('settings')
    .eq('id', access.tenant.id)
    .maybeSingle()
  const currentSettings = ((current?.settings ?? {}) as Record<string, unknown>) || {}
  const nextSettings = {
    ...currentSettings,
    salon_capacities: parsed.data,
  }
  const { error } = await supabase
    .from('tenants')
    .update({ settings: nextSettings })
    .eq('id', access.tenant.id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  revalidatePath(`/${slug}/configuracion/salon`)
  revalidatePath(`/${slug}/salon/reservas-operativo`)
  // PA + PB es el cupo general de cada servicio que no tiene cupo propio: lo
  // leen el calendario y el operativo. Sin esto, el Router Cache (staleTimes
  // dynamic 30 s) mostraría el cupo viejo al volver a esas pantallas.
  revalidatePath(`/${slug}/eventos/programados`)
  revalidatePath(`/${slug}/operativo`)
  return { ok: true, message: 'Capacidades actualizadas.' }
}

export async function upsertZoneOverride(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = zoneCapacityOverrideSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase.from('salon_zone_capacity_overrides').upsert(
    {
      tenant_id: access.tenant.id,
      zone: parsed.data.zone,
      override_date: parsed.data.override_date,
      capacity: parsed.data.capacity,
      reason: parsed.data.reason ?? null,
    },
    { onConflict: 'tenant_id,zone,override_date' },
  )
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  revalidatePath(`/${slug}/configuracion/salon`)
  return { ok: true }
}

export async function removeZoneOverride(slug: string, id: string): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  const parsed = idOnlySchema.safeParse({ id })
  if (!parsed.success) return badInput('ID inválido')

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase
    .from('salon_zone_capacity_overrides')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  revalidatePath(`/${slug}/configuracion/salon`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Tortas de cumpleaños — el menú del bar
// ──────────────────────────────────────────────────────────

/**
 * Alta y edición de una opción del menú de tortas. Solo el dueño: qué tortas
 * hace el bar es una decisión de carta, no de servicio (el cajero y el anfitrión
 * las ELIGEN al cargar la reserva, pero no las inventan).
 */
export async function upsertCakeOption(
  slug: string,
  input: FormData | Record<string, unknown>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()

  const parsed = cakeOptionSchema.safeParse(asObject(input))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return badInput(first?.message ?? 'Datos inválidos', first?.path[0]?.toString())
  }

  const supabase = (await createClient()) as SBAny
  const payload = {
    tenant_id: access.tenant.id,
    name: parsed.data.name,
    base: parsed.data.base,
    fillings: parsed.data.fillings,
    position: parsed.data.position,
    active: parsed.data.active,
  }

  let id = parsed.data.id
  const isUpdate = Boolean(id)
  if (id) {
    // `.select('id')` para saber si REALMENTE se actualizó algo: un id que no
    // existe (o de otro bar) matchea 0 filas y no da error, así que sin esto la
    // pantalla decía "Torta guardada" sobre un cambio que nunca ocurrió.
    const { data, error } = await supabase
      .from('cake_options')
      .update(payload)
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
      .select('id')
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    if (!data || (data as unknown[]).length === 0) {
      return { ok: false, message: 'Esa torta ya no existe. Recargá la página.' }
    }
  } else {
    const { data, error } = await supabase
      .from('cake_options')
      .insert(payload)
      .select('id')
      .single()
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
    id = (data as { id: string }).id
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: isUpdate ? 'cake_option.updated' : 'cake_option.created',
    entity: 'cake_option',
    entityId: id,
    payload: { name: parsed.data.name, active: parsed.data.active },
  })

  revalidatePath(`/${slug}/configuracion/tortas`)
  revalidatePath(`/${slug}/reservas/nuevo`)
  return { ok: true, data: { id }, message: 'Torta guardada.' }
}

/**
 * Borrado real. La FK es `restrict` a propósito: si alguna reserva ya eligió
 * esta torta, Postgres frena y `humanizeSalonError` explica que hay que
 * desactivarla. Borrar es para la opción que se cargó mal y nadie usó.
 */
export async function deleteCakeOption(slug: string, id: string): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  const parsed = idOnlySchema.safeParse({ id })
  if (!parsed.success) return badInput('ID inválido')

  const supabase = (await createClient()) as SBAny
  const { error } = await supabase
    .from('cake_options')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
  if (error) return { ok: false, message: humanizeSalonError(error.message) }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'cake_option.deleted',
    entity: 'cake_option',
    entityId: id,
  })

  revalidatePath(`/${slug}/configuracion/tortas`)
  revalidatePath(`/${slug}/reservas/nuevo`)
  return { ok: true, message: 'Torta eliminada.' }
}

/**
 * Reordena el menú completo. El operador elige de memoria ("la 2"), así que el
 * orden del selector tiene que ser el que el dueño decidió — no el alfabeto ni
 * la fecha de carga.
 */
export async function reorderCakeOptions(
  slug: string,
  entries: Array<{ id: string; position: number }>,
): Promise<ActionState> {
  const access = await authorize(slug, OWNER_ONLY)
  if (!access) return noAccess()
  if (!Array.isArray(entries) || entries.length === 0) return badInput('Nada para ordenar')
  if (entries.length > 50) return badInput('Demasiadas tortas')
  for (const e of entries) {
    if (!idOnlySchema.safeParse({ id: e?.id }).success) return badInput('ID inválido')
    if (!Number.isInteger(e.position) || e.position < 0 || e.position > 999) {
      return badInput('Posición inválida')
    }
  }

  const supabase = (await createClient()) as SBAny
  // La posición llega explícita (y no 1..N sobre lo recibido) porque el editor
  // puede tener borradores sin guardar en el medio: si el reorder renumerara
  // solo las guardadas, la torta nueva terminaría empatada con otra y el orden
  // al recargar no sería el que el dueño dejó — y el número es justo el nombre
  // con el que el operador la canta por teléfono ("la 2").
  //
  // Una por una y no un upsert masivo: el upsert necesitaría mandar la fila
  // entera (nombre, base, rellenos) y un reorder no tiene por qué poder pisar
  // el contenido de una torta.
  for (const { id, position } of entries) {
    const { error } = await supabase
      .from('cake_options')
      .update({ position })
      .eq('tenant_id', access.tenant.id)
      .eq('id', id)
    if (error) return { ok: false, message: humanizeSalonError(error.message) }
  }

  revalidatePath(`/${slug}/configuracion/tortas`)
  revalidatePath(`/${slug}/reservas/nuevo`)
  return { ok: true }
}
