'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { asInClaude } from '@/lib/mcp/browser'
import { cutConnection } from '@/lib/mcp/connections'
import { ClaudeTickets } from '@/lib/mcp/tickets'
import { panelPath } from '@/lib/mcp/url'
import { createClient } from '@/lib/supabase/server'
import { requirePermission, requireTenantAccess } from '@/lib/tenant'
import { texContext } from '@/lib/tex/context'
import type { TexTicket } from '@/lib/tex/protocol'
import type { TexToolContext } from '@/lib/tex/tools/types'

/**
 * Lo que se toca en «Claude», en el panel: confirmar o descartar lo que preparó, deshacer y cortar una conexión. Cada una
 * vuelve a preguntar quién es y qué puede; la escritura la hace la acción de siempre del formulario.
 */

export type TicketAnswer =
  | { ok: true; ticket: TexTicket; message?: string }
  | { ok: false; message: string }

const TRY_AGAIN = 'No se pudo. Fijate si quedó guardado antes de volver a intentar.'
const LOOK_AGAIN = 'Todavía no se guardó. Mirá el aviso y, si está bien, tocá de nuevo.'
const id = z.uuid()

async function withTickets(
  slug: string,
  ticketId: string,
  act: (tickets: ClaudeTickets, id: string, ctx: TexToolContext) => Promise<TicketAnswer>,
): Promise<TicketAnswer> {
  const parsed = id.safeParse(ticketId)
  if (!parsed.success) return { ok: false, message: 'Ese tique no existe.' }
  try {
    return await asInClaude(slug, async () => {
      const access = await requireTenantAccess(slug)
      requirePermission(access, 'claude')
      const context = await texContext(slug)
      if (!context.ok) return { ok: false, message: context.message }
      const tickets = new ClaudeTickets(await createClient(), context.ctx)
      return act(tickets, parsed.data, context.ctx)
    })
  } catch (error) {
    console.error('[claude.ticket]', error instanceof Error ? error.message : 'desconocido')
    return { ok: false, message: TRY_AGAIN }
  }
}

export async function decideTicketAction(
  slug: string,
  ticketId: string,
  approve: boolean,
  version: number,
): Promise<TicketAnswer> {
  return withTickets(slug, ticketId, async (tickets, ticket, ctx) => {
    const choice = await tickets.decide(
      { id: ticket, approve: approve === true, version: Number(version), via: 'panel' },
      ctx,
    )
    if (choice.ok) {
      const looksAgain = approve === true && choice.ticket.status === 'pending'
      return { ok: true, ticket: choice.ticket, ...(looksAgain ? { message: LOOK_AGAIN } : {}) }
    }
    return {
      ok: false,
      message:
        choice.reason === 'saving'
          ? 'Se está guardando en este momento, desde otro lado.'
          : 'Ese tique no es tuyo o ya no está.',
    }
  })
}

export async function undoTicketAction(slug: string, ticketId: string): Promise<TicketAnswer> {
  return withTickets(slug, ticketId, async (tickets, ticket, ctx) => {
    const undone = await tickets.undo({ id: ticket, via: 'panel' }, ctx)
    return undone.ticket
      ? { ok: true, ticket: undone.ticket, message: undone.message }
      : { ok: false, message: undone.message }
  })
}

const CUT: Readonly<Record<Awaited<ReturnType<typeof cutConnection>>, string>> = {
  cut: 'Listo: ese Claude ya no entra.',
  already: 'Ya estaba cortada: ese Claude no entra.',
  foreign: 'No se cortó nada: esa conexión no es tuya o ya no está.',
}

/** Cortar la propia es de cualquiera del equipo, también de quien se quedó sin el permiso. De quién es lo mira la base. */
export async function cutConnectionAction(
  slug: string,
  connectionId: string,
): Promise<{ ok: boolean; message: string }> {
  const parsed = id.safeParse(connectionId)
  if (!parsed.success) return { ok: false, message: CUT.foreign }
  try {
    await requireTenantAccess(slug)
    const outcome = await cutConnection(await createClient(), parsed.data)
    revalidatePath(panelPath(slug))
    return { ok: outcome !== 'foreign', message: CUT[outcome] }
  } catch (error) {
    console.error('[claude.cut]', error instanceof Error ? error.message : 'desconocido')
    return { ok: false, message: 'No se pudo cortar. Probá de nuevo.' }
  }
}
