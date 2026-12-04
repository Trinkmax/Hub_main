'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { humanizeTemplateError, isTemplateNameTaken, rejectionText } from '@/lib/meta/errors'
import { createTemplate, reviewTemplate } from '@/lib/meta/templates'
import { createServiceClient } from '@/lib/supabase/service'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { TemplateStatus } from '@/types/database'
import {
  BIRTHDAY_RECIPE,
  BIRTHDAY_TEMPLATE_LANGUAGE,
  type BirthdayRecipeInput,
  birthdayRecipeSchema,
  birthdayTemplate,
  nextTemplateName,
  repeatedWords,
  sameMessage,
  sameWords,
} from './birthday-recipe'
import { saveFlowGraph } from './graph-actions'
import { findSavedFlowProblem } from './readiness-queries'
import { type ChannelRow, getBirthdayRecipeFlow, getWhatsAppChannel } from './recipe-queries'
import { canSendBirthdays, sendHourLabel } from './send-window'

/**
 * La receta de cumpleaños: mandar el mensaje a revisar, ver cómo va, prenderla y pausarla.
 *
 * Crearla nunca manda un mensaje: la plantilla se la revisa Meta y la automatización queda apagada. Prenderla es un paso
 * aparte, y solo se puede con la plantilla aprobada y WhatsApp conectado.
 */

export type RecipeActionState =
  | { ok: true; message: string }
  | { ok: false; message: string; field?: string }

const NO_ACCESS: RecipeActionState = { ok: false, message: 'Tu rol no tiene Mensajería.' }
const NO_CHANNEL: RecipeActionState = {
  ok: false,
  message: 'Primero hay que conectar WhatsApp, en Mensajería › Canales.',
}

