import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { cache } from 'react'
import { branchCookieName, cookieDeviceId, parseBranchCookie } from '@/lib/branches/cookie'
import { createClient } from '@/lib/supabase/server'
import type { CounterBoard } from './counter/types'
import { type PosError, toPosError } from './errors'
import type { FloorSnapshot, KitchenQueue, PosBranch, PosMenu, SessionDetail } from './types'

/**
 * Lecturas del punto de venta. Cada pantalla hace UNA ida a la base: las RPC
 * `pos_*` devuelven todo lo que la pantalla necesita ya armado (y chequean el
 * rol adentro).
 *
 * Las tablas y funciones nuevas todavía no están en `types/database.ts` (se
 * regenera aparte), así que se llaman por un cliente sin tipar y se tipa acá.
 */
async function untyped(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

export type PosRead<T> = { ok: true; data: T } | { ok: false; error: PosError }

async function read<T>(fn: string, args: Record<string, unknown>): Promise<PosRead<T>> {
  const supabase = await untyped()
  const { data, error } = await supabase.rpc(fn, args)
  if (error) {
    const parsed = toPosError(error)
    if (parsed.code === 'unknown') console.error(`[pos.${fn}]`, error.code, error.message)
    return { ok: false, error: parsed }
  }
  return { ok: true, data: data as T }
}

export type BranchRow = PosBranch & { address: string | null; position: number; active: boolean }

/** Las sucursales del bar, la principal primero. */
export const listBranches = cache(async (tenantId: string): Promise<BranchRow[]> => {
  const supabase = await untyped()
  const { data, error } = await supabase
    .from('branches')
    .select('id, name, short_name, slug, color, is_default, address, position, active')
    .eq('tenant_id', tenantId)
    .eq('active', true)
    .order('is_default', { ascending: false })
    .order('position', { ascending: true })
    .order('name', { ascending: true })
  if (error) {
    console.error('[pos.listBranches]', error.code, error.message)
    return []
  }
  return (data ?? []) as BranchRow[]
})

/**
 * Dónde se guarda en qué sucursal trabaja este dispositivo. Es la cookie de todo el sistema (lib/branches/cookie.ts):
 * también recuerda si el panel mira «Todas», sin perder la sucursal del dispositivo.
 */
export { branchCookieName } from '@/lib/branches/cookie'

/**
 * La sucursal en la que está trabajando este dispositivo: la que eligió (queda
 * guardada en el dispositivo, así la caja y la tele nunca preguntan), o la
 * principal. `chosen` dice si alguna vez eligió: con más de una sucursal y sin
 * elegir, la pantalla pregunta «¿dónde trabajás hoy?».
 *
 * `allowedIds`: las sucursales que esta persona tiene (`access.branches`). Un mozo del Cerro no ve ni puede pasar a
 * Alta Córdoba aunque la cookie o el link digan otra cosa.
 */
export async function getActiveBranch(
  tenantId: string,
  preferSlug?: string | null,
  allowedIds?: ReadonlyArray<string>,
): Promise<{ branches: BranchRow[]; active: BranchRow | null; chosen: boolean }> {
  const all = await listBranches(tenantId)
  const allowed = allowedIds ? new Set(allowedIds) : null
  const branches = allowed ? all.filter((branch) => allowed.has(branch.id)) : all
  if (branches.length === 0) return { branches, active: null, chosen: false }
  const bySlug = preferSlug ? branches.find((b) => b.slug === preferSlug) : undefined
  if (bySlug) return { branches, active: bySlug, chosen: true }
  const stored = cookieDeviceId(
    parseBranchCookie((await cookies()).get(branchCookieName(tenantId))?.value),
  )
  const byCookie = stored ? branches.find((b) => b.id === stored) : undefined
  if (byCookie) return { branches, active: byCookie, chosen: true }
  const fallback = branches.find((b) => b.is_default) ?? branches[0] ?? null
  return { branches, active: fallback, chosen: branches.length === 1 }
}

/** Hasta cuándo la sucursal está en práctica; `null` si no lo está (o si ya se venció). */
async function readPracticeUntil(branchId: string): Promise<string | null> {
  const supabase = await untyped()
  const { data, error } = await supabase
    .from('branches')
    .select('practice_until')
    .eq('id', branchId)
    .maybeSingle()
  if (error) {
    console.error('[pos.practice]', error.code, error.message)
    return null
  }
  const until = (data as { practice_until: string | null } | null)?.practice_until ?? null
  return until !== null && new Date(until).getTime() > Date.now() ? until : null
}

/** El salón de una sucursal, con si está en modo práctica. */
export async function getFloorSnapshot(branchId: string): Promise<PosRead<FloorSnapshot>> {
  const [snapshot, practiceUntil] = await Promise.all([
    read<FloorSnapshot>('pos_floor_snapshot', { p_branch_id: branchId }),
    readPracticeUntil(branchId),
  ])
  if (!snapshot.ok) return snapshot
  return { ok: true, data: { ...snapshot.data, practice_until: practiceUntil } }
}

export function getSessionDetail(sessionId: string): Promise<PosRead<SessionDetail>> {
  return read<SessionDetail>('pos_session_detail', { p_session_id: sessionId })
}

/** El mostrador: lo que falta cobrar o entregar, lo último que se cobró y lo que más sale por ahí. */
export function getCounterBoard(branchId: string): Promise<PosRead<CounterBoard>> {
  return read<CounterBoard>('pos_counter_board', { p_branch_id: branchId })
}

/** Los rubros «solo para cobrar» que puede ver esta persona. Si no se pueden leer, la comanda se arma igual. */
async function readChargeCategories(): Promise<ReadonlySet<string>> {
  const supabase = await untyped()
  const { data, error } = await supabase.from('menu_categories').select('id').eq('pos_only', true)
  if (error) {
    console.error('[pos.menu.pos_only]', error.code)
    return new Set()
  }
  return new Set(((data ?? []) as { id: string }[]).map((row) => row.id))
}

/**
 * La carta de una sucursal para comandar, con qué rubros son solo para cobrar (los eventos): de eso depende lo que dice
 * el botón. A cocina no van nunca, lo asegura la base (`private.pos_is_charge`).
 */
export async function getPosMenu(branchId: string): Promise<PosRead<PosMenu>> {
  const [menu, charges] = await Promise.all([
    read<PosMenu>('pos_menu', { p_branch_id: branchId }),
    readChargeCategories(),
  ])
  if (!menu.ok || charges.size === 0) return menu
  return {
    ok: true,
    data: {
      ...menu.data,
      categories: menu.data.categories.map((category) =>
        charges.has(category.id) ? { ...category, pos_only: true } : category,
      ),
    },
  }
}

/** La cocina como la muestran las pantallas: cada tanda entera. */
export function getKitchenQueue(branchId: string): Promise<PosRead<KitchenQueue>> {
  return read<KitchenQueue>('pos_kitchen_board', { p_branch_id: branchId })
}

/**
 * La misma cocina para imprimir: lo que cocina avisó después («Preparar café») viene como una tanda aparte, así
 * tiene su propio papel. Es la que leen también los programas de las comanderas. Sus ids no sirven para mover nada.
 */
export function getPaperQueue(branchId: string): Promise<PosRead<KitchenQueue>> {
  return read<KitchenQueue>('pos_kitchen_queue', { p_branch_id: branchId })
}
