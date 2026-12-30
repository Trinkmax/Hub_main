/**
 * Guardar lo que preparó Claude: solo con la respuesta de una persona (docs/features/claude.md). Se prueba lo que haría
 * un Claude apurado (contestarse solo, usar la llave de otro) y lo que hace la gente (cerrar la pregunta, tocar dos veces).
 */
import type {
  CallToolResult,
  InputRequiredResult,
  ServerContext,
} from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TexExecution } from '@/lib/tex/tools/types'

const { run } = vi.hoisted(() => ({ run: vi.fn<(payload: unknown) => Promise<TexExecution>>() }))

vi.mock('@/lib/tex/registry', () => ({
  texExecutor: (name: string) => (name === 'de.prueba' ? { run } : null),
  texScreensForContext: () => [],
  texToolsFor: () => [],
}))
vi.mock('@/lib/tex/context', () => ({ texContext: vi.fn() }))
vi.mock('@/lib/accounting/actions/documents', () => ({ undoDocument: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))

import { ticketTools } from '@/lib/mcp/ticket-tools'
import type { ConnectorCall } from '@/lib/mcp/tools'
import { preparedText } from '@/lib/mcp/words'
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

const CTX = person('owner')
const YES = 'Sí, guardar la reserva'

let db: ActionsDb

beforeEach(() => {
  db = new ActionsDb()
  run.mockReset().mockResolvedValue({
    ok: true,
    message: 'Quedó anotada',
    href: '/bar/reservas/1',
    point: null,
    undoUntil: null,
  })
})

type Answers = Record<string, unknown>
type Result = CallToolResult | InputRequiredResult

function use(name: string, args: Record<string, unknown>, answers?: Answers, call?: ConnectorCall) {
  const tools = ticketTools(CTX, call ?? connectorCall(CTX, db, { forms: true, way: 'form' }), true)
  const tool = tools.find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`falta ${name}`)
  const mcp = { mcpReq: { inputResponses: answers } } as unknown as ServerContext
  return tool.run(args, mcp)
}

async function waiting(ticket: TexTicket = TICKET) {
  const { tickets } = connectorCall(CTX, db)
  const added = await tickets.add('preparar_reserva', prepared(ticket), false)
  return { tique: added.ticket.actionId, llave: added.key, version: 0 }
}

/** La pregunta que ve la persona: con qué nombre viaja, qué dice y qué puede contestar. */
function asked(result: Result) {
  const requests = (result as InputRequiredResult).inputRequests ?? {}
  const [key] = Object.keys(requests)
  if (!key) return null
  const { params } = requests[key] as unknown as {
    params: {
      message: string
      requestedSchema: { properties: { respuesta: { enum: string[] } } }
    }
  }
  return { key, message: params.message, options: params.requestedSchema.properties.respuesta.enum }
}

const answer = (key: string, respuesta: string): Answers => ({
  [key]: { action: 'accept', content: { respuesta } },
})
const status = () => db.rows.at(-1)?.status

