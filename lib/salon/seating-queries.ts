import 'server-only'
import type { BranchRef } from '@/lib/branches/types'
import { createClient } from '@/lib/supabase/server'
import { branchHasFloors } from './branch-scope'
import { serviceDayInCordoba, serviceDayStartIso } from './operativo'
import type { SeatingPlan, SeatingSector } from './seating'
import { sortSectors } from './sectors'

type ElementRow = {
  area_id: string
  physical_table_id: string | null
  physical_tables:
    | { label: string; capacity: number | null; active: boolean }
    | { label: string; capacity: number | null; active: boolean }[]
    | null
}

/**
 * Las mesas del plano de una sucursal, por sector, con su estado de ahora (docs/reservas.md › «Al llegar»).
 *
 * Con el cliente de la sesión: la RLS deja leer el plano y las cuentas a todo el equipo del bar. Tres consultas chicas,
 * las dos últimas a la vez. Las mesas apagadas o sin dibujar no están: en el plano tampoco.
 */
export async function getSeatingPlan(opts: {
  tenantId: string
  branch: Pick<BranchRef, 'id' | 'isDefault'>
}): Promise<SeatingPlan> {
  const savesSector = !branchHasFloors(opts.branch)
  const supabase = await createClient()

  const { data: areas, error: areasError } = await supabase
    .from('floor_plan_areas')
    .select('id, name, position')
    .eq('tenant_id', opts.tenantId)
    .eq('branch_id', opts.branch.id)
  if (areasError) throw areasError
  if (!areas || areas.length === 0) return { savesSector, sectors: [] }

  const [elements, sessions] = await Promise.all([
    supabase
      .from('floor_plan_elements')
      .select('area_id, physical_table_id, physical_tables(label, capacity, active)')
      .eq('tenant_id', opts.tenantId)
      .eq('kind', 'table')
      .in(
        'area_id',
        areas.map((a) => a.id),
      ),
    supabase
      .from('table_sessions')
      .select('physical_table_id, status, paid_at, reservation_id')
      .eq('tenant_id', opts.tenantId)
      .eq('branch_id', opts.branch.id)
      .eq('is_practice', false)
      .not('physical_table_id', 'is', null)
      .or(`status.eq.open,paid_at.gte.${serviceDayStartIso(serviceDayInCordoba())}`)
      .order('opened_at', { ascending: false })
      .limit(1000),
  ])
  if (elements.error) throw elements.error
  if (sessions.error) throw sessions.error

  const open = new Map<string, string | null>()
  const freed = new Map<string, string>()
  for (const s of sessions.data ?? []) {
    const tableId = s.physical_table_id
    if (!tableId) continue
    if (s.status === 'open') open.set(tableId, s.reservation_id)
    // Solo una cobrada: «Liberar» una mesa abierta por error no dice que la gente se fue.
    else if (s.status === 'paid' && s.paid_at && s.paid_at > (freed.get(tableId) ?? '')) {
      freed.set(tableId, s.paid_at)
    }
  }

  const bySector = new Map<string, SeatingSector>(
    areas.map((a) => [a.id, { id: a.id, name: a.name, position: a.position, tables: [] }]),
  )
  for (const e of (elements.data ?? []) as ElementRow[]) {
    const table = Array.isArray(e.physical_tables) ? e.physical_tables[0] : e.physical_tables
    if (!table?.active || !e.physical_table_id) continue
    bySector.get(e.area_id)?.tables.push({
      label: table.label,
      seats: Math.max(0, table.capacity ?? 0),
      open: open.has(e.physical_table_id),
      openReservationId: open.get(e.physical_table_id) ?? null,
      freedAt: freed.get(e.physical_table_id) ?? null,
    })
  }
  return {
    savesSector,
    sectors: sortSectors([...bySector.values()].filter((s) => s.tables.length > 0)),
  }
}
