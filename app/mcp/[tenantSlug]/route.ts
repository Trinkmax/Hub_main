import { originValidationResponse } from '@modelcontextprotocol/server'
import type { NextRequest } from 'next/server'
import { canonicalAppUrl } from '@/lib/canonical-url'
import { openGate } from '@/lib/mcp/gate'
import { peekRequest } from '@/lib/mcp/request'
import { serveClosed, serveOpen } from '@/lib/mcp/server'
import { requestOrigin } from '@/lib/mcp/url'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'

/**
 * El conector de HUB para Claude (docs/features/claude.md): un servidor MCP por bar. Entra cada persona con su usuario
 * (OAuth de Supabase) y todo corre con su token: la RLS y los permisos de siempre deciden qué ve y qué puede hacer.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Por persona. Una respuesta larga de Claude usa diez o quince herramientas: esto frena un programa trabado. */
const CALLS_PER_MINUTE = 120
/** Los datos de una herramienta son texto: nada legítimo pesa más que esto. */
const MAX_BODY_CHARS = 1_000_000

function problem(status: number, code: number, message: string, headers?: HeadersInit): Response {
  return Response.json({ jsonrpc: '2.0', id: null, error: { code, message } }, { status, headers })
}

async function handle(
  request: NextRequest,
  { params }: { params: Promise<{ tenantSlug: string }> },
): Promise<Response> {
  const { tenantSlug } = await params
  const origin = requestOrigin(request.headers, canonicalAppUrl())
  const foreign = originValidationResponse(request, [
    new URL(origin).hostname,
    'claude.ai',
    'claude.com',
  ])
  if (foreign) return foreign

  const gate = await openGate(request.headers, origin, tenantSlug)
  if (gate.kind === 'response') return gate.response

  try {
    rateLimit({ key: `mcp:${gate.userId}`, limit: CALLS_PER_MINUTE, windowMs: 60_000 })
  } catch (error) {
    if (!(error instanceof RateLimitedError)) throw error
    return problem(429, -32000, 'Demasiados pedidos juntos. Probá en un minuto.', {
      'retry-after': String(Math.ceil(error.retryAfterMs / 1000)),
    })
  }

  let body: unknown
  if (request.method === 'POST') {
    const text = await request.text()
    if (text.length > MAX_BODY_CHARS) return problem(413, -32600, 'El pedido es demasiado grande.')
    try {
      body = JSON.parse(text)
    } catch {
      return problem(400, -32700, 'El pedido no es un JSON válido.')
    }
    // Una lista contaría como uno solo para el límite de arriba. El protocolo la sacó en 2025 y Claude no la usa.
    if (Array.isArray(body)) return problem(400, -32600, 'Los pedidos van de a uno.')
  }

  const input = { request, body, peeked: peekRequest(body), origin }
  return gate.kind === 'closed' ? serveClosed(gate.reason, input) : serveOpen(gate, input)
}

export { handle as DELETE, handle as GET, handle as POST }
