'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import { TicketPaper } from '@/components/administracion/tex/ticket-paper'
import type { PastTicket } from '@/lib/mcp/panel'
import { statusWord } from '@/lib/mcp/words'
import type { TexTicket } from '@/lib/tex/protocol'
import { cn } from '@/lib/utils'
import { useServerCall } from './use-server-call'

type Answer = { ok: true; ticket: TexTicket; message?: string } | { ok: false; message: string }

type Decide = (ticketId: string, approve: boolean, version: number) => Promise<Answer>
type Undo = (ticketId: string) => Promise<Answer>
type Words = { title: string; body: string }

function waitingWords(count: number): Words {
  return count === 1
    ? {
        title: 'Tenés algo para confirmar',
        body: 'Lo preparó Claude. Se guarda recién cuando lo confirmás.',
      }
    : {
        title: `Tenés ${count} cosas para confirmar`,
        body: 'Las preparó Claude. Cada una se guarda recién cuando la confirmás.',
      }
}

/**
 * Los tiques que dejó Claude esperando un OK, enteros, y abajo cómo quedaron los últimos. Se confirma acá lo que en el
 * chat no se pudo tocar (Claude Code, un programa sin tarjetas) o quedó para después. El título es de acá: cuenta los que
 * faltan a medida que se tocan.
 */
export function TicketDesk({
  open,
  past,
  quiet,
  notices,
  decide,
  undo,
}: {
  open: readonly TexTicket[]
  past: readonly PastTicket[]
  /** Qué dice arriba cuando no queda nada por confirmar. */
  quiet: Words
  notices?: ReactNode
  decide: Decide
  undo: Undo
}) {
  // Los que ya están a la vista se quedan hasta salir de la página: al confirmar uno se vuelve a leer todo, y sin esto se
  // iría a «Lo último» antes de que se vea el sello y el «Deshacer».
  const [shown, setShown] = useState(open)
  const known = new Set(shown.map((ticket) => ticket.actionId))
  const arrived = open.filter((ticket) => !known.has(ticket.actionId))
  if (arrived.length > 0) setShown([...arrived, ...shown])
  const settled = past.filter((item) => !known.has(item.id))
  const waiting = shown.filter((ticket) => ticket.status === 'pending').length
  const { title, body } = waiting > 0 ? waitingWords(waiting) : quiet

  return (
    <>
      <header className="space-y-2">
        <h1
          data-bar-title="Claude"
          className="font-serif text-3xl leading-tight font-semibold tracking-[-0.015em] text-balance sm:text-[34px]"
        >
          {title}
        </h1>
        <p className="max-w-xl text-[15px] text-muted-foreground text-pretty">{body}</p>
        {notices}
      </header>

      {shown.length > 0 ? (
        <div className="grid items-start gap-6 sm:grid-cols-[repeat(auto-fill,minmax(17rem,1fr))]">
          {shown.map((ticket) => (
            <OneTicket
              key={ticket.actionId}
              ticket={ticket}
              decide={decide}
              undo={undo}
              onChange={(next) =>
                setShown((all) => all.map((one) => (one.actionId === next.actionId ? next : one)))
              }
            />
          ))}
        </div>
      ) : null}

      {settled.length > 0 ? (
        <section aria-labelledby="claude-past" className="space-y-1">
          <h2 id="claude-past" className="font-serif text-lg font-semibold tracking-tight">
            Lo último
          </h2>
          <ul className="divide-y divide-border/60">
            {settled.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-x-4 gap-y-0.5 py-2.5 text-sm sm:flex-row sm:items-baseline"
              >
                <span className="min-w-0 flex-1 text-pretty">
                  {item.href ? (
                    <Link
                      href={item.href}
                      className="underline-offset-4 outline-none hover:underline focus-visible:underline"
                    >
                      {item.title}
                    </Link>
                  ) : (
                    item.title
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'font-medium',
                      item.status === 'done' && 'text-success',
                      item.status === 'failed' && 'text-destructive',
                    )}
                  >
                    {statusWord(item.status)}
                  </span>
                  {' · '}
                  {item.when}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

const FAILED: Answer = { ok: false, message: 'Se cortó la conexión. Probá de nuevo.' }

function OneTicket({
  ticket,
  decide,
  undo,
  onChange,
}: {
  ticket: TexTicket
  decide: Decide
  undo: Undo
  onChange: (ticket: TexTicket) => void
}) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [busy, call] = useServerCall()

  const run = async (ask: () => Promise<Answer>) => {
    const answer = await call(ask, FAILED)
    if (answer.ok) {
      onChange(answer.ticket)
      if (answer.message) toast(answer.message)
    } else {
      toast.error(answer.message)
    }
  }

  return (
    <TicketPaper
      ticket={ticket}
      busy={busy}
      sending={busy && saving}
      onDecide={(approve) => {
        setSaving(approve)
        void run(() => decide(ticket.actionId, approve, ticket.version ?? 0))
      }}
      onUndo={() => run(() => undo(ticket.actionId))}
      onWhere={(href) => router.push(href)}
    />
  )
}
