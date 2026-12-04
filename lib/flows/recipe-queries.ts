import 'server-only'
import { formatInTimeZone } from 'date-fns-tz'
import { getLandingsBase } from '@/lib/landings/urls'
import { createServiceClient } from '@/lib/supabase/service'
import type { Database, TemplateStatus } from '@/types/database'
import {
  BIRTHDAY_RECIPE,
  countUpcoming,
  firstMessageNode,
  RECIPE_DEFAULTS,
  reservationsPhone,
  templateMessage,
} from './birthday-recipe'
import { patienceMinutes } from './hold'
import { safeTimezone, sendHourOf } from './send-window'

/**
 * Lecturas de la receta de cumpleaños.
 *
 * Van con service_role y el bar explícito: la usa quien tiene Mensajería, y el número de reservas, las páginas publicadas
 * y los cumpleaños se leen acá solo para armar el mensaje y contar. Quien llama ya validó el permiso (`messaging`). De las
 * personas sale un número, nunca una lista.
 */

export type ChannelRow = Database['public']['Tables']['channels']['Row']

export type BirthdayRecipeFlow = {
  id: string
  name: string
  active: boolean
  daysBefore: number
  sendHour: number
  /** El paso que manda el mensaje, si nadie lo sacó desde el editor. */
  nodeId: string | null
  template: {
    id: string
    name: string
    status: TemplateStatus
    metaTemplateId: string | null
    message: ReturnType<typeof templateMessage>
  } | null
  /** Mensajes que ya salieron. */
  sent: number
  /** A cuántas personas les toca y no les puede llegar todavía, y por qué. `null`: a ninguna. */
  waiting: { count: number; reason: string } | null
}

export async function getWhatsAppChannel(tenantId: string): Promise<ChannelRow | null> {
  const service = createServiceClient()
  const { data, error } = await service
    .from('channels')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('type', 'whatsapp')
    .maybeSingle()
  if (error) {
    console.error('[flows.recipe.channel]', { tenantId, code: error.code })
    return null
  }
  return data
}

/** Desde cuándo se mira para atrás: lo de antes ya no sale, aunque la prendan. */
const stillUseful = (triggerConfig: unknown): string =>
  new Date(Date.now() - patienceMinutes('birthday', triggerConfig) * 60_000).toISOString()

/** La automatización que salió de la receta, esté como esté. `null` si el bar todavía no la armó. */
export async function getBirthdayRecipeFlow(tenantId: string): Promise<BirthdayRecipeFlow | null> {
  const service = createServiceClient()
  const { data: flow, error } = await service
    .from('flows')
    .select('id, name, active, trigger_config')
    .eq('tenant_id', tenantId)
    .eq('trigger_type', 'birthday')
    .eq('trigger_config->>recipe', BIRTHDAY_RECIPE)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('[flows.recipe.flow]', { tenantId, code: error.code })
    throw new Error('No pudimos leer la automatización de cumpleaños.')
  }
  if (!flow) return null

  const [nodes, edges, sent, waiting] = await Promise.all([
    service.from('flow_nodes').select('id, kind, config').eq('flow_id', flow.id),
    service.from('flow_edges').select('source_node_id, target_node_id').eq('flow_id', flow.id),
    service
      .from('flow_execution_events')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('flow_id', flow.id)
      .eq('action_type', 'send_template')
      .eq('status', 'executed'),
    flow.active
      ? // Los que el motor tiene frenados (`lib/flows/hold.ts`): siguen adentro y con un motivo anotado.
        service
          .from('flow_executions')
          .select('error', { count: 'exact' })
          .eq('tenant_id', tenantId)
          .eq('flow_id', flow.id)
          .eq('status', 'running')
          .not('error', 'is', null)
          .order('next_run_at', { ascending: false })
          .limit(1)
      : // En pausa, a los que ya les tocaba y todavía les sirve: prendiéndola, salen.
        service
          .from('flow_executions')
          .select('error', { count: 'exact' })
          .eq('tenant_id', tenantId)
          .eq('flow_id', flow.id)
          .eq('status', 'running')
          .lte('next_run_at', new Date().toISOString())
          .gte('next_run_at', stillUseful(flow.trigger_config))
          .limit(1),
  ])
  // Sin los pasos no se puede decir cómo está, y menos rearmarla: se perderían los que el bar le sumó.
  if (nodes.error || edges.error) {
    console.error('[flows.recipe.graph]', {
      tenantId,
      code: nodes.error?.code ?? edges.error?.code,
    })
    throw new Error('No pudimos leer la automatización de cumpleaños.')
  }

  const node = firstMessageNode(nodes.data ?? [], edges.data ?? [])
  const templateId = (node?.config as { template_id?: unknown } | null | undefined)?.template_id
  const { data: template, error: templateError } =
    typeof templateId === 'string' && templateId
      ? await service
          .from('message_templates')
          .select('id, name, status, meta_template_id, components')
          .eq('tenant_id', tenantId)
          .eq('id', templateId)
          .maybeSingle()
      : { data: null, error: null }
  if (templateError) {
    console.error('[flows.recipe.template]', { tenantId, code: templateError.code })
    throw new Error('No pudimos leer la automatización de cumpleaños.')
  }

  const offset = Number((flow.trigger_config as { offset_days?: unknown } | null)?.offset_days ?? 0)
  return {
    id: flow.id,
    name: flow.name,
    active: flow.active,
    daysBefore: Math.max(0, -offset),
    sendHour: sendHourOf(flow.trigger_config),
    nodeId: node?.id ?? null,
    template: template
      ? {
          id: template.id,
          name: template.name,
          status: template.status,
          metaTemplateId: template.meta_template_id,
          message: templateMessage(template.components),
        }
      : null,
    sent: sent.count ?? 0,
    waiting: waiting.data?.[0]
      ? {
          count: waiting.count ?? 1,
          reason: flow.active
            ? (waiting.data[0].error ?? 'Todavía no pueden salir.')
            : 'La automatización está en pausa.',
        }
      : null,
  }
}