async function authorize(slug: string) {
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

function revalidateRecipe(slug: string) {
  revalidatePath(`/${slug}/mensajeria/flows`)
  revalidatePath(`/${slug}/mensajeria/flows/cumpleanos`)
  revalidatePath(`/${slug}/mensajeria/plantillas`)
}

const isConnected = (channel: ChannelRow | null): channel is ChannelRow =>
  channel !== null && channel.status === 'connected' && Boolean(channel.encrypted_access_token)

type ReadyTemplate = { id: string; name: string; status: TemplateStatus; reused: boolean }

/** El texto es el problema: se dice en el formulario, al lado del mensaje. */
class WordsError extends Error {}

/**
 * La plantilla con este mensaje: la que ya está en Meta si es la misma, o una nueva. Con las mismas palabras y otro botón Meta la
 * rechaza horas después, así que se dice ahora. Si el nombre está tomado prueba con el que sigue.
 */
async function ensureTemplate(
  channel: ChannelRow,
  input: BirthdayRecipeInput,
): Promise<ReadyTemplate> {
  const service = createServiceClient()
  const { data: rows, error } = await service
    .from('message_templates')
    .select('id, name, language, status, components')
    .eq('tenant_id', channel.tenant_id)
    .eq('channel_id', channel.id)
  if (error) throw new Error('No pudimos leer tus plantillas. Probá de nuevo.')
  const templates = rows ?? []
  const same = templates.find(
    (row) =>
      (row.status === 'approved' || row.status === 'pending') &&
      row.language === BIRTHDAY_TEMPLATE_LANGUAGE &&
      sameMessage(row.components, input),
  )
  if (same) return { id: same.id, name: same.name, status: same.status, reused: true }
  const repeated = templates.find(
    (row) => row.language === BIRTHDAY_TEMPLATE_LANGUAGE && sameWords(row.components, input),
  )
  if (repeated) throw new WordsError(repeatedWords(repeated.status))

  const taken = templates.map((row) => row.name)
  for (let attempt = 0; ; attempt += 1) {
    const name = nextTemplateName(taken, attempt)
    try {
      await createTemplate(channel, birthdayTemplate(input, name))
    } catch (creationError) {
      // El nombre puede estar tomado en Meta y no acá (una que se borró hace poco).
      if (isTemplateNameTaken(creationError) && attempt < 3) continue
      throw creationError
    }
    const { data: created } = await service
      .from('message_templates')
      .select('id, name, status')
      .eq('channel_id', channel.id)
      .eq('name', name)
      .eq('language', BIRTHDAY_TEMPLATE_LANGUAGE)
      .single()
    if (!created) throw new Error('El mensaje se mandó a Meta pero no lo encontramos. Recargá.')
    return { ...created, reused: false }
  }
}

/**
 * Manda el mensaje a revisar y deja la automatización armada y apagada. Si el bar ya la tenía, le cambia el mensaje, los días y la
 * hora, y queda como estaba: si estaba prendida, a quien le toque mientras Meta revisa el texto nuevo le llega cuando lo apruebe
 * (el motor espera, `lib/flows/hold.ts`). Antes se apagaba, y había que acordarse de volver a prenderla.
 */
export async function sendBirthdayRecipe(slug: string, raw: unknown): Promise<RecipeActionState> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  const parsed = birthdayRecipeSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      message: issue?.message ?? 'Revisá los datos.',
      field: typeof issue?.path[0] === 'string' ? issue.path[0] : undefined,
    }
  }
  const input = parsed.data
  const tenantId = access.tenant.id

  const channel = await getWhatsAppChannel(tenantId)
  if (!isConnected(channel)) return NO_CHANNEL

  let template: ReadyTemplate
  try {
    template = await ensureTemplate(channel, input)
  } catch (error) {
    if (error instanceof WordsError) return { ok: false, message: error.message, field: 'body' }
    // Son textos de plantilla y códigos de Meta: sin datos de nadie.
    console.error('[flows.recipe] Meta no aceptó la plantilla', {
      tenantId,
      error: (error as Error).message,
    })
    return { ok: false, message: humanizeTemplateError(error) }
  }
  if (!template.reused) {
    await logAudit({
      tenantId,
      userId: access.user.id,
      action: 'template_created',
      entity: 'message_templates',
      entityId: template.id,
      payload: { name: template.name, category: 'MARKETING', recipe: BIRTHDAY_RECIPE },
    })
  }

  // Meta a veces contesta que no en el momento. Lo que ya estaba andando no se toca.
  if (template.status === 'rejected' || template.status === 'disabled') {
    return {
      ok: false,
      message: 'Meta no aceptó este texto. Cambiale las palabras y mandalo de nuevo.',
      field: 'body',
    }
  }

  const trigger = {
    type: 'birthday' as const,
    offset_days: -input.daysBefore,
    send_hour: input.sendHour,
    recipe: BIRTHDAY_RECIPE,
  }
  const step = { channel_id: channel.id, template_id: template.id, variables: [] }
  let current: Awaited<ReturnType<typeof getBirthdayRecipeFlow>>
  try {
    current = await getBirthdayRecipeFlow(tenantId)
  } catch {
    return {
      ok: false,
      message: 'El mensaje se mandó, pero no pudimos guardar la automatización. Probá de nuevo.',
    }
  }
  const active = Boolean(current?.active)
  const service = createServiceClient()

  let flowId: string
  if (current?.nodeId) {
    // Solo lo que sale de acá: si el bar le sumó pasos en el editor, quedan.
    const [flowUpdate, nodeUpdate] = await Promise.all([
      service
        .from('flows')
        .update({ trigger_config: trigger as unknown as never })
        .eq('id', current.id)
        .eq('tenant_id', tenantId),
      service
        .from('flow_nodes')
        .update({ config: step as unknown as never })
        .eq('id', current.nodeId)
        .eq('flow_id', current.id),
    ])
    if (flowUpdate.error || nodeUpdate.error) {
      console.error('[flows.recipe] no se pudo actualizar', {
        tenantId,
        code: flowUpdate.error?.code ?? nodeUpdate.error?.code,
      })
      return {
        ok: false,
        message: 'El mensaje se mandó, pero no pudimos guardar la automatización. Probá de nuevo.',
      }
    }
    flowId = current.id
  } else {
    const [triggerId, stepId, edgeId] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ]
    const saved = await saveFlowGraph(slug, {
      ...(current ? { id: current.id } : {}),
      name: current?.name ?? 'Cumpleaños: avisar antes',
      active: false,
      trigger,
      nodes: [
        { id: triggerId, kind: 'trigger', position: { x: 200, y: 80 }, config: {} },
        { id: stepId, kind: 'send_template', position: { x: 200, y: 240 }, config: step },
      ],
      edges: [{ id: edgeId, source: triggerId, target: stepId, sourceHandle: null }],
    })
    if (!saved.ok) {
      return {
        ok: false,
        message: `El mensaje se mandó, pero no pudimos armar la automatización: ${saved.message}`,
      }
    }
    flowId = saved.id
    // Le faltaba el paso del mensaje y estaba prendida: sigue prendida.
    if (active) {
      const { error } = await service
        .from('flows')
        .update({ active })
        .eq('id', flowId)
        .eq('tenant_id', tenantId)
      if (error) {
        return { ok: false, message: 'Quedó guardada, pero en pausa. Prendela de nuevo.' }
      }
    }
  }

  await logAudit({
    tenantId,
    userId: access.user.id,
    action: current ? 'flow_recipe.updated' : 'flow_recipe.created',
    entity: 'flow',
    entityId: flowId,
    payload: {
      recipe: BIRTHDAY_RECIPE,
      days_before: input.daysBefore,
      send_hour: input.sendHour,
      template: template.name,
      active,
    },
  })
  revalidateRecipe(slug)
  return {
    ok: true,
    message:
      template.status === 'approved'
        ? active
          ? 'Guardado. Sigue prendida.'
          : 'Listo: Meta ya tenía aprobado ese mensaje. Cuando quieras, prendela.'
        : active
          ? 'Mandado a Meta. Sigue prendida: a quien le toque mientras lo revisan, le llega cuando lo aprueben.'
          : 'Mandado a Meta. Suele tardar entre unos minutos y 24 horas. Cuando lo aprueben, prendela.',
  }
}

