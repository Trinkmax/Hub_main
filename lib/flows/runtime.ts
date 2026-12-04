import 'server-only'
import { fillTemplate } from '@/lib/broadcasts/template-fill'
import { findOrCreateConversation } from '@/lib/meta/conversations'
import { classifySendFailure, MetaApiError } from '@/lib/meta/errors'
import { isTransactional } from '@/lib/meta/template-schemas'
import { sendTemplate, type WhatsAppChannelLike } from '@/lib/meta/whatsapp'
import { createServiceClient } from '@/lib/supabase/service'
import type { Database } from '@/types/database'
import { describeFlowAction, logFlowEvent } from './execution-log'
import {
  type EngineState,
  engineState,
  type HoldKind,
  planHold,
  sendBy,
  withEngineState,
} from './hold'
import { messageProblem, readStep } from './readiness'
import type { FlowStepConfig } from './schemas'
import { isQuietTime, nextSendingTime } from './send-window'

type FlowExecutionRow = Database['public']['Tables']['flow_executions']['Row']
type FlowStepRow = Database['public']['Tables']['flow_steps']['Row']
type FlowNodeRow = Database['public']['Tables']['flow_nodes']['Row']
type FlowEdgeRow = Database['public']['Tables']['flow_edges']['Row']
type StepConfig<K extends FlowStepConfig['type']> = Extract<FlowStepConfig, { type: K }>

/** Un tropiezo de la base: se prueba de nuevo en medio minuto, desde el mismo lugar. */
export class RecoverableFlowError extends Error {
  readonly recoverable = true
}

/** No va a andar para esta persona (o ya pasó demasiado tiempo): se corta acá, con el motivo que lee el dueño en Registros. */
export class FatalFlowError extends Error {
  readonly recoverable = false
}

/** Algo del bar o de Meta, que le pasa a todas: la ejecución espera a que se arregle (`lib/flows/hold.ts`). */
class SetupFlowError extends Error {
  constructor(
    message: string,
    readonly kind: HoldKind = 'setup',
  ) {
    super(message)
  }
}

/** Lo que se lee una vez por pasada: la ejecución, su automatización, la hora del bar y lo que el motor tenía anotado. */
type Run = {
  execution: FlowExecutionRow
  flow: { active: boolean; trigger_type: string; trigger_config: unknown }
  timezone: string | null
  /** `due`: cuándo le tocaba a este paso. */
  state: EngineState & { due: string }
  /** Hasta cuándo tiene sentido que salga. */
  until: Date
}

type DbError = { code?: string; message: string } | null | undefined

/**
 * «No pude leer» no es «no está». La base no tira: devuelve el error al lado de los datos vacíos, y seguir así es mandar dos
 * veces, mandar de noche o dar por terminado un flujo que no mandó nada.
 */
function mustRead(...results: ReadonlyArray<{ error: DbError }>): void {
  const failed = results.find((result) => result.error)?.error
  if (failed)
    throw new RecoverableFlowError(`No pudimos leer la base (${failed.code ?? 'sin código'}).`)
}

// ---------------------------------------------------------------------------
// Pure helpers — exported for unit testing
// ---------------------------------------------------------------------------

/**
 * Returns the target_node_id of the edge leaving `fromNodeId` with the given
 * branch handle. Pass `null` (or omit) for unconditional / non-branching edges.
 * Returns `null` when no matching edge exists.
 */
export function nextNodeId(
  edges: ReadonlyArray<Pick<FlowEdgeRow, 'source_node_id' | 'target_node_id' | 'source_handle'>>,
  fromNodeId: string,
  branch: 'true' | 'false' | null = null,
): string | null {
  const edge = edges.find(
    (e) => e.source_node_id === fromNodeId && (e.source_handle ?? null) === branch,
  )
  return edge?.target_node_id ?? null
}

/**
 * Maps a boolean condition result to the branch handle string.
 */
export function pickConditionBranch(result: boolean): 'true' | 'false' {
  return result ? 'true' : 'false'
}

/**
 * Compliance §8 — Meta sólo exige opt-in de marketing para templates de
 * categoría MARKETING. UTILITY/AUTHENTICATION son transaccionales y pueden ir
 * sin opt-in (ej. recordatorio de reserva). Cualquier categoría desconocida se
 * trata como marketing (default seguro: ante la duda, exigir opt-in).
 */
