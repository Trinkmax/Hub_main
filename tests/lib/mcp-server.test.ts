/**
 * El conector entero, con el protocolo de verdad: lo que manda Claude y lo que vuelve. Las herramientas son las de Tex;
 * la base, de mentira.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TexToolContext } from '@/lib/tex/tools/types'

const { texContext } = vi.hoisted(() => ({ texContext: vi.fn() }))
vi.mock('@/lib/tex/context', () => ({ texContext }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

import { TICKET_CARD, TODAY_CARD } from '@/lib/mcp/cards/uris'
import { peekRequest } from '@/lib/mcp/request'
import { serveClosed, serveOpen } from '@/lib/mcp/server'
import {
  ActionsDb,
  CONNECTION,
  mcpMessage,
  ORIGIN,
  person,
  textOf,
  UI,
  WITH_CARDS,
} from './mcp-kit'

type Tool = {
  name: string
  title?: string
  inputSchema: { type: string }
  annotations?: Record<string, unknown>
  _meta?: { ui?: { resourceUri?: string; visibility?: string[] } }
}
type Reply = {
  result: Record<string, unknown> & {
    tools: Tool[]
    prompts: Array<{ name: string }>
    resources: Array<{ uri: string }>
    contents: Array<{ mimeType: string; text: string }>
  }
  error?: { code: number }
}

let db: ActionsDb
const info = vi.spyOn(console, 'info')
const failed = vi.spyOn(console, 'error')

beforeEach(() => {
  db = new ActionsDb()
  info.mockReset().mockImplementation(() => undefined)
  failed.mockReset().mockImplementation(() => undefined)
  texContext.mockReset()
})

async function reply(response: Response): Promise<Reply> {
  const text = await response.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .filter((row) => row.startsWith('data:'))
        .map((row) => row.slice(5))
        .join('')
  return JSON.parse(json)
}

function ask(
  who: TexToolContext,
  method: string,
  params: Record<string, unknown> = {},
  capabilities: Record<string, unknown> = {},
) {
  texContext.mockResolvedValue({ ok: true, ctx: who })
  const { request, body } = mcpMessage(method, params, capabilities)
  return serveOpen(
    {
      acting: { client: db.client, slug: 'bar', branch: 'todas', memo: new Map() },
      connectionId: CONNECTION,
    },
    { request, body, peeked: peekRequest(body), origin: ORIGIN },
  ).then(reply)
}

const use = (
  who: TexToolContext,
  name: string,
  args: Record<string, unknown> = {},
  capabilities: Record<string, unknown> = {},
) => ask(who, 'tools/call', { name, arguments: args }, capabilities)

const OWNER = person('owner')

describe('al conectarse', () => {
  it('dice qué es HUB y qué sabe hacer', async () => {
    const { result } = await ask(OWNER, 'server/discover')
    expect(result).toMatchObject({ capabilities: { tools: {}, prompts: {}, resources: {} } })
    expect(result.instructions).toContain('HUB es el sistema de gestión de El Bar')
    expect(JSON.stringify(result)).toContain('data:image/png;base64,')
  })

  it('con el protocolo anterior también', async () => {
    texContext.mockResolvedValue({ ok: true, ctx: OWNER })
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: { extensions: { [UI]: {} } },
        clientInfo: { name: 'prueba', version: '1' },
      },
    }
    const request = new Request(`${ORIGIN}/mcp/bar`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    })
    const { result } = await serveOpen(
      {
        acting: { client: db.client, slug: 'bar', branch: 'todas', memo: new Map() },
        connectionId: CONNECTION,
      },
      { request, body, peeked: peekRequest(body), origin: ORIGIN },
    ).then(reply)
    expect(result).toMatchObject({ serverInfo: { name: 'hub', title: 'El Bar' } })
  })
})

describe('la lista de herramientas', () => {
  it('con tarjetas: cuál dibuja cada una y cuáles son solo de sus botones', async () => {
    const { tools } = (await ask(OWNER, 'tools/list', {}, WITH_CARDS)).result
    const ui = (name: string) => tools.find((tool) => tool.name === name)?._meta?.ui
    expect(ui('preparar_reserva')).toMatchObject({ resourceUri: TICKET_CARD })
    expect(ui('hoy_en_el_bar')).toMatchObject({ resourceUri: TODAY_CARD })
    expect(ui('tique_confirmar')).toMatchObject({ visibility: ['app'] })
    expect(ui('ver_reservas')).toBeUndefined()
  })

  it('sin tarjetas no se nombra ninguna', async () => {
    const { tools } = (await ask(OWNER, 'tools/list')).result
    expect(tools.length).toBeGreaterThan(100)
    expect(tools.filter((tool) => tool._meta?.ui)).toEqual([])
    expect(tools.map((tool) => tool.name)).not.toContain('tique_confirmar')
  })

  it('cada una llega con su nombre, su forma y qué puede tocar', async () => {
    const { tools } = (await ask(OWNER, 'tools/list', {}, WITH_CARDS)).result
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy()
      expect(tool.inputSchema.type, tool.name).toBe('object')
      const { readOnlyHint, destructiveHint } = tool.annotations ?? {}
      expect(readOnlyHint === true || destructiveHint !== undefined, tool.name).toBe(true)
    }
  })

  it('entra en lo que Claude Code le da a una respuesta', async () => {
    const { tools } = (await ask(OWNER, 'tools/list', {}, WITH_CARDS)).result
    // Se carga una vez por charla: si crece mucho, conviene mirar qué sobra.
    expect(JSON.stringify(tools).length).toBeLessThan(260_000)
  })
})

describe('usar una herramienta', () => {
  it('queda anotado cuál, cuánto tardó y si salió: nunca con qué datos', async () => {
    await use(OWNER, 'ver_tiques')
    expect(info).toHaveBeenCalledWith('[mcp.call]', {
      tool: 'ver_tiques',
      ms: expect.any(Number),
      ok: true,
    })
    await use(OWNER, 'preparar_cliente', { telefono: 'el 351 555 0101', nombre: 'Sofi' })
    expect(JSON.stringify([...info.mock.calls, ...failed.mock.calls])).not.toMatch(/555 0101|Sofi/)
  })

  it('lo que no le toca se dice en palabras, no con un error del protocolo', async () => {
    const said = await use(person('host'), 'ver_cajas')
    expect(said.error).toBeUndefined()
    expect(said.result).toMatchObject({ isError: true })
    expect(textOf(said.result)).toContain('no tiene acceso a eso')
  })

  it('una que no existe, también', async () => {
    const said = await use(OWNER, 'borrar_todo')
    expect(textOf(said.result)).toBe('No existe la herramienta «borrar_todo» en HUB.')
  })

  it('si algo se rompe, no cuenta cómo es por dentro', async () => {
    db.failing = '42P01'
    const said = await use(OWNER, 'ver_tiques')
    expect(said.result).toMatchObject({ isError: true })
    expect(textOf(said.result)).toBe(
      'No se pudo leer eso en HUB. Puede ser algo del momento: probá de nuevo.',
    )
    expect(JSON.stringify(said)).not.toContain('42P01')
  })
})

describe('las tarjetas y los atajos', () => {
  it('las tarjetas son una página entera, que no pide nada de afuera', async () => {
    for (const uri of [TICKET_CARD, TODAY_CARD]) {
      const { contents } = (await ask(OWNER, 'resources/read', { uri }, WITH_CARDS)).result
      expect(contents[0]?.mimeType).toBe('text/html;profile=mcp-app')
      expect(contents[0]?.text).toMatch(/^<!DOCTYPE html>\n<html lang="es-AR">/)
    }
    const { resources } = (await ask(OWNER, 'resources/list')).result
    expect(resources.map((card) => card.uri)).toEqual([TICKET_CARD, TODAY_CARD])
  })

  it('los atajos se ofrecen', async () => {
    const { prompts } = (await ask(OWNER, 'prompts/list')).result
    expect(prompts.map((prompt) => prompt.name)).toEqual([
      'como_viene_hoy',
      'resumen_de_la_semana',
      'preparar_el_finde',
      'cargar_una_factura',
    ])
  })

  it('solo los que esa persona puede contestar', async () => {
    const { prompts } = (await ask(person('host'), 'prompts/list')).result
    const names = prompts.map((prompt) => prompt.name)
    expect(names).toContain('preparar_el_finde')
    expect(names).not.toContain('cargar_una_factura')
  })
})

describe('cuando no le toca', () => {
  const closed = async (method: string, params: Record<string, unknown> = {}) => {
    const { request, body } = mcpMessage(method, params)
    return reply(
      await serveClosed('off', { request, body, peeked: peekRequest(body), origin: ORIGIN }),
    )
  }

  it('se conecta igual y hay una sola herramienta, que dice por qué', async () => {
    const { tools } = (await closed('tools/list')).result
    expect(tools.map((tool) => tool.name)).toEqual(['por_que_no_anda'])
    expect((await closed('server/discover')).result.instructions).toContain('apagado')
  })

  it('la que Claude ya conocía contesta lo mismo', async () => {
    const said = await closed('tools/call', { name: 'ver_cajas', arguments: {} })
    expect(said.result).toMatchObject({ isError: true })
    expect(textOf(said.result)).toContain('apagado')
  })

  it('un rol que solo trabaja en el salón entra a eso, no a una lista vacía', async () => {
    const { tools } = (await ask(person('kitchen'), 'tools/list')).result
    expect(tools.map((tool) => tool.name)).toEqual(['por_que_no_anda'])
    const said = await use(person('kitchen'), 'ver_carta')
    expect(textOf(said.result)).toContain('Con tu rol no hay nada para ver')
  })

  it('perdió el acceso entre la puerta y acá', async () => {
    const lost = async (status: number) => {
      texContext.mockResolvedValue({ ok: false, status, message: 'x' })
      const { request, body } = mcpMessage('tools/list')
      return serveOpen(
        {
          acting: { client: db.client, slug: 'bar', branch: 'todas', memo: new Map() },
          connectionId: CONNECTION,
        },
        { request, body, peeked: peekRequest(body), origin: ORIGIN },
      )
    }
    expect((await reply(await lost(403))).result.tools.map((tool) => tool.name)).toEqual([
      'por_que_no_anda',
    ])
    // La base no contestó: que reintente.
    const busy = await lost(500)
    expect(busy.status).toBe(503)
    expect(busy.headers.get('retry-after')).toBe('5')
  })
})
