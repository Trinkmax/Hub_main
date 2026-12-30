import 'server-only'

import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess } from '@/lib/tenant'
import { ROLE_COLORS, roleNamesLabel } from '@/lib/tenant/roles'
import { listTeamMembers, listTeamRoles } from '@/lib/tenant/team-roles-queries'
import { texContext } from '@/lib/tex/context'
import type { TexTicket } from '@/lib/tex/protocol'
import { asInClaude } from './browser'
import { type ClaudeConnection, listConnections } from './connections'
import { exampleQuestions } from './examples'
import { type CredentialHolder, credentialHolder } from './holder'
import { offeredTools } from './offers'
import { type ClaudeTicket, ClaudeTickets } from './tickets'
import { claudeCodeCommand, connectorUrl, installLink, teamInstallLink } from './url'
import { agoWords, CONNECTOR_NAME } from './words'

/** Todo lo que muestra «Claude» en el panel: la credencial, cómo se conecta, lo que espera un OK y quién lo usa. */

export type ConnectionView = Pick<ClaudeConnection, 'id' | 'surface'> & {
  /** «hace 5 minutos». `null`: nunca. */
  used: string | null
  connected: string
}

export type TeammateView = {
  userId: string
  name: string
  roleLabel: string
  color: string
  connections: ConnectionView[]
}

export type PastTicket = {
  id: string
  title: string
  status: TexTicket['status']
  when: string
  href: string | null
}

export type ClaudePanel = {
  holder: CredentialHolder
  install: { url: string; link: string; teamLink: string; command: string }
  mine: ConnectionView[]
  /** Los demás del bar. `null`: no es dueño y no los ve. */
  team: TeammateView[] | null
  tickets: {
    /** Los que se muestran enteros: el que se vino a ver y los que esperan. */
    open: TexTicket[]
    past: PastTicket[]
    /** Se vino a ver uno que no está: de otra persona, o borrado. */
    missing: boolean
  }
  examples: string[]
}

const PAST = 6

function view(connection: ClaudeConnection): ConnectionView {
  return {
    id: connection.id,
    surface: connection.surface,
    used: connection.lastUsedAt ? agoWords(connection.lastUsedAt) : null,
    connected: agoWords(connection.connectedAt),
  }
}

function pastTicket({ id, ticket, createdAt }: ClaudeTicket): PastTicket {
  return {
    id,
    title: ticket.subtitle ? `${ticket.title}: ${ticket.subtitle}` : ticket.title,
    status: ticket.status,
    when: agoWords(createdAt),
    href: ticket.result?.href ?? null,
  }
}

async function teammates(
  tenantId: string,
  connections: readonly ClaudeConnection[],
): Promise<TeammateView[]> {
  if (connections.length === 0) return []
  const [{ members }, { roles }] = await Promise.all([
    listTeamMembers(tenantId),
    listTeamRoles(tenantId),
  ])
  const roleName = new Map(roles.map((role) => [role.id, role.name]))
  const people = new Map<string, TeammateView>()
  for (const connection of connections) {
    const known = people.get(connection.userId)
    if (known) {
      known.connections.push(view(connection))
      continue
    }
    const member = members.find((candidate) => candidate.userId === connection.userId)
    people.set(connection.userId, {
      userId: connection.userId,
      // Ya no está en el equipo: el conector no le anda, y se puede cortar igual.
      name: member?.name ?? 'Alguien que ya no está',
      roleLabel: member
        ? roleNamesLabel(
            member.role,
            member.roleIds?.flatMap((id) => roleName.get(id) ?? []),
          )
        : 'Sin acceso',
      color: member ? ROLE_COLORS[member.role] : 'var(--muted-foreground)',
      connections: [view(connection)],
    })
  }
  return [...people.values()]
}

export function loadClaudePanel(
  slug: string,
  input: { origin: string; ticketId: string | null },
): Promise<ClaudePanel> {
  return asInClaude(slug, async () => {
    const db = await createClient()
    const access = await requireTenantAccess(slug)
    const context = await texContext(slug)
    if (!context.ok) throw new Error(`mcp.panel: ${context.status}`)
    const { ctx } = context
    const store = new ClaudeTickets(db, ctx)

    const [holder, connections, tickets, asked] = await Promise.all([
      credentialHolder(slug),
      listConnections(db, ctx.tenantId),
      store.list(PAST),
      input.ticketId ? store.find(input.ticketId) : null,
    ])

    const notAsked = (item: ClaudeTicket) => item.id !== asked?.id
    const others = connections.filter((connection) => connection.userId !== ctx.userId)
    const url = connectorUrl(input.origin, slug)
    return {
      holder,
      install: {
        url,
        link: installLink(CONNECTOR_NAME, url),
        teamLink: teamInstallLink(CONNECTOR_NAME, url),
        command: claudeCodeCommand(slug, url),
      },
      mine: connections.filter((connection) => connection.userId === ctx.userId).map(view),
      team: access.role === 'owner' ? await teammates(ctx.tenantId, others) : null,
      tickets: {
        // Primero el del link, que es el que vino a ver.
        open: [...(asked ? [asked] : []), ...tickets.waiting.filter(notAsked)].map(
          (item) => item.ticket,
        ),
        past: tickets.past.filter(notAsked).map(pastTicket),
        missing: input.ticketId !== null && !asked,
      },
      examples: exampleQuestions(offeredTools(ctx)),
    }
  })
}
