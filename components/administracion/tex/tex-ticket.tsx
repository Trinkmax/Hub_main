'use client'

import { useEffect, useState } from 'react'
import type { TexTicket as Ticket } from '@/lib/tex/protocol'
import { useTex } from './tex-provider'
import { TicketPaper } from './ticket-paper'

/** El tique de Tex, en la charla: lo que toca la persona sigue la conversación. */
export function TexTicket({ ticket }: { ticket: Ticket }) {
  const { decide, undo, showWhere, busy } = useTex()
  // Entre el toque y la respuesta: el botón muestra que está en eso.
  const [sending, setSending] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: cualquier cambio del tique o de la charla lo termina.
  useEffect(() => {
    if (!busy) setSending(false)
  }, [busy, ticket.status])

  return (
    <TicketPaper
      ticket={ticket}
      busy={busy}
      sending={sending}
      onDecide={(approve) => {
        if (approve) setSending(true)
        decide([{ actionId: ticket.actionId, approve, version: ticket.version ?? 0 }])
      }}
      onUndo={() => undo(ticket.actionId)}
      onWhere={showWhere}
      className="mx-1"
    />
  )
}
