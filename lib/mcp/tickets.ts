import 'server-only'

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { ticketForBar } from '@/lib/tex/bar-ticket'
import { ALREADY_TAKEN, type DecisionTrail, runDecision, undoAction } from '@/lib/tex/decide'
import { settledTicket, type TexActionStatus, type TexTicket } from '@/lib/tex/protocol'
import type { TexActionRow, TexStore } from '@/lib/tex/store'
import type { TexPrepared, TexToolContext } from '@/lib/tex/tools/types'

/**
 * Lo que Claude preparó y qué decidió la persona (`claude_actions`). La escritura la hace el mismo ejecutor que usa
 * Tex, o sea la acción del formulario: acá solo se guarda el tique y quién lo tocó.
 *
 * Confirmar siempre es de una persona. Desde la tarjeta hace falta una llave que viaja solo a la tarjeta (Claude no la
 * ve); desde la pregunta de Claude, la respuesta de la persona; desde el panel, su sesión.
 */

const TRAIL: DecisionTrail = { action: 'claude.action', entity: 'claude_action' }

const COLUMNS =
  'id,tool,kind,status,payload,ticket,key_hash,document_id,created_at,decided_at,decided_via'

/** Un tique tomado hace más que esto y sin terminar se cortó en el medio: no se sabe si llegó a guardarse. */
const STUCK_MS = 90_000

/** Lo que nadie confirma en tres días queda sin efecto. En la base lo marca `claude_session`, cuando se vuelve a usar. */
const EXPIRES_MS = 3 * 24 * 60 * 60_000

/** Cuántos se muestran juntos. Los demás aparecen a medida que se resuelven. */
const WAITING_MAX = 100

export type DecidedVia = 'card' | 'form' | 'panel'
type RowStatus = TexActionStatus | 'expired'

type Row = {
  id: string
  tool: string
  kind: string
  status: RowStatus
  payload: TexActionRow['payload']
  ticket: TexTicket
  key_hash: string
  document_id: string | null
  created_at: string
  decided_at: string | null
  decided_via: DecidedVia | null
}

export type ClaudeTicket = {
  id: string
  tool: string
  ticket: TexTicket
  createdAt: string
  /** Otro pedido lo está guardando en este momento. */
  saving: boolean
}

