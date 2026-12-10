'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { getBranchScope } from '@/lib/branches/scope'
import {
  getAccount,
  MercadoPagoError,
  type MercadoPagoPayment,
  refundPayment,
} from '@/lib/mercadopago/client'
import { encryptToken } from '@/lib/meta/crypto'
import { uniqueSlugFrom } from '@/lib/salon/slug-dedupe'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import {
  type AccessNeed,
  RoleRequiredError,
  requireNeed,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { CurrentUser } from '@/lib/tenant/current'
import type { Tenant } from '@/lib/tenant/types'
import { seatsLeft } from './availability'
import { branchVisible } from './branches'
import {
  capacityBelowReserved,
  type FunctionCapacityInput,
  type FunctionSalesInput,
  type FunctionShowLeftInput,
  functionCapacitySchema,
  functionSalesSchema,
  functionShowLeftSchema,
  salesToggleMessage,
  showLeftToggleMessage,
} from './capacity'
import { getMercadoPagoCredentials } from './credentials'
import { holdExpired } from './order-view'
import { centsToMercadoPagoAmount, formatPesos, pesosToCents } from './pricing'
import { getCapacityFunction } from './queries'
import {
  createExperienceSchema,
  type ExperienceFormInput,
  experienceFormSchema,
  experienceOrderSchema,
  mercadoPagoCredentialsSchema,
  type OrderMarkInput,
  orderIdSchema,
  orderMarkSchema,
  RESERVED_EXPERIENCE_SLUGS,
  type TicketingSettingsInput,
  ticketingSettingsSchema,
} from './schemas'
import { applyPayment, reconcilePaymentById, type SettleOutcome } from './settle'
import {
  canConfirmTransfer,
  isManualTransfer,
  MANUAL_TRANSFER,
  transferPaymentId,
  transferReservationComment,
  voidedReservationComment,
} from './transfer'

/**
 * Acciones del panel (Marketing → Entradas y Ventas online). Casi todo es del
 * dueño: es la vidriera pública del bar y es plata. Las excepciones son
 * «Confirmar transferencia» y el cupo de cada función, que también hace la
 * anfitriona (permiso `online_sales`).
 *
 * Las películas y la configuración se escriben con la sesión del dueño (RLS
 * owner + GRANTs por columna). La conexión con Mercado Pago va con
 * service_role porque hay que cifrar el token (la clave vive en el server) y
 * porque esas columnas no se pueden escribir desde la API a propósito: solo se
 * guarda una cuenta DESPUÉS de verificarla contra Mercado Pago.
 */

// biome-ignore lint/suspicious/noExplicitAny: tablas nuevas, sin tipos generados todavía
type SBAny = any

export type TicketingActionState =
  | { ok: true; message?: string; data?: Record<string, unknown> }
  | { ok: false; message: string; field?: string }

async function authorizeOwner(slug: string): Promise<{ tenant: Tenant; user: CurrentUser } | null> {
  return authorizeNeed(slug, 'owner')
}

async function authorizeNeed(
  slug: string,
  need: AccessNeed,
): Promise<{ tenant: Tenant; user: CurrentUser } | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireNeed(access, need)
    return { tenant: access.tenant, user: access.user }
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

const NO_ACCESS: TicketingActionState = {
  ok: false,
  message: 'Solo el dueño puede cambiar las entradas online.',
}

const NO_TRANSFER_ACCESS: TicketingActionState = {
  ok: false,
  message: 'Tu usuario no puede confirmar transferencias. Pedíselo a un dueño.',
}

const OTHER_BRANCH_ORDER: TicketingActionState = {
  ok: false,
  message: 'Esa compra es de una sucursal que no tenés asignada.',
}

/**
 * ¿Lo que se va a tocar (una compra, una función) es de una sucursal que esta persona ve? Un
 * dueño las ve todas; la anfitriona, las que tenga marcadas en Equipo. La pantalla ya muestra
 * solo lo de la sucursal que se mira: esto frena una acción mandada a mano sobre lo de otra. Si
 * no se puede saber, no (es plata y son lugares).
 */
async function seesBranch(slug: string, branchId: string | null | undefined): Promise<boolean> {
  try {
    return branchVisible(await getBranchScope(slug), branchId)
  } catch (error) {
    console.error('[ticketing.seesBranch]', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return false
  }
}

function revalidateTicketing(slug: string): void {
  revalidatePath(`/${slug}/entradas`, 'layout')
  revalidatePath(`/${slug}/ventas-online`)
  revalidatePath(`/entradas/${slug}`, 'layout')
}

/** «Venta online» existe desde el primer día: así ya aparece en el combo. */
async function ensureOnlineManager(tenantId: string): Promise<void> {
  const service = createServiceClient() as SBAny
  const { error } = await service.rpc('ticketing_online_manager', { p_tenant_id: tenantId })
  if (error) {
    console.error('[ticketing.ensureOnlineManager]', { tenantId, code: error.code })
  }
}

// ──────────────────────────────────────────────
// Películas
// ──────────────────────────────────────────────

/** Crea la página de un formato del calendario, apagada y con lo básico. */
export async function createExperience(
  slug: string,
  input: {
    template_id: string
    price?: number | null
    deposit?: number | null
    /** `false`: se vende solo con su link, no va en la cartelera. */
    listed?: boolean
  },
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = createExperienceSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Elegí un formato del calendario.',
      field: first?.path[0]?.toString(),
    }
  }

  const supabase = (await createClient()) as SBAny
  const tenantId = access.tenant.id

  const [{ data: template }, { data: existing }] = await Promise.all([
    supabase
      .from('scheduled_event_templates')
      .select('id, name, color_hex')
      .eq('tenant_id', tenantId)
      .eq('id', parsed.data.template_id)
      .maybeSingle(),
    supabase
      .from('event_experiences')
      .select(
        'slug, price_cents, deposit_cents, cash_price_cents, return_discount_cents, allow_full_payment, min_party_size, max_party_size, price_note, terms, series, schedule_note, listed, sort_order, updated_at',
      )
      .eq('tenant_id', tenantId)
      .order('updated_at', { ascending: false }),
  ])
  if (!template) return { ok: false, message: 'Ese formato ya no existe.' }

  const rows =
    (existing as Array<{
      slug: string
      price_cents: number
      deposit_cents: number
      cash_price_cents: number | null
      return_discount_cents: number | null
      allow_full_payment: boolean
      min_party_size: number
      max_party_size: number
      price_note: string | null
      terms: string | null
      series: string | null
      schedule_note: string | null
      listed: boolean
      sort_order: number
    }> | null) ?? []
  const listed = parsed.data.listed
  // Los precios, las formas de pago, las personas por compra, la aclaración
  // del precio, las condiciones y la colección arrancan como los de la última
  // película cargada: en Cine y degustación cambian por edición, no por
  // película. Mínimo y máximo van juntos (la base pide mínimo ≤ máximo).
  // Un evento que no es de la cartelera arranca como el último de los suyos: de una película solo
  // toma las condiciones de la seña, que son del bar (ni la colección, ni el horario, ni «incluye
  // todos los pasos de la película»).
  const last = rows.find((r) => (r.listed !== false) === listed)
  const lastTerms = last?.terms ?? rows[0]?.terms ?? null
  const priceCents =
    parsed.data.price && parsed.data.price > 0
      ? pesosToCents(parsed.data.price)
      : Number(last?.price_cents ?? 0)
  const depositCents =
    parsed.data.deposit !== undefined && parsed.data.deposit !== null
      ? pesosToCents(parsed.data.deposit)
      : Number(last?.deposit_cents ?? 0)
  if (priceCents < 100) {
    return { ok: false, message: 'Poné el precio por persona.', field: 'price' }
  }
  if (depositCents >= priceCents) {
    return { ok: false, message: 'La seña tiene que ser menor que el precio.', field: 'deposit' }
  }

  const name = (template as { name: string }).name
  // «mi-entrada» es la ruta de la entrada del cliente: cuenta como tomado.
  const newSlug = uniqueSlugFrom(name, [...rows.map((r) => r.slug), ...RESERVED_EXPERIENCE_SLUGS])

  const { data: created, error } = await supabase
    .from('event_experiences')
    .insert({
      tenant_id: tenantId,
      template_id: parsed.data.template_id,
      slug: newSlug,
      title: name,
      series: last?.series ?? null,
      schedule_note: last?.schedule_note ?? null,
      accent_hex: (template as { color_hex: string }).color_hex.toLowerCase(),
      price_cents: priceCents,
      deposit_cents: depositCents,
      listed,
      // Al final: la nueva no se cuela arriba de las que el bar ya ordenó.
      sort_order: Math.max(0, ...rows.map((r) => Number(r.sort_order ?? 0))) + 1,
      terms: lastTerms,
      ...(last
        ? {
            min_party_size: last.min_party_size,
            max_party_size: last.max_party_size,
            price_note: last.price_note,
            // Solo seña necesita una seña (la base lo exige).
            allow_full_payment: depositCents > 0 ? last.allow_full_payment : true,
            // El de efectivo solo si sigue dejando algo para pagar en el bar
            // con la seña nueva (la base lo exige).
            cash_price_cents:
              last.cash_price_cents !== null && Number(last.cash_price_cents) > depositCents
                ? Number(last.cash_price_cents)
                : null,
            // El descuento para quien vuelve, si sigue siendo menor que el precio nuevo (la base lo exige).
            return_discount_cents:
              last.return_discount_cents !== null &&
              Number(last.return_discount_cents) > 0 &&
              Number(last.return_discount_cents) < priceCents
                ? Number(last.return_discount_cents)
                : null,
          }
        : {}),
      created_by: access.user.id,
      updated_by: access.user.id,
    })
    .select('id')
    .single()
  if (error) {
    if (error.code === '23505') {
      return { ok: false, message: 'Ese formato ya tiene su página.' }
    }
    console.error('[ticketing.createExperience]', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos crear la página. Probá de nuevo.' }
  }

  await ensureOnlineManager(tenantId)
  const id = (created as { id: string }).id
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'event_experience.created',
    entity: 'event_experience',
    entityId: id,
    payload: {
      template_id: parsed.data.template_id,
      price_cents: priceCents,
      deposit_cents: depositCents,
      listed,
    },
  })
  revalidateTicketing(slug)
  return { ok: true, message: 'Página creada.', data: { id } }
}

