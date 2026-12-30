import 'server-only'

import type {
  CallToolResult,
  InputRequiredResult,
  ServerContext,
  ToolAnnotations,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { actingInBranch } from '@/lib/supabase/acting'
import { isAllBranches, isMultiBranch, matchBranch } from '@/lib/tex/branch'
import { texContext } from '@/lib/tex/context'
import { toolResultContent } from '@/lib/tex/loop'
import type { TexTicket, TexTicketWarning } from '@/lib/tex/protocol'
import { texScreensForContext, texToolsFor } from '@/lib/tex/registry'
import { type TexScreenDef, texScreenHref } from '@/lib/tex/screens'
import {
  type TexTool,
  type TexToolContext,
  type TexToolResult,
  zodIssuesText,
} from '@/lib/tex/tools/types'
import { screenParams } from '@/lib/tex/tools/ui'
import { TICKET_CARD } from './cards/uris'
import type { ClaudeTickets } from './tickets'
import { TOOL_TITLES } from './titles'
import {
  connectorSchema,
  type ExtraField,
  type JsonSchema,
  type ToolArgs,
  takeExtras,
  withFullLinks,
} from './tool-schema'
import { panelTicketUrl } from './url'
import { type ConfirmWay, preparedText } from './words'

/**
 * Lo que sabe hacer Tex, para Claude (docs/features/claude.md). Las mismas herramientas, con los mismos permisos y las
 * mismas validaciones: acá solo cambia la forma. No tienen lo de mover la pantalla (Claude no ve ninguna) y suman:
 *
 * - `sucursal`, en las lecturas que en el panel siguen a la sucursal que se mira.
 * - `reemplaza_tique`, en las que preparan algo: corregir no deja dos tiques esperando.
 */

/** Lo que cambia de un pedido a otro. */
export type ConnectorCall = {
  slug: string
  /** El sitio por el que entró el pedido: con él se arman los links. */
  origin: string
  /** Cómo se confirma un tique desde donde está hablando. */
  way: ConfirmWay
  /** ¿Se le puede preguntar con un formulario? */
  forms: boolean
  tickets: ClaudeTickets
}

export type ConnectorTool = {
  name: string
  title: string
  description: string
  schema: JsonSchema
  annotations: ToolAnnotations
  /** La tarjeta que dibuja el resultado. */
  card?: string
  /** Solo la usa el botón de la tarjeta: Claude ni la ve. */
  cardOnly?: boolean
  /** Se puede abrir sola, sin pedírselo a Claude. */
  entryPoint?: boolean
  run: (args: ToolArgs, mcp: ServerContext) => Promise<CallToolResult | InputRequiredResult>
}

/** Una respuesta de HUB entra entera casi siempre: Claude lee mucho más que Tex. */
const RESULT_CHARS = 60_000

/** Mueven la pantalla del panel: en Claude no hay ninguna. */
const SCREEN_ONLY: ReadonlySet<string> = new Set(['ir_a', 'senalar', 'mostrar_pasos'])

export const READS: ToolAnnotations = { readOnlyHint: true, openWorldHint: false }
/** Suma un tique que espera: no cambia nada del bar. */
const PREPARES: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
}

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

/** Con `isError`, Claude lo lee y puede corregir. */
export function errorResult(text: string): CallToolResult {
  return { ...textResult(text), isError: true }
}

export function titleOf(name: string): string {
  return TOOL_TITLES[name] ?? name.replaceAll('_', ' ')
}

export function isPreparing(name: string): boolean {
  return name.startsWith('preparar_')
}

/** Lo que falló, sin mostrar por dentro: solo esos errores traen un mensaje pensado para la persona. */
export function failureMessage(error: unknown): string {
  return error instanceof Error && error.name === 'AccQueryError'
    ? error.message
    : 'No se pudo leer eso en HUB. Puede ser algo del momento: probá de nuevo.'
}

// ─── La sucursal ─────────────────────────────────────────────────────────────

const ALL_WORDS = /^(todas?|todo el bar|las dos|ambas)$/i

export function branchField(ctx: TexToolContext): ExtraField {
  const names = ctx.branch.branches.map((branch) => branch.name)
  return {
    type: 'string',
    description: `Una sola sucursal: ${names.join(' o ')}. Sin esto, todas.`,
  }
}

