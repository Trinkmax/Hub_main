import 'server-only'
import { createServiceClient } from '@/lib/supabase/service'
import { flowProblem } from './readiness'

/**
 * ¿Se puede prender? Con lo que está guardado ahora en el bar: las plantillas y el WhatsApp que usan sus pasos.
 *
 * Va con service_role y el bar explícito: quien llama ya validó el permiso (`messaging`).
 */

type GraphNode = { id: string; kind: string; config: unknown }
type GraphEdge = { source_node_id: string; target_node_id: string }

const CANNOT_READ = 'No pudimos revisar si está lista. Probá de nuevo en un rato.'

const idsOf = (nodes: ReadonlyArray<GraphNode>, key: 'template_id' | 'channel_id'): string[] => [
  ...new Set(
    nodes
      .filter((node) => node.kind === 'send_template')
      .map((node) => (node.config as Record<string, unknown> | null)?.[key])
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  ),
]

export async function findFlowProblem(
  tenantId: string,
  graph: { nodes: ReadonlyArray<GraphNode>; edges: ReadonlyArray<GraphEdge> },
): Promise<string | null> {
  const service = createServiceClient()
  const [templates, channels] = await Promise.all([
    service
      .from('message_templates')
      .select('id, name, status, category, components, variable_hints')
      .eq('tenant_id', tenantId)
      .in('id', idsOf(graph.nodes, 'template_id')),
    service
      .from('channels')
      .select('id, type, status, encrypted_access_token')
      .eq('tenant_id', tenantId)
      .in('id', idsOf(graph.nodes, 'channel_id')),
  ])
  if (templates.error || channels.error) {
    console.error('[flows.readiness]', {
      tenantId,
      code: templates.error?.code ?? channels.error?.code,
    })
    return CANNOT_READ
  }
  return flowProblem({
    ...graph,
    templates: new Map((templates.data ?? []).map((row) => [row.id, row])),
    channels: new Map((channels.data ?? []).map((row) => [row.id, row])),
  })
}

/** Lo mismo con una automatización ya guardada. Las viejas, por pasos, se miran como una fila de nodos. */
export async function findSavedFlowProblem(
  tenantId: string,
  flowId: string,
): Promise<string | null> {
  const service = createServiceClient()
  const [nodes, edges, steps] = await Promise.all([
    service.from('flow_nodes').select('id, kind, config').eq('flow_id', flowId),
    service.from('flow_edges').select('source_node_id, target_node_id').eq('flow_id', flowId),
    service
      .from('flow_steps')
      .select('id, type, config')
      .eq('flow_id', flowId)
      .order('position', { ascending: true }),
  ])
  if (nodes.error || edges.error || steps.error) {
    console.error('[flows.readiness.graph]', {
      tenantId,
      code: nodes.error?.code ?? edges.error?.code ?? steps.error?.code,
    })
    return CANNOT_READ
  }
  if ((nodes.data ?? []).length > 0) {
    return findFlowProblem(tenantId, { nodes: nodes.data ?? [], edges: edges.data ?? [] })
  }
  return findStepsProblem(
    tenantId,
    (steps.data ?? []).map((step) => ({ kind: step.type, config: step.config })),
  )
}

/** Lo mismo con una lista de pasos, como las arma el editor viejo. */
export async function findStepsProblem(
  tenantId: string,
  steps: ReadonlyArray<{ kind: string; config: unknown }>,
): Promise<string | null> {
  const chain: GraphNode[] = [
    { id: 'disparador', kind: 'trigger', config: {} },
    ...steps.map((step, index) => ({ id: `paso-${index}`, ...step })),
  ]
  return findFlowProblem(tenantId, {
    nodes: chain,
    edges: chain.slice(1).map((node, index) => ({
      source_node_id: (chain[index] as GraphNode).id,
      target_node_id: node.id,
    })),
  })
}
