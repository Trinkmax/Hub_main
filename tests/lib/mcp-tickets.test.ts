/**
 * Los tiques que prepara Claude (`claude_actions`): se confirman una sola vez, los confirma una persona y nadie llega al
 * de otro. El ejecutor es de mentira; la decisión es la misma que usa Tex.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TexExecution } from '@/lib/tex/tools/types'

const { run, undoDocument, logAudit } = vi.hoisted(() => ({
  run: vi.fn<(payload: unknown) => Promise<TexExecution>>(),
  undoDocument: vi.fn(),
  logAudit: vi.fn(async (_entry: Record<string, unknown>) => undefined),
}))

vi.mock('@/lib/tex/registry', () => ({
  texExecutor: (name: string) => (name === 'de.prueba' ? { run } : null),
}))
vi.mock('@/lib/accounting/actions/documents', () => ({ undoDocument }))
vi.mock('@/lib/audit', () => ({ logAudit }))

import { ClaudeTickets, hashKey, readTicket } from '@/lib/mcp/tickets'
import type { TexTicket } from '@/lib/tex/protocol'
import { ActionsDb, CONNECTION, person, prepared, TENANT, TICKET, USER, WHATSAPP } from './mcp-kit'

const CTX = person('owner')
const OTHER = '00000000-0000-4000-8000-00000000dddd'

let db: ActionsDb
let tickets: ClaudeTickets

beforeEach(() => {
  db = new ActionsDb()
  tickets = new ClaudeTickets(db.client, CTX, CONNECTION)
  run.mockReset().mockResolvedValue({
    ok: true,
    message: 'Listo',
    href: '/bar/reservas/1',
    point: null,
    undoUntil: null,
  })
  undoDocument.mockReset()
  logAudit.mockClear()
})

const waiting = (ticket: TexTicket = TICKET) =>
  tickets.add('preparar_reserva', prepared(ticket), false)
const row = () => {
  const [first] = db.rows
  if (!first) throw new Error('no se guardó')
  return first
}

describe('preparar', () => {
  it('queda esperando, con dueño y conexión, y la llave no se guarda', async () => {
    const { ticket, key } = await waiting()
    expect(ticket).toMatchObject({ actionId: row().id, status: 'pending', result: null })
    expect(row()).toMatchObject({
      tenant_id: TENANT,
      user_id: USER,
      connection_id: CONNECTION,
      tool: 'preparar_reserva',
      kind: 'reserva',
      payload: { executor: 'de.prueba', data: { personas: 6 } },
      key_hash: hashKey(key),
    })
    expect(JSON.stringify(row())).not.toContain(key)
    expect(run).not.toHaveBeenCalled()
  })

  it('cada uno con su llave', async () => {
    const [a, b] = [await waiting(), await waiting()]
    expect(a.key).not.toBe(b.key)
    expect(a.key.length).toBeGreaterThanOrEqual(43)
  })

  it('si la base no lo guarda, falla: no se muestra un tique que no existe', async () => {
    db.failing = '42501'
    await expect(waiting()).rejects.toThrow('mcp.tickets.add: 42501')
  })
})

describe('confirmar', () => {
  it('lo hace una sola vez, aunque se toque dos', async () => {
    const { ticket, key } = await waiting()
    const tap = () =>
      tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'card', key }, CTX)
    const first = await tap()
    expect(first).toMatchObject({ ok: true, ticket: { status: 'done' } })
    expect(await tap()).toMatchObject({ ok: true, ticket: { status: 'done' } })
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]?.[0]).toEqual({ personas: 6 })
    expect(row()).toMatchObject({ status: 'done', decided_via: 'card' })
  })

  it('dos toques al mismo tiempo: uno guarda y el otro se entera', async () => {
    const { ticket, key } = await waiting()
    const tap = () =>
      tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'card', key }, CTX)
    const answers = await Promise.all([tap(), tap()])
    expect(run).toHaveBeenCalledTimes(1)
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1)
    expect(answers).toContainEqual({ ok: false, reason: 'saving' })
  })

  it('lo hecho no guarda con qué: podía traer un teléfono', async () => {
    const { ticket, key } = await waiting(WHATSAPP)
    await tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'card', key }, CTX)
    expect(JSON.stringify(row())).not.toContain('5493515550101')
    expect(row().payload).toEqual({ executor: 'de.prueba', data: null })
  })

  it('«No» lo descarta sin hacer nada', async () => {
    const { ticket, key } = await waiting()
    const answer = await tickets.decide(
      { id: ticket.actionId, approve: false, version: 0, via: 'card', key },
      CTX,
    )
    expect(answer).toMatchObject({ ok: true, ticket: { status: 'declined' } })
    expect(run).not.toHaveBeenCalled()
    expect(row().status).toBe('declined')
  })

  it('si no se pudo, dice por qué y no se puede volver a tocar', async () => {
    run.mockResolvedValue({ ok: false, kind: 'failed', message: 'Ya existe esa reserva.' })
    const { ticket, key } = await waiting()
    const tap = () =>
      tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'card', key }, CTX)
    expect(await tap()).toMatchObject({
      ok: true,
      ticket: { status: 'failed', error: 'Ya existe esa reserva.' },
    })
    await tap()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('un aviso para mirar lo deja esperando, y el segundo «sí» lo guarda', async () => {
    run.mockResolvedValueOnce({
      ok: false,
      kind: 'review',
      message: 'Hay algo para mirar',
      payload: { personas: 6 },
      warnings: [{ key: 'full', title: 'El sábado se llenó.', body: null }],
    })
    const { ticket, key } = await waiting()
    const tap = (version: number) =>
      tickets.decide({ id: ticket.actionId, approve: true, version, via: 'card', key }, CTX)
    const first = await tap(0)
    expect(first).toMatchObject({ ok: true, ticket: { status: 'pending', version: 1 } })
    expect(first.ok && first.ticket.warnings.map((w) => w.title)).toContain('El sábado se llenó.')
    expect(row()).toMatchObject({ status: 'pending', decided_at: null, decided_via: null })

    // Tocó dos veces, o la respuesta no le llegó: sigue viendo el de antes, sin el aviso.
    expect(await tap(0)).toEqual(first)
    expect(await tap(Number.NaN)).toEqual(first)
    expect(run).toHaveBeenCalledTimes(1)

    expect(await tap(1)).toMatchObject({ ok: true, ticket: { status: 'done' } })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('un «No» que llega mientras se guarda no lo deja como descartado', async () => {
    const { ticket, key } = await waiting()
    let finish = (_execution: TexExecution) => {}
    run.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const tap = (approve: boolean) =>
      tickets.decide({ id: ticket.actionId, approve, version: 0, via: 'card', key }, CTX)
    // Los dos leyeron el tique cuando todavía esperaba.
    const [yes, no] = [tap(true), tap(false)]
    expect(await no).toEqual({ ok: false, reason: 'saving' })
    finish({ ok: true, message: 'Listo', href: null, point: null, undoUntil: null })
    expect(await yes).toMatchObject({ ok: true, ticket: { status: 'done' } })
    expect(row()).toMatchObject({ status: 'done', decided_via: 'card' })
  })

  it('queda anotado en la auditoría, sin los datos', async () => {
    const { ticket, key } = await waiting()
    await tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'card', key }, CTX)
    expect(logAudit).toHaveBeenCalledTimes(1)
    const entry = logAudit.mock.calls[0]?.[0]
    expect(entry).toMatchObject({ entity: 'claude_action', entityId: ticket.actionId })
    expect(JSON.stringify(entry)).not.toContain('Sofi')
  })
})

describe('de quién es el toque', () => {
  it('desde la tarjeta hace falta su llave: Claude no la tiene', async () => {
    const { ticket } = await waiting()
    const id = ticket.actionId
    for (const key of [undefined, '', 'cualquiera', hashKey('x')]) {
      const answer = await tickets.decide({ id, approve: true, version: 0, via: 'card', key }, CTX)
      expect(answer, String(key)).toEqual({ ok: false, reason: 'key' })
      expect(await tickets.look(id, key ?? '')).toBeNull()
      expect((await tickets.undo({ id, via: 'card', key }, CTX)).ok).toBe(false)
    }
    expect(run).not.toHaveBeenCalled()
    expect(row().status).toBe('pending')
  })

  it('la llave de un tique no abre otro', async () => {
    const [a, b] = [await waiting(), await waiting()]
    const answer = await tickets.decide(
      { id: a.ticket.actionId, approve: true, version: 0, via: 'card', key: b.key },
      CTX,
    )
    expect(answer).toEqual({ ok: false, reason: 'key' })
  })

  it('el de otra persona, o el de otro bar, no existe', async () => {
    const { ticket, key } = await waiting()
    const id = ticket.actionId
    for (const patch of [{ userId: OTHER }, { tenantId: OTHER }]) {
      const theirs = person('owner', patch)
      const other = new ClaudeTickets(db.client, theirs, null)
      expect(await other.find(id)).toBeNull()
      expect(await other.list(10)).toEqual({ waiting: [], past: [] })
      expect(await other.countWaiting()).toBe(0)
      expect(await other.replace(id)).toBe(false)
      expect(await other.decide({ id, approve: true, version: 0, via: 'panel' }, theirs)).toEqual({
        ok: false,
        reason: 'missing',
      })
      expect(
        await other.decide({ id, approve: true, version: 0, via: 'card', key }, theirs),
      ).toEqual({
        ok: false,
        reason: 'missing',
      })
    }
    expect(row().status).toBe('pending')
  })

  it('un número mal copiado no llega a la base', async () => {
    db.failing = '22P02'
    expect(await tickets.find('no-es-nada')).toBeNull()
    expect(
      await tickets.decide({ id: "' or 1=1", approve: true, version: 0, via: 'panel' }, CTX),
    ).toEqual({
      ok: false,
      reason: 'missing',
    })
  })
})

describe('corregir', () => {
  it('el anterior queda sin efecto y ya no se puede confirmar', async () => {
    const { ticket, key } = await waiting()
    const id = ticket.actionId
    expect(await tickets.replace(id)).toBe(true)
    expect(row()).toMatchObject({ status: 'superseded', payload: {} })
    expect(
      await tickets.decide({ id, approve: true, version: 0, via: 'card', key }, CTX),
    ).toMatchObject({
      ok: true,
      ticket: { status: 'superseded' },
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('lo que ya se hizo no se puede reemplazar', async () => {
    const { ticket } = await waiting()
    await tickets.decide({ id: ticket.actionId, approve: true, version: 0, via: 'panel' }, CTX)
    expect(await tickets.replace(ticket.actionId)).toBe(false)
    expect(row().status).toBe('done')
  })
})

describe('cómo se muestra', () => {
  const NOW = Date.parse('2026-12-30T12:00:00Z')
  const saved = (patch: Partial<Parameters<typeof readTicket>[0]>) =>
    readTicket(
      {
        id: 'x',
        tool: 'preparar_reserva',
        kind: 'reserva',
        status: 'pending',
        ticket: WHATSAPP,
        document_id: null,
        created_at: '2026-12-30T11:00:00Z',
        decided_at: null,
        decided_via: null,
        ...patch,
      },
      NOW,
    )

  it('mientras otro lo guarda no se ofrece de nuevo; si se cortó, se dice', () => {
    expect(saved({ decided_at: '2026-12-30T11:59:30Z' })).toMatchObject({ saving: true })
    const stuck = saved({ decided_at: '2026-12-30T11:50:00Z' })
    expect(stuck).toMatchObject({ saving: false, ticket: { status: 'failed' } })
    expect(stuck.ticket.error).toContain('Fijate si quedó')
  })

  it('el vencido queda sin efecto, y lo decidido ya no lleva el teléfono', () => {
    expect(saved({ status: 'expired' }).ticket).toMatchObject({ status: 'superseded', send: null })
    expect(saved({ status: 'done' }).ticket.send).toBeNull()
    expect(saved({}).ticket.send?.href).toContain('wa.me')
  })

  it('una pila de facturas: los que esperan salen todos, aunque haya muchos resueltos después', async () => {
    const pile: string[] = []
    for (let n = 0; n < 30; n++) {
      pile.push((await waiting()).ticket.actionId)
      Object.assign(db.rows[n] ?? {}, {
        created_at: new Date(Date.now() - 60_000 + n).toISOString(),
      })
    }
    for (const id of pile.slice(5))
      await tickets.decide({ id, approve: true, version: 0, via: 'panel' }, CTX)
    const listed = await tickets.list(6)
    expect(listed.waiting.map((item) => item.id)).toEqual(pile.slice(0, 5).reverse())
    expect(listed.past.map((item) => item.id)).toEqual(pile.slice(24).reverse())
    expect(await tickets.countWaiting()).toBe(5)
  })

  it('a los tres días queda sin efecto, aunque la base todavía no lo haya marcado', async () => {
    const { ticket } = await waiting()
    Object.assign(row(), { created_at: new Date(Date.now() - 3.1 * 86_400_000).toISOString() })
    expect(await tickets.countWaiting()).toBe(0)
    const listed = await tickets.list(6)
    expect(listed.waiting).toEqual([])
    expect(listed.past).toMatchObject([{ ticket: { status: 'superseded' } }])
    const tap = await tickets.decide(
      { id: ticket.actionId, approve: true, version: 0, via: 'panel' },
      CTX,
    )
    expect(tap).toMatchObject({ ok: true, ticket: { status: 'superseded' } })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('deshacer', () => {
  it('lo que no se puede deshacer lo dice, y no toca nada', async () => {
    const { ticket, key } = await waiting()
    const id = ticket.actionId
    await tickets.decide({ id, approve: true, version: 0, via: 'card', key }, CTX)
    const answer = await tickets.undo({ id, via: 'card', key }, CTX)
    expect(answer.ok).toBe(false)
    expect(answer.message).toBeTruthy()
    expect(undoDocument).not.toHaveBeenCalled()
    expect(row().status).toBe('done')
  })
})
