/**
 * Cómo pasa por el conector una herramienta de Tex: la sucursal, corregir un tique, los links, los errores y qué viaja a
 * la tarjeta y no a Claude. Con herramientas de mentira: las de verdad tienen sus pruebas (`tex-*.test.ts`).
 */
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { TexTool, TexToolContext, TexToolResult } from '@/lib/tex/tools/types'

const { tools, texContext } = vi.hoisted(() => ({
  tools: [] as TexTool[],
  texContext: vi.fn(),
}))
vi.mock('@/lib/tex/registry', () => ({
  texToolsFor: () => tools,
  texScreensForContext: () => [{ id: 'operativo.tablero', label: 'Operativo' }],
  texExecutor: () => null,
}))
vi.mock('@/lib/tex/context', () => ({ texContext }))
vi.mock('@/lib/accounting/actions/documents', () => ({ undoDocument: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }))

import { failureMessage, texConnectorTools } from '@/lib/mcp/tools'
import { acting, runActing } from '@/lib/supabase/acting'
import type { TexTicket } from '@/lib/tex/protocol'
import {
  ActionsDb,
  connectorCall,
  ORIGIN,
  person,
  prepared,
  TICKET,
  textOf,
  WHATSAPP,
} from './mcp-kit'
import { ALTA, CERRO, viewing, viewingAll } from './tex-branch-kit'

const run = vi.fn<(input: unknown, ctx: TexToolContext) => Promise<TexToolResult>>()

const tool = (name: string, patch: Partial<TexTool> = {}): TexTool =>
  ({
    name,
    description: 'De prueba, para mirar cómo pasa.',
    label: 'De prueba',
    input: z.object({ dia: z.string().optional() }).strict(),
    run,
    ...patch,
  }) as TexTool

const OWNER = person('owner', { branch: viewingAll([ALTA, CERRO]) })
let db: ActionsDb

beforeEach(() => {
  db = new ActionsDb()
  tools.splice(0, tools.length)
  run.mockReset().mockResolvedValue({ kind: 'data', data: { ok: true } })
  texContext.mockReset()
})

function use(
  name: string,
  args: Record<string, unknown> = {},
  way: 'card' | 'form' | 'link' = 'card',
): Promise<CallToolResult> {
  const call = connectorCall(OWNER, db, { way })
  const found = texConnectorTools(OWNER, call).find((candidate) => candidate.name === name)
  if (!found) throw new Error(`falta ${name}`)
  const session = { client: db.client, slug: 'bar', branch: 'todas', memo: new Map() }
  return runActing(session, () => found.run(args, {} as ServerContext)) as Promise<CallToolResult>
}

describe('leer', () => {
  it('los links salen enteros', async () => {
    tools.push(tool('ver_algo'))
    run.mockResolvedValue({ kind: 'data', data: { ver: '/bar/reservas' } })
    expect(textOf(await use('ver_algo'))).toBe(`{"ver":"${ORIGIN}/bar/reservas"}`)
  })

  it('un dato mal escrito vuelve con lo que hay que corregir', async () => {
    tools.push(tool('ver_algo'))
    const said = await use('ver_algo', { dia: 3 })
    expect(said.isError).toBe(true)
    expect(textOf(said)).toContain('Revisá los datos')
    expect(run).not.toHaveBeenCalled()
  })

  it('lo que Tex contesta como error, también lo es para Claude', async () => {
    tools.push(tool('ver_algo'))
    run.mockResolvedValue({ kind: 'error', message: 'No encontré esa reserva.' })
    expect(await use('ver_algo')).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'No encontré esa reserva.' }],
    })
  })

  it('una lista enorme se corta y lo dice', async () => {
    tools.push(tool('ver_algo'))
    run.mockResolvedValue({ kind: 'data', data: { filas: Array(9000).fill('un renglón largo') } })
    expect(textOf(await use('ver_algo')).length).toBeLessThan(61_000)
  })
})

