'use server'

import type { SupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { isFeatureEnabled } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { orderPromosSchema, promoIdSchema, type SavePromoInput, savePromoSchema } from './schemas'

/**
 * Lo que escribe la sección Promos. Cada acción comprueba el permiso (`promos`, de fábrica solo los dueños), valida con zod
 * y llama a una función de la base, que vuelve a mirar el permiso, confirma que cada producto sea de este bar, deja el
 * renglón en la auditoría y les avisa a las comandas abiertas.
 */

export type PromoActionResult<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true; data: T })
  | { ok: false; message: string; code: string }

type Failure = { ok: false; message: string; code: string }

const INVALID: Failure = {
  ok: false,
  message: 'Falta completar algo, o hay un dato mal. Revisá lo que está marcado.',
  code: 'invalid',
}

const MESSAGES: Readonly<Record<string, string>> = {
  forbidden: 'No tenés permiso para armar promos. Pedíselo a un dueño.',
  promo_not_found: 'Esa promo ya no existe. Puede que la haya borrado otra persona.',
  stale_promo:
    'Otra persona cambió esta promo mientras la editabas. Abrila de nuevo para ver cómo quedó.',
  promo_parts_invalid:
    'Revisá lo que trae la promo: cada cosa necesita un nombre y al menos un producto.',
  promo_scope_empty: 'Elegí a qué productos va la promo.',
  promo_needs_invalid: 'Elegí con qué tiene que venir, o sacá la condición.',
  promo_branches_invalid: 'Elegí en qué sucursal corre.',
  too_many_promos: 'Son demasiadas promos: borrá las que ya no usás.',
  promo_invalid:
    'Hay algún dato que no se puede guardar. Revisá el precio, el porcentaje y las fechas.',
}

async function authorize(
  slug: string,
): Promise<{ tenantId: string; supabase: SupabaseClient } | Failure> {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'promos')
    if (!isFeatureEnabled(access.tenant, 'pos') && !access.isPlatformAdmin) {
      return {
        ok: false,
        message: 'El punto de venta no está prendido en este bar.',
        code: 'disabled',
      }
    }
    return {
      tenantId: access.tenant.id,
      supabase: (await createClient()) as unknown as SupabaseClient,
    }
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return { ok: false, message: 'Se cerró tu sesión. Volvé a entrar.', code: 'unauthenticated' }
    }
    if (error instanceof RoleRequiredError || error instanceof TenantNotFoundError) {
      return { ok: false, message: MESSAGES.forbidden ?? '', code: 'forbidden' }
    }
    throw error
  }
}

async function run<T>(
  slug: string,
  fn: string,
  args: (tenantId: string) => Record<string, unknown>,
): Promise<{ ok: true; data: T } | Failure> {
  const access = await authorize(slug)
  if ('ok' in access) return access
  const { data, error } = await access.supabase.rpc(fn, args(access.tenantId))
  if (error) {
    const code = Object.keys(MESSAGES).find((key) => error.message.includes(key))
    if (!code) console.error(`[promos.${fn}]`, error.code, error.message)
    return {
      ok: false,
      message: (code && MESSAGES[code]) || 'No se guardó. Revisá la conexión y probá de nuevo.',
      code: code ?? 'unknown',
    }
  }
  // La carta y la lista se vuelven a leer (las comandas abiertas se enteran por su canal).
  revalidatePath(`/${slug}/menu`, 'layout')
  return { ok: true, data: data as T }
}

export async function savePromo(
  slug: string,
  input: SavePromoInput,
): Promise<PromoActionResult<{ id: string; updatedAt: string }>> {
  const parsed = savePromoSchema.safeParse(input)
  if (!parsed.success) return INVALID
  const { id, active, expectedUpdatedAt, promo } = parsed.data
  const result = await run<{ id: string; updated_at: string }>(slug, 'save_promo', (tenantId) => ({
    p_tenant_id: tenantId,
    p_promo_id: id,
    p_payload: {
      ...promo,
      active,
      ...(id && expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}),
    },
  }))
  if (!result.ok) return result
  return { ok: true, data: { id: result.data.id, updatedAt: result.data.updated_at } }
}

export async function setPromoActive(
  slug: string,
  promoId: string,
  on: boolean,
): Promise<PromoActionResult> {
  if (!promoIdSchema.safeParse(promoId).success || typeof on !== 'boolean') return INVALID
  const result = await run(slug, 'set_promo_active', (tenantId) => ({
    p_tenant_id: tenantId,
    p_promo_id: promoId,
    p_on: on,
  }))
  return result.ok ? { ok: true } : result
}

/** Borrar una promo, o traerla de vuelta (`back`). Las mesas que la usaron la conservan. */
export async function archivePromo(
  slug: string,
  promoId: string,
  back = false,
): Promise<PromoActionResult> {
  if (!promoIdSchema.safeParse(promoId).success || typeof back !== 'boolean') return INVALID
  const result = await run(slug, 'archive_promo', (tenantId) => ({
    p_tenant_id: tenantId,
    p_promo_id: promoId,
    p_back: back,
  }))
  return result.ok ? { ok: true } : result
}

/** El orden de la lista: si dos rebajas van al mismo producto, gana la de más arriba. */
export async function orderPromos(slug: string, ids: string[]): Promise<PromoActionResult> {
  const parsed = orderPromosSchema.safeParse(ids)
  if (!parsed.success) return INVALID
  const result = await run(slug, 'order_promos', (tenantId) => ({
    p_tenant_id: tenantId,
    p_ids: parsed.data,
  }))
  return result.ok ? { ok: true } : result
}