/**
 * El orden de la cartelera (pedido de Nacho Badra, 02/12/2026: «que yo lo vaya moviendo a mi criterio, cuál sale más
 * arriba y cuál no»). La primera de la lista es la primera que ve la gente; también ordena el abanico de afiches y
 * «También en cartelera». Se guarda de una sola vez, con la sesión del dueño.
 */
export async function reorderExperiences(
  slug: string,
  orderedIds: string[],
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = experienceOrderSchema.safeParse(orderedIds)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'No pudimos ordenar.' }
  }
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase.rpc('ticketing_reorder_experiences', {
    p_tenant_id: access.tenant.id,
    p_ordered_ids: parsed.data,
  })
  if (error) {
    console.error('[ticketing.reorderExperiences]', {
      tenantId: access.tenant.id,
      code: error.code,
    })
    return { ok: false, message: 'No pudimos guardar el orden. Probá de nuevo.' }
  }
  if (Number(data ?? 0) > 0) {
    await logAudit({
      tenantId: access.tenant.id,
      userId: access.user.id,
      action: 'event_experience.reordered',
      entity: 'event_experience',
      payload: { order: parsed.data },
    })
    revalidateTicketing(slug)
  }
  return { ok: true, message: 'Orden guardado.' }
}

export async function saveExperience(
  slug: string,
  input: ExperienceFormInput,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = experienceFormSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Revisá los datos.',
      field: first?.path.join('.'),
    }
  }
  const v = parsed.data
  const supabase = (await createClient()) as SBAny

  const { data, error } = await supabase
    .from('event_experiences')
    .update({
      slug: v.slug,
      published: v.published,
      series: v.series,
      title: v.title,
      tagline: v.tagline,
      synopsis: v.synopsis,
      schedule_note: v.schedule_note,
      poster_url: v.poster_url,
      hero_url: v.hero_url,
      card_image_url: v.card_image_url,
      video_url: v.video_url,
      accent_hex: v.accent_hex,
      steps: v.steps,
      steps_note: v.steps_note,
      gallery: v.gallery,
      price_cents: v.price,
      deposit_cents: v.deposit,
      cash_price_cents: v.cash_price,
      ...(v.return_discount === undefined ? {} : { return_discount_cents: v.return_discount }),
      allow_full_payment: v.allow_full_payment,
      min_party_size: v.min_party_size,
      max_party_size: v.max_party_size,
      price_note: v.price_note,
      terms: v.terms,
      ...(v.listed === undefined ? {} : { listed: v.listed }),
      updated_by: access.user.id,
    })
    .eq('tenant_id', access.tenant.id)
    .eq('id', v.id)
    .select('id')
    .maybeSingle()
  if (error) {
    if (error.code === '23505') {
      return { ok: false, message: 'Ese link ya lo usa otra película.', field: 'slug' }
    }
    console.error('[ticketing.saveExperience]', { tenantId: access.tenant.id, code: error.code })
    return { ok: false, message: 'No pudimos guardar. Probá de nuevo.' }
  }
  if (!data) return { ok: false, message: 'Esa película ya no existe.' }

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'event_experience.updated',
    entity: 'event_experience',
    entityId: v.id,
    payload: {
      published: v.published,
      price_cents: v.price,
      deposit_cents: v.deposit,
      cash_price_cents: v.cash_price,
      ...(v.return_discount === undefined ? {} : { return_discount_cents: v.return_discount }),
      allow_full_payment: v.allow_full_payment,
      min_party_size: v.min_party_size,
      max_party_size: v.max_party_size,
      slug: v.slug,
      video: v.video_url !== null,
      ...(v.listed === undefined ? {} : { listed: v.listed }),
    },
  })
  revalidateTicketing(slug)
  return { ok: true, message: v.published ? 'Guardado y publicado.' : 'Guardado.' }
}