/** El contexto de esa sucursal, o por qué no se pudo. `null`: el de siempre. */
export async function inBranch<T>(
  wanted: string | undefined,
  ctx: TexToolContext,
  run: (ctx: TexToolContext) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  if (!wanted || ALL_WORDS.test(wanted)) return { ok: true, value: await run(ctx) }
  const match = matchBranch(ctx.branch, wanted)
  if (!match.ok) return match
  return actingInBranch(match.branch.slug, async () => {
    const own = await texContext(ctx.slug)
    return own.ok ? { ok: true, value: await run(own.ctx) } : { ok: false, message: own.message }
  })
}

// ─── Una herramienta de Tex ──────────────────────────────────────────────────

const REPLACES: ExtraField = {
  type: 'string',
  description: 'El id del tique que esto corrige: el anterior queda sin efecto.',
}

function dataResult(data: unknown, call: ConnectorCall, limit?: number): CallToolResult {
  return textResult(
    toolResultContent(
      withFullLinks(data, call.slug, call.origin),
      Math.max(limit ?? 0, RESULT_CHARS),
    ),
  )
}

/**
 * Lo que dibuja la tarjeta (lo lee `cards/web/ticket.ts`). La llave y el teléfono del proveedor van en `_meta`, que
 * Claude no lee.
 */
export function ticketResult(
  ticket: TexTicket,
  input: {
    text: string
    url: string
    origin: string
    key?: string
    /** Recién preparado: cuándo, y a cuál reemplaza. */
    fresh?: { createdAt: string; replaces: string | null }
    cards: boolean
  },
): CallToolResult {
  const { send, ...shown } = ticket
  if (!input.cards) return textResult(input.text)
  const { fresh } = input
  return {
    ...textResult(input.text),
    structuredContent: {
      tique: shown,
      link: input.url,
      sitio: input.origin,
      ...(fresh ? { creado: fresh.createdAt } : {}),
      ...(fresh?.replaces ? { reemplaza: fresh.replaces } : {}),
    },
    _meta: { 'hub/tique': { ...(input.key ? { llave: input.key } : {}), send: send ?? null } },
  }
}

const ALREADY_SAVED: TexTicketWarning = {
  key: 'ya_guardado',
  title:
    'El anterior ya se guardó, así que esto se suma. Si lo estás corrigiendo, primero hay que deshacer o anular aquel.',
  body: null,
}

/**
 * El tique que esto corrige queda sin efecto. Va antes de sumar el nuevo: recién ahí se sabe si alcanzó a guardarse, y
 * entonces los dos quedarían cargados.
 */
async function supersede(
  id: string | undefined,
  tickets: ClaudeTickets,
): Promise<{ replaced: string | null; saved: boolean }> {
  if (!id || !z.uuid().safeParse(id).success) return { replaced: null, saved: false }
  if (await tickets.replace(id)) return { replaced: id, saved: false }
  const previous = await tickets.find(id)
  return { replaced: null, saved: previous?.saving === true || previous?.ticket.status === 'done' }
}

async function preparedResult(
  tool: TexTool,
  { prepared }: Extract<TexToolResult, { kind: 'prepared' }>,
  replaces: string | undefined,
  ctx: TexToolContext,
  call: ConnectorCall,
): Promise<CallToolResult> {
  const { replaced, saved } = await supersede(replaces, call.tickets)
  const warnings = [...(saved ? [ALREADY_SAVED] : []), ...prepared.ticket.warnings]
  const { ticket, key, createdAt } = await call.tickets.add(
    tool.name,
    { ...prepared, ticket: { ...prepared.ticket, warnings } },
    ctx.features.books,
  )
  const url = panelTicketUrl(call.origin, call.slug, ticket.actionId)
  return ticketResult(ticket, {
    text: preparedText(ticket, call.way, url),
    url,
    origin: call.origin,
    key,
    fresh: { createdAt, replaces: replaced },
    cards: call.way === 'card',
  })
}

/** Pidió una sucursal donde no hay: pasarlo por alto daría lo de todo el bar como si fuera de esa sola. */
function hasNoBranch(tool: TexTool, { sucursal }: ToolArgs, ctx: TexToolContext): boolean {
  if (tool.byBranch || typeof sucursal !== 'string' || !isMultiBranch(ctx.branch)) return false
  if (!sucursal.trim() || ALL_WORDS.test(sucursal.trim())) return false
  return !('sucursal' in (connectorSchema(tool.input).properties ?? {}))
}

