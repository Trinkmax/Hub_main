import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { PROMO_COLUMNS, type Promo, parsePromos } from './types'

/**
 * Las promos que el dueño muestra en la carta del QR (docs/features/promos.md). La carta es pública y no tiene sesión: se
 * leen con el cliente de servicio, como el resto del menú, y siempre por el bar.
 *
 * Nunca rompe la carta: si no se pueden leer, sale sin promos y queda en el log. Una «a quien ya vino» no sale: en la carta
 * se leería como una promo para todos.
 */
export async function listMenuPromos(tenantId: string): Promise<Promo[]> {
  // Los tipos generados no conocen `promos` hasta que se regeneren contra la base con la migración.
  const service = createServiceClient() as unknown as SupabaseClient
  const { data, error } = await service
    .from('promos')
    .select(PROMO_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('in_menu', true)
    .eq('active', true)
    .eq('returning_only', false)
    .is('archived_at', null)
    .order('position')
    .limit(20)
  if (error) {
    console.error('[promos.menu]', error.code, error.message)
    return []
  }
  return parsePromos(data)
}