export async function setExperiencePublished(
  slug: string,
  id: string,
  published: boolean,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, message: 'Película inválida.' }
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('event_experiences')
    .update({ published, updated_by: access.user.id })
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) {
      console.error('[ticketing.setExperiencePublished]', {
        tenantId: access.tenant.id,
        code: error.code,
      })
    }
    return { ok: false, message: 'No pudimos cambiarla. Probá de nuevo.' }
  }
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: published ? 'event_experience.published' : 'event_experience.unpublished',
    entity: 'event_experience',
    entityId: id,
  })
  revalidateTicketing(slug)
  return { ok: true, message: published ? 'Publicada en la cartelera.' : 'Sacada de la cartelera.' }
}

export async function deleteExperience(slug: string, id: string): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, message: 'Película inválida.' }
  const supabase = (await createClient()) as SBAny
  // Los pedidos quedan (es plata): la FK los deja sin película pero con su foto.
  const { data, error } = await supabase
    .from('event_experiences')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) {
      console.error('[ticketing.deleteExperience]', {
        tenantId: access.tenant.id,
        code: error.code,
      })
    }
    return { ok: false, message: 'No pudimos borrarla. Probá de nuevo.' }
  }
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'event_experience.deleted',
    entity: 'event_experience',
    entityId: id,
  })
  revalidateTicketing(slug)
  return { ok: true, message: 'Página borrada.' }
}

// ──────────────────────────────────────────────
// Configuración
// ──────────────────────────────────────────────

export async function saveTicketingSettings(
  slug: string,
  input: TicketingSettingsInput,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = ticketingSettingsSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Revisá los datos.',
      field: first?.path[0]?.toString(),
    }
  }
  const supabase = (await createClient()) as SBAny
  const tenantId = access.tenant.id
  const values = {
    headline: parsed.data.headline,
    intro: parsed.data.intro,
    venue_address: parsed.data.venue_address,
    contact_whatsapp: parsed.data.contact_whatsapp,
    transfer_alias: parsed.data.transfer_alias,
    transfer_holder: parsed.data.transfer_holder,
    hold_minutes: parsed.data.hold_minutes,
    online_manager_id: parsed.data.online_manager_id,
    updated_by: access.user.id,
  }
  // Update y, si todavía no hay fila, insert. NO upsert: PostgREST arma el
  // ON CONFLICT … DO UPDATE con TODAS las columnas del cuerpo (tenant_id
  // incluido) y el GRANT de UPDATE por columna no incluye tenant_id → 42501.
  const { data: updated, error: updateError } = await supabase
    .from('ticketing_settings')
    .update(values)
    .eq('tenant_id', tenantId)
    .select('tenant_id')
    .maybeSingle()
  let error = updateError
  if (!error && !updated) {
    const { error: insertError } = await supabase
      .from('ticketing_settings')
      .insert({ tenant_id: tenantId, ...values })
    error = insertError
    // Carrera: la fila apareció en el medio (la primera venta crea «Venta online»).
    if (insertError?.code === '23505') {
      const { error: retryError } = await supabase
        .from('ticketing_settings')
        .update(values)
        .eq('tenant_id', tenantId)
      error = retryError
    }
  }
  if (error) {
    // 23503: el gestor elegido no es de este bar (FK compuesta).
    console.error('[ticketing.saveTicketingSettings]', {
      tenantId: access.tenant.id,
      code: error.code,
    })
    return { ok: false, message: 'No pudimos guardar la configuración.' }
  }
  if (!parsed.data.online_manager_id) await ensureOnlineManager(access.tenant.id)
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'ticketing.settings_updated',
    entity: 'ticketing_settings',
    payload: {
      hold_minutes: parsed.data.hold_minutes,
      online_manager_id: parsed.data.online_manager_id,
      // A dónde va la plata de quien transfiere: que quede quién la cambió.
      transfer_alias: parsed.data.transfer_alias,
    },
  })
  revalidateTicketing(slug)
  return { ok: true, message: 'Configuración guardada.' }
}

// ──────────────────────────────────────────────
// Mercado Pago
// ──────────────────────────────────────────────