export function canSendFlowTemplate(params: {
  category: string | null | undefined
  optInMarketing: boolean
}): boolean {
  return isTransactional(params.category) || params.optInMarketing
}

// ---------------------------------------------------------------------------
// Dispatch — GRAPH vs LINEAR
// ---------------------------------------------------------------------------

/**
 * Procesa el step/node actual de una execution. Avanza, programa wait, o
 * termina. Si el flow tiene flow_nodes → modo grafo; de lo contrario → modo
 * lineal heredado.
 *
 * Tira `RecoverableFlowError` (se prueba en un rato) o `FatalFlowError` (se corta): los atrapa quien la llama. Todo lo demás que
 * pueda fallar queda esperando, con un límite: nada se reintenta para siempre ni se pierde sin dejar dicho por qué.
 */
export async function tickFlowExecution(executionId: string): Promise<void> {
  const service = createServiceClient()
  // Claim atómico: empujamos next_run_at ~2min al futuro, condicionado a que la
  // ejecución siga 'running' y esté vencida. Dos ticks solapados: sólo el primero
  // matchea (el segundo ve next_run_at ya futuro) → el nodo no se reprocesa (no se
  // reenvía). El procesamiento de abajo re-setea next_run_at; si crashea, reintenta
  // en ~2min. Cierra el duplicado por ticks solapados del dispatcher.
  const nowIso = new Date().toISOString()
  const { data: execution } = await service
    .from('flow_executions')
    .update({ next_run_at: new Date(Date.now() + 2 * 60 * 1000).toISOString() })
    .eq('id', executionId)
    .eq('status', 'running')
    .lte('next_run_at', nowIso)
    .select('*')
    .maybeSingle()
  if (!execution) return // no vencida, ya completada, o reclamada por otro tick

  const [flowRow, tenantRow, nodeRows] = await Promise.all([
    service
      .from('flows')
      .select('active, trigger_type, trigger_config')
      .eq('id', execution.flow_id)
      .maybeSingle(),
    service.from('tenants').select('timezone').eq('id', execution.tenant_id).maybeSingle(),
    service.from('flow_nodes').select('*').eq('flow_id', execution.flow_id),
  ])
  mustRead(flowRow, tenantRow, nodeRows)
  if (!flowRow.data) return // la borraron: sus ejecuciones se van con ella
  // En pausa no sale nada, tampoco para quien ya estaba adentro. Queda donde está: si la prenden a tiempo sigue, y si no, se corta
  // recién ahí. (El proceso automático ni la trae: `dueExecutions`.)
  if (!flowRow.data.active) return
  const state = engineState(execution.context)
  const justIn = execution.current_node_id === null && execution.current_step === 0
  const due = new Date(state.due ?? (justIn ? execution.started_at : nowIso))
  const run: Run = {
    execution,
    flow: flowRow.data,
    timezone: tenantRow.data?.timezone ?? null,
    state: { ...state, due: due.toISOString() },
    until: sendBy({
      triggerType: flowRow.data.trigger_type,
      triggerConfig: flowRow.data.trigger_config,
      context: execution.context,
      due,
    }),
  }

  const nodes = (nodeRows.data ?? []) as FlowNodeRow[]
  try {
    if (nodes.length > 0) await tickGraph(run, nodes)
    else await tickLinear(run)
  } catch (error) {
    if (error instanceof FatalFlowError || error instanceof RecoverableFlowError) throw error
    if (error instanceof SetupFlowError) {
      await hold(run, error.kind, error.message)
      return
    }
    console.error('[flows.tick]', { execution: execution.id, error: (error as Error).message })
    await hold(run, 'later', 'Algo falló de nuestro lado.')
  }
}

/**
 * Las que ya tienen que seguir, las más atrasadas primero. Las de una automatización en pausa no: con miles de personas adentro se
 * comerían el turno de las demás, de este bar y de los otros.
 */
export async function dueExecutions(limit: number): Promise<string[]> {
  const { data, error } = await createServiceClient()
    .from('flow_executions')
    .select('id, flow:flows!inner(active)')
    .eq('status', 'running')
    .eq('flow.active', true)
    .lte('next_run_at', new Date().toISOString())
    .order('next_run_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('[flows.due]', { code: error.code })
    return []
  }
  return (data ?? []).map((row) => row.id)
}

/**
 * Todavía no puede salir: queda para dentro de un rato, con el motivo a la vista. La primera vez que es algo del bar se anota en
 * Registros; si se pasa del límite, se corta.
 */
