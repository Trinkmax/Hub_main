import 'server-only'

import { registerAppTool } from '@modelcontextprotocol/ext-apps/server'
import {
  type CallToolResult,
  createMcpHandler,
  type InputRequiredResult,
  McpServer,
  type McpServerOptions,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { type Acting, runActing } from '@/lib/supabase/acting'
import { texContext } from '@/lib/tex/context'
import { texAreasFor } from '@/lib/tex/registry'
import type { TexToolContext } from '@/lib/tex/tools/types'
import { registerCards } from './cards/register'
import type { ClosedReason } from './gate'
import { CONNECTOR_ICON } from './icon'
import { offeredTools } from './offers'
import { opensInClaude } from './opens'
import { registerPrompts } from './prompts'
import { offersCards, type PeekedRequest } from './request'
import { salesTool } from './sales-tool'
import { ticketTools } from './ticket-tools'
import { ClaudeTickets } from './tickets'
import { TOOL_TITLES } from './titles'
import { todayTool } from './today-tool'
import { looseInput, type ToolArgs } from './tool-schema'
import {
  type ConnectorCall,
  type ConnectorTool,
  errorResult,
  failureMessage,
  READS,
  texConnectorTools,
} from './tools'
import { closedText, instructionsFor } from './words'

/**
 * El servidor MCP de un bar. Se arma en cada pedido (no guarda sesiones), con lo que puede la persona que pregunta y
 * solo con lo que ese pedido necesita: describir ciento sesenta herramientas para usar una sería tirar el tiempo.
 */

const VERSION = '1.0.0'

/** La lista depende de la persona y cambia poco: Claude la puede guardar un rato, y nadie más. */
const LIST_CACHE = { ttlMs: 5 * 60_000, cacheScope: 'private' } as const

const LIST_CACHE_HINTS: McpServerOptions['cacheHints'] = {
  'tools/list': LIST_CACHE,
  'prompts/list': LIST_CACHE,
  'resources/list': LIST_CACHE,
  'server/discover': LIST_CACHE,
}

const OPTIONS: McpServerOptions = {
  capabilities: {
    tools: { listChanged: false },
    prompts: { listChanged: false },
    resources: { listChanged: false, subscribe: false },
  },
}

function newServer(
  title: string,
  { origin, peeked }: ConnectorRequest,
  instructions: string,
  cacheHints?: McpServerOptions['cacheHints'],
): McpServer {
  // Quién es el servidor viaja en cada respuesta: el ícono, solo donde Claude lo busca.
  const icons =
    peeked.method === 'tools/call'
      ? {}
      : { icons: [{ src: CONNECTOR_ICON, mimeType: 'image/png', sizes: ['128x128'] }] }
  return new McpServer(
    { name: 'hub', title, version: VERSION, websiteUrl: origin, ...icons },
    { ...OPTIONS, instructions, ...(cacheHints ? { cacheHints } : {}) },
  )
}

// ─── Lo que hace cada herramienta, con su registro ───────────────────────────

type Handler = (args: ToolArgs, mcp: ServerContext) => Promise<CallToolResult | InputRequiredResult>

/** Queda qué se usó, cuánto tardó y si salió: nunca con qué datos (CLAUDE.md §9). */
function logged(tool: ConnectorTool): Handler {
  return async (args, mcp) => {
    const started = Date.now()
    let ok = false
    try {
      const result = await tool.run(args, mcp)
      ok = !('isError' in result && result.isError)
      return result
    } catch (error) {
      console.error('[mcp.tool]', tool.name, error instanceof Error ? error.message : 'desconocido')
      return errorResult(failureMessage(error))
    } finally {
      console.info('[mcp.call]', { tool: tool.name, ms: Date.now() - started, ok })
    }
  }
}

function register(server: McpServer, tool: ConnectorTool, cards: boolean): void {
  const config = {
    title: tool.title,
    description: tool.description,
    inputSchema: looseInput(tool.schema),
    annotations: { title: tool.title, ...tool.annotations },
  }
  if (!cards || !tool.card) {
    server.registerTool(tool.name, config, logged(tool))
    return
  }
  registerAppTool(
    server,
    tool.name,
    {
      ...config,
      _meta: {
        ui: {
          resourceUri: tool.card,
          ...(tool.cardOnly ? { visibility: ['app'] } : {}),
          ...(tool.entryPoint ? { entrypoints: [{ type: 'global' }] } : {}),
        },
        ...(tool.entryPoint ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } } : {}),
      },
    },
    logged(tool),
  )
}