export async function connectMercadoPago(
  slug: string,
  input: { access_token: string; webhook_secret?: string | null },
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = mercadoPagoCredentialsSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Revisá las credenciales.',
      field: first?.path[0]?.toString(),
    }
  }

  let account: Awaited<ReturnType<typeof getAccount>>
  try {
    account = await getAccount(parsed.data.access_token)
  } catch (error) {
    if (error instanceof MercadoPagoError && error.isAuth) {
      return {
        ok: false,
        message: 'Mercado Pago no reconoce ese Access Token. Copialo de nuevo.',
        field: 'access_token',
      }
    }
    console.error('[ticketing.connectMercadoPago] getAccount', {
      tenantId: access.tenant.id,
      error: error instanceof Error ? error.message : 'unknown',
    })
    return { ok: false, message: 'No pudimos hablar con Mercado Pago. Probá en un ratito.' }
  }
  // Los precios son en pesos: la cuenta tiene que ser de Mercado Pago Argentina.
  if (account.siteId && account.siteId !== 'MLA') {
    return {
      ok: false,
      message: 'Esa cuenta no es de Mercado Pago Argentina: no puede cobrar en pesos.',
      field: 'access_token',
    }
  }

  const [tokenEnc, secretEnc] = await Promise.all([
    encryptToken(parsed.data.access_token),
    parsed.data.webhook_secret ? encryptToken(parsed.data.webhook_secret) : Promise.resolve(null),
  ])

  const service = createServiceClient() as SBAny
  const { error } = await service.from('ticketing_settings').upsert(
    {
      tenant_id: access.tenant.id,
      mp_access_token_enc: tokenEnc,
      mp_webhook_secret_enc: secretEnc,
      mp_user_id: account.id,
      mp_nickname: account.nickname,
      mp_live: account.live,
      mp_connected_at: new Date().toISOString(),
      mp_connected_by: access.user.id,
      updated_by: access.user.id,
    },
    { onConflict: 'tenant_id' },
  )
  if (error) {
    console.error('[ticketing.connectMercadoPago] upsert', {
      tenantId: access.tenant.id,
      code: error.code,
    })
    return { ok: false, message: 'No pudimos guardar la cuenta. Probá de nuevo.' }
  }
  await ensureOnlineManager(access.tenant.id)

  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'ticketing.mp_connected',
    entity: 'ticketing_settings',
    payload: {
      mp_user_id: account.id,
      live: account.live,
      has_webhook_secret: Boolean(secretEnc),
    },
  })
  revalidateTicketing(slug)
  return {
    ok: true,
    message: account.live
      ? `Conectado con ${account.nickname ?? 'tu cuenta de Mercado Pago'}.`
      : 'Conectado en modo prueba: los pagos no son de verdad.',
  }
}

export async function disconnectMercadoPago(slug: string): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const service = createServiceClient() as SBAny
  // Con gente pagando en este momento, desconectar dejaría esos pagos sin
  // aplicar (el aviso de Mercado Pago ya no tendría con qué preguntar).
  const { count: live, error: liveError } = await service
    .from('ticket_orders')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', access.tenant.id)
    .in('status', ['pending', 'rejected'])
    .gt('hold_expires_at', new Date().toISOString())
  if (liveError) {
    console.error('[ticketing.disconnectMercadoPago] live', {
      tenantId: access.tenant.id,
      code: liveError.code,
    })
    return { ok: false, message: 'No pudimos desconectar la cuenta. Probá de nuevo.' }
  }
  if ((live ?? 0) > 0) {
    return {
      ok: false,
      message: `Hay ${live} ${live === 1 ? 'compra' : 'compras'} en curso. Esperá unos minutos y desconectá.`,
    }
  }
  const { error } = await service
    .from('ticketing_settings')
    .update({
      mp_access_token_enc: null,
      mp_webhook_secret_enc: null,
      mp_user_id: null,
      mp_nickname: null,
      mp_live: null,
      mp_connected_at: null,
      mp_connected_by: null,
      updated_by: access.user.id,
    })
    .eq('tenant_id', access.tenant.id)
  if (error) {
    console.error('[ticketing.disconnectMercadoPago]', {
      tenantId: access.tenant.id,
      code: error.code,
    })
    return { ok: false, message: 'No pudimos desconectar la cuenta.' }
  }
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'ticketing.mp_disconnected',
    entity: 'ticketing_settings',
  })
  revalidateTicketing(slug)
  return { ok: true, message: 'Mercado Pago desconectado. La cartelera sigue visible.' }
}

// ──────────────────────────────────────────────
// Devoluciones
// ──────────────────────────────────────────────

const REFUND_CANCEL_REASON = 'Se devolvió el pago online.'
const TRANSFER_VOID_REASON = 'Se anuló la transferencia.'

function revalidateOrderChange(slug: string, reservationId: string | null): void {
  revalidateTicketing(slug)
  if (!reservationId) return
  for (const path of [
    `/${slug}/reservas`,
    `/${slug}/reservas/${reservationId}`,
    `/${slug}/operativo`,
    `/${slug}/salon/reservas-operativo`,
    `/${slug}/eventos/programados`,
  ]) {
    revalidatePath(path)
  }
}

/**
 * La reserva de una compra devuelta se cancela solo si la persona todavía no
 * llegó: si ya vino, decide el bar. Va con la seña en 0 porque el reporte de
 * Señas toma la seña de una cancelada como plata que se quedó el bar, y esta
 * se devolvió.
 */
async function cancelRefundedReservation(input: {
  tenantId: string
  userId: string
  reservationId: string
  orderId: string
  reason?: string
}): Promise<'cancelled' | 'not_pending' | 'error'> {
  const reason = input.reason ?? REFUND_CANCEL_REASON
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('salon_reservations')
    .update({
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
      cancelled_reason: reason,
      deposit_cents: 0,
    })
    .eq('tenant_id', input.tenantId)
    .eq('id', input.reservationId)
    .eq('status', 'pending')
    .select('id')
  if (error) {
    console.error('[ticketing.refundTicketOrder] cancelar reserva', {
      tenantId: input.tenantId,
      orderId: input.orderId,
      code: error.code,
    })
    return 'error'
  }
  if (!data?.length) return 'not_pending'

  await supabase.rpc('recalc_reservation_commission', { p_reservation_id: input.reservationId })
  await logAudit({
    tenantId: input.tenantId,
    userId: input.userId,
    action: 'salon_reservation.cancelled',
    entity: 'salon_reservation',
    entityId: input.reservationId,
    payload: { reason, ticket_order_id: input.orderId },
  })
  return 'cancelled'
}

/**
 * «Devolver» desde Ventas online, sin entrar a Mercado Pago: pide la
 * devolución total y la aplica por el mismo camino que el webhook (la compra
 * pasa a «Devuelto» y la seña de la reserva a 0). Después cancela la reserva
 * si la persona todavía no llegó.
 */