async function hold(run: Run, kind: HoldKind, reason: string): Promise<void> {
  const { execution } = run
  const plan = planHold({ state: run.state, kind, until: run.until, now: new Date() })
  if (plan.over) throw new FatalFlowError(`No salió a tiempo. ${reason}`)
  const { error } = await createServiceClient()
    .from('flow_executions')
    .update({
      next_run_at: plan.nextRunAt,
      error: reason,
      context: withEngineState(execution.context, plan.state),
    })
    .eq('id', execution.id)
  if (error) throw new RecoverableFlowError(reason)
  if (!plan.note) return
  await logFlowEvent({
    execution,
    actionType: 'wait',
    actionLabel: 'Frenado: todavía no sale',
    status: 'waiting',
    error: reason,
    detail: { next_run_at: plan.nextRunAt },
  })
}

/** Pasa a lo que sigue (ahora o a una hora). De lo que el motor tenía anotado queda solo cuándo le toca al paso nuevo. */
async function moveOn(
  run: Run,
  to: { current_node_id: string } | { current_step: number },
  at: Date = new Date(),
): Promise<void> {
  const { error } = await createServiceClient()
    .from('flow_executions')
    .update({
      ...to,
      next_run_at: at.toISOString(),
      error: null,
      context: withEngineState(run.execution.context, { due: at.toISOString() }),
    })
    .eq('id', run.execution.id)
  if (error) throw new RecoverableFlowError(`No pudimos pasar al paso que sigue (${error.code}).`)
}

/** El paso, leído y completo. Uno a medio armar frena a todos hasta que lo completen: no se saltea ni se repite para siempre. */
function stepConfig<K extends FlowStepConfig['type']>(kind: K, config: unknown): StepConfig<K> {
  const read = readStep(kind, config)
  if (!read.ok) throw new SetupFlowError(`${read.problem} Se arregla en el editor.`)
  return read.config as StepConfig<K>
}

/**
 * Entró y no hay nada para hacer: la están guardando justo ahora, o no tiene pasos. Terminar sería decir que hizo algo. Se prueba
 * enseguida, y si sigue así, es para arreglar.
 */
function noSteps(run: Run): SetupFlowError {
  return new SetupFlowError(
    'No tiene ningún paso unido al disparador. Se arregla en el editor.',
    run.state.tries ? 'setup' : 'later',
  )
}

// ---------------------------------------------------------------------------
// LINEAR MODE (las automatizaciones viejas, por pasos)
// ---------------------------------------------------------------------------

async function tickLinear(run: Run): Promise<void> {
  const { execution } = run
  const steps = await createServiceClient()
    .from('flow_steps')
    .select('*')
    .eq('flow_id', execution.flow_id)
    .order('position', { ascending: true })
  mustRead(steps)
  const list = (steps.data ?? []) as FlowStepRow[]
  if (list.length === 0) throw noSteps(run)
  const stepRow = list[execution.current_step]
  if (!stepRow) {
    await markCompleted(execution.id)
    return
  }
  // En modo lineal no hay node_id: el registro se ancla a la posición del paso.
  const ref = { stepPosition: stepRow.position }
  const next = (by = 1) => ({ current_step: execution.current_step + by })

  switch (stepRow.type) {
    case 'send_template': {
      const config = stepConfig('send_template', stepRow.config)
      if ((await runSendTemplate(run, config, ref)) === 'done') await moveOn(run, next())
      return
    }
    case 'wait': {
      const config = stepConfig('wait', stepRow.config)
      await startWait(run, config, ref, next())
      return
    }
    case 'condition': {
      const config = stepConfig('condition', stepRow.config)
      const passes = await evalCondition(execution, config)
      await logCondition(run, config, ref, passes)
      await moveOn(run, next(passes ? 1 : config.else_offset))
      return
    }
    case 'add_tag': {
      const config = stepConfig('add_tag', stepRow.config)
      await runAddTag(run, config, ref)
      await moveOn(run, next())
      return
    }
  }
}

// ---------------------------------------------------------------------------
// GRAPH MODE
// ---------------------------------------------------------------------------

