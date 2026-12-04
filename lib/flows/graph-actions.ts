'use server'

import { revalidatePath } from 'next/cache'
import { createServiceClient } from '@/lib/supabase/service'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { saveFlowGraphPayloadSchema, validateFlowGraph } from './graph-schemas'
import { findFlowProblem } from './readiness-queries'

export type FlowGraphActionState =
  | {
      ok: true
      id: string
      /** Algo que conviene saber además de que se guardó. */
      message?: string
    }
  | { ok: false; message: string }

const PAUSE_MS = 60_000

async function authorizeOwner(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'messaging')
    return access
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

export async function saveFlowGraph(slug: string, payload: unknown): Promise<FlowGraphActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'Sin permisos.' }

  let parsed: ReturnType<typeof saveFlowGraphPayloadSchema.parse>
  try {
    parsed = saveFlowGraphPayloadSchema.parse(payload)
  } catch (e) {
    console.error('[flows.save] payload inválido', (e as Error).message)
    return { ok: false, message: 'No pudimos guardar. Revisá que la automatización esté completa.' }
  }

  // Structural graph validation
  const graphError = validateFlowGraph(parsed)
  if (graphError) return { ok: false, message: graphError }

  // Prenderla es lo único que pide todo en regla. Si le falta algo, lo armado se guarda igual y queda en pausa: no se pierde el
  // trabajo ni queda «activa» una que no puede mandar nada.
  const edgeRefs = parsed.edges.map((edge) => ({
    source_node_id: edge.source,
    target_node_id: edge.target,
  }))
  const problem = parsed.active
    ? await findFlowProblem(access.tenant.id, { nodes: parsed.nodes, edges: edgeRefs })
    : null
  const active = parsed.active && problem === null

  const service = createServiceClient()

  // Upsert the flow row
  let flowId: string

  if (parsed.id) {
    // Update existing flow — verify it belongs to this tenant first
    const { data: updated, error: updateErr } = await service
      .from('flows')
      .update({
        name: parsed.name,
        active,
        trigger_type: parsed.trigger.type,
        trigger_config: parsed.trigger as unknown as never,
      })
      .eq('id', parsed.id)
      .eq('tenant_id', access.tenant.id)
      .select('id')

    if (updateErr) return { ok: false, message: updateErr.message }
    // Los nodos no llevan el bar: sin esto, con el id de una automatización ajena se los reescribía.
    if (updated.length === 0) return { ok: false, message: 'Esa automatización ya no existe.' }
    flowId = parsed.id
  } else {
    // Insert new flow
    const { data: newFlow, error: insertErr } = await service
      .from('flows')
      .insert({
        tenant_id: access.tenant.id,
        name: parsed.name,
        active,
        trigger_type: parsed.trigger.type,
        trigger_config: parsed.trigger as unknown as never,
      })
      .select('id')
      .single()

    if (insertErr || !newFlow) return { ok: false, message: insertErr?.message ?? 'insert failed' }
    flowId = newFlow.id
  }

  // Preservar ejecuciones en curso: el FK flow_executions.current_node_id es
  // ON DELETE SET NULL, así que borrar los nodos anularía el puntero y el próximo
  // tick reenviaría desde el trigger (bug de la auditoría). Capturamos el puntero
  // ANTES de borrar y (en edición) pausamos los ticks mientras reescribimos el grafo.
  const running = parsed.id
    ? await service
        .from('flow_executions')
        .select('id, current_node_id, next_run_at')
        .eq('flow_id', flowId)
        .eq('status', 'running')
    : { data: [], error: null }
  // Sin saber quiénes están adentro no se tocan los pasos: les volvería a llegar todo desde el principio.
  if (running.error) {
    console.error('[flows.save] no se pudo leer quiénes están adentro', running.error.code)
    return { ok: false, message: 'No pudimos guardar. Probá de nuevo.' }
  }
  const runningExecs = running.data ?? []
  const resumeAt = new Date(Date.now() + PAUSE_MS)
  // Solo los que están por seguir: a quien espera una semana no se le toca la hora.
  if (runningExecs.some((ex) => new Date(ex.next_run_at) < resumeAt)) {
    await service
      .from('flow_executions')
      .update({ next_run_at: resumeAt.toISOString() })
      .eq('flow_id', flowId)
      .eq('status', 'running')
      .lt('next_run_at', resumeAt.toISOString())
  }

  /** Los pasos de antes ya no están y los nuevos no entraron: en pausa, para que nadie pase de largo, y que se vuelva a guardar. */
  const brokenSave = async (code: string): Promise<FlowGraphActionState> => {
    console.error('[flows.save] quedó sin sus pasos', { flow: flowId, code })
    const row = service.from('flows')
    if (!parsed.id) {
      // Recién se creaba: al volver a guardar nace de nuevo, no quedan dos.
      await row.delete().eq('id', flowId).eq('tenant_id', access.tenant.id)
      return { ok: false, message: 'No pudimos guardarla. Probá de nuevo.' }
    }
    await row.update({ active: false }).eq('id', flowId).eq('tenant_id', access.tenant.id)
    return {
      ok: false,
      message:
        'No pudimos guardar los pasos y quedó en pausa. Volvé a guardar sin cerrar esta pantalla.',
    }
  }

  // Replace graph: delete existing nodes (cascades edges) then re-insert
  const { error: deleteErr } = await service.from('flow_nodes').delete().eq('flow_id', flowId)
  if (deleteErr) return { ok: false, message: deleteErr.message }

  if (parsed.nodes.length > 0) {
    const nodeRows = parsed.nodes.map((n) => ({
      id: n.id,
      flow_id: flowId,
      kind: n.kind,
      position: n.position as unknown as never,
      config: n.config as unknown as never,
    }))

    const { error: nodesErr } = await service.from('flow_nodes').insert(nodeRows)
    if (nodesErr) return brokenSave(nodesErr.code)
  }

  if (parsed.edges.length > 0) {
    const edgeRows = parsed.edges.map((e) => ({
      id: e.id,
      flow_id: flowId,
      source_node_id: e.source,
      target_node_id: e.target,
      source_handle: e.sourceHandle,
    }))

    const { error: edgesErr } = await service.from('flow_edges').insert(edgeRows)
    if (edgesErr) return brokenSave(edgesErr.code)
  }

  // Restaurar/cancelar ejecuciones según si su paso sobrevivió a la reescritura.
  let cancelled = 0
  if (runningExecs.length > 0) {
    const survivingNodeIds = new Set(parsed.nodes.map((n) => n.id))
    const nowIso = new Date().toISOString()
    for (const ex of runningExecs) {
      // Sigue a la hora que tenía. Antes seguía ya: guardar cualquier cambio le mandaba a todos el mensaje de la semana que viene.
      const at = new Date(ex.next_run_at) > new Date(nowIso) ? ex.next_run_at : nowIso
      if (ex.current_node_id && survivingNodeIds.has(ex.current_node_id)) {
        // El paso sigue existiendo → restauramos el puntero (el delete lo anuló) y reanudamos. Si justo avanzó mientras
        // guardábamos, no se lo vuelve atrás: le llegaría otra vez lo que acaba de salir.
        await service
          .from('flow_executions')
          .update({ current_node_id: ex.current_node_id, next_run_at: at })
          .eq('id', ex.id)
          .is('current_node_id', null)
      } else if (ex.current_node_id) {
        // El paso donde estaba fue eliminado → no se puede continuar coherentemente.
        await service
          .from('flow_executions')
          .update({
            status: 'cancelled',
            completed_at: nowIso,
            error: 'paso eliminado al editar el flow',
          })
          .eq('id', ex.id)
        cancelled += 1
      } else {
        // Aún no había arrancado (current_node_id null) → reanudamos desde el trigger.
        await service.from('flow_executions').update({ next_run_at: at }).eq('id', ex.id)
      }
    }
  }

  revalidatePath(`/${slug}/mensajeria/flows`)
  const notes = [
    problem ? `Quedó guardada, pero en pausa. ${problem}` : null,
    cancelled > 0
      ? cancelled === 1
        ? 'Una persona estaba en un paso que sacaste: ya no sigue.'
        : `${cancelled} personas estaban en un paso que sacaste: ya no siguen.`
      : null,
  ].filter(Boolean)
  return { ok: true, id: flowId, ...(notes.length > 0 ? { message: notes.join(' ') } : {}) }
}