export async function refundTicketOrder(
  slug: string,
  orderId: string,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { ok: false, message: 'Compra inválida.' }
  const tenantId = access.tenant.id

  const service = createServiceClient() as SBAny
  const { data, error } = await service
    .from('ticket_orders')
    .select(
      'id, branch_id, status, mp_payment_id, mp_payment_type, reservation_id, paid_cents, total_cents',
    )
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    .maybeSingle()
  if (error) {
    console.error('[ticketing.refundTicketOrder] leer compra', {
      tenantId,
      orderId,
      code: error.code,
    })
    return { ok: false, message: 'No pudimos leer la compra. Probá de nuevo.' }
  }
  const order = data as {
    branch_id: string | null
    status: string
    mp_payment_id: string | null
    mp_payment_type: string | null
    reservation_id: string | null
    paid_cents: number | null
    total_cents: number
  } | null
  if (!order) return { ok: false, message: 'No encontramos esa compra.' }
  if (!(await seesBranch(slug, order.branch_id))) return OTHER_BRANCH_ORDER
  if (order.status === 'refunded') return { ok: true, message: 'Esa compra ya estaba devuelta.' }
  if (isManualTransfer(order.mp_payment_type)) {
    // Mercado Pago no conoce esta plata: no hay nada que pedirle.
    return { ok: false, message: 'Esta compra se pagó por transferencia: anulala desde Ventas.' }
  }
  if (order.status !== 'approved' || !order.mp_payment_id) {
    return { ok: false, message: 'Solo se puede devolver una compra pagada.' }
  }
  const paymentId = order.mp_payment_id

  const creds = await getMercadoPagoCredentials(tenantId)
  if (!creds) return { ok: false, message: 'Conectá Mercado Pago para poder devolver.' }

  let refundError: MercadoPagoError | null = null
  try {
    await refundPayment(creds.accessToken, paymentId, randomUUID())
  } catch (error) {
    if (!(error instanceof MercadoPagoError)) throw error
    refundError = error
    console.error('[ticketing.refundTicketOrder] devolución', {
      tenantId,
      orderId,
      status: error.status,
      code: error.code,
      message: error.message,
    })
    if (error.isAuth) {
      return {
        ok: false,
        message: 'Mercado Pago no acepta la cuenta conectada. Volvé a conectarla y probá de nuevo.',
      }
    }
  }

  // El mismo camino que el webhook. También verifica: si la devolución falló
  // porque un intento anterior ya la había hecho (se cortó antes de contestar),
  // el pago figura devuelto y está todo bien.
  let outcome: SettleOutcome | null = null
  try {
    outcome = await reconcilePaymentById({ tenantId, paymentId, source: 'panel' })
  } catch (error) {
    console.error('[ticketing.refundTicketOrder] aplicar', {
      tenantId,
      orderId,
      error: error instanceof Error ? error.message : 'unknown',
    })
  }
  const refunded = outcome?.kind === 'settled' && outcome.status === 'refunded'

  if (refundError && !refunded) {
    return refundError.status === 0
      ? { ok: false, message: 'Mercado Pago no respondió. Probá en un ratito.' }
      : {
          ok: false,
          message:
            'Mercado Pago no dejó hacer la devolución. Lo más común: la cuenta necesita saldo disponible por ese monto, y la plata «a liquidar» no cuenta. Probá cuando se libere o devolvela desde Mercado Pago.',
        }
  }

  const reservation = order.reservation_id
    ? await cancelRefundedReservation({
        tenantId,
        userId: access.user.id,
        reservationId: order.reservation_id,
        orderId,
      })
    : null

  const paidCents = Number(order.paid_cents ?? order.total_cents)
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'ticket_order.refund_requested',
    entity: 'ticket_order',
    entityId: orderId,
    // Sin nombre ni teléfono (CLAUDE.md §9).
    payload: { paid_cents: paidCents, refunded_now: refunded, reservation },
  })

  revalidateOrderChange(slug, order.reservation_id)

  const pesos = formatPesos(paidCents)
  const reservationNote =
    reservation === 'cancelled'
      ? ' y cancelamos la reserva'
      : reservation === 'not_pending'
        ? '. La reserva no se tocó porque ya no estaba pendiente'
        : reservation === 'error'
          ? '. No pudimos cancelar la reserva: cancelala desde Reservas'
          : ''
  return {
    ok: true,
    message: refunded
      ? `Devolvimos ${pesos}${reservationNote}.`
      : `Mercado Pago está procesando la devolución de ${pesos}${reservationNote}. En unos minutos la compra figura como devuelta.`,
  }
}

// ──────────────────────────────────────────────
// Transferencias
// ──────────────────────────────────────────────

type TransferOrderRow = {
  branch_id: string | null
  status: string
  event_date: string
  total_cents: number
  mp_payment_id: string | null
  mp_payment_type: string | null
  reservation_id: string | null
  hold_expires_at: string
  /** «Ya pagó» / «No pagó» (Ventas online, 30/11/2026). */
  dismissed_reason: string | null
}

async function readTransferOrder(
  tenantId: string,
  orderId: string,
): Promise<{ ok: true; order: TransferOrderRow | null } | { ok: false }> {
  const service = createServiceClient() as SBAny
  const { data, error } = await service
    .from('ticket_orders')
    .select(
      'branch_id, status, event_date, total_cents, mp_payment_id, mp_payment_type, reservation_id, hold_expires_at, dismissed_reason',
    )
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    .maybeSingle()
  if (error) {
    console.error('[ticketing.transfer] leer compra', { tenantId, orderId, code: error.code })
    return { ok: false }
  }
  return { ok: true, order: data as TransferOrderRow | null }
}

/** No hay un pago de Mercado Pago detrás: se aplica lo que una persona confirmó. */
function transferPayment(
  orderId: string,
  paymentId: string,
  status: 'approved' | 'refunded',
  totalCents: number,
): MercadoPagoPayment {
  return {
    id: paymentId,
    status,
    status_detail: MANUAL_TRANSFER,
    external_reference: orderId,
    transaction_amount: centsToMercadoPagoAmount(totalCents),
    currency_id: 'ARS',
    date_approved: status === 'approved' ? new Date().toISOString() : null,
    payment_type_id: MANUAL_TRANSFER,
  }
}

/** El comentario de la reserva lo escribe la base, y habla de Mercado Pago. */
async function rewriteReservationComment(
  tenantId: string,
  reservationId: string,
  rewrite: (comment: string) => string,
): Promise<void> {
  const service = createServiceClient() as SBAny
  const { data, error } = await service
    .from('salon_reservations')
    .select('comments')
    .eq('tenant_id', tenantId)
    .eq('id', reservationId)
    .maybeSingle()
  if (error) {
    console.error('[ticketing.transfer] leer comentario', { tenantId, code: error.code })
    return
  }
  const comments = (data as { comments: string | null } | null)?.comments
  if (!comments) return
  const next = rewrite(comments)
  if (next === comments) return
  const { error: updateError } = await service
    .from('salon_reservations')
    .update({ comments: next })
    .eq('tenant_id', tenantId)
    .eq('id', reservationId)
  if (updateError) {
    console.error('[ticketing.transfer] guardar comentario', { tenantId, code: updateError.code })
  }
}