describe('en una sucursal', () => {
  beforeEach(() => tools.push(tool('ver_algo', { byBranch: true })))

  it('sin decir nada, o «las dos», trabaja con todas', async () => {
    for (const sucursal of [undefined, '', 'todas', 'las dos']) {
      await use('ver_algo', { sucursal })
      expect(run.mock.lastCall?.[0]).toEqual({})
      expect(run.mock.lastCall?.[1]).toBe(OWNER)
    }
    expect(texContext).not.toHaveBeenCalled()
  })

  it('con el nombre, se para en esa: el contexto y las lecturas', async () => {
    const cerro = person('owner', { branch: viewing(CERRO) })
    texContext.mockImplementation(async () => {
      expect(acting()?.branch).toBe('cerro')
      return { ok: true, ctx: cerro }
    })
    await use('ver_algo', { sucursal: 'cerro' })
    expect(run.mock.lastCall?.[1]).toBe(cerro)
  })

  it('lo que no se separa por sucursal lo dice: no contesta con lo de todo el bar', async () => {
    tools.push(tool('ver_todo', { input: z.object({}) } as Partial<TexTool>))
    const said = await use('ver_todo', { sucursal: 'Cerro' })
    expect(said.isError).toBe(true)
    expect(textOf(said)).toContain('es de todo el bar')
    expect(run).not.toHaveBeenCalled()
    for (const sucursal of ['todas', '']) {
      expect((await use('ver_todo', { sucursal })).isError).toBeUndefined()
    }
  })

  it('la que tiene su propio dato «sucursal» lo recibe', async () => {
    tools.push(
      tool('preparar_en_una', {
        input: z.object({ sucursal: z.string().optional() }).strict(),
      } as Partial<TexTool>),
    )
    await use('preparar_en_una', { sucursal: 'Cerro' })
    expect(run.mock.lastCall?.[0]).toEqual({ sucursal: 'Cerro' })
  })

  it('una que no existe se dice, sin leer nada', async () => {
    const said = await use('ver_algo', { sucursal: 'Güemes' })
    expect(said.isError).toBe(true)
    expect(textOf(said)).toContain('Alta Córdoba')
    expect(run).not.toHaveBeenCalled()
  })
})

