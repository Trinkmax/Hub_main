'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import type { CustomerByQr } from '@/lib/customers/queries'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { getCurrentUser } from '@/lib/tenant/current'
import { type EarnRate, resolveEarnRate } from './earn-rate'
import {
  createPartnerBenefitSchema,
  createPartnerSchema,
  createRewardSchema,
  createRuleSchema,
  createTierBenefitSchema,
  createTierSchema,
  reorderPartnerBenefitsSchema,
  reorderRewardsSchema,
  reorderTierBenefitsSchema,
  type UpdatePointsRedemptionConfigInput,
  updatePartnerBenefitSchema,
  updatePartnerSchema,
  updatePointsRedemptionConfigSchema,
  updateRewardSchema,
  updateTierBenefitSchema,
  updateTierSchema,
} from './schemas'

export type LoyaltyActionState = { ok: true; message?: string } | { ok: false; message: string }

/** Ventana del guard anti-doble-acreditación del mostrador. */
const DUPLICATE_AWARD_WINDOW_MS = 3 * 60 * 1000

function formatPesos(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString('es-AR')}`
}

export type AwardResult =
  | {
      ok: true
      customer_id: string
      points_awarded: number
      amount_cents: number
      new_balance: number
    }
  | { ok: false; message: string }

const awardSchema = z.object({
  customer_id: z.string().uuid(),
  amount_cents: z.coerce.number().int().min(1).max(1_000_000_000_000),
})

async function authorizeAnyStaff(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'loyalty')
    return access.tenant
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

export async function awardPointsByAmount(
  slug: string,
  payload: { customer_id: string; amount_cents: number },
): Promise<AwardResult> {
  const tenant = await authorizeAnyStaff(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = awardSchema.safeParse(payload)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos.' }
  }

  const supabase = await createClient()
  const { data: customer } = await supabase
    .from('customers')
    .select('id, tenant_id')
    .eq('id', parsed.data.customer_id)
    .is('deleted_at', null)
    .maybeSingle()
  if (!customer || customer.tenant_id !== tenant.id) {
    return { ok: false, message: 'Cliente no encontrado.' }
  }

  // Guard de doble acreditación. `award_points_by_amount` no tiene clave de
  // idempotencia: cada llamada inserta una visita sintética + su transacción,
  // así que un reintento de red, un doble tap o dos mozos escaneando el mismo QR
  // acreditan dos veces e inflan las stats del cliente. Acá cortamos el caso
  // real del mostrador (mismo socio, mismo monto, en la misma ronda).
  // No es a prueba de carreras — para eso hace falta un índice único parcial,
  // anotado en BACKLOG.md.
  const since = new Date(Date.now() - DUPLICATE_AWARD_WINDOW_MS).toISOString()
  const { data: recent } = await supabase
    .from('points_transactions')
    .select('id, payload, created_at')
    .eq('tenant_id', tenant.id)
    .eq('customer_id', parsed.data.customer_id)
    .eq('reason', 'qr_award')
    .gte('created_at', since)
    .limit(20)
  const duplicate = (recent ?? []).some(
    (row) =>
      Number((row.payload as { amount_cents?: number } | null)?.amount_cents) ===
      parsed.data.amount_cents,
  )
  if (duplicate) {
    return {
      ok: false,
      message: `Ya le acreditaste ${formatPesos(parsed.data.amount_cents)} recién. Si es otra consumición, esperá un momento o cargá el monto exacto.`,
    }
  }

  const { data, error } = await supabase.rpc('award_points_by_amount', {
    p_customer_id: parsed.data.customer_id,
    p_amount_cents: parsed.data.amount_cents,
  })
  if (error) {
    return { ok: false, message: error.message }
  }

  const result = (data ?? {}) as {
    visit_id?: string
    points_awarded?: number
    amount_cents?: number
    new_balance?: number
  }

  await logAudit({
    tenantId: tenant.id,
    userId: (await getCurrentUser())?.id ?? null,
    action: 'points.qr_award',
    entity: 'customer',
    entityId: parsed.data.customer_id,
    payload: { amount_cents: parsed.data.amount_cents, points: result.points_awarded ?? 0 },
  })

  revalidatePath(`/${slug}/clientes/${parsed.data.customer_id}`)
  revalidatePath(`/${slug}/salon/escanear`)

  return {
    ok: true,
    customer_id: parsed.data.customer_id,
    points_awarded: result.points_awarded ?? 0,
    amount_cents: result.amount_cents ?? parsed.data.amount_cents,
    new_balance: result.new_balance ?? 0,
  }
}

export async function lookupCustomerByQr(
  slug: string,
  qrToken: string,
): Promise<{ ok: true; customer: CustomerByQr } | { ok: false; message: string }> {
  const tenant = await authorizeAnyStaff(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  // Lazy import para no crear ciclo
  const { getCustomerByQrToken } = await import('@/lib/customers/queries')
  const customer = await getCustomerByQrToken({ tenantId: tenant.id, token: qrToken })
  if (!customer) return { ok: false, message: 'QR no reconocido.' }
  return { ok: true, customer }
}

/**
 * La tasa vigente del bar («1 punto cada $ X»), para que «Sumar puntos» del panel muestre cuántos
 * puntos suma el monto mientras se escribe. La hoja se abre desde varias pantallas, así que la pide
 * recién al abrirse en vez de cargarla en cada página. `null` si no se puede enunciar sin mentir.
 */
export async function loadEarnRate(slug: string): Promise<EarnRate | null> {
  const tenant = await authorizeAnyStaff(slug)
  if (!tenant) return null
  const { listRules } = await import('./queries')
  return resolveEarnRate(await listRules({ tenantId: tenant.id }))
}

async function authorizeOwner(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'club')
    return access.tenant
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

// ──────────────────────────────────────────────────────────
// Rules
// ──────────────────────────────────────────────────────────

export async function createPerAmountRule(
  slug: string,
  _prev: LoyaltyActionState,
  formData: FormData,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createRuleSchema.safeParse({
    type: 'per_amount',
    config: {
      every_cents: formData.get('every_cents'),
      points: formData.get('points'),
    },
    priority: formData.get('priority') ?? 0,
    active: formData.get('active') === 'on' || formData.get('active') === 'true',
  })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('points_rules').insert({
    tenant_id: tenant.id,
    type: parsed.data.type,
    config: parsed.data.config,
    priority: parsed.data.priority,
    active: parsed.data.active,
  })
  if (error) return { ok: false, message: 'No pudimos crear la regla.' }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'points_rule.created',
    entity: 'points_rule',
    payload: { type: parsed.data.type, config: parsed.data.config },
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Regla creada.' }
}

export async function createPerItemRule(
  slug: string,
  payload: { mode: 'item' | 'category'; targetId: string; points: number; priority: number },
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const config =
    payload.mode === 'item'
      ? { item_id: payload.targetId, points: payload.points }
      : { category_id: payload.targetId, points: payload.points }

  const parsed = createRuleSchema.safeParse({
    type: 'per_item',
    config,
    priority: payload.priority,
    active: true,
  })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('points_rules').insert({
    tenant_id: tenant.id,
    type: parsed.data.type,
    config: parsed.data.config,
    priority: parsed.data.priority,
    active: parsed.data.active,
  })
  if (error) return { ok: false, message: 'No pudimos crear la regla.' }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'points_rule.created',
    entity: 'points_rule',
    payload: { type: parsed.data.type, config: parsed.data.config },
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Regla creada.' }
}

export async function toggleRule(
  slug: string,
  ruleId: string,
  active: boolean,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const idParsed = z.string().uuid().safeParse(ruleId)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('points_rules')
    .update({ active })
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deleteRule(slug: string, ruleId: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const idParsed = z.string().uuid().safeParse(ruleId)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('points_rules')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos borrar.' }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'points_rule.deleted',
    entity: 'points_rule',
    entityId: idParsed.data,
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Rewards
// ──────────────────────────────────────────────────────────

export async function createReward(
  slug: string,
  _prev: LoyaltyActionState,
  formData: FormData,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createRewardSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description'),
    cost_points: formData.get('cost_points'),
    stock: formData.get('stock'),
    category: formData.get('category'),
    visible_in_catalog: formData.get('visible_in_catalog') !== 'false',
    min_tier_id: formData.get('min_tier_id'),
    image_url: formData.get('image_url'),
  })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('rewards').insert({
    tenant_id: tenant.id,
    name: parsed.data.name,
    description: parsed.data.description,
    cost_points: parsed.data.cost_points,
    stock: parsed.data.stock,
    category: parsed.data.category,
    visible_in_catalog: parsed.data.visible_in_catalog,
    min_tier_id: parsed.data.min_tier_id,
    image_url: parsed.data.image_url,
  })
  if (error) return { ok: false, message: 'No pudimos crear la recompensa.' }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'reward.created',
    entity: 'reward',
    payload: { name: parsed.data.name, cost_points: parsed.data.cost_points },
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Recompensa creada.' }
}

export async function updateReward(
  slug: string,
  payload: {
    id: string
    name: string
    description: string | null
    cost_points: number
    stock: number | null
    active: boolean
    category?: string | null
    visible_in_catalog?: boolean
    min_tier_id?: string | null
    image_url?: string | null
  },
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updateRewardSchema.safeParse(payload)
  if (!parsed.success) return { ok: false, message: 'Datos inválidos.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('rewards')
    .update({
      name: parsed.data.name,
      description: parsed.data.description,
      cost_points: parsed.data.cost_points,
      stock: parsed.data.stock,
      active: parsed.data.active,
      category: parsed.data.category,
      visible_in_catalog: parsed.data.visible_in_catalog,
      min_tier_id: parsed.data.min_tier_id,
      image_url: parsed.data.image_url,
    })
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Niveles del club (loyalty_tiers)
// ──────────────────────────────────────────────────────────

export async function createTier(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createTierSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('loyalty_tiers').insert({
    tenant_id: tenant.id,
    name: parsed.data.name,
    color: parsed.data.color,
    badge_icon: parsed.data.badge_icon,
    min_category_points: parsed.data.min_category_points,
    sort: parsed.data.sort,
    perks: parsed.data.perks,
    active: parsed.data.active,
  })
  if (error) {
    if (error.code === '23505') {
      return { ok: false, message: 'Ya existe un nivel con ese umbral de puntos.' }
    }
    return { ok: false, message: 'No pudimos crear el nivel.' }
  }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'loyalty_tier.created',
    entity: 'loyalty_tier',
    payload: { name: parsed.data.name, min_category_points: parsed.data.min_category_points },
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Nivel creado.' }
}

export async function updateTier(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updateTierSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('loyalty_tiers')
    .update({
      name: parsed.data.name,
      color: parsed.data.color,
      badge_icon: parsed.data.badge_icon,
      min_category_points: parsed.data.min_category_points,
      sort: parsed.data.sort,
      perks: parsed.data.perks,
      active: parsed.data.active,
    })
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)
  if (error) {
    if (error.code === '23505') {
      return { ok: false, message: 'Ya existe un nivel con ese umbral de puntos.' }
    }
    return { ok: false, message: 'No pudimos actualizar el nivel.' }
  }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deleteTier(slug: string, id: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('loyalty_tiers')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos borrar el nivel.' }

  await logAudit({
    tenantId: tenant.id,
    userId: null,
    action: 'loyalty_tier.deleted',
    entity: 'loyalty_tier',
    entityId: idParsed.data,
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deleteReward(slug: string, id: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('rewards')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) {
    if (error.code === '23503') {
      return {
        ok: false,
        message: 'No se puede borrar: hay canjes asociados. Pausá la recompensa.',
      }
    }
    return { ok: false, message: 'No pudimos borrar.' }
  }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Config de redención de puntos como descuento al cobrar
// ──────────────────────────────────────────────────────────

export async function updatePointsRedemptionConfigAction(
  slug: string,
  input: UpdatePointsRedemptionConfigInput,
): Promise<LoyaltyActionState> {
  // Está en la fila del bar (`tenants`), que solo escribe el dueño: quien maneja el Club por su rol no llega acá.
  const tenant = await authorizeOwner(slug)
  if (!tenant || (await requireTenantAccess(slug)).role !== 'owner') {
    return { ok: false, message: 'Esto lo cambia un dueño.' }
  }

  const parsed = updatePointsRedemptionConfigSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('tenants')
    .update({
      points_redemption_enabled: parsed.data.enabled,
      points_to_cents_rate: parsed.data.ratePointsToCents,
      points_redemption_max_pct: parsed.data.maxPct,
    })
    .eq('id', tenant.id)

  if (error) {
    console.error('[points.updateRedemptionConfig]', error.message)
    return { ok: false, message: 'No se pudo guardar la configuración.' }
  }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Configuración guardada' }
}

// ──────────────────────────────────────────────────────────
// Beneficios de nivel (tier_benefits)
// ──────────────────────────────────────────────────────────

type TierBenefitData = {
  tier_id: string
  kind: 'recurring_reward' | 'discount' | 'perk' | 'partner'
  label: string
  description: string | null
  icon: string | null
  image_url: string | null
  reward_id: string | null
  cadence: 'none' | 'birthday' | 'monthly'
  quantity: number
  discount_pct: number | null
  discount_scope: string | null
  partner_id: string | null
  sort: number
  active: boolean
}

/** Normaliza los campos según el kind (nulea lo que no aplica). */
function tierBenefitRow(tenantId: string, d: TierBenefitData) {
  return {
    tenant_id: tenantId,
    tier_id: d.tier_id,
    kind: d.kind,
    label: d.label,
    description: d.description,
    icon: d.icon,
    image_url: d.image_url,
    reward_id: d.kind === 'recurring_reward' ? d.reward_id : null,
    cadence: d.kind === 'recurring_reward' ? d.cadence : 'none',
    quantity: d.kind === 'recurring_reward' ? d.quantity : 1,
    discount_pct: d.kind === 'discount' ? d.discount_pct : null,
    discount_scope: d.kind === 'discount' ? d.discount_scope : null,
    partner_id: d.kind === 'partner' ? d.partner_id : null,
    sort: d.sort,
    active: d.active,
  }
}

export async function createTierBenefit(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createTierBenefitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('tier_benefits')
    .insert(tierBenefitRow(tenant.id, parsed.data))
  if (error) return { ok: false, message: 'No pudimos crear el beneficio.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Beneficio agregado.' }
}

export async function updateTierBenefit(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updateTierBenefitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { id, ...rest } = parsed.data
  const { error } = await supabase
    .from('tier_benefits')
    .update(tierBenefitRow(tenant.id, rest))
    .eq('id', id)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar el beneficio.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function toggleTierBenefit(
  slug: string,
  id: string,
  active: boolean,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('tier_benefits')
    .update({ active })
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deleteTierBenefit(slug: string, id: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('tier_benefits')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos borrar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Marcas aliadas (partners)
// ──────────────────────────────────────────────────────────

export async function createPartner(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createPartnerSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('partners').insert({
    tenant_id: tenant.id,
    name: parsed.data.name,
    logo_url: parsed.data.logo_url,
    category: parsed.data.category,
    url: parsed.data.url,
    active: parsed.data.active,
    sort: parsed.data.sort,
  })
  if (error) return { ok: false, message: 'No pudimos crear la marca.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Marca agregada.' }
}

export async function updatePartner(slug: string, input: unknown): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updatePartnerSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  // `discount_label` no se toca: es legacy de solo lectura (ver schemas).
  const { error } = await supabase
    .from('partners')
    .update({
      name: parsed.data.name,
      logo_url: parsed.data.logo_url,
      category: parsed.data.category,
      url: parsed.data.url,
      active: parsed.data.active,
      sort: parsed.data.sort,
    })
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar la marca.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function togglePartner(
  slug: string,
  id: string,
  active: boolean,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partners')
    .update({ active })
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deletePartner(slug: string, id: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partners')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) {
    if (error.code === '23503') {
      return { ok: false, message: 'No se puede borrar: hay beneficios usando esta marca.' }
    }
    return { ok: false, message: 'No pudimos borrar.' }
  }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

/**
 * Borra el `discount_label` viejo de la marca. Ese texto libre no sabía a qué
 * nivel aplicaba; la migración ya lo convirtió en un partner_benefit para todos
 * los niveles, así que el dueño puede limpiarlo cuando lo ve duplicado.
 */
export async function clearPartnerLegacyDiscount(
  slug: string,
  id: string,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partners')
    .update({ discount_label: null })
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos limpiar el descuento viejo.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true, message: 'Descuento viejo eliminado.' }
}

// ──────────────────────────────────────────────────────────
// Beneficios de marcas aliadas (partner_benefits + partner_benefit_tiers)
// ──────────────────────────────────────────────────────────

/**
 * Reescribe los niveles de un beneficio: borra los vínculos actuales y vuelve a
 * insertar los elegidos. Un beneficio sin niveles queda cargado pero invisible
 * (la UI lo avisa), no es un error.
 */
async function syncPartnerBenefitTiers(
  supabase: Awaited<ReturnType<typeof createClient>>,
  opts: { tenantId: string; benefitId: string; tierIds: string[] },
): Promise<boolean> {
  const { error: delError } = await supabase
    .from('partner_benefit_tiers')
    .delete()
    .eq('benefit_id', opts.benefitId)
    .eq('tenant_id', opts.tenantId)
  if (delError) return false
  if (opts.tierIds.length === 0) return true

  const { error: insError } = await supabase.from('partner_benefit_tiers').insert(
    opts.tierIds.map((tierId) => ({
      tenant_id: opts.tenantId,
      benefit_id: opts.benefitId,
      tier_id: tierId,
    })),
  )
  return !insError
}

export async function createPartnerBenefit(
  slug: string,
  input: unknown,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = createPartnerBenefitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('partner_benefits')
    .insert({
      tenant_id: tenant.id,
      partner_id: parsed.data.partner_id,
      label: parsed.data.label,
      description: parsed.data.description,
      discount_pct: parsed.data.discount_pct,
      image_url: parsed.data.image_url,
      active: parsed.data.active,
    })
    .select('id')
    .single()
  if (error || !data) {
    console.error('[points.createPartnerBenefit]', error?.message)
    return { ok: false, message: 'No pudimos crear el beneficio.' }
  }

  const linked = await syncPartnerBenefitTiers(supabase, {
    tenantId: tenant.id,
    benefitId: data.id,
    tierIds: parsed.data.tier_ids,
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return linked
    ? { ok: true, message: 'Beneficio agregado.' }
    : { ok: false, message: 'Se creó el beneficio pero no pudimos guardar los niveles.' }
}

export async function updatePartnerBenefit(
  slug: string,
  input: unknown,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updatePartnerBenefitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partner_benefits')
    .update({
      label: parsed.data.label,
      description: parsed.data.description,
      discount_pct: parsed.data.discount_pct,
      image_url: parsed.data.image_url,
      active: parsed.data.active,
    })
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)
  if (error) {
    console.error('[points.updatePartnerBenefit]', error.message)
    return { ok: false, message: 'No pudimos actualizar el beneficio.' }
  }

  const linked = await syncPartnerBenefitTiers(supabase, {
    tenantId: tenant.id,
    benefitId: parsed.data.id,
    tierIds: parsed.data.tier_ids,
  })

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return linked
    ? { ok: true }
    : { ok: false, message: 'Guardamos el beneficio pero no los niveles. Probá de nuevo.' }
}

export async function togglePartnerBenefit(
  slug: string,
  id: string,
  active: boolean,
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partner_benefits')
    .update({ active })
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos actualizar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function deletePartnerBenefit(slug: string, id: string): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }
  const idParsed = z.string().uuid().safeParse(id)
  if (!idParsed.success) return { ok: false, message: 'ID inválido.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('partner_benefits')
    .delete()
    .eq('id', idParsed.data)
    .eq('tenant_id', tenant.id)
  if (error) return { ok: false, message: 'No pudimos borrar.' }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

// ──────────────────────────────────────────────────────────
// Reordenamientos (drag & drop). Toda la escritura ocurre dentro de una RPC
// SECURITY DEFINER que revalida owner + tenant: acá sólo validamos la forma.
// ──────────────────────────────────────────────────────────

/** Mapea el error de las RPC de reorden a un mensaje accionable. */
function reorderErrorMessage(message: string): string {
  if (message.includes('forbidden')) return 'No tenés permiso para reordenar.'
  if (message.includes('not_found')) return 'No encontramos lo que estás reordenando.'
  return 'No pudimos guardar el orden.'
}

export async function reorderTierBenefits(
  slug: string,
  tierId: string,
  orderedIds: string[],
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = reorderTierBenefitsSchema.safeParse({ tier_id: tierId, ordered_ids: orderedIds })
  if (!parsed.success) return { ok: false, message: 'Orden inválido.' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('reorder_tier_benefits', {
    p_tier_id: parsed.data.tier_id,
    p_ordered_ids: parsed.data.ordered_ids,
  })
  if (error) return { ok: false, message: reorderErrorMessage(error.message) }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function reorderRewards(
  slug: string,
  orderedIds: string[],
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = reorderRewardsSchema.safeParse({ ordered_ids: orderedIds })
  if (!parsed.success) return { ok: false, message: 'Orden inválido.' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('reorder_rewards', {
    p_tenant_id: tenant.id,
    p_ordered_ids: parsed.data.ordered_ids,
  })
  if (error) return { ok: false, message: reorderErrorMessage(error.message) }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}

export async function reorderPartnerBenefits(
  slug: string,
  partnerId: string,
  orderedIds: string[],
): Promise<LoyaltyActionState> {
  const tenant = await authorizeOwner(slug)
  if (!tenant) return { ok: false, message: 'No tenés permiso.' }

  const parsed = reorderPartnerBenefitsSchema.safeParse({
    partner_id: partnerId,
    ordered_ids: orderedIds,
  })
  if (!parsed.success) return { ok: false, message: 'Orden inválido.' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('reorder_partner_benefits', {
    p_partner_id: parsed.data.partner_id,
    p_ordered_ids: parsed.data.ordered_ids,
  })
  if (error) return { ok: false, message: reorderErrorMessage(error.message) }

  revalidatePath(`/${slug}/club`)
  revalidatePath(`/${slug}/menu`)
  return { ok: true }
}
