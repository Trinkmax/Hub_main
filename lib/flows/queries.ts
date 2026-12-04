import 'server-only'
import { createClient } from '@/lib/supabase/server'
import type { FlowStepType, FlowTriggerType } from '@/types/database'

export type FlowListRow = {
  id: string
  name: string
  trigger_type: FlowTriggerType
  active: boolean
  updated_at: string
  step_count: number
  /** De qué receta salió (`lib/flows/birthday-recipe.ts`), o `null` si se armó a mano. */
  recipe?: string | null
}

export async function listFlows(tenantId: string): Promise<FlowListRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('flows')
    .select('id, name, trigger_type, trigger_config, active, updated_at, steps:flow_steps(count)')
    .eq('tenant_id', tenantId)
    .order('updated_at', { ascending: false })
  if (error) {
    console.error('[flows.list]', error.message)
    return []
  }
  const rows = data ?? []
  const nodes = await countNodes(rows.map((row) => row.id))
  return rows.map((row) => {
    const stepsArr = (row as unknown as { steps?: Array<{ count: number }> }).steps ?? []
    const recipe = (row.trigger_config as { recipe?: unknown } | null)?.recipe
    return {
      id: row.id,
      name: row.name,
      trigger_type: row.trigger_type,
      active: row.active,
      updated_at: row.updated_at,
      step_count: nodes.get(row.id) ?? stepsArr[0]?.count ?? 0,
      recipe: typeof recipe === 'string' ? recipe : null,
    }
  })
}

/**
 * Los pasos de las automatizaciones de ahora, que se guardan como nodos (el disparador es uno más y no se cuenta). Las viejas
 * no tienen ninguno y siguen contando por `flow_steps`. Antes la lista decía «0» en todas las nuevas.
 */
async function countNodes(flowIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (flowIds.length === 0) return counts
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('flow_nodes')
    .select('flow_id, kind')
    .in('flow_id', flowIds)
  if (error) {
    console.error('[flows.list.nodes]', error.message)
    return counts
  }
  for (const node of data ?? []) {
    if (node.kind === 'trigger') continue
    counts.set(node.flow_id, (counts.get(node.flow_id) ?? 0) + 1)
  }
  return counts
}

export type FlowDetail = {
  id: string
  name: string
  trigger_type: FlowTriggerType
  trigger_config: unknown
  active: boolean
  steps: Array<{ id: string; position: number; type: FlowStepType; config: unknown }>
}

export async function getFlow(tenantId: string, id: string): Promise<FlowDetail | null> {
  const supabase = await createClient()
  // Los pasos solo dependen del id: van en paralelo con el flow (2 hops → 1).
  // Y pedimos solo las columnas que devolvemos en vez de '*'.
  const [{ data: flow }, { data: steps }] = await Promise.all([
    supabase
      .from('flows')
      .select('id, name, trigger_type, trigger_config, active')
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .maybeSingle(),
    supabase
      .from('flow_steps')
      .select('id, position, type, config')
      .eq('flow_id', id)
      .order('position', { ascending: true }),
  ])
  if (!flow) return null
  return {
    id: flow.id,
    name: flow.name,
    trigger_type: flow.trigger_type,
    trigger_config: flow.trigger_config,
    active: flow.active,
    steps: (steps ?? []) as FlowDetail['steps'],
  }
}
