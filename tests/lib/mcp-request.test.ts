/** Lo que se mira de un pedido antes de armar el servidor, y la forma que toma cada herramienta para Claude. */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { offersCards, peekRequest } from '@/lib/mcp/request'
import { connectorSchema, looseInput, takeExtras, withFullLinks } from '@/lib/mcp/tool-schema'
import { mcpMessage, ORIGIN, UI, WITH_CARDS } from './mcp-kit'

const peek = (method: string, params = {}, capabilities = {}) =>
  peekRequest(mcpMessage(method, params, capabilities).body)

describe('qué pide y qué puede mostrar', () => {
  it('la herramienta, solo al usar una', () => {
    expect(peek('tools/call', { name: 'ver_carta' })).toMatchObject({
      method: 'tools/call',
      tool: 'ver_carta',
    })
    expect(peek('prompts/get', { name: 'como_viene_hoy' }).tool).toBeNull()
  })

  it('las tarjetas y las preguntas, según lo que dice el programa', () => {
    expect(peek('tools/list', {}, WITH_CARDS)).toMatchObject({ cards: true, forms: true })
    expect(peek('tools/list')).toMatchObject({ cards: false, forms: false })
    // «elicitation: {}» a secas es «formularios sí»; solo con `url`, no.
    expect(peek('tools/list', {}, { elicitation: {} }).forms).toBe(true)
    expect(peek('tools/list', {}, { elicitation: { url: {} } }).forms).toBe(false)
    expect(peek('tools/list', {}, { elicitation: { url: {}, form: {} } }).forms).toBe(true)
  })

  it('con el protocolo anterior lo dice al conectarse, y después no se sabe', () => {
    const initialize = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: { extensions: { [UI]: {} } } },
    }
    expect(peekRequest(initialize)).toMatchObject({ cards: true, forms: false })
    expect(peekRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).cards).toBeNull()
  })

  it.each([
    undefined,
    null,
    'hola',
    7,
    [],
    [{ method: 'tools/list' }],
    {},
    { params: 'x' },
  ])('un pedido raro no rompe nada: %j', (body) => {
    expect(peekRequest(body)).toEqual({ method: null, tool: null, cards: null, forms: false })
  })

  it('sin saberlo, Claude Code es el único que no tiene tarjetas', () => {
    const unknown = { method: 'tools/list', tool: null, cards: null, forms: false }
    expect(offersCards(unknown, 'claude-code/2.1.358 (cli)')).toBe(false)
    expect(offersCards(unknown, 'Claude-User')).toBe(true)
    expect(offersCards(unknown, null)).toBe(true)
    // Si lo dijo, vale lo que dijo.
    expect(offersCards({ ...unknown, cards: true }, 'claude-code/2.1.358')).toBe(true)
    expect(offersCards({ ...unknown, cards: false }, 'Claude-User')).toBe(false)
  })
})

describe('los datos de una herramienta', () => {
  const schema = z.object({ fecha: z.string().describe('Un día.') })
  const branch = { type: 'string', description: 'Una sola sucursal.' } as const

  it('suma lo del conector sin tocar el esquema de Tex', () => {
    const plain = connectorSchema(schema)
    const more = connectorSchema(schema, { sucursal: branch })
    expect(Object.keys(more.properties ?? {})).toEqual(['fecha', 'sucursal'])
    expect(more.required).toEqual(['fecha'])
    expect(Object.keys(connectorSchema(schema).properties ?? {})).toEqual(['fecha'])
    expect(plain.type).toBe('object')
  })

  it('separa lo que sumó: un texto vacío es «no lo dijo»', () => {
    const { input, extras } = takeExtras({ fecha: 'x', sucursal: ' Cerro ', otra: 1 }, ['sucursal'])
    expect(input).toEqual({ fecha: 'x', otra: 1 })
    expect(extras).toEqual({ sucursal: 'Cerro' })
    expect(takeExtras({ sucursal: '  ' }, ['sucursal'])).toEqual({ input: {}, extras: {} })
    expect(takeExtras({ sucursal: 3 }, ['sucursal'])).toEqual({ input: {}, extras: {} })
    // Lo que no es suyo se queda, para que la herramienta diga que no lo conoce.
    expect(takeExtras({ sucursal: 'Cerro' }, [])).toEqual({
      input: { sucursal: 'Cerro' },
      extras: {},
    })
  })

  it('deja pasar cualquier objeto: el mensaje de error lo da la herramienta', () => {
    const { validate } = looseInput({ type: 'object' })['~standard']
    expect(validate({ a: 1 })).toEqual({ value: { a: 1 } })
    expect(validate(undefined)).toEqual({ value: {} })
    expect(validate(null)).toEqual({ value: {} })
    expect(validate('hola')).toHaveProperty('issues')
    expect(validate([1])).toHaveProperty('issues')
  })
})

describe('los links de las respuestas', () => {
  const full = (data: unknown) => withFullLinks(data, 'bar', ORIGIN)

  it('llevan el sitio adelante, estén donde estén', () => {
    expect(full({ link: '/bar/reservas?dia=1', filas: [{ ver: '/bar' }, '/bar?x=1'] })).toEqual({
      link: `${ORIGIN}/bar/reservas?dia=1`,
      filas: [{ ver: `${ORIGIN}/bar` }, `${ORIGIN}/bar?x=1`],
    })
  })

  it('lo que solo se parece a un link queda como estaba', () => {
    const data = { atajo: '/hola', otro: '/barra/x', texto: 'mirá /bar/reservas', n: 1, no: null }
    expect(full(data)).toEqual(data)
    const day = new Date()
    expect(full({ day })).toEqual({ day })
  })
})
