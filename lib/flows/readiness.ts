import { humanizeTemplateName } from '@/lib/bandeja/template-view'
import {
  TEMPLATE_BLOCKER_TEXT,
  templateBlocker,
  templateSlots,
} from '@/lib/broadcasts/template-fill'
import { describeStep } from './execution-log-labels'
import { type FlowStepConfig, flowStepConfigSchema } from './schemas'

/**
 * Qué tiene que estar bien para que una automatización mande sola. Lo mira el motor antes de cada envío (si falta algo, espera) y
 * el editor antes de prenderla (si falta algo, queda en pausa). Las mismas palabras en los dos lados. Puro.
 */

/** Los pasos que se van a recorrer, en orden, desde el disparador (que no cuenta). Un paso suelto no se ejecuta nunca. */
export function reachableNodes<T extends { id: string; kind: string }>(
  nodes: ReadonlyArray<T>,
  edges: ReadonlyArray<{ source_node_id: string; target_node_id: string }>,
): T[] {
  const trigger = nodes.find((node) => node.kind === 'trigger')
  if (!trigger) return []
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const seen = new Set<string>([trigger.id])
  const order: T[] = []
  const queue = [trigger.id]
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const edge of edges) {
      if (edge.source_node_id !== id || seen.has(edge.target_node_id)) continue
      seen.add(edge.target_node_id)
      queue.push(edge.target_node_id)
      const node = byId.get(edge.target_node_id)
      if (node) order.push(node)
    }
  }
  return order
}

/** La configuración de un paso, o por qué no se puede usar. */
export function readStep(
  kind: string,
  config: unknown,
): { ok: true; config: FlowStepConfig } | { ok: false; problem: string } {
  const raw = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const parsed = flowStepConfigSchema.safeParse({ ...raw, type: kind })
  return parsed.success
    ? { ok: true, config: parsed.data }
    : { ok: false, problem: `Al paso «${describeStep(kind)}» le falta completar algo.` }
}

export type ReadyTemplate = {
  name: string
  status: string
  category: string
  components: unknown
  variable_hints: unknown
}

export type ReadyChannel = { type: string; status: string; encrypted_access_token: string | null }

const CONNECTED = (channel: ReadyChannel) =>
  channel.status !== 'disconnected' && Boolean(channel.encrypted_access_token)

/** Por qué este mensaje no puede salir ahora, para nadie. `null`: puede. */
export function messageProblem(input: {
  template: ReadyTemplate | null
  channel: ReadyChannel | null
  /** Lo escrito en el paso, por hueco. */
  written: ReadonlyArray<string>
}): string | null {
  const { template, channel } = input
  if (!template) return 'El mensaje de este paso ya no está. Se elige otro en el editor.'
  const title = `«${humanizeTemplateName(template.name)}»`
  switch (template.status) {
    case 'approved':
      break
    case 'pending':
      return `Meta todavía está revisando ${title}.`
    case 'rejected':
      return `Meta no aprobó ${title}. Hay que escribirlo de otra manera.`
    case 'disabled':
      return `WhatsApp pausó ${title}. Hay que escribir uno nuevo.`
    default:
      return `${title} todavía no se mandó a revisar a Meta.`
  }
  if (template.category.trim().toUpperCase() === 'AUTHENTICATION') {
    return `${title} es el de los códigos de ingreso: no sirve para esto.`
  }
  const blocker = templateBlocker(template.components)
  if (blocker) return TEMPLATE_BLOCKER_TEXT[blocker]
  const blank = templateSlots(template.components, template.variable_hints).find(
    (slot) => slot.source === 'custom' && !input.written[slot.position - 1]?.trim(),
  )
  if (blank) {
    return `A ${title} le falta el texto que va en {{${blank.position}}}. Se escribe en el paso.`
  }
  if (!channel) return 'El WhatsApp de este paso ya no está. Se elige de nuevo en el editor.'
  if (channel.type !== 'whatsapp') return 'Las automatizaciones salen solo por WhatsApp.'
  if (!CONNECTED(channel)) {
    return 'WhatsApp no está conectado. Se conecta en Mensajería › Canales.'
  }
  return null
}

/** Lo que le falta para poder prenderla. `null`: está lista. */
export function flowProblem(input: {
  nodes: ReadonlyArray<{ id: string; kind: string; config: unknown }>
  edges: ReadonlyArray<{ source_node_id: string; target_node_id: string }>
  templates: ReadonlyMap<string, ReadyTemplate>
  channels: ReadonlyMap<string, ReadyChannel>
}): string | null {
  const steps = reachableNodes(input.nodes, input.edges)
  if (steps.length === 0) return 'No tiene ningún paso unido al disparador: no haría nada.'
  for (const step of steps) {
    const read = readStep(step.kind, step.config)
    if (!read.ok) return read.problem
    if (read.config.type !== 'send_template') continue
    const problem = messageProblem({
      template: input.templates.get(read.config.template_id) ?? null,
      channel: input.channels.get(read.config.channel_id) ?? null,
      written: read.config.variables,
    })
    if (problem) return problem
  }
  return null
}