function fail(op: string, error: { code?: string | null }): Error {
  return new Error(`mcp.tickets.${op}: ${error.code || 'red'}`)
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

function sameKey(key: string, hash: string): boolean {
  const given = Buffer.from(hashKey(key), 'hex')
  const kept = Buffer.from(hash, 'hex')
  return given.length === kept.length && timingSafeEqual(given, kept)
}

/** Cómo se muestra hoy: el estado manda, no lo que decía el tique cuando se preparó. */
export function readTicket(row: Omit<Row, 'payload' | 'key_hash'>, now = Date.now()): ClaudeTicket {
  const base = { id: row.id, tool: row.tool, createdAt: row.created_at }
  if (row.status === 'pending' && row.decided_at) {
    if (now - new Date(row.decided_at).getTime() < STUCK_MS) {
      return { ...base, ticket: { ...row.ticket, status: 'pending' }, saving: true }
    }
    return {
      ...base,
      saving: false,
      ticket: {
        ...settledTicket(row.ticket),
        status: 'failed',
        error: 'Se cortó mientras se guardaba. Fijate si quedó antes de volver a hacerlo.',
      },
    }
  }
  const expired =
    row.status === 'expired' ||
    (row.status === 'pending' && now - new Date(row.created_at).getTime() > EXPIRES_MS)
  const status = expired ? 'superseded' : (row.status as TexActionStatus)
  const ticket = status === 'pending' ? row.ticket : settledTicket(row.ticket)
  return { ...base, ticket: { ...ticket, status }, saving: false }
}

export type TicketChoice =
  | { ok: true; ticket: TexTicket }
  /** `missing`: no existe o no es de esta persona. `key`: la tarjeta no trajo su llave. */
  | { ok: false; reason: 'missing' | 'key' | 'saving' }

export class ClaudeTickets {
  constructor(
    private readonly db: SupabaseClient,
    private readonly ctx: Pick<TexToolContext, 'tenantId' | 'userId'>,
    private readonly connectionId: string | null = null,
  ) {}

  private mine() {
    return this.db
      .from('claude_actions')
      .select(COLUMNS)
      .eq('tenant_id', this.ctx.tenantId)
      .eq('user_id', this.ctx.userId)
  }

  private async row(id: string): Promise<Row | null> {
    // Un id que no lo es (un link mal copiado) no existe: la base contestaría con un error.
    if (!z.uuid().safeParse(id).success) return null
    const { data, error } = await this.mine().eq('id', id).maybeSingle()
    if (error) throw fail('row', error)
    return data as Row | null
  }

  async add(
    tool: string,
    prepared: TexPrepared,
    books: boolean,
  ): Promise<{ ticket: TexTicket; key: string; createdAt: string }> {
    const id = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    const key = randomBytes(32).toString('base64url')
    const ticket: TexTicket = {
      ...ticketForBar(prepared.ticket, books),
      actionId: id,
      status: 'pending',
      result: null,
      error: null,
    }
    const { error } = await this.db.from('claude_actions').insert({
      id,
      tenant_id: this.ctx.tenantId,
      user_id: this.ctx.userId,
      connection_id: this.connectionId,
      tool,
      kind: ticket.kind,
      payload: { executor: prepared.executor, data: prepared.payload },
      ticket,
      key_hash: hashKey(key),
      created_at: createdAt,
    })
    if (error) throw fail('add', error)
    return { ticket, key, createdAt }
  }

  async find(id: string): Promise<ClaudeTicket | null> {
    const row = await this.row(id)
    return row ? readTicket(row) : null
  }

  /** Para la tarjeta: con su llave. */
  async look(id: string, key: string): Promise<ClaudeTicket | null> {
    const row = await this.row(id)
    return row && sameKey(key, row.key_hash) ? readTicket(row) : null
  }

  /** Los que esperan un OK y cómo quedaron los últimos. Aparte: quien carga una pila de facturas deja más de «los últimos». */
  async list(past: number): Promise<{ waiting: ClaudeTicket[]; past: ClaudeTicket[] }> {
    const newest = { ascending: false }
    const [open, decided] = await Promise.all([
      this.mine().eq('status', 'pending').order('created_at', newest).limit(WAITING_MAX),
      this.mine().neq('status', 'pending').order('created_at', newest).limit(past),
    ])
    const error = open.error ?? decided.error
    if (error) throw fail('list', error)
    const all = [...(open.data ?? []), ...(decided.data ?? [])].map((row) => readTicket(row as Row))
    const waits = (item: ClaudeTicket) => item.ticket.status === 'pending'
    return {
      waiting: all.filter(waits),
      past: all
        .filter((item) => !waits(item))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, past),
    }
  }

  async countWaiting(): Promise<number> {
    const { count, error } = await this.db
      .from('claude_actions')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', this.ctx.tenantId)
      .eq('user_id', this.ctx.userId)
      .eq('status', 'pending')
      .is('decided_at', null)
      .gte('created_at', new Date(Date.now() - EXPIRES_MS).toISOString())
    if (error) throw fail('countWaiting', error)
    return count ?? 0
  }

  /** Lo que se volvió a preparar corregido: el anterior ya no se puede confirmar. */
  async replace(id: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('claude_actions')
      .update({ status: 'superseded', payload: {}, decided_at: new Date().toISOString() })
      .eq('tenant_id', this.ctx.tenantId)
      .eq('user_id', this.ctx.userId)
      .eq('id', id)
      .eq('status', 'pending')
      .is('decided_at', null)
      .select('id')
    if (error) throw fail('replace', error)
    return (data ?? []).length > 0
  }

  /** La misma forma que espera `runDecision`, sobre `claude_actions`. */
  private store(via: DecidedVia): Pick<TexStore, 'action' | 'updateAction' | 'claimAction'> {
    const where = (id: string) => ({
      tenant_id: this.ctx.tenantId,
      user_id: this.ctx.userId,
      id,
    })
    return {
      action: async (id) => {
        const row = await this.row(id)
        return row ? toAction(row) : null
      },
      claimAction: async (id) => {
        const { data, error } = await this.db
          .from('claude_actions')
          .update({ decided_at: new Date().toISOString(), decided_via: via })
          .match(where(id))
          .eq('status', 'pending')
          .is('decided_at', null)
          .select('id')
        if (error) throw fail('claim', error)
        return (data ?? []).length > 0
      },
      updateAction: async (id, { result: _result, ...patch }) => {
        // Si vuelve a quedar esperando (un aviso para mirar), todavía no lo decidió nadie.
        const decided = patch.decided_at === null ? { decided_via: null } : { decided_via: via }
        const { error } = await this.db
          .from('claude_actions')
          .update({ ...patch, ...('decided_at' in patch ? decided : {}) })
          .match(where(id))
        if (error) throw fail('update', error)
      },
    }
  }

  /**
   * Lo que tocó la persona. Si ya estaba decidido, dice cómo quedó: tocar dos veces no lo hace dos veces. `version`, la
   * del tique que tenía a la vista: si desde entonces apareció un aviso, vuelve esperando y no se guarda.
   */
  async decide(
    input: { id: string; approve: boolean; version: number; via: DecidedVia; key?: string },
    ctx: TexToolContext,
  ): Promise<TicketChoice> {
    const row = await this.row(input.id)
    if (!row) return { ok: false, reason: 'missing' }
    if (input.via === 'card' && !(input.key && sameKey(input.key, row.key_hash))) {
      return { ok: false, reason: 'key' }
    }
    const current = readTicket(row)
    if (current.saving) return { ok: false, reason: 'saving' }
    if (current.ticket.status !== 'pending') return { ok: true, ticket: current.ticket }

    const outcome = await runDecision(
      { actionId: row.id, approve: input.approve, version: input.version },
      toAction(row),
      this.store(input.via),
      ctx,
      TRAIL,
    )
    if (outcome === ALREADY_TAKEN) return { ok: false, reason: 'saving' }
    return { ok: true, ticket: outcome.ticket }
  }

  /** «Deshacer»: los 10 minutos los controla la base. */
  async undo(
    input: { id: string; via: DecidedVia; key?: string },
    ctx: TexToolContext,
  ): Promise<{ ok: boolean; message: string; ticket: TexTicket | null }> {
    const row = await this.row(input.id)
    const known = row && (input.via !== 'card' || (input.key && sameKey(input.key, row.key_hash)))
    if (!known) return { ok: false, message: 'No encontré ese tique.', ticket: null }
    return undoAction(row.id, this.store(input.via), ctx, TRAIL)
  }
}

function toAction(row: Row): TexActionRow {
  return {
    id: row.id,
    // Son de la charla de Tex: acá no hay.
    threadId: '',
    toolUseId: '',
    kind: row.kind,
    status: row.status === 'expired' ? 'superseded' : row.status,
    payload: row.payload,
    ticket: row.ticket,
    documentId: row.document_id,
  }
}