describe('confirmar_tique', () => {
  it('pregunta antes de guardar, con lo que se va a guardar a la vista', async () => {
    const { tique } = await waiting()
    const question = asked(await use('confirmar_tique', { tique }))
    expect(question?.options).toEqual([YES, 'No'])
    expect(question?.message).toContain('Sofi Aguirre')
    expect(question?.message).toContain('Personas: 6')
    expect(run).not.toHaveBeenCalled()
  })

  it('con el «sí» de la persona, lo guarda y dice dónde quedó', async () => {
    const { tique } = await waiting()
    const key = asked(await use('confirmar_tique', { tique }))?.key ?? ''
    const done = await use('confirmar_tique', { tique }, answer(key, YES))
    expect(textOf(done)).toBe(
      `Hecho. Reserva (Sofi Aguirre): Quedó anotada. Se ve acá: ${ORIGIN}/bar/reservas/1`,
    )
    expect(db.rows[0]).toMatchObject({ status: 'done', decided_via: 'form' })
    // Repetir el pedido con la misma respuesta no lo hace dos veces.
    await use('confirmar_tique', { tique }, answer(key, YES))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('con «No», lo descarta', async () => {
    const { tique } = await waiting()
    const key = asked(await use('confirmar_tique', { tique }))?.key ?? ''
    const said = await use('confirmar_tique', { tique }, answer(key, 'No'))
    expect(textOf(said)).toContain('No se guardó')
    expect(status()).toBe('declined')
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    'sí',
    'Si',
    'dale',
    'yes',
    'true',
    '',
    'Sí, guardar la compra',
    `${YES} `,
  ])('«%s» no es un sí: vuelve a preguntar', async (respuesta) => {
    const { tique } = await waiting()
    const key = asked(await use('confirmar_tique', { tique }))?.key ?? ''
    expect(asked(await use('confirmar_tique', { tique }, answer(key, respuesta)))).not.toBeNull()
    expect(run).not.toHaveBeenCalled()
    expect(status()).toBe('pending')
  })

  it.each(['decline', 'cancel'])('si la cierran (%s), sigue esperando', async (action) => {
    const { tique } = await waiting()
    const key = asked(await use('confirmar_tique', { tique }))?.key ?? ''
    const closed = await use('confirmar_tique', { tique }, { [key]: { action } })
    expect(textOf(closed)).toContain('la persona no contestó')
    expect(textOf(closed)).toContain(`tique=${tique}`)
    expect(status()).toBe('pending')
    expect(run).not.toHaveBeenCalled()
  })

  it('un «sí» a otra cosa no vale: la respuesta va atada a lo que se mostró', async () => {
    const { tique } = await waiting()
    const other = await waiting({ ...TICKET, subtitle: 'Otra persona' })
    const key = asked(await use('confirmar_tique', { tique: other.tique }))?.key ?? ''
    expect(asked(await use('confirmar_tique', { tique }, answer(key, YES)))).not.toBeNull()
    expect(asked(await use('confirmar_tique', { tique }, answer('confirmar', YES)))).not.toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('el que abre WhatsApp necesita el toque', async () => {
    const { tique } = await waiting(WHATSAPP)
    const said = await use('confirmar_tique', { tique })
    expect(asked(said)).toBeNull()
    expect(textOf(said)).toContain('se confirma con el botón')
    expect(textOf(said)).not.toContain('5493515550101')
  })

  it('uno que no entra entero en la pregunta se mira en HUB: los avisos no se pueden cortar', async () => {
    const long = {
      ...TICKET,
      rows: Array.from({ length: 60 }, (_, n) => ({
        label: `Renglón ${n}`,
        value: 'x'.repeat(60),
      })),
      warnings: [{ key: 'dup', title: 'Ya hay una factura con ese número.', body: null }],
    }
    const { tique } = await waiting(long)
    for (const answers of [undefined, answer('confirmar', YES)]) {
      const said = await use('confirmar_tique', { tique }, answers)
      expect(asked(said)).toBeNull()
      expect(textOf(said)).toContain(`${ORIGIN}/bar/claude?tique=${tique}`)
    }
    expect(run).not.toHaveBeenCalled()
    // Al prepararlo ya se dice así, para que Claude no lo mande a preguntar.
    const prepared = preparedText({ ...long, actionId: tique }, 'form', 'https://hub.test/t')
    expect(prepared).toContain('Se guarda cuando la persona lo confirma acá: https://hub.test/t')
    expect(prepared).toContain('Aviso: Ya hay una factura con ese número.')
  })

  it('donde no se puede preguntar, da el link: nunca lo guarda solo', async () => {
    const { tique } = await waiting()
    const plain = connectorCall(CTX, db, { forms: false, way: 'link' })
    const said = await use('confirmar_tique', { tique }, answer('confirmar', YES), plain)
    expect(textOf(said)).toBe(`Lo confirma la persona acá: ${ORIGIN}/bar/claude?tique=${tique}`)
    expect(run).not.toHaveBeenCalled()
  })

  it('uno que no existe, o un id cualquiera, lo dice', async () => {
    const missing = await use('confirmar_tique', { tique: crypto.randomUUID() })
    expect(missing).toMatchObject({ isError: true })
    expect(textOf(missing)).toContain('No encontré ese tique')
    expect(await use('confirmar_tique', { tique: 'el de recién' })).toMatchObject({ isError: true })
    expect(await use('confirmar_tique', {})).toMatchObject({ isError: true })
  })
})

describe('los botones de la tarjeta', () => {
  it('confirman con la llave que trae la tarjeta', async () => {
    const card = await waiting()
    const done = (await use('tique_confirmar', card)) as CallToolResult
    expect(done.structuredContent).toMatchObject({ tique: { status: 'done' }, sitio: ORIGIN })
    expect(db.rows[0]).toMatchObject({ status: 'done', decided_via: 'card' })
  })

  it('sin la llave no hacen nada: Claude no la ve', async () => {
    const { tique } = await waiting()
    for (const name of ['tique_confirmar', 'tique_descartar', 'tique_deshacer', 'tique_estado']) {
      for (const llave of [undefined, 'x'.repeat(43), 'corta']) {
        const args = { tique, llave, version: 0 }
        const said = (await use(name, args)) as CallToolResult
        expect(said.isError, `${name} ${JSON.stringify(args)}`).toBe(true)
        expect(said.structuredContent ?? {}, name).not.toHaveProperty('tique')
      }
    }
    expect(run).not.toHaveBeenCalled()
    expect(status()).toBe('pending')
  })

  it('si apareció un aviso, la tarjeta que no lo muestra no lo puede aceptar', async () => {
    run.mockResolvedValueOnce({
      ok: false,
      kind: 'review',
      message: 'Hay algo para mirar',
      payload: { personas: 6 },
      warnings: [{ key: 'dup', title: 'Ya hay una factura con ese número.', body: null }],
    })
    const card = await waiting()
    const notice = { tique: { status: 'pending', version: 1, warnings: [{ key: 'dup' }] } }
    for (let tap = 0; tap < 3; tap++) {
      const said = (await use('tique_confirmar', card)) as CallToolResult
      expect(said.structuredContent).toMatchObject(notice)
      expect(textOf(said)).toContain('Todavía no se guardó')
    }
    expect(run).toHaveBeenCalledTimes(1)
    // Una tarjeta que no dice qué se estaba viendo tampoco guarda.
    const { version: _version, ...blind } = card
    expect(await use('tique_confirmar', blind)).toMatchObject({ isError: true })
    const done = (await use('tique_confirmar', { ...card, version: 1 })) as CallToolResult
    expect(done.structuredContent).toMatchObject({ tique: { status: 'done' } })
  })

  it('la tarjeta que se vuelve a abrir pregunta cómo quedó', async () => {
    const card = await waiting()
    await use('tique_descartar', card)
    const now = (await use('tique_estado', card)) as CallToolResult
    expect(now.structuredContent).toMatchObject({ tique: { status: 'declined' } })
    expect(textOf(now)).toContain('No se guardó')
  })

  it('mientras otro lo guarda, lo dice de una forma que la tarjeta entiende', async () => {
    const card = await waiting()
    Object.assign(db.rows[0] ?? {}, { decided_at: new Date().toISOString() })
    for (const name of ['tique_estado', 'tique_confirmar']) {
      const said = (await use(name, card)) as CallToolResult
      expect(said, name).toMatchObject({ isError: true, structuredContent: { problema: 'saving' } })
    }
  })
})

describe('ver_tiques', () => {
  it('dice cómo quedó cada uno y dónde se confirma el que espera', async () => {
    const first = await waiting()
    const second = await waiting({ ...TICKET, subtitle: 'Mesa grande' })
    await use('tique_descartar', second)
    const { tiques } = JSON.parse(textOf(await use('ver_tiques', {})))
    expect(tiques).toHaveLength(2)
    expect(tiques[0]).toMatchObject({
      tique: first.tique,
      que: 'Reserva: Sofi Aguirre',
      personas: '6',
      estado: 'Esperando que la persona lo confirme',
      confirmar_en: `${ORIGIN}/bar/claude?tique=${first.tique}`,
    })
    expect(tiques[1]).not.toHaveProperty('confirmar_en')
  })

  it('uno solo viene entero, sin la llave ni el teléfono', async () => {
    const { tique, llave } = await waiting(WHATSAPP)
    const said = textOf(await use('ver_tiques', { tique }))
    expect(JSON.parse(said).detalle).toContain('Sector: Vereda')
    expect(said).not.toContain(llave)
    expect(said).not.toContain('5493515550101')
  })

  it('sin ninguno, lo dice', async () => {
    expect(textOf(await use('ver_tiques', {}))).toBe('Todavía no se preparó ningún tique.')
  })
})