/**
 * «Confirmar transferencia» de Ventas online: alguien vio la plata en la cuenta. La
 * compra se aprueba por el mismo camino que un pago de Mercado Pago, así que se crea la
 * reserva y la entrada pasa a tener el QR. Sin cupo, la reserva se carga igual y queda
 * marcada con sobrecupo, como cuando alguien paga después de que se le venció el lugar.
 *
 * La hacen el dueño y la anfitriona: ella recibe el «ya transferí», les pregunta a los socios y
 * confirma (pedido del 06/11/2026). Queda en audit_log con quién fue. Anular sigue siendo del dueño.
 */
export async function confirmTicketTransfer(
  slug: string,
  orderId: string,
): Promise<TicketingActionState> {
  const access = await authorizeNeed(slug, 'online_sales')
  if (!access) return NO_TRANSFER_ACCESS
  if (!orderIdSchema.safeParse(orderId).success) return { ok: false, message: 'Compra inválida.' }
  const tenantId = access.tenant.id

  const read = await readTransferOrder(tenantId, orderId)
  if (!read.ok) return { ok: false, message: 'No pudimos leer la compra. Probá de nuevo.' }
  const order = read.order
  if (!order) return { ok: false, message: 'No encontramos esa compra.' }
  // La anfitriona confirma las de su sucursal (un dueño, las de todas).
  if (!(await seesBranch(slug, order.branch_id))) return OTHER_BRANCH_ORDER
  // También cubre el segundo toque y a Mercado Pago aprobando mientras tanto.
  if (order.status === 'approved') return { ok: true, message: 'Esa compra ya está paga.' }
  if (!canConfirmTransfer(order)) {
    return { ok: false, message: 'Esa compra ya no se puede confirmar.' }
  }
  // Marcada «Ya pagó» / «No pagó» desde otra pestaña: confirmar cargaría otra reserva. Primero se
  // deshace la marca (el botón está al lado).
  if (order.dismissed_reason) {
    return {
      ok: false,
      message: `Esa compra está marcada «${order.dismissed_reason === 'paid_elsewhere' ? 'Ya pagó' : 'No pagó'}». Tocá «Deshacer» y confirmala.`,
    }
  }

  const totalCents = Number(order.total_cents)
  let outcome: SettleOutcome
  try {
    outcome = await applyPayment(
      tenantId,
      transferPayment(orderId, transferPaymentId(orderId), 'approved', totalCents),
      'panel',
    )
  } catch (error) {
    console.error('[ticketing.confirmTicketTransfer] aplicar', {
      tenantId,
      orderId,
      error: error instanceof Error ? error.message : 'unknown',
    })
    return { ok: false, message: 'No pudimos confirmar la transferencia. Probá de nuevo.' }
  }
  if (outcome.kind !== 'settled' || outcome.status !== 'approved') {
    return { ok: false, message: 'No pudimos confirmar la transferencia. Probá de nuevo.' }
  }

  if (outcome.reservationId) {
    await rewriteReservationComment(tenantId, outcome.reservationId, transferReservationComment)
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'ticket_order.transfer_confirmed',
    entity: 'ticket_order',
    entityId: orderId,
    // Sin nombre ni teléfono (CLAUDE.md §9).
    payload: {
      paid_cents: totalCents,
      reservation_id: outcome.reservationId,
      attention: outcome.attention,
    },
  })
  revalidateOrderChange(slug, outcome.reservationId)

  if (outcome.attention === 'event_missing') {
    return {
      ok: true,
      message: 'Quedó paga, pero esa fecha ya no está en el calendario: cargá la reserva a mano.',
    }
  }
  return {
    ok: true,
    message:
      outcome.attention === 'overbooked'
        ? 'Reserva cargada con sobrecupo: revisá el cupo de esa función. Mandale la entrada por WhatsApp.'
        : 'Listo: la reserva está cargada. Mandale la entrada por WhatsApp.',
  }
}

/**
 * «Anular»: deshace una transferencia confirmada por error, o que hubo que devolver. La
 * entrada deja de valer y se cancela la reserva si todavía no llegaron. La plata no pasa
 * por el sistema: si ya estaba en la cuenta, la devuelve el bar.
 */
export async function voidTicketTransfer(
  slug: string,
  orderId: string,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  if (!orderIdSchema.safeParse(orderId).success) return { ok: false, message: 'Compra inválida.' }
  const tenantId = access.tenant.id

  const read = await readTransferOrder(tenantId, orderId)
  if (!read.ok) return { ok: false, message: 'No pudimos leer la compra. Probá de nuevo.' }
  const order = read.order
  if (!order) return { ok: false, message: 'No encontramos esa compra.' }
  if (!(await seesBranch(slug, order.branch_id))) return OTHER_BRANCH_ORDER
  if (order.status === 'refunded') {
    return { ok: true, message: 'Esa transferencia ya estaba anulada.' }
  }
  if (
    order.status !== 'approved' ||
    !isManualTransfer(order.mp_payment_type) ||
    !order.mp_payment_id
  ) {
    return { ok: false, message: 'Solo se puede anular una transferencia confirmada.' }
  }

  const totalCents = Number(order.total_cents)
  try {
    await applyPayment(
      tenantId,
      transferPayment(orderId, order.mp_payment_id, 'refunded', totalCents),
      'panel',
    )
  } catch (error) {
    console.error('[ticketing.voidTicketTransfer] aplicar', {
      tenantId,
      orderId,
      error: error instanceof Error ? error.message : 'unknown',
    })
    return { ok: false, message: 'No pudimos anular la transferencia. Probá de nuevo.' }
  }

  const reservation = order.reservation_id
    ? await cancelRefundedReservation({
        tenantId,
        userId: access.user.id,
        reservationId: order.reservation_id,
        orderId,
        reason: TRANSFER_VOID_REASON,
      })
    : null
  if (order.reservation_id) {
    await rewriteReservationComment(tenantId, order.reservation_id, voidedReservationComment)
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'ticket_order.transfer_voided',
    entity: 'ticket_order',
    entityId: orderId,
    payload: { paid_cents: totalCents, reservation },
  })
  revalidateOrderChange(slug, order.reservation_id)

  return {
    ok: true,
    message:
      reservation === 'cancelled'
        ? 'Transferencia anulada y reserva cancelada.'
        : reservation === 'not_pending'
          ? 'Transferencia anulada. La reserva no se tocó porque ya no estaba pendiente.'
          : reservation === 'error'
            ? 'Transferencia anulada. No pudimos cancelar la reserva: cancelala desde Reservas.'
            : 'Transferencia anulada.',
  }
}

