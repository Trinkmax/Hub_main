import 'server-only'
import type { BranchRef } from '@/lib/branches/types'
import { createClient } from '@/lib/supabase/server'
import { branchHasFloors } from './branch-scope'
import { type ReservationSector, sortSectors } from './sectors'

// Mismo patrón que el resto de lib/salon: `types/database.ts` todavía no conoce `reservable`.
// biome-ignore lint/suspicious/noExplicitAny: <generated types pending>
type SBAny = any

type AreaRow = {
  id: string
  name: string
  position: number
  branch_id: string
  reservable: boolean | null
}

type ElementRow = {
  area_id: string
  physical_tables: { capacity: number | null; active: boolean } | null
}

/**
 * Los sectores del plano de cada sucursal pedida, con sus lugares (docs/reservas.md › «El sector del plano»).
 *
 * Los lugares son las sillas de las mesas PRENDIDAS dibujadas en el sector: lo mismo que ve el mapa. Una mesa
 * apagada o sin dibujar no suma (en el plano no está). Lo lee cualquiera del equipo (la RLS del plano deja leer a
 * todo el bar), con el cliente de la sesión.
 *
 * Devuelve todas las sucursales pedidas, aunque no tengan sectores (lista vacía). Dos consultas chicas: los
 * sectores (decenas) y las mesas dibujadas (un centenar por sucursal).
 */
export async function listSectorsByBranch(opts: {
  tenantId: string
  branchIds: ReadonlyArray<string>
}): Promise<Record<string, ReservationSector[]>> {
  const out: Record<string, ReservationSector[]> = {}
  for (const id of opts.branchIds) out[id] = []
  if (opts.branchIds.length === 0) return out

  const supabase = (await createClient()) as SBAny
  const { data: areas, error: areasError } = await supabase
    .from('floor_plan_areas')
    .select('id, name, position, branch_id, reservable')
    .eq('tenant_id', opts.tenantId)
    .in('branch_id', [...opts.branchIds])
  if (areasError) throw areasError
  const rows = (areas ?? []) as AreaRow[]
  if (rows.length === 0) return out

  const { data: elements, error: elementsError } = await supabase
    .from('floor_plan_elements')
    .select('area_id, physical_tables(capacity, active)')
    .eq('tenant_id', opts.tenantId)
    .eq('kind', 'table')
    .in(
      'area_id',
      rows.map((a) => a.id),
    )
  if (elementsError) throw elementsError

  const seats = new Map<string, { seats: number; tables: number }>()
  for (const e of (elements ?? []) as ElementRow[]) {
    const table = Array.isArray(e.physical_tables) ? e.physical_tables[0] : e.physical_tables
    if (!table?.active) continue
    const acc = seats.get(e.area_id) ?? { seats: 0, tables: 0 }
    acc.tables += 1
    acc.seats += Math.max(0, table.capacity ?? 0)
    seats.set(e.area_id, acc)
  }

  for (const a of rows) {
    const list = out[a.branch_id]
    if (!list) continue
    const count = seats.get(a.id) ?? { seats: 0, tables: 0 }
    list.push({
      id: a.id,
      name: a.name,
      position: a.position,
      seats: count.seats,
      tables: count.tables,
      reservable: a.reservable !== false,
    })
  }
  for (const id of Object.keys(out)) out[id] = sortSectors(out[id] ?? [])
  return out
}

/**
 * Los sectores de las sucursales SIN plantas entre las que ve la persona (las únicas que reservan por sector), para
 * las pantallas que los ofrecen. No tira la página: si la lectura falla, la reserva se carga sin sector (como antes)
 * y queda en el log, sin datos de nadie.
 */
export async function sectorsOrEmpty(
  tenantId: string,
  branches: ReadonlyArray<Pick<BranchRef, 'id' | 'isDefault'>>,
): Promise<Record<string, ReservationSector[]>> {
  const branchIds = branches.filter((b) => !branchHasFloors(b)).map((b) => b.id)
  if (branchIds.length === 0) return {}
  try {
    return await listSectorsByBranch({ tenantId, branchIds })
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    console.error('[salon.sectors]', {
      tenantId,
      code: typeof code === 'string' ? code : undefined,
    })
    return {}
  }
}