async function runTexTool(
  tool: TexTool,
  args: ToolArgs,
  ctx: TexToolContext,
  call: ConnectorCall,
): Promise<CallToolResult> {
  if (hasNoBranch(tool, args, ctx)) {
    return errorResult('Esto no se separa por sucursal: es de todo el bar. Pedilo sin sucursal.')
  }
  const { input, extras } = takeExtras(
    args,
    isPreparing(tool.name) ? ['reemplaza_tique'] : tool.byBranch ? ['sucursal'] : [],
  )
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) return errorResult(`Revisá los datos: ${zodIssuesText(parsed.error)}`)

  const ran = await inBranch(extras.sucursal, ctx, (own) => tool.run(parsed.data, own))
  if (!ran.ok) return errorResult(ran.message)
  const result = ran.value
  switch (result.kind) {
    case 'error':
      return errorResult(result.message)
    case 'prepared':
      return preparedResult(tool, result, extras.reemplaza_tique, ctx, call)
    default:
      return dataResult(result.data, call, result.limit)
  }
}

/** El manual se lee como texto: adentro de un JSON son renglones con `\n`. */
async function runManual(tool: TexTool, args: ToolArgs, ctx: TexToolContext) {
  const parsed = tool.input.safeParse(args)
  if (!parsed.success) return errorResult(`Revisá los datos: ${zodIssuesText(parsed.error)}`)
  const result = await tool.run(parsed.data, ctx)
  const manual = result.kind === 'data' ? (result.data as { manual?: string }).manual : null
  return manual ? textResult(manual) : errorResult('Esa área no tiene manual.')
}

function describeTexTool(tool: TexTool, ctx: TexToolContext, call: ConnectorCall): ConnectorTool {
  const preparing = isPreparing(tool.name)
  const extra: Record<string, ExtraField> = {
    ...(tool.byBranch && isMultiBranch(ctx.branch) ? { sucursal: branchField(ctx) } : {}),
    ...(preparing ? { reemplaza_tique: REPLACES } : {}),
  }
  return {
    name: tool.name,
    title: titleOf(tool.name),
    description: tool.description,
    schema: connectorSchema(tool.input, extra),
    annotations: preparing ? PREPARES : READS,
    ...(preparing ? { card: TICKET_CARD } : {}),
    run: (args) =>
      tool.name === 'leer_manual' ? runManual(tool, args, ctx) : runTexTool(tool, args, ctx, call),
  }
}

// ─── El link a una pantalla ──────────────────────────────────────────────────

/** El mismo nombre que en Tex: muchas respuestas dicen «se hace con ir_a a compras.nueva». */
function linkTool(
  screens: readonly TexScreenDef[],
  ctx: TexToolContext,
  call: ConnectorCall,
): ConnectorTool {
  const input = z.object({
    pantalla: z
      .enum(screens.map((screen) => screen.id) as [string, ...string[]])
      .describe(screens.map((screen) => `${screen.id}: ${screen.label}`).join('; ')),
    ...screenParams,
    sucursal: z.string().optional().describe('Abrirla en una sucursal, por su nombre.'),
  })
  return {
    name: 'ir_a',
    title: titleOf('ir_a'),
    description:
      'El link a una pantalla de HUB, para abrirla ahí mismo: dónde está algo, dónde se hace o dónde quedó lo que se guardó.',
    schema: connectorSchema(input),
    annotations: READS,
    run: async (args) => {
      const parsed = input.safeParse(args)
      if (!parsed.success) return errorResult(`Revisá los datos: ${zodIssuesText(parsed.error)}`)
      const link = texScreenHref(ctx.slug, parsed.data.pantalla, parsed.data)
      if (!link.ok) return errorResult(link.error)
      const url = new URL(link.href, call.origin)
      const { sucursal } = parsed.data
      if (sucursal && isAllBranches(ctx.branch) && !ALL_WORDS.test(sucursal)) {
        const match = matchBranch(ctx.branch, sucursal)
        if (!match.ok) return errorResult(match.message)
        url.searchParams.set('sucursal', match.branch.slug)
      }
      return textResult(`${link.label}: ${url.toString()}`)
    },
  }
}

/** Todo lo de Tex que puede usar esta persona, como lo ve Claude. */
export function texConnectorTools(ctx: TexToolContext, call: ConnectorCall): ConnectorTool[] {
  const screens = texScreensForContext(ctx)
  return [
    ...(screens.length > 0 ? [linkTool(screens, ctx, call)] : []),
    ...texToolsFor(ctx)
      .filter((tool) => !SCREEN_ONLY.has(tool.name))
      .map((tool) => describeTexTool(tool, ctx, call)),
  ]
}
