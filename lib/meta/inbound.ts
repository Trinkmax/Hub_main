import 'server-only'
import { logAudit } from '@/lib/audit'
import { getTemplateBodyText, parseTemplateContent } from '@/lib/bandeja/template-view'
import { findCustomerIdByPhone } from '@/lib/customers/phone-lookup'
import { conversationKey, phoneVariants, tryNormalizePhone } from '@/lib/phone'
import { createServiceClient } from '@/lib/supabase/service'
import type { Database, Json } from '@/types/database'
import { answersPromo, optOutReply } from './opt-out'
import { isTransactional } from './template-schemas'

type ChannelRow = Database['public']['Tables']['channels']['Row']

type IngestArgs = {
  channel: ChannelRow
  externalUserId: string
  metaMessageId: string
  content: string | null
  media: Json | null
  sentAt: string
  // Para WA es el `wa_id` (teléfono); para IG es null por ahora
  matchPhone?: string | null
}

export type IngestResult = {
  message_id: string | null
  conversation_id: string
  was_new: boolean
}

// Resuelve el customer (si existe) y delega en la RPC idempotente.
export async function ingestInboundMessage(args: IngestArgs): Promise<IngestResult> {
  const service = createServiceClient()
  let customerId: string | null = null
  const e164 = args.matchPhone
    ? (tryNormalizePhone(args.matchPhone) ?? `+${args.matchPhone}`)
    : null

  if (e164) {
    // El wa_id llega sin el 9 y se normaliza con él; las fichas de reservas
    // viejas lo tienen sin el 9. Se busca de las dos formas.
    customerId = await findCustomerIdByPhone(service, args.channel.tenant_id, e164)
  }

  const { data, error } = await service.rpc('ingest_inbound_message', {
    p_tenant_id: args.channel.tenant_id,
    p_channel_id: args.channel.id,
    p_external_user_id: conversationKey(args.externalUserId),
    p_meta_message_id: args.metaMessageId,
    p_content: args.content,
    p_media: args.media,
    p_sent_at: args.sentAt,
    p_customer_id: customerId,
  })
  if (error) throw new Error(`ingest_inbound_message: ${error.message}`)
  const row = Array.isArray(data) ? data[0] : data
  if (!row) throw new Error('ingest_inbound_message returned no rows')

  // «BAJA» (o el botón «No recibir promociones»): se le saca el permiso. Meta repite los avisos, así que solo la primera
  // vez que entra el mensaje.
  const optOut = row.was_new && e164 ? optOutReply(args.content) : null
  if (
    e164 &&
    (optOut === 'clear' ||
      (optOut === 'word' &&
        (await repliesToPromo(args.channel.tenant_id, row.conversation_id, args.content))))
  ) {
    await stopMarketing(args.channel.tenant_id, e164)
  }
  return {
    message_id: row.message_id ?? null,
    conversation_id: row.conversation_id,
    was_new: row.was_new,
  }
}

/** «Baja» a secas: ¿contesta a una promo? Si no se puede saber, no se da de baja: el mensaje está en la bandeja. */
async function repliesToPromo(
  tenantId: string,
  conversationId: string,
  content: string | null,
): Promise<boolean> {
  const service = createServiceClient()
  const sent = await service
    .from('messages')
    .select('content, broadcast_id, flow_execution_id, created_at')
    .eq('conversation_id', conversationId)
    .eq('direction', 'outbound')
    .order('created_at', { ascending: false })
    .limit(10)
  const names = [
    ...new Set(
      (sent.data ?? []).flatMap((row) => parseTemplateContent(row.content ?? '')?.name ?? []),
    ),
  ]
  const templates =
    names.length > 0
      ? await service
          .from('message_templates')
          .select('name, category, components')
          .eq('tenant_id', tenantId)
          .in('name', names)
      : { data: [], error: null }
  if (sent.error || templates.error) {
    console.error('[inbound.repliesToPromo]', { code: (sent.error ?? templates.error)?.code })
    return false
  }
  // Un «te recordamos tu reserva» también sale solo, pero no es una promo: «dar de baja» ahí es la reserva. Cuenta como algo que le
  // dijo el bar.
  const notices = new Map(
    (templates.data ?? [])
      .filter((template) => isTransactional(template.category))
      .map((template) => [template.name, getTemplateBodyText(template.components) ?? '']),
  )
  return answersPromo(
    content,
    (sent.data ?? []).map((row) => {
      const name = parseTemplateContent(row.content ?? '')?.name
      const notice = name ? notices.get(name) : undefined
      return {
        content: notice ?? row.content,
        automatic:
          notice === undefined && Boolean(row.broadcast_id || row.flow_execution_id || name),
        sentAt: row.created_at,
      }
    }),
    new Date(),
  )
}

/**
 * Le saca el permiso de promociones a quien lo pidió por WhatsApp, en todas las fichas de ese teléfono (puede tener dos: con
 * y sin el 9). No la bloquea: las reservas y los avisos le siguen llegando. Si vuelve a aceptar promos en la carta o en una
 * compra, se le puede escribir otra vez.
 *
 * Nunca tira: es un costado de guardar el mensaje, que ya quedó en la bandeja.
 */
async function stopMarketing(tenantId: string, phone: string): Promise<void> {
  try {
    const service = createServiceClient()
    const { data, error } = await service
      .from('customers')
      .update({ opt_in_marketing: false })
      .eq('tenant_id', tenantId)
      .in('phone', phoneVariants(phone))
      .eq('opt_in_marketing', true)
      .select('id')
    if (error) throw new Error(error.message)
    for (const customer of data ?? []) {
      await logAudit({
        tenantId,
        userId: null,
        action: 'customer.marketing_opt_out',
        entity: 'customer',
        entityId: customer.id,
        payload: { via: 'whatsapp' },
      })
    }
  } catch (error) {
    console.error('[inbound.stopMarketing]', { tenantId, error: (error as Error).message })
  }
}
