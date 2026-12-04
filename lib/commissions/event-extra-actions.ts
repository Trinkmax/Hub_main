'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { getBranchScope } from '@/lib/branches/scope'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { branchVisible } from '@/lib/ticketing/branches'

/**
 * El botoncito «Pauta» de cada fecha (pedido de Nacho Badra, 02/12/2026: «un botoncito que yo ponga acá, pautado o no
 * pautado»). Decide si quien reserva cobra el extra de esa función, así que lo marca quien carga la pauta en «Cómo nos
 * fue» (permiso `event_results`) y nunca quien cobra: la base lo controla también (`tg_event_advertised_guard`).
 */

// biome-ignore lint/suspicious/noExplicitAny: función nueva, sin tipos generados todavía
type SBAny = any

const schema = z.object({
  event_id: z.string().uuid('Esa fecha no existe.'),
  advertised: z.boolean({ error: 'Decí si tuvo pauta.' }),
})

export type EventAdvertisedInput = z.input<typeof schema>
export type EventAdvertisedResult = { ok: boolean; message: string }

const FORBIDDEN = 'La pauta la marca un dueño.'
const FAILED = 'No pudimos guardar la pauta. Probá de nuevo.'

export async function setEventAdvertised(
  slug: string,
  input: EventAdvertisedInput,
): Promise<EventAdvertisedResult> {
  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(slug)
    requirePermission(access, 'event_results')
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return { ok: false, message: FORBIDDEN }
    }
    throw error
  }
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Revisá la fecha.' }
  }
  const { event_id: eventId, advertised } = parsed.data
  const tenantId = access.tenant.id

  const supabase = (await createClient()) as SBAny
  const [{ data: event, error: readError }, scope] = await Promise.all([
    supabase
      .from('scheduled_events')
      .select('branch_id')
      .eq('tenant_id', tenantId)
      .eq('id', eventId)
      .maybeSingle(),
    getBranchScope(slug),
  ])
  if (readError) {
    console.error('[commissions.setEventAdvertised.read]', { tenantId, code: readError.code })
    return { ok: false, message: FAILED }
  }
  if (!event) return { ok: false, message: 'Esa fecha ya no está en el calendario.' }
  if (!branchVisible(scope, (event as { branch_id: string | null }).branch_id)) {
    return { ok: false, message: 'Esa fecha es de una sucursal que no tenés asignada.' }
  }

  const { data: changed, error } = await supabase.rpc('set_event_advertised', {
    p_tenant_id: tenantId,
    p_event_id: eventId,
    p_advertised: advertised,
  })
  if (error) {
    const text = String(error.message ?? '')
    if (error.code === '42501') return { ok: false, message: FORBIDDEN }
    if (text.includes('event_has_ad_spend')) {
      return {
        ok: false,
        message:
          'Esa fecha tiene gasto de pauta cargado en «Cómo nos fue». Si no tuvo, corregilo ahí primero.',
      }
    }
    if (text.includes('event_is_private_group')) {
      return { ok: false, message: 'Es un grupo privado: no lleva pauta.' }
    }
    console.error('[commissions.setEventAdvertised]', { tenantId, code: error.code })
    return { ok: false, message: FAILED }
  }

  if (changed === true) {
    await logAudit({
      tenantId,
      userId: access.user.id,
      action: 'scheduled_event.advertised_changed',
      entity: 'scheduled_event',
      entityId: eventId,
      payload: { advertised },
    })
    revalidatePath(`/${slug}/ventas-online/funciones`)
    revalidatePath(`/${slug}/estadisticas/comisiones`, 'layout')
    revalidatePath(`/${slug}/mis-numeros`)
  }
  return {
    ok: true,
    message: advertised
      ? 'Marcada con pauta.'
      : 'Marcada sin pauta: en esa función no hay extra para quien reserva.',
  }
}