/** Se pidió algo que esta persona no tiene: se le dice, en vez de un error del protocolo. */
function registerRefusal(server: McpServer, name: string, message: string): void {
  server.registerTool(
    name,
    { description: message, inputSchema: looseInput({ type: 'object' }), annotations: READS },
    async () => errorResult(message),
  )
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/

// ─── Abierto ─────────────────────────────────────────────────────────────────

export type ConnectorRequest = {
  request: Request
  body: unknown
  peeked: PeekedRequest
  origin: string
}

function openServer(
  ctx: TexToolContext,
  acting: Acting,
  connectionId: string,
  input: ConnectorRequest,
): McpServer {
  const { peeked, origin, request } = input
  const offered = offeredTools(ctx)
  const cards = offersCards(peeked, request.headers.get('user-agent'))
  const call: ConnectorCall = {
    slug: ctx.slug,
    origin,
    way: cards ? 'card' : peeked.forms ? 'form' : 'link',
    forms: peeked.forms,
    tickets: new ClaudeTickets(acting.client, ctx, connectionId),
  }
  const server = newServer(
    ctx.tenantName,
    input,
    instructionsFor({
      barName: ctx.tenantName,
      roleLabel: ctx.roleLabel,
      branches: ctx.branch.branches.map((branch) => branch.name),
      wholeBar: ctx.role === 'owner',
      areas: texAreasFor(ctx),
      tools: offered,
    }),
    LIST_CACHE_HINTS,
  )

  const { method, tool: wanted } = peeked
  if (method === null || method === 'tools/list' || method === 'tools/call') {
    const tools = [
      ...todayTool(ctx, call, cards),
      ...salesTool(ctx, call),
      ...ticketTools(ctx, call, cards),
      ...texConnectorTools(ctx, call),
    ]
    const asked = method === 'tools/call' && wanted ? tools.filter((t) => t.name === wanted) : tools
    for (const tool of asked) register(server, tool, cards)
    if (asked.length === 0 && wanted && TOOL_NAME.test(wanted)) {
      registerRefusal(
        server,
        wanted,
        TOOL_TITLES[wanted]
          ? 'Tu usuario de HUB no tiene acceso a eso. Lo que puede cada uno lo define un dueño en Configuración › Equipo › Roles.'
          : `No existe la herramienta «${wanted}» en HUB.`,
      )
    }
  }
  if (method === null || method.startsWith('prompts/')) registerPrompts(server, offered)
  if (method === null || method.startsWith('resources/')) registerCards(server)
  return server
}

// ─── Cerrado: entró, pero hoy no le toca ─────────────────────────────────────

const WHY = 'por_que_no_anda'

function closedServer(reason: ClosedReason, input: ConnectorRequest): McpServer {
  const message = closedText(reason)
  // Sin guardar nada: apenas lo prenden, Claude tiene que ver las de siempre.
  const server = newServer('HUB', input, message)
  const name = input.peeked.method === 'tools/call' ? input.peeked.tool : WHY
  server.registerTool(
    name && TOOL_NAME.test(name) ? name : WHY,
    {
      title: 'Por qué no anda HUB',
      description: message,
      inputSchema: looseInput({ type: 'object', properties: {} }),
      annotations: READS,
    },
    async () => errorResult(message),
  )
  return server
}

// ─── Un pedido ───────────────────────────────────────────────────────────────

async function serve(server: McpServer, input: ConnectorRequest): Promise<Response> {
  const handler = createMcpHandler(() => server, {
    onerror: (error) => console.error('[mcp.protocol]', error.message),
  })
  return handler.fetch(input.request, { parsedBody: input.body })
}

export function serveClosed(reason: ClosedReason, input: ConnectorRequest): Promise<Response> {
  return serve(closedServer(reason, input), input)
}

export function serveOpen(
  session: { acting: Acting; connectionId: string },
  input: ConnectorRequest,
): Promise<Response> {
  return runActing(session.acting, async () => {
    const context = await texContext(session.acting.slug)
    if (!context.ok) {
      // Perdió el acceso entre la puerta y acá, o la base no contestó.
      return context.status === 500
        ? Response.json(
            { error: 'temporarily_unavailable' },
            { status: 503, headers: { 'retry-after': '5' } },
          )
        : serve(closedServer('forbidden', input), input)
    }
    const { ctx } = context
    if (opensInClaude({ ...ctx, accounting: ctx.access }).length === 0) {
      return serve(closedServer('empty', input), input)
    }
    return serve(openServer(ctx, session.acting, session.connectionId, input), input)
  })
}
