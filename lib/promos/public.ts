import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { type Promo, parsePromos } from './types'

/**
 * Las promos que el dueño muestra en la carta del QR (docs/features/promos.md). La carta es pública y no tiene sesión: se
 * leen con el cliente de servicio, como el resto del menú, y siempre por el bar.
 *
 * Nunca rompe la carta: si no se pueden leer, sale sin promos y queda en el log.
 */
export async function listMenuPromos(tenantId: string): Promise<Promo[]> {
  // Los tipos generados no conocen `promos` hasta que se regeneren contra la base con la migración.
  const service = createServiceClient() as unknown as SupabaseClient
  const { data, error } = await service
    .from('promos')
    .select(
      'id, name, description, kind, price_cents, other_price_cents, take, bp, pays, parts, scope, needs, methods, schedule, starts_on, ends_on, branch_ids, loaded_by, in_menu, active, position',
    )
    .eq('tenant_id', tenantId)
    .eq('in_menu', true)
    .eq('active', true)
    .is('archived_at', null)
    .order('position')
    .limit(20)
  if (error) {
    console.error('[promos.menu]', error.code, error.message)
    return []
  }
  return parsePromos(data)
}