const MARK_AUDIT: Record<'paid_elsewhere' | 'not_paid' | 'undo', string> = {
  paid_elsewhere: 'ticket_order.marked_paid_elsewhere',
  not_paid: 'ticket_order.marked_not_paid',
  undo: 'ticket_order.mark_undone',
}

const MARK_MESSAGE: Record<'paid_elsewhere' | 'not_paid' | 'undo', string> = {
  paid_elsewhere: 'Listo: «Ya pagó». Salió de «Por confirmar».',
  not_paid: 'Listo: «No pagó». Salió de «Por confirmar».',
  undo: 'Listo: volvió a «Por confirmar».',
}

/**
 * «Ya pagó» / «No pagó» en Ventas online, o `reason: null` para deshacerlo. Pedido de Nacho Badra
 * (video del 27/11/2026): una compra que Mercado Pago no cobró y que se pagó de otra forma (otra
 * compra, efectivo, otro número) no tiene que seguir con «Confirmar transferencia». «No pagó» es
 * para las que nunca llegaron. Ninguna de las dos toca la compra, los lugares ni la reserva: solo la
 * sacan de «Por confirmar» (ticket_orders.dismissed_*, migración 20261130141651).
 *
 * La hacen el dueño y la anfitriona, como «Confirmar transferencia», con la sesión validada y
 * service_role (la tabla es de solo lectura para la API). Queda en audit_log con quién fue.
 */
export async function markTicketOrder(
  slug: string,
  input: OrderMarkInput,
): Promise<TicketingActionState> {
  const access = await authorizeNeed(slug, 'online_sales')
  if (!access) {
    return { ok: false, message: 'Tu usuario no puede marcar compras. Pedíselo a un dueño.' }
  }
  const parsed = orderMarkSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Compra inválida.' }
  const { order_id: orderId, reason } = parsed.data
  const tenantId = access.tenant.id

  const read = await readTransferOrder(tenantId, orderId)
  if (!read.ok) return { ok: false, message: 'No pudimos leer la compra. Probá de nuevo.' }
  const order = read.order
  if (!order) return { ok: false, message: 'No encontramos esa compra.' }
  if (!(await seesBranch(slug, order.branch_id))) return OTHER_BRANCH_ORDER
  if (order.status === 'approved') {
    return { ok: true, message: 'Esa compra ya está paga: no hace falta marcarla.' }
  }
  if (order.status !== 'pending' && order.status !== 'rejected') {
    return { ok: false, message: 'Esa compra ya no se puede marcar.' }
  }

  const current = order.dismissed_reason
  if (reason === null) {
    if (!current) return { ok: true, message: 'Ya estaba en «Por confirmar».' }
  } else {
    if (current === reason) return { ok: true, message: MARK_MESSAGE[reason] }
    // Mientras paga, Mercado Pago todavía la puede aprobar: se marca cuando se le vence el lugar.
    if (!holdExpired(order.hold_expires_at, new Date())) {
      return { ok: false, message: 'Todavía está pagando: esperá a que se le venza el lugar.' }
    }
  }

  const service = createServiceClient() as SBAny
  const { data, error } = await service
    .from('ticket_orders')
    .update(
      reason
        ? {
            dismissed_reason: reason,
            dismissed_at: new Date().toISOString(),
            dismissed_by: access.user.id,
          }
        : { dismissed_reason: null, dismissed_at: null, dismissed_by: null },
    )
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    // Si Mercado Pago la aprobó en el medio, no se toca.
    .in('status', ['pending', 'rejected'])
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) console.error('[ticketing.markTicketOrder]', { tenantId, orderId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el cambio. Probá de nuevo.' }
  }

  const key = reason ?? 'undo'
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: MARK_AUDIT[key],
    entity: 'ticket_order',
    entityId: orderId,
    // Sin nombre ni teléfono (CLAUDE.md §9).
    payload: { from: current, to: reason, status: order.status, source: 'ventas_online' },
  })
  revalidatePath(`/${slug}/ventas-online`)
  return { ok: true, message: MARK_MESSAGE[key] }
}

// ──────────────────────────────────────────────
// Cupo de las funciones
// ──────────────────────────────────────────────

const NO_CAPACITY_ACCESS: TicketingActionState = {
  ok: false,
  message: 'Tu usuario no puede cambiar el cupo. Pedíselo a un dueño.',
}

/**
 * Cuántas personas entran en una función de la cartelera (Ventas online › Funciones). Pedido de
 * los socios del 11/11/2026: el cine lleva 54, pero a veces van a 100 y a veces a menos, y lo
 * tiene que poder cambiar Luz sin pedírselo a nadie. Lo hacen el dueño y la anfitriona: es lo
 * mismo que ella ya puede hacer desde el calendario (RLS `sev_staff_write`), puesto donde se
 * miran las ventas. La cartelera recalcula sola lo que queda.
 *
 * No baja de lo reservado: esa gente entra igual. Queda en audit_log con quién fue y de cuánto a
 * cuánto.
 */
export async function setFunctionCapacity(
  slug: string,
  input: FunctionCapacityInput,
): Promise<TicketingActionState> {
  const access = await authorizeNeed(slug, 'online_sales')
  if (!access) return NO_CAPACITY_ACCESS
  const parsed = functionCapacitySchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Revisá el cupo.',
      field: 'capacity',
    }
  }
  const tenantId = access.tenant.id
  const { event_id: eventId, capacity } = parsed.data

  let fn: Awaited<ReturnType<typeof getCapacityFunction>>
  try {
    fn = await getCapacityFunction(tenantId, eventId)
  } catch {
    return { ok: false, message: 'No pudimos leer la función. Probá de nuevo.' }
  }
  if (!fn) return { ok: false, message: 'Esa función ya empezó o no está en la cartelera.' }
  // El cupo es de la sala de esa sucursal: lo cambia quien trabaja ahí (un dueño, cualquiera).
  if (!(await seesBranch(slug, fn.branchId))) {
    return { ok: false, message: 'Esa función es de una sucursal que no tenés asignada.' }
  }
  const below = capacityBelowReserved(capacity, fn.reserved)
  if (below) return { ok: false, message: below, field: 'capacity' }
  if (capacity === fn.capacity) return { ok: true, message: `Ya entraban ${capacity}.` }

  // Con la sesión de quien guarda: la RLS del calendario decide quién puede.
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('scheduled_events')
    .update({ capacity })
    .eq('tenant_id', tenantId)
    .eq('id', eventId)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) console.error('[ticketing.setFunctionCapacity]', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el cupo. Probá de nuevo.' }
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'scheduled_event.capacity_changed',
    entity: 'scheduled_event',
    entityId: eventId,
    payload: { from: fn.capacity, to: capacity, reserved: fn.reserved, source: 'ventas_online' },
  })
  revalidateTicketing(slug)
  revalidatePath(`/${slug}/ventas-online/funciones`)
  revalidatePath(`/${slug}/eventos`, 'layout')
  const left = seatsLeft(capacity, fn.reserved, fn.paying)
  return {
    ok: true,
    message: `Ahora entran ${capacity}. ${left === 1 ? 'Queda 1 lugar' : `Quedan ${left} lugares`} a la venta.`,
  }
}

