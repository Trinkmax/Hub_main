import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { listMenu } from '@/lib/menu/queries'
import { createClient } from '@/lib/supabase/server'
import type { EditorMenu } from './draft'
import { type PromoStat, parseStats } from './stats'
import { type Promo, parsePromo } from './types'

/** Una promo del bar, con cuándo se tocó por última vez (para no pisar lo que cambió otra persona). */
export type PromoRow = Promo & { updated_at: string }

const COLUMNS =
  'id, name, description, kind, price_cents, other_price_cents, take, bp, pays, parts, scope, needs, methods, schedule, starts_on, ends_on, branch_ids, loaded_by, in_menu, active, position, updated_at'

/** Los días que suman los números de la lista. */
export const STATS_DAYS = 30

// Los tipos generados no conocen `promos` hasta que se regeneren contra la base con la migración.
const untyped = async () => (await createClient()) as unknown as SupabaseClient

function toRow(raw: unknown): PromoRow | null {
  const promo = parsePromo(raw)
  const updated = (raw as { updated_at?: unknown } | null)?.updated_at
  return promo && typeof updated === 'string' ? { ...promo, updated_at: updated } : null
}

export async function listPromos(tenantId: string): Promise<PromoRow[]> {
  const supabase = await untyped()
  const { data, error } = await supabase
    .from('promos')
    .select(COLUMNS)
    .eq('tenant_id', tenantId)
    .is('archived_at', null)
    .order('position')
    .order('created_at')
    .limit(200)
  if (error) {
    console.error('[promos.list]', error.code, error.message)
    throw new Error('promos_list')
  }
  return (data ?? []).flatMap((row) => toRow(row) ?? [])
}

export async function getPromo(tenantId: string, promoId: string): Promise<PromoRow | null> {
  const supabase = await untyped()
  const { data, error } = await supabase
    .from('promos')
    .select(COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('id', promoId)
    .is('archived_at', null)
    .maybeSingle()
  if (error) {
    console.error('[promos.get]', error.code, error.message)
    throw new Error('promos_get')
  }
  return toRow(data)
}

/** Cómo viene cada una en los últimos 30 días. Si no se puede leer, la lista va sin números. */
export async function getPromoStats(
  tenantId: string,
  timeZone: string,
  branchId: string | null,
): Promise<Map<string, PromoStat> | null> {
  // El día de servicio: hasta las 5 de la mañana sigue siendo la noche anterior.
  const today = new Date(Date.now() - 5 * 60 * 60 * 1000)
  const supabase = await untyped()
  const { data, error } = await supabase.rpc('promos_stats', {
    p_tenant_id: tenantId,
    p_from: formatInTimeZone(addDays(today, -(STATS_DAYS - 1)), timeZone, 'yyyy-MM-dd'),
    p_to: formatInTimeZone(today, timeZone, 'yyyy-MM-dd'),
    p_branch_id: branchId,
  })
  if (error) {
    console.error('[promos.stats]', error.code, error.message)
    return null
  }
  return parseStats(data)
}

/** La carta para elegir productos: grupos y productos, con su precio. */
export async function getEditorMenu(tenantId: string): Promise<EditorMenu> {
  const menu = await listMenu({ tenantId })
  return {
    categories: menu.categories.map((category) => ({
      id: category.id,
      name: category.name,
      parent_id: category.parent_id,
    })),
    items: menu.items.map((item) => ({
      id: item.id,
      name: item.name,
      category_id: item.category_id,
      price_cents: item.price_cents,
      active: item.active,
    })),
  }
}