async function tickGraph(run: Run, nodes: FlowNodeRow[]): Promise<void> {
  const { execution } = run
  const service = createServiceClient()
  const edgeRows = await service.from('flow_edges').select('*').eq('flow_id', execution.flow_id)
  mustRead(edgeRows)
  const edges = (edgeRows.data ?? []) as FlowEdgeRow[]

  let currentNodeId = execution.current_node_id
  if (currentNodeId === null) {
    // Recién entra: el primero es el que sigue al disparador.
    const trigger = nodes.find((node) => node.kind === 'trigger')
    currentNodeId = trigger ? nextNodeId(edges, trigger.id, null) : null
    if (!currentNodeId) throw noSteps(run)
    // Queda anotado dónde está y cuándo le tocaba, para seguir desde acá si algo se corta en el medio.
    const { error } = await service
      .from('flow_executions')
      .update({
        current_node_id: currentNodeId,
        context: withEngineState(execution.context, run.state),
      })
      .eq('id', execution.id)
    if (error) throw new RecoverableFlowError(`No pudimos empezar (${error.code}).`)
  }

  const node = nodes.find((candidate) => candidate.id === currentNodeId)
  if (!node) {
    // Node was deleted; treat as completed.
    await markCompleted(execution.id)
    return
  }
  await executeGraphNode(run, node, edges)
}