/**
 * Frenar o volver a prender la venta online de una fecha (Ventas online › Funciones y cupos).
 * Pedido de Nacho Badra del 26/11/2026: la gente reserva para fechas lejanas y él necesita llenar
 * la próxima, así que frena las otras y las va prendiendo. La frenada sigue en la cartelera, como
 * «Agotado» (30/11/2026), y no se puede comprar (lo controla también `ticketing_create_order`). Las
 * reservas que se cargan a mano y las compras que ya estaban pagando no cambian.
 *
 * Lo hacen el dueño y la anfitriona, como el cupo, y queda en audit_log con quién fue.
 */
export async function setFunctionSales(
  slug: string,
  input: FunctionSalesInput,
): Promise<TicketingActionState> {
  const access = await authorizeNeed(slug, 'online_sales')
  if (!access) {
    return { ok: false, message: 'Tu usuario no puede frenar la venta. Pedíselo a un dueño.' }
  }
  const parsed = functionSalesSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Revisá la función.' }
  }
  const tenantId = access.tenant.id
  const { event_id: eventId, paused } = parsed.data

  let fn: Awaited<ReturnType<typeof getCapacityFunction>>
  try {
    fn = await getCapacityFunction(tenantId, eventId)
  } catch {
    return { ok: false, message: 'No pudimos leer la función. Probá de nuevo.' }
  }
  if (!fn) return { ok: false, message: 'Esa función ya empezó o no está en la cartelera.' }
  if (!(await seesBranch(slug, fn.branchId))) {
    return { ok: false, message: 'Esa función es de una sucursal que no tenés asignada.' }
  }
  const left = seatsLeft(fn.capacity, fn.reserved, fn.paying)
  if (fn.paused === paused) {
    return {
      ok: true,
      message: paused ? 'La venta ya estaba frenada.' : 'La venta ya estaba prendida.',
    }
  }

  // Con la sesión de quien guarda: la RLS del calendario decide quién puede.
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('scheduled_events')
    .update({ online_sales_paused: paused })
    .eq('tenant_id', tenantId)
    .eq('id', eventId)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) console.error('[ticketing.setFunctionSales]', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el cambio. Probá de nuevo.' }
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: paused ? 'scheduled_event.sales_paused' : 'scheduled_event.sales_resumed',
    entity: 'scheduled_event',
    entityId: eventId,
    payload: {
      capacity: fn.capacity,
      reserved: fn.reserved,
      left,
      source: 'ventas_online',
    },
  })
  revalidateTicketing(slug)
  revalidatePath(`/${slug}/ventas-online/funciones`)
  return { ok: true, message: salesToggleMessage(paused, left) }
}

/**
 * «Avisar cuántos quedan» de una fecha (Ventas online › Funciones y cupos). Pedido de Nacho Badra
 * (30/11/2026): que la cartelera muestre el botón de urgencia con cuántos lugares quedan, pudiendo
 * configurar el número X inicial con el que arranca y que se vaya restando solo a medida que se
 * vende (quedando en un mínimo de 2 lugares si sigue habiendo cupo real en el salón).
 *
 * Lo hacen el dueño y la anfitriona, como la venta y el cupo, con su sesión (la RLS del calendario),
 * y queda en audit_log con quién fue.
 */
export async function setFunctionShowLeft(
  slug: string,
  input: FunctionShowLeftInput,
): Promise<TicketingActionState> {
  const access = await authorizeNeed(slug, 'online_sales')
  if (!access) {
    return { ok: false, message: 'Tu usuario no puede cambiar la cartelera. Pedíselo a un dueño.' }
  }
  const parsed = functionShowLeftSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Revisá la función.' }
  }
  const tenantId = access.tenant.id
  const { event_id: eventId, show, count } = parsed.data

  let fn: Awaited<ReturnType<typeof getCapacityFunction>>
  try {
    fn = await getCapacityFunction(tenantId, eventId)
  } catch {
    return { ok: false, message: 'No pudimos leer la función. Probá de nuevo.' }
  }
  if (!fn) return { ok: false, message: 'Esa función ya empezó o no está en la cartelera.' }
  if (!(await seesBranch(slug, fn.branchId))) {
    return { ok: false, message: 'Esa función es de una sucursal que no tenés asignada.' }
  }
  const left = seatsLeft(fn.capacity, fn.reserved, fn.paying)
  const used = fn.reserved + fn.paying
  if (fn.showLeft === show && (count === undefined || fn.shownLeft === count)) {
    return {
      ok: true,
      message: show ? 'Ya avisaba cuántos quedan.' : 'Ya no avisaba cuántos quedan.',
    }
  }

  const updateValues: Record<string, unknown> = { online_show_left: show }
  if (show && count !== undefined) {
    updateValues.online_show_left_cap = used + count
  } else if (!show && fn.shownLeft !== undefined) {
    updateValues.online_show_left_cap = null
  }

  // Con la sesión de quien guarda: la RLS del calendario decide quién puede.
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('scheduled_events')
    .update(updateValues)
    .eq('tenant_id', tenantId)
    .eq('id', eventId)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    if (error) console.error('[ticketing.setFunctionShowLeft]', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el cambio. Probá de nuevo.' }
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: show ? 'scheduled_event.show_left_on' : 'scheduled_event.show_left_off',
    entity: 'scheduled_event',
    entityId: eventId,
    payload: {
      capacity: fn.capacity,
      reserved: fn.reserved,
      left,
      ...(show && count !== undefined ? { shown_left: count } : {}),
      source: 'ventas_online',
    },
  })
  revalidateTicketing(slug)
  revalidatePath(`/${slug}/ventas-online/funciones`)
  return {
    ok: true,
    message: showLeftToggleMessage(show, {
      left,
      capacity: fn.capacity,
      paused: fn.paused,
      ...(show && count !== undefined ? { shownLeft: count } : {}),
    }),
  }
}
