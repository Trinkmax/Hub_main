/** La puerta del conector (app/mcp/[tenantSlug]/route.ts): qué pedidos llegan a las herramientas y cuáles no. */
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { openGate, serveOpen, serveClosed } = vi.hoisted(() => ({
  openGate: vi.fn(),
  serveOpen: vi.fn(async (_gate: unknown, _input: { body: unknown }) => new Response('abierto')),
  serveClosed: vi.fn(async (_reason: unknown, _input: unknown) => new Response('cerrado')),
}))
vi.mock('@/lib/mcp/gate', () => ({ openGate }))
vi.mock('@/lib/mcp/server', () => ({ serveOpen, serveClosed }))

import { GET, POST } from '@/app/mcp/[tenantSlug]/route'
import { _resetRateLimit } from '@/lib/rate-limit'

const URL_MCP = 'https://www.hubbar.com.ar/mcp/bar'
const params = { params: Promise.resolve({ tenantSlug: 'bar' }) }
const call = { jsonrpc: '2.0', id: 1, method: 'tools/list' }

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest(URL_MCP, {
      method: 'POST',
      headers: { host: 'www.hubbar.com.ar', 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    params,
  )

beforeEach(() => {
  _resetRateLimit()
  openGate.mockReset().mockResolvedValue({ kind: 'open', userId: 'ana' })
  serveOpen.mockClear()
  serveClosed.mockClear()
})

describe('la puerta del conector', () => {
  it('un pedido bien hecho llega entero', async () => {
    expect(await (await post(call)).text()).toBe('abierto')
    expect(serveOpen.mock.calls[0]?.[1].body).toEqual(call)
    expect(openGate.mock.calls[0]?.[2]).toBe('bar')
  })

  it('sin pasar por la puerta no se lee ni se hace nada', async () => {
    openGate.mockResolvedValue({ kind: 'response', response: new Response(null, { status: 401 }) })
    expect((await post(call)).status).toBe(401)
    expect(serveOpen).not.toHaveBeenCalled()
  })

  it('a quien no le toca le contesta la versión cerrada', async () => {
    openGate.mockResolvedValue({ kind: 'closed', reason: 'forbidden', userId: 'ana' })
    expect(await (await post(call)).text()).toBe('cerrado')
    expect(serveOpen).not.toHaveBeenCalled()
  })

  it('una página de otro sitio no puede usar el navegador de la persona', async () => {
    expect((await post(call, { origin: 'https://otro.example' })).status).toBe(403)
    expect(openGate).not.toHaveBeenCalled()
    expect((await post(call, { origin: 'https://claude.ai' })).status).toBe(200)
  })

  it('muchos en una lista no pasan por uno solo', async () => {
    for (const list of [[call, call], [call], []]) {
      const answer = await post(list)
      expect(answer.status).toBe(400)
      expect(await answer.json()).toMatchObject({ error: { code: -32600 } })
    }
    expect(serveOpen).not.toHaveBeenCalled()
  })

  it('lo que no se entiende, o pesa demasiado, tampoco', async () => {
    expect((await post('{')).status).toBe(400)
    expect((await post({ ...call, params: 'x'.repeat(1_000_001) })).status).toBe(413)
    expect(serveOpen).not.toHaveBeenCalled()
  })

  it('120 por minuto por persona, y dice cuánto esperar', async () => {
    for (let n = 0; n < 120; n++) expect((await post(call)).status).toBe(200)
    const stopped = await post(call)
    expect(stopped.status).toBe(429)
    expect(Number(stopped.headers.get('retry-after'))).toBeGreaterThan(0)
    openGate.mockResolvedValue({ kind: 'open', userId: 'beto' })
    expect((await post(call)).status).toBe(200)
  })

  it('sin cuerpo (GET) también pasa por la puerta', async () => {
    await GET(new NextRequest(URL_MCP, { headers: { host: 'www.hubbar.com.ar' } }), params)
    expect(openGate).toHaveBeenCalledTimes(1)
    expect(serveOpen.mock.calls[0]?.[1].body).toBeUndefined()
  })
})
