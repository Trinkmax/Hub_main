/**
 * Lo que comparten las pruebas del conector de Claude: quién pregunta, un tique y una tabla `claude_actions` de mentira.
 * Puro: cada prueba arma sus simulacros.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { ClaudeTickets } from '@/lib/mcp/tickets'
import type { ConnectorCall } from '@/lib/mcp/tools'
import { getTenantFeatures } from '@/lib/platform/features'
import type { Permission } from '@/lib/tenant/permissions'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import type { TenantRole } from '@/lib/tenant/types'
import type { TexTicket } from '@/lib/tex/protocol'
import type { TexPrepared, TexToolContext } from '@/lib/tex/tools/types'
import { factoryPermissions } from './_permissions'
import { ALTA, viewing, viewingAll } from './tex-branch-kit'

export const ORIGIN = 'https://hub.test'
export const TENANT = '00000000-0000-4000-8000-00000000aaaa'
export const USER = '00000000-0000-4000-8000-00000000bbbb'
export const CONNECTION = '00000000-0000-4000-8000-00000000cccc'

const ALL_ON = {
  pos: true,
  accounting: true,
  books: false,
  purchasing: true,
  reviews: true,
  costs: true,
  claude: true,
}

/** Alguien del bar con ese rol, como viene de fábrica. Un dueño ve las dos sucursales; el resto, la suya. */
export function person(
  role: TenantRole = 'owner',
  patch: Partial<TexToolContext> & { flags?: Record<string, boolean> } = {},
): TexToolContext {
  const { flags, ...rest } = patch
  const owner = role === 'owner'
  return {
    slug: 'bar',
    tenantId: TENANT,
    tenantName: 'El Bar',
    userId: USER,
    role,
    roleLabel: ROLE_LABELS[role],
    permissions: factoryPermissions(role),
    features: getTenantFeatures({ feature_flags: { ...ALL_ON, ...flags } }),
    isAccountant: role === 'accountant',
    access: { read: owner, write: owner, admin: owner },
    today: '2026-12-30',
    branch: owner ? viewingAll() : viewing(ALTA, [ALTA]),
    ...rest,
  }
}

/** Un rol armado por el bar, con esos permisos y nada más. */
export function only(...permissions: Permission[]): TexToolContext {
  return person('editor', { permissions, roleLabel: 'A medida' })
}

export const TICKET: TexTicket = {
  actionId: 'sin-id',
  kind: 'reserva',
  title: 'Reserva',
  subtitle: 'Sofi Aguirre',
  rows: [
    { label: 'Cuándo', value: 'sábado 02/01 21:30' },
    { label: 'Sector', value: 'Vereda' },
  ],
  total: { label: 'Personas', value: '6' },
  entry: [],
  warnings: [],
  confirmLabel: 'Guardar la reserva',
  status: 'pending',
  result: null,
  error: null,
}

/** El que abre WhatsApp: trae el teléfono de un proveedor. */
export const WHATSAPP: TexTicket = {
  ...TICKET,
  kind: 'pedido_envio',
  title: 'Pedido por WhatsApp',
  subtitle: 'Lácteos Andina',
  confirmLabel: 'Mandar por WhatsApp',
  send: { href: 'https://wa.me/5493515550101?text=Hola', text: 'Hola' },
}

/** Lo que devuelve un `preparar_*` antes de que el tique tenga número. */
export function prepared(ticket: TexTicket = TICKET): TexPrepared {
  const { actionId: _id, status: _status, result: _result, error: _error, ...draft } = ticket
  return { executor: 'de.prueba', payload: { personas: 6 }, ticket: draft }
}

type Row = Record<string, unknown>
type Answer = { data: unknown; error: { code: string } | null; count?: number }

/** `claude_actions` en memoria: lo justo de PostgREST que usa el conector, con sus mañas. */
export class ActionsDb {
  rows: Row[] = []
  /** Con un código, todo pedido contesta con ese error. */
  failing: string | null = null

  from(table: string) {
    if (table !== 'claude_actions') throw new Error(`el conector no debería tocar «${table}»`)
    return new Query(this)
  }

  get client(): SupabaseClient {
    return this as unknown as SupabaseClient
  }
}