describe('preparar', () => {
  beforeEach(() => tools.push(tool('preparar_algo')))
  const prepares = (ticket: TexTicket = TICKET) =>
    run.mockResolvedValue({ kind: 'prepared', prepared: prepared(ticket) })

  it('con tarjeta: lo que se dibuja, y aparte la llave', async () => {
    prepares()
    const said = await use('preparar_algo')
    const id = db.rows[0]?.id
    expect(said.structuredContent).toMatchObject({
      tique: { actionId: id, title: 'Reserva', status: 'pending' },
      link: `${ORIGIN}/bar/claude?tique=${id}`,
      sitio: ORIGIN,
    })
    const { llave } = said._meta?.['hub/tique'] as { llave: string }
    expect(llave).toHaveLength(43)
    // Claude lee el texto y puede leer `structuredContent`: ahí no está.
    expect(JSON.stringify([said.content, said.structuredContent])).not.toContain(llave)
  })

  it('el teléfono del proveedor viaja solo a la tarjeta', async () => {
    prepares(WHATSAPP)
    const said = await use('preparar_algo')
    expect(JSON.stringify([said.content, said.structuredContent])).not.toContain('5493515550101')
    expect(said._meta?.['hub/tique']).toMatchObject({ send: WHATSAPP.send })
  })

  it('sin tarjeta, solo el texto con cómo se confirma', async () => {
    for (const way of ['form', 'link'] as const) {
      prepares(WHATSAPP)
      const said = await use('preparar_algo', {}, way)
      expect(Object.keys(said)).toEqual(['content'])
      expect(textOf(said)).toContain('Todavía no se guardó nada')
      expect(textOf(said)).not.toContain('5493515550101')
    }
  })

  it('corregir deja sin efecto el anterior y le avisa a la tarjeta', async () => {
    prepares()
    await use('preparar_algo')
    const old = String(db.rows[0]?.id)
    const said = await use('preparar_algo', { dia: 'x', reemplaza_tique: old })
    expect(run.mock.lastCall?.[0]).toEqual({ dia: 'x' })
    expect(said.structuredContent).toMatchObject({ reemplaza: old })
    expect(db.rows.map((row) => row.status)).toEqual(['superseded', 'pending'])
  })

  it('si el anterior ya se había guardado, avisa que esto se suma', async () => {
    const saved = [
      { status: 'done', decided_at: '2026-12-30T12:00:00Z' },
      // Lo tocaron recién y todavía se está guardando.
      { status: 'pending', decided_at: new Date().toISOString() },
    ]
    for (const patch of saved) {
      db = new ActionsDb()
      prepares()
      await use('preparar_algo')
      const old = db.rows[0]
      if (!old) throw new Error('falta el anterior')
      Object.assign(old, patch)
      for (const way of ['card', 'link'] as const) {
        const said = await use('preparar_algo', { reemplaza_tique: old.id }, way)
        expect(textOf(said)).toContain('El anterior ya se guardó, así que esto se suma')
        expect(said.structuredContent ?? {}).not.toHaveProperty('reemplaza')
      }
      // Y queda en el tique: se ve también en el panel.
      expect(db.rows.at(-1)?.ticket).toMatchObject({ warnings: [{ key: 'ya_guardado' }] })
      expect(old).toMatchObject(patch)
    }
  })

  it('si el anterior no llegó a guardar nada, no asusta', async () => {
    for (const status of ['declined', 'failed', 'superseded', 'undone']) {
      db = new ActionsDb()
      prepares()
      await use('preparar_algo')
      Object.assign(db.rows[0] ?? {}, { status, decided_at: '2026-12-30T12:00:00Z' })
      const said = await use('preparar_algo', { reemplaza_tique: db.rows[0]?.id })
      expect(textOf(said), status).not.toContain('ya se guardó')
    }
  })

  it('con un anterior que no existe, igual prepara el nuevo', async () => {
    for (const reemplaza_tique of ['el de recién', crypto.randomUUID()]) {
      prepares()
      const said = await use('preparar_algo', { reemplaza_tique })
      expect(said.isError).toBeUndefined()
      expect(said.structuredContent).not.toHaveProperty('reemplaza')
    }
    expect(db.rows).toHaveLength(2)
  })

  it('si el nuevo no se pudo preparar, el anterior sigue en pie', async () => {
    prepares()
    await use('preparar_algo')
    run.mockResolvedValue({ kind: 'error', message: 'Falta el día.' })
    await use('preparar_algo', { reemplaza_tique: db.rows[0]?.id })
    expect(db.rows.map((row) => row.status)).toEqual(['pending'])
  })
})

describe('el link a una pantalla', () => {
  it('es entero y puede abrir una sucursal', async () => {
    const pantalla = 'operativo.tablero'
    expect(textOf(await use('ir_a', { pantalla }))).toMatch(
      new RegExp(`^Operativo[^:]*: ${ORIGIN}/bar/operativo$`),
    )
    expect(textOf(await use('ir_a', { pantalla, sucursal: 'Cerro' }))).toMatch(/\?sucursal=cerro$/)
    expect(await use('ir_a', { pantalla, sucursal: 'Güemes' })).toMatchObject({ isError: true })
    expect(await use('ir_a', { pantalla: 'caja.fuerte' })).toMatchObject({ isError: true })
  })
})

describe('lo que falla', () => {
  it('no cuenta cómo es por dentro', () => {
    const inside = new Error('relation "acc_documents" does not exist')
    expect(failureMessage(inside)).toBe(
      'No se pudo leer eso en HUB. Puede ser algo del momento: probá de nuevo.',
    )
    expect(failureMessage('texto suelto')).not.toContain('texto suelto')
    const known = Object.assign(new Error('Ese mes está cerrado.'), { name: 'AccQueryError' })
    expect(failureMessage(known)).toBe('Ese mes está cerrado.')
  })
})