async function executeGraphNode(run: Run, node: FlowNodeRow, edges: FlowEdgeRow[]): Promise<void> {
  const ref = { nodeId: node.id }
  /** Al que sigue por esa salida. Sin nada después, terminó. */
  const follow = async (branch: 'true' | 'false' | null = null) => {
    const nextId = nextNodeId(edges, node.id, branch)
    if (nextId) await moveOn(run, { current_node_id: nextId })
    else await markCompleted(run.execution.id)
  }

  switch (node.kind) {
    case 'trigger':
      // Should not normally be the current node, but handle defensively.
      await follow()
      return
    case 'send_template': {
      const config = stepConfig('send_template', node.config)
      if ((await runSendTemplate(run, config, ref)) === 'done') await follow()
      return
    }
    case 'wait': {
      const config = stepConfig('wait', node.config)
      const nextId = nextNodeId(edges, node.id, null)
      // Wait sin sucesor = fin del flow. Sin esto current_node_id quedaría en
      // null y el próximo tick reiniciaría desde el trigger (loop de reenvío).
      if (!nextId) {
        await markCompleted(run.execution.id)
        return
      }
      await startWait(run, config, ref, { current_node_id: nextId })
      return
    }
    case 'condition': {
      const config = stepConfig('condition', node.config)
      const passes = await evalCondition(run.execution, config)
      await logCondition(run, config, ref, passes)
      await follow(pickConditionBranch(passes))
      return
    }
    case 'add_tag': {
      const config = stepConfig('add_tag', node.config)
      await runAddTag(run, config, ref)
      await follow()
      return
    }
    default:
      // Unknown node kind — skip and complete defensively.
      await markCompleted(run.execution.id)
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Dónde está parada la ejecución: un nodo (los flows de ahora) o una posición (los viejos). */
type StepRef = { nodeId?: string | null; stepPosition?: number | null }

/** El mismo dato, como texto. Se guarda aparte del nodo: al editar una automatización sus nodos se borran y se crean de nuevo. */
const stepKey = (ref: StepRef): string => ref.nodeId ?? `paso ${ref.stepPosition ?? 0}`

/**
 * La fila «Esperando» del registro: el cliente quedó frenado acá hasta esa hora. El puntero ya queda en lo que sigue.
 */
async function startWait(
  run: Run,
  config: StepConfig<'wait'>,
  ref: StepRef,
  to: { current_node_id: string } | { current_step: number },
): Promise<void> {
  const until = new Date(Date.now() + config.minutes * 60 * 1000)
  await moveOn(run, to, until)
  await logFlowEvent({
    execution: run.execution,
    ...ref,
    actionType: 'wait',
    actionLabel: describeFlowAction('wait', config),
    status: 'waiting',
    detail: { wait_minutes: config.minutes, next_run_at: until.toISOString() },
  })
}

async function logCondition(
  run: Run,
  config: StepConfig<'condition'>,
  ref: StepRef,
  passes: boolean,
): Promise<void> {
  await logFlowEvent({
    execution: run.execution,
    ...ref,
    actionType: 'condition',
    actionLabel: describeFlowAction('condition', config),
    status: 'executed',
    detail: { branch: pickConditionBranch(passes), field: config.field, op: config.op },
  })
}

/** Cuánto se espera la respuesta de Meta. Menos que los 2 minutos que dura la reserva de la ejecución. */
const SEND_TIMEOUT_MS = 30_000

/**
 * Manda el mensaje del paso, o deja dicho por qué no. `done`: se puede pasar al que sigue. `waiting`: es de noche y quedó
 * programado para la mañana. Lo que frena a todos tira `SetupFlowError`; lo que es de esta persona, `FatalFlowError`.
 */
async function runSendTemplate(
  run: Run,
  config: StepConfig<'send_template'>,
  ref: StepRef,
): Promise<'done' | 'waiting'> {
  const { execution } = run
  const service = createServiceClient()
  const [customerRow, channelRow, templateRow, sentRows] = await Promise.all([
    service
      .from('customers')
      .select(
        'id, phone, first_name, last_name, birthdate, points_balance, opt_in_marketing, is_blocked, deleted_at, last_visit_at',
      )
      .eq('id', execution.customer_id)
      .eq('tenant_id', execution.tenant_id)
      .maybeSingle(),
    service
      .from('channels')
      .select('*')
      .eq('id', config.channel_id)
      .eq('tenant_id', execution.tenant_id)
      .maybeSingle(),
    service
      .from('message_templates')
      .select('name, language, category, status, components, variable_hints')
      .eq('id', config.template_id)
      .eq('tenant_id', execution.tenant_id)
      .maybeSingle(),
    // ¿Este paso ya le mandó el mensaje? Pasa si el proceso se cortó entre el envío y el avance.
    service
      .from('flow_execution_events')
      .select('id')
      .eq('execution_id', execution.id)
      .eq('action_type', 'send_template')
      .eq('status', 'executed')
      .eq('detail->>step', stepKey(ref))
      .limit(1),
  ])
  mustRead(customerRow, channelRow, templateRow, sentRows)
  if ((sentRows.data ?? []).length > 0) return 'done'

  const { data: customer } = customerRow
  const { data: channel } = channelRow
  const { data: template } = templateRow
  if (!customer) throw new FatalFlowError('Ese cliente ya no está en la lista.')

  /** Lo que pasó con este mensaje, en Registros. */
  const note = (
    status: 'executed' | 'skipped' | 'error',
    extra: { reason?: string; error?: string; messageId?: string } = {},
  ) =>
    logFlowEvent({
      execution,
      ...ref,
      actionType: 'send_template',
      actionLabel: describeFlowAction('send_template', null, {
        templateName: template?.name,
        channelType: channel?.type,
      }),
      status,
      error: extra.error,
      // Motivos en clave estable; la UI los traduce (nunca guardamos el texto visible en la DB para poder reescribirlo sin migrar
      // filas viejas). `message_id` es el de la bandeja: con él se sabe si después le llegó.
      detail: {
        template_id: config.template_id,
        template_name: template?.name ?? null,
        channel_type: channel?.type ?? null,
        step: stepKey(ref),
        ...(extra.reason ? { skip_reason: extra.reason } : {}),
        ...(extra.messageId ? { message_id: extra.messageId } : {}),
      },
    })

  if (run.state.sending === stepKey(ref)) {
    // Se estaba mandando y el proceso se cortó sin saber si salió.
    await note('error', { error: MAYBE_SENT })
    return 'done'
  }

  if (customer.is_blocked || customer.deleted_at) {
    // No contactar (hard opt-out) o una ficha borrada: ni siquiera un template transaccional.
    await note('skipped', { reason: customer.is_blocked ? 'blocked' : 'deleted' })
    return 'done'
  }
  if (
    template &&
    !canSendFlowTemplate({
      category: template.category,
      optInMarketing: customer.opt_in_marketing,
    })
  ) {
    // Compliance §8: no mandamos un template MARKETING a quien no dio opt-in.
    // El flow sigue (el caller avanza al próximo nodo); sólo se suprime el envío.
    await note('skipped', { reason: 'no_opt_in' })
    return 'done'
  }

  if (
    run.flow.trigger_type === 'customer_inactive' &&
    customer.last_visit_at &&
    new Date(customer.last_visit_at) > new Date(execution.started_at)
  ) {
    // «Hace rato que no venís» a alguien que vino anoche.
    await note('skipped', { reason: 'came_back' })
    return 'done'
  }

  // Lo que Meta va a rechazar seguro se dice una vez, no persona por persona contra su API.
  const problem = messageProblem({ template, channel, written: config.variables })
  if (problem) throw new SetupFlowError(problem)
  if (!template || !channel) throw new SetupFlowError('El mensaje de este paso ya no está.')

  // Exactamente los huecos que tiene la plantilla, ni uno más: Meta rechaza si no coinciden.
  const filled = fillTemplate({
    components: template.components,
    hints: template.variable_hints,
    written: config.variables,
    customer,
  })
  if (!filled.ok) {
    await note('skipped', { reason: 'missing_data' })
    return 'done'
  }

  const wakeAt = quietUntil(run, template.category)
  if ((wakeAt ?? new Date()) > run.until) {
    throw new FatalFlowError(
      execution.error ? `No salió a tiempo. ${execution.error}` : 'No salió a tiempo.',
    )
  }
  if (wakeAt) {
    await sleepUntil(run, wakeAt)
    return 'waiting'
  }

  // Se anota antes de llamar: si el proceso se muere en el medio, o algo falla después, al volver se sabe que pudo haber salido.
  const before = run.state
  run.state = { ...before, sending: stepKey(ref) }
  const marked = await service
    .from('flow_executions')
    .update({ context: withEngineState(execution.context, run.state) })
    .eq('id', execution.id)
  if (marked.error) throw new RecoverableFlowError('No pudimos anotar el envío.')

  let metaMessageId: string
  try {
    const sent = await sendTemplate(
      channel as WhatsAppChannelLike,
      customer.phone,
      template.name,
      template.language,
      filled.values,
      { timeoutMs: SEND_TIMEOUT_MS },
    )
    metaMessageId = sent.meta_message_id
  } catch (error) {
    const failure = classifySendFailure(error)
    if (!(error instanceof MetaApiError)) {
      console.error('[flows.send]', {
        execution: execution.id,
        kind: failure.kind,
        error: (error as Error)?.message,
      })
    }
    switch (failure.kind) {
      case 'person':
        throw new FatalFlowError(failure.reason)
      case 'unknown':
        await note('error', { error: MAYBE_SENT })
        return 'done'
      default:
        // Es seguro que no salió: se puede volver a mandar.
        run.state = before
        await hold(run, failure.kind, failure.reason)
        return 'waiting'
    }
  }

  // Desde acá el mensaje YA salió. Primero se anota, que es lo que evita repetirlo; la bandeja va después y si falla no importa.
  const messageId = crypto.randomUUID()
  await note('executed', { messageId })
  try {
    const { error } = await service.from('messages').insert({
      id: messageId,
      tenant_id: execution.tenant_id,
      conversation_id: await findOrCreateConversation({
        tenantId: execution.tenant_id,
        channelId: channel.id,
        externalUserId: customer.phone,
        customerId: customer.id,
      }),
      direction: 'outbound',
      content: `[template:${template.name}] ${filled.values.join(' | ')}`,
      meta_message_id: metaMessageId,
      status: 'sent',
      sent_at: new Date().toISOString(),
      flow_execution_id: execution.id,
    })
    if (error) throw new Error(error.message)
  } catch (error) {
    console.error(
      `[flows.send] salió pero no se guardó en la bandeja (execution=${execution.id}): ${(error as Error).message}`,
    )
  }
  return 'done'
}

const MAYBE_SENT =
  'WhatsApp no contestó a tiempo y puede que le haya llegado. Para no repetírselo, no se manda de nuevo.'

/** Con más atraso que esto, un mensaje ya no está saliendo «cuando toca». */
const LATE_MS = 15 * 60_000

/**
 * Las promos que mueve el calendario (un cumpleaños, «hace rato que no venís») no salen de noche, aunque la ejecución venga de una
 * espera. Las que responden a algo que la persona acaba de hacer (vino al bar, tiene un evento) salen cuando tocan; pero si
 * estuvieron frenadas, o en pausa, ya no es cuando tocaba, y a las 3 de la mañana no las espera nadie. `null`: se puede mandar ya.
 */
function quietUntil(run: Run, category: string): Date | null {
  const { trigger_type: type } = run.flow
  const onCalendar = type === 'birthday' || type === 'customer_inactive'
  const now = new Date()
  const late = now.getTime() - new Date(run.state.due).getTime() > LATE_MS
  if (!late && (!onCalendar || isTransactional(category))) return null
  if (!isQuietTime(now, run.timezone)) return null
  const morning = nextSendingTime(now, run.timezone)
  // Un «en un rato es la función» que se atrasó media hora sirve esta noche; mañana, no.
  return type === 'event_starting' && morning > run.until ? null : morning
}

async function sleepUntil(run: Run, wakeAt: Date): Promise<void> {
  const { error } = await createServiceClient()
    .from('flow_executions')
    .update({ next_run_at: wakeAt.toISOString() })
    .eq('id', run.execution.id)
  if (error) throw new RecoverableFlowError('No pudimos dejarlo para la mañana.')
  await logFlowEvent({
    execution: run.execution,
    actionType: 'wait',
    actionLabel: 'Esperar a la mañana',
    status: 'waiting',
    detail: { next_run_at: wakeAt.toISOString() },
  })
}

async function evalCondition(
  execution: FlowExecutionRow,
  config: StepConfig<'condition'>,
): Promise<boolean> {
  const customer = await createServiceClient()
    .from('customers')
    .select('opt_in_marketing, total_visits, total_spent_cents, points_balance, last_visit_at')
    .eq('id', execution.customer_id)
    .eq('tenant_id', execution.tenant_id)
    .maybeSingle()
  mustRead(customer)
  const [scope, key = ''] = config.field.split('.')
  const source =
    scope === 'context' ? execution.context : scope === 'customer' ? customer.data : undefined
  const lookup = (source as Record<string, unknown> | null | undefined)?.[key]
  return compare(lookup, config.op, config.value)
}

export function compare(left: unknown, op: string, right: unknown): boolean {
  if (op === 'is_true') return left === true
  if (op === 'is_false') return left === false
  if (op === 'eq') return left === right
  if (op === 'neq') return left !== right
  const a = Number(left)
  const b = Number(right)
  if (op === 'gt') return a > b
  if (op === 'gte') return a >= b
  if (op === 'lt') return a < b
  if (op === 'lte') return a <= b
  return false
}

async function runAddTag(run: Run, config: StepConfig<'add_tag'>, ref: StepRef): Promise<void> {
  const { execution } = run
  const service = createServiceClient()
  // El nombre se lee en paralelo sólo para el registro: en la grilla el dueño
  // tiene que ver "Etiquetar: VIP", no un uuid.
  const [assigned, tag] = await Promise.all([
    service
      .from('customer_tag_assignments')
      .upsert(
        { customer_id: execution.customer_id, tag_id: config.tag_id },
        { onConflict: 'customer_id,tag_id', ignoreDuplicates: true },
      ),
    service.from('customer_tags').select('name').eq('id', config.tag_id).maybeSingle(),
  ])
  mustRead(tag)
  // 23503: esa etiqueta la borraron.
  if (assigned.error?.code === '23503') {
    throw new SetupFlowError('La etiqueta de este paso ya no está. Se elige otra en el editor.')
  }
  mustRead(assigned)
  const tagName = tag.data?.name ?? null
  await logFlowEvent({
    execution,
    ...ref,
    actionType: 'add_tag',
    actionLabel: describeFlowAction('add_tag', config, { tagName }),
    status: 'executed',
    detail: { tag_id: config.tag_id, tag_name: tagName },
  })
}

async function markCompleted(executionId: string): Promise<void> {
  const service = createServiceClient()
  // El filtro por 'running' hace el cierre idempotente: si otra pasada ya la
  // completó, no vuelve fila y no duplicamos el evento de cierre.
  const { data } = await service
    .from('flow_executions')
    .update({ status: 'completed', completed_at: new Date().toISOString(), error: null })
    .eq('id', executionId)
    .eq('status', 'running')
    .select('id, tenant_id, flow_id, customer_id')
    .maybeSingle()
  if (!data) return
  await logFlowEvent({
    execution: data,
    actionType: 'completed',
    actionLabel: describeFlowAction('completed'),
    status: 'executed',
  })
}

export async function markFailed(executionId: string, err: string): Promise<void> {
  const service = createServiceClient()
  const { data } = await service
    .from('flow_executions')
    .update({ status: 'failed', error: err, completed_at: new Date().toISOString() })
    .eq('id', executionId)
    .select('id, tenant_id, flow_id, customer_id')
    .maybeSingle()
  if (!data) return
  await logFlowEvent({
    execution: data,
    actionType: 'failed',
    actionLabel: describeFlowAction('failed'),
    status: 'error',
    error: err,
  })
}