class Query implements PromiseLike<Answer> {
  private kind: 'select' | 'insert' | 'update' = 'select'
  private values: Row = {}
  private filters: Array<(row: Row) => boolean> = []
  private newest: string | null = null
  private top = Number.POSITIVE_INFINITY
  private one = false
  private returns = true
  private head = false

  constructor(private readonly db: ActionsDb) {}

  select(_columns?: string, options: { count?: 'exact'; head?: boolean } = {}) {
    this.returns = true
    this.head = options.head === true
    return this
  }
  insert(values: Row) {
    this.kind = 'insert'
    this.values = values
    this.returns = false
    return this
  }
  update(values: Row) {
    this.kind = 'update'
    this.values = values
    this.returns = false
    return this
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value)
    return this
  }
  neq(column: string, value: unknown) {
    this.filters.push((row) => row[column] !== value)
    return this
  }
  gte(column: string, value: string) {
    this.filters.push((row) => String(row[column]) >= value)
    return this
  }
  is(column: string, value: null) {
    return this.eq(column, value)
  }
  match(values: Row) {
    for (const [column, value] of Object.entries(values)) this.eq(column, value)
    return this
  }
  order(column: string) {
    this.newest = column
    return this
  }
  limit(top: number) {
    this.top = top
    return this
  }
  maybeSingle() {
    this.one = true
    return this
  }

  // biome-ignore lint/suspicious/noThenProperty: como el de supabase-js, se espera sin pedirlo.
  then<A = Answer, B = never>(
    resolve?: ((answer: Answer) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return Promise.resolve(this.run()).then(resolve, reject)
  }

  private run(): Answer {
    if (this.db.failing) return { data: null, error: { code: this.db.failing } }
    if (this.kind === 'insert') {
      this.db.rows.push({
        status: 'pending',
        document_id: null,
        decided_at: null,
        decided_via: null,
        ...structuredClone(this.values),
      })
      return { data: null, error: null }
    }
    const found = this.db.rows.filter((row) => this.filters.every((passes) => passes(row)))
    if (this.kind === 'update') {
      // La base de producción rechaza un UPDATE sin WHERE.
      if (this.filters.length === 0) return { data: null, error: { code: '21000' } }
      for (const row of found) Object.assign(row, structuredClone(this.values))
      return { data: this.returns ? found.map(({ id }) => ({ id })) : null, error: null }
    }
    if (this.head) return { data: null, error: null, count: found.length }
    const by = this.newest
    if (by) found.sort((a, b) => String(b[by]).localeCompare(String(a[by])))
    const rows = structuredClone(found.slice(0, this.top))
    return { data: this.one ? (rows[0] ?? null) : rows, error: null }
  }
}

/** Un pedido de Claude, con sus tiques en `db`. */
export function connectorCall(
  ctx: TexToolContext,
  db = new ActionsDb(),
  patch: Partial<ConnectorCall> = {},
): ConnectorCall {
  return {
    slug: ctx.slug,
    origin: ORIGIN,
    way: 'card',
    forms: false,
    tickets: new ClaudeTickets(db.client, ctx, CONNECTION),
    ...patch,
  }
}

/** Lo que lee Claude de una respuesta. */
export function textOf(result: unknown): string {
  const { content } = result as { content?: Array<{ type: string; text?: string }> }
  return (content ?? []).map((part) => part.text ?? '').join('\n')
}

export const UI = 'io.modelcontextprotocol/ui'
export const WITH_CARDS = {
  extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } },
  elicitation: { form: {} },
}

const PROTOCOL = '2026-07-28'
const META = 'io.modelcontextprotocol'

/** Un pedido con el protocolo de hoy, como lo manda Claude. */
export function mcpMessage(
  method: string,
  params: Record<string, unknown> = {},
  capabilities: Record<string, unknown> = {},
): { request: Request; body: unknown } {
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        [`${META}/protocolVersion`]: PROTOCOL,
        [`${META}/clientInfo`]: { name: 'prueba', version: '1' },
        [`${META}/clientCapabilities`]: capabilities,
      },
    },
  }
  const name = params.name ?? params.uri
  return {
    body,
    request: new Request(`${ORIGIN}/mcp/bar`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL,
        'mcp-method': method,
        ...(name ? { 'mcp-name': String(name) } : {}),
      },
      body: JSON.stringify(body),
    }),
  }
}