export type RecipePage = { title: string; url: string }

export type BirthdayRecipeFacts = {
  /** Sucursales abiertas: con más de una, el mensaje dice que vale en todas. */
  branchCount: number
  /** El número de reservas que el bar ya tiene cargado en Entradas, normalizado. */
  phone: string | null
  /** Sus páginas publicadas, para el botón. */
  pages: RecipePage[]
  /** La que habla de cumpleaños, si hay una. */
  suggestedPage: string | null
  /** Cuántas personas cargaron su cumpleaños y aceptan promos. */
  withBirthday: number
  /** A cuántas les tocaría en los próximos 30 días. */
  nextMonth: number
}

/** Los cumpleaños de quienes aceptan promos. De a mil, que es lo más que devuelve la base por pedido. */
async function loadBirthdates(tenantId: string): Promise<string[]> {
  const service = createServiceClient()
  const PAGE = 1000
  const out: string[] = []
  for (let from = 0; from < 20_000; from += PAGE) {
    const { data, error } = await service
      .from('customers')
      .select('birthdate')
      .eq('tenant_id', tenantId)
      .eq('opt_in_marketing', true)
      .eq('is_blocked', false)
      .is('deleted_at', null)
      .not('birthdate', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) {
      console.error('[flows.recipe.birthdates]', { tenantId, code: error.code })
      return out
    }
    for (const row of data ?? []) if (row.birthdate) out.push(row.birthdate)
    if ((data ?? []).length < PAGE) break
  }
  return out
}

/**
 * Lo propio del bar para armar el mensaje. El número es el de «WhatsApp para consultas» de Entradas, que es el de reservas
 * y ya es público. El de las reseñas no se usa: suele ser el celular de un dueño.
 */
export async function getBirthdayRecipeFacts(
  tenant: { id: string; timezone: string },
  daysBefore: number = RECIPE_DEFAULTS.daysBefore,
): Promise<BirthdayRecipeFacts> {
  const service = createServiceClient()
  const [branches, settings, pages, birthdates, pagesBase] = await Promise.all([
    service
      .from('branches')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenant.id)
      .eq('active', true),
    service
      .from('ticketing_settings')
      .select('contact_whatsapp')
      .eq('tenant_id', tenant.id)
      .maybeSingle(),
    service
      .from('landing_pages')
      .select('slug, title')
      .eq('tenant_id', tenant.id)
      .eq('published', true)
      .order('updated_at', { ascending: false })
      .limit(60),
    loadBirthdates(tenant.id),
    getLandingsBase(),
  ])

  const isBirthday = (page: { slug: string; title: string }) =>
    /cumple/i.test(page.slug) || /cumple/i.test(page.title)
  // Las de cumpleaños primero: un bar puede tener treinta páginas y esta es la que se busca.
  const published = [...(pages.data ?? [])].sort(
    (a, b) => Number(isBirthday(b)) - Number(isBirthday(a)),
  )
  const options = published.map((page) => ({
    title: page.title,
    url: `${pagesBase}/${page.slug}`,
  }))
  const birthdayPage = published.find(isBirthday)
  const today = formatInTimeZone(new Date(), safeTimezone(tenant.timezone), 'yyyy-MM-dd')

  return {
    branchCount: branches.count ?? 0,
    phone: reservationsPhone(settings.data?.contact_whatsapp),
    pages: options,
    suggestedPage: birthdayPage ? `${pagesBase}/${birthdayPage.slug}` : null,
    withBirthday: birthdates.length,
    nextMonth: countUpcoming(birthdates, today, daysBefore),
  }
}