/** «¿Ya la aprobaron?»: le pregunta a Meta en el momento, sin esperar al proceso automático. */
export async function checkBirthdayRecipe(slug: string): Promise<RecipeActionState> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  const [channel, flow] = await Promise.all([
    getWhatsAppChannel(access.tenant.id),
    getBirthdayRecipeFlow(access.tenant.id),
  ])
  if (!isConnected(channel)) return NO_CHANNEL
  if (!flow?.template) return { ok: false, message: 'Todavía no hay ningún mensaje para revisar.' }
  try {
    const review = await reviewTemplate(channel, {
      id: flow.template.id,
      meta_template_id: flow.template.metaTemplateId,
    })
    revalidateRecipe(slug)
    switch (review.status) {
      case 'approved':
        return { ok: true, message: 'Aprobado. Ya la podés prender.' }
      case 'rejected':
        return {
          ok: false,
          message: `Meta no lo aprobó: ${rejectionText(review.rejectedReason)}. Cambiá el texto y mandalo de nuevo.`,
        }
      case 'disabled':
        return { ok: false, message: 'WhatsApp pausó este mensaje. Escribí uno nuevo.' }
      default:
        return { ok: true, message: 'Todavía lo están revisando.' }
    }
  } catch (error) {
    console.error('[flows.recipe] no se pudo consultar la revisión', {
      tenantId: access.tenant.id,
      error: (error as Error).message,
    })
    return { ok: false, message: 'Meta no contestó. Probá en un rato.' }
  }
}

/** Prenderla o pausarla. Prendida, les manda mensajes a los clientes sola: pide todo en regla. */
export async function setBirthdayRecipeActive(
  slug: string,
  active: boolean,
): Promise<RecipeActionState> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  const tenantId = access.tenant.id
  const flow = await getBirthdayRecipeFlow(tenantId)
  if (!flow) return { ok: false, message: 'Esta automatización ya no está.' }

  if (active) {
    const channel = await getWhatsAppChannel(tenantId)
    if (!isConnected(channel)) return NO_CHANNEL
    if (!flow.template) {
      return { ok: false, message: 'Le falta el mensaje. Escribilo y mandalo a revisar.' }
    }
    let status = flow.template.status
    if (status !== 'approved') {
      try {
        const review = await reviewTemplate(channel, {
          id: flow.template.id,
          meta_template_id: flow.template.metaTemplateId,
        })
        status = review.status
      } catch {
        // Sin respuesta de Meta vale lo último que se sabe: que todavía no está aprobada.
      }
    }
    if (status !== 'approved') {
      return { ok: false, message: 'Todavía no se puede: Meta tiene que aprobar el mensaje.' }
    }
    // Los pasos que le sumaron en el editor también tienen que estar completos.
    const problem = await findSavedFlowProblem(tenantId, flow.id)
    if (problem) return { ok: false, message: `Todavía no se puede. ${problem}` }
  }

  const service = createServiceClient()
  const { error } = await service
    .from('flows')
    .update({ active })
    .eq('id', flow.id)
    .eq('tenant_id', tenantId)
  if (error) {
    console.error('[flows.recipe] no se pudo prender o pausar', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el cambio. Probá de nuevo.' }
  }
  await logAudit({
    tenantId,
    userId: access.user.id,
    action: active ? 'flow.activated' : 'flow.paused',
    entity: 'flow',
    entityId: flow.id,
    payload: { recipe: BIRTHDAY_RECIPE, name: flow.name },
  })
  revalidateRecipe(slug)
  if (!active) return { ok: true, message: 'En pausa: no le llega a nadie más.' }
  return {
    ok: true,
    message: canSendBirthdays({ send_hour: flow.sendHour }, new Date(), access.tenant.timezone)
      ? 'Prendida. Si hoy le toca a alguien, sale en los próximos 15 minutos.'
      : `Prendida. Sale todos los días a las ${sendHourLabel(flow.sendHour)}.`,
  }
}
