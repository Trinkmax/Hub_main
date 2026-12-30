import 'server-only'

import { createHash } from 'node:crypto'
import {
  acceptedContent,
  type CallToolResult,
  type InputRequiredResult,
  inputRequired,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { TexTicket } from '@/lib/tex/protocol'
import { type TexToolContext, zodIssuesText } from '@/lib/tex/tools/types'
import { TICKET_CARD } from './cards/uris'
import type { ClaudeTicket, TicketChoice } from './tickets'
import { connectorSchema, type ToolArgs } from './tool-schema'
import {
  type ConnectorCall,
  type ConnectorTool,
  errorResult,
  READS,
  textResult,
  ticketResult,
  titleOf,
} from './tools'
import { panelTicketUrl } from './url'
import { confirmQuestion, fitsInQuestion, outcomeText, statusWord, ticketLines } from './words'

/**
 * Lo propio del conector: guardar lo que se preparó. Nunca alcanza con que Claude diga que sí: confirma una persona,
 * con el botón de la tarjeta, contestando la pregunta de Claude o en el panel.
 */

const PAST = 12

const MISSING = 'No encontré ese tique: puede ser de otra persona. ver_tiques muestra los tuyos.'
const SAVING = 'Ese tique se está guardando en este momento. Mirá cómo quedó con ver_tiques.'

const ticketId = z.uuid().describe('El id del tique.')

function invalid(error: z.ZodError): CallToolResult {
  return errorResult(`Revisá los datos: ${zodIssuesText(error)}`)
}

function choiceProblem(reason: Extract<TicketChoice, { ok: false }>['reason']): string {
  return reason === 'saving' ? SAVING : MISSING
}

// ─── Confirmar, preguntándole a la persona ───────────────────────────────────

/** Atado a lo que se mostró: si el tique cambió mientras contestaba, se le vuelve a preguntar. */
function questionKey(ticket: TexTicket): string {
  return `confirmar_${createHash('sha256').update(ticketLines(ticket)).digest('hex').slice(0, 12)}`
}

const NO = 'No'

function yesTo(ticket: TexTicket): string {
  return `Sí, ${lowerFirst(ticket.confirmLabel)}`
}

function question(ticket: TexTicket, key: string): InputRequiredResult {
  return inputRequired({
    inputRequests: {
      [key]: inputRequired.elicit({
        message: confirmQuestion(ticket),
        requestedSchema: {
          type: 'object',
          properties: {
            respuesta: {
              type: 'string',
              title: '¿Lo guardo?',
              enum: [yesTo(ticket), NO],
            },
          },
          required: ['respuesta'],
        },
      }),
    },
  })
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLocaleLowerCase('es-AR') + text.slice(1)
}

function confirmTool(ctx: TexToolContext, call: ConnectorCall): ConnectorTool {
  const input = z.object({ tique: ticketId })
  return {
    name: 'confirmar_tique',
    title: titleOf('confirmar_tique'),
    description:
      'Le pregunta a la persona si guarda un tique que está esperando y, si dice que sí, lo guarda. La respuesta la da la persona en un formulario; donde no se puede mostrar, devuelve el link para confirmarlo en HUB.',
    schema: connectorSchema(input),
    // Puede anular un comprobante o mandarle un mensaje a un cliente: depende del tique.
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: async (args, mcp) => {
      const parsed = input.safeParse(args)
      if (!parsed.success) return invalid(parsed.error)
      const found = await call.tickets.find(parsed.data.tique)
      if (!found) return errorResult(MISSING)
      if (found.saving) return textResult(SAVING)
      const { ticket } = found
      if (ticket.status !== 'pending') return textResult(outcomeText(ticket, call.origin))

      const url = panelTicketUrl(call.origin, call.slug, found.id)
      // El que abre WhatsApp necesita el toque: si no, quedaría «enviado» sin que se mande nada.
      if (ticket.send) {
        return textResult(
          `Este abre WhatsApp, así que se confirma con el botón: en la tarjeta o acá: ${url}`,
        )
      }
      if (!call.forms) return textResult(`Lo confirma la persona acá: ${url}`)
      if (!fitsInQuestion(ticket)) {
        return textResult(
          `No entra entero en una pregunta. La persona lo mira y lo confirma acá: ${url}`,
        )
      }
      return askAndSave(found, ticket, ctx, call, mcp, url)
    },
  }
}

async function askAndSave(
  found: ClaudeTicket,
  ticket: TexTicket,
  ctx: TexToolContext,
  call: ConnectorCall,
  mcp: ServerContext,
  url: string,
): Promise<CallToolResult | InputRequiredResult> {
  const key = questionKey(ticket)
  const responses = mcp.mcpReq.inputResponses
  if (!responses || !(key in responses)) return question(ticket, key)
  const answer = acceptedContent(responses, key, z.object({ respuesta: z.string() }))
  if (!answer) {
    // «Cancelar» y «rechazar» también llegan solos, sin que nadie haya visto la pregunta: no se descarta nada.
    return textResult(`No se guardó: la persona no contestó. Sigue esperando acá: ${url}`)
  }
  // Solo la opción exacta guarda: otra cosa no es un sí.
  const approve = answer.respuesta === yesTo(ticket)
  if (!approve && answer.respuesta !== NO) return question(ticket, key)
  const choice = await call.tickets.decide(
    { id: found.id, approve, version: ticket.version ?? 0, via: 'form' },
    ctx,
  )
  return choice.ok
    ? textResult(outcomeText(choice.ticket, call.origin))
    : errorResult(choiceProblem(choice.reason))
}

// ─── Ver cómo quedaron ───────────────────────────────────────────────────────

function ticketSummary(item: ClaudeTicket, call: ConnectorCall) {
  const { ticket } = item
  const waiting = ticket.status === 'pending'
  return {
    tique: item.id,
    que: ticket.subtitle ? `${ticket.title}: ${ticket.subtitle}` : ticket.title,
    ...(ticket.total ? { [ticket.total.label.toLowerCase()]: ticket.total.value } : {}),
    // «Que lo confirmes» se lo diría a Claude: quien confirma es la persona.
    estado: item.saving
      ? 'Guardándose'
      : waiting
        ? 'Esperando que la persona lo confirme'
        : statusWord(ticket.status),
    preparado: item.createdAt,
    ...(waiting ? { confirmar_en: panelTicketUrl(call.origin, call.slug, item.id) } : {}),
    ...(ticket.result?.message ? { resultado: ticket.result.message } : {}),
    ...(ticket.result?.href ? { ver: `${call.origin}${ticket.result.href}` } : {}),
    ...(ticket.error ? { motivo: ticket.error } : {}),
  }
}

function listTool(call: ConnectorCall): ConnectorTool {
  const input = z.object({
    tique: ticketId.optional().describe('Uno solo, entero. Sin esto, los últimos.'),
  })
  return {
    name: 'ver_tiques',
    title: titleOf('ver_tiques'),
    description:
      'Los tiques que esperan que la persona los confirme y cómo quedaron los últimos: hecho, descartado o que no se pudo.',
    schema: connectorSchema(input),
    annotations: READS,
    run: async (args) => {
      const parsed = input.safeParse(args)
      if (!parsed.success) return invalid(parsed.error)
      if (parsed.data.tique) {
        const found = await call.tickets.find(parsed.data.tique)
        if (!found) return errorResult(MISSING)
        const detail = { ...ticketSummary(found, call), detalle: ticketLines(found.ticket) }
        return textResult(JSON.stringify(detail))
      }
      const { waiting, past } = await call.tickets.list(PAST)
      const all = [...waiting, ...past]
      return textResult(
        all.length > 0
          ? JSON.stringify({ tiques: all.map((item) => ticketSummary(item, call)) })
          : 'Todavía no se preparó ningún tique.',
      )
    },
  }
}

// ─── Los botones de la tarjeta ───────────────────────────────────────────────

const cardInput = z.object({
  tique: z.uuid(),
  llave: z.string().min(20).max(100),
  version: z.number().int().min(0),
})
type CardTap = { id: string; key: string; version: number }

function cardTool(
  name: string,
  call: ConnectorCall,
  annotations: ConnectorTool['annotations'],
  act: (tap: CardTap) => Promise<TicketChoice>,
): ConnectorTool {
  return {
    name,
    title: titleOf(name),
    description: 'La usa el botón de la tarjeta, con la llave que trae.',
    schema: connectorSchema(cardInput),
    annotations,
    card: TICKET_CARD,
    cardOnly: true,
    run: async (args: ToolArgs) => {
      const parsed = cardInput.safeParse(args)
      if (!parsed.success) return invalid(parsed.error)
      const { tique: id, llave: key, version } = parsed.data
      const choice = await act({ id, key, version })
      if (!choice.ok) {
        // La tarjeta distingue «se está guardando» (vuelve a mirar) de «no está».
        return {
          ...errorResult(choiceProblem(choice.reason)),
          structuredContent: { problema: choice.reason },
        }
      }
      return ticketResult(choice.ticket, {
        text: outcomeText(choice.ticket, call.origin),
        url: panelTicketUrl(call.origin, call.slug, id),
        origin: call.origin,
        key,
        cards: true,
      })
    },
  }
}

const SAVES = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const

function cardTools(ctx: TexToolContext, call: ConnectorCall): ConnectorTool[] {
  const decide = (approve: boolean) => (tap: CardTap) =>
    call.tickets.decide({ ...tap, approve, via: 'card' }, ctx)
  return [
    cardTool('tique_confirmar', call, SAVES, decide(true)),
    cardTool(
      'tique_descartar',
      call,
      { readOnlyHint: false, destructiveHint: false },
      decide(false),
    ),
    cardTool('tique_deshacer', call, SAVES, async ({ id, key }) => {
      const undone = await call.tickets.undo({ id, key, via: 'card' }, ctx)
      if (undone.ticket) return { ok: true, ticket: undone.ticket }
      // No se pudo (pasaron los 10 minutos): la tarjeta muestra cómo está y por qué.
      const found = await call.tickets.look(id, key)
      if (!found) return { ok: false, reason: 'missing' }
      const { ticket } = found
      return {
        ok: true,
        ticket: {
          ...ticket,
          result: ticket.result
            ? { ...ticket.result, message: undone.message, undoUntil: null }
            : null,
        },
      }
    }),
    cardTool('tique_estado', call, READS, async ({ id, key }) => {
      const found = await call.tickets.look(id, key)
      if (!found) return { ok: false, reason: 'missing' }
      return found.saving ? { ok: false, reason: 'saving' } : { ok: true, ticket: found.ticket }
    }),
  ]
}

export function ticketTools(
  ctx: TexToolContext,
  call: ConnectorCall,
  cards: boolean,
): ConnectorTool[] {
  return [listTool(call), confirmTool(ctx, call), ...(cards ? cardTools(ctx, call) : [])]
}
