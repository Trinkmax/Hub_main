'use client'

import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useServerCall } from '@/components/claude/use-server-call'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { promoOpenTables } from '@/lib/promos/actions'
import { appliedWords, type OpenTable, openTablesQuestion } from '@/lib/promos/open-tables'
import type { Promo } from '@/lib/promos/types'

/** La promo y las mesas abiertas que cambiarían con ella. */
export type OpenTablesAsk = {
  promo: Pick<Promo, 'id' | 'name' | 'methods'>
  tables: OpenTable[]
  /** Lo que se acaba de hacer. `null` = lo pidieron desde el menú de la promo. */
  done: 'guardada' | 'prendida' | null
}

const OFFLINE = {
  ok: false as const,
  code: 'offline',
  message: 'No se cambió ninguna mesa: parece que no hay conexión. Probá de nuevo.',
}

/**
 * «¿También en las 42 mesas que ya pidieron?». Una mesa abierta se queda con la promo como estaba cuando pidió: llevarle la
 * corrección lo decide una persona, viendo cuánto cambia (31/12/2026, Año Nuevo).
 */
export function OpenTablesDialog({
  tenantSlug,
  ask,
  onClose,
}: {
  tenantSlug: string
  ask: OpenTablesAsk
  onClose: () => void
}) {
  const [busy, call] = useServerCall()
  const question = openTablesQuestion(ask.promo, ask.tables)
  if (!question) return null

  const apply = async () => {
    const result = await call(() => promoOpenTables(tenantSlug, ask.promo.id, true), OFFLINE)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    const words = appliedWords(result.data)
    toast.success(words.title, { description: words.description ?? undefined })
    onClose()
  }
  const leave = () => {
    if (busy) return
    if (ask.done) {
      toast('Quedaron como estaban', {
        description: 'Para llevarla después: «⋯» › «Llevar a las mesas abiertas».',
      })
    }
    onClose()
  }

  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : leave())}>
      <AlertDialogContent data-testid="promo-open-tables">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-serif text-xl tracking-tight text-balance">
            {question.title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-pretty">
            {ask.done ? `${ask.promo.name}: ${ask.done}. ` : null}
            {question.why}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-sm">
          {question.amount ? (
            <span className="font-serif text-3xl font-semibold tracking-tight tabular-nums">
              {question.amount}
            </span>
          ) : null}
          <span className="text-pretty">{question.words}</span>
        </p>

        {question.notes.length > 0 ? (
          <ul className="space-y-1.5 border-t border-border/60 pt-3 text-sm">
            {question.notes.map((note) => (
              <li key={note.what} className="text-muted-foreground text-pretty">
                <span className="font-medium text-foreground">{note.who}</span> {note.what}
              </li>
            ))}
          </ul>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} className="h-11">
            {question.no}
          </AlertDialogCancel>
          <Button
            type="button"
            className="h-11"
            onClick={apply}
            disabled={busy}
            data-testid="promo-open-tables-yes"
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {question.yes}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
