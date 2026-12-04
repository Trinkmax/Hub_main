'use client'

import { formatInTimeZone } from 'date-fns-tz'
import { Check } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { SeenReport } from '@/lib/tutorials/audience'
import type { Tutorial } from '@/lib/tutorials/types'

/** «04/12», en el reloj del bar. */
const day = (iso: string) => formatInTimeZone(new Date(iso), 'America/Argentina/Cordoba', 'dd/MM')

/** Quién vio un tutorial y quién falta, con el link a mano para mandárselo a los que faltan. */
export function SeenDialog({
  tutorial,
  report,
  shareUrl,
  onClose,
}: {
  tutorial: Tutorial
  report: SeenReport
  shareUrl: string
  onClose: () => void
}) {
  const { done, missing, others } = report
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="font-serif text-xl leading-tight text-balance">
            {tutorial.title}
          </DialogTitle>
          <DialogDescription>
            {missing.length === 0
              ? 'Lo vieron todos los que lo tienen que ver.'
              : missing.length === 1
                ? 'Falta una persona.'
                : `Faltan ${missing.length} personas.`}
          </DialogDescription>
        </DialogHeader>

        {missing.length > 0 ? (
          <section aria-labelledby="faltan" className="space-y-2">
            <h3 id="faltan" className="text-sm font-semibold">
              Faltan
            </h3>
            <ul className="divide-y divide-border/60">
              {missing.map((person) => (
                <li
                  key={person.userId}
                  className="flex min-h-10 items-center justify-between gap-3 py-1.5 text-sm"
                >
                  <span className="truncate">{person.name}</span>
                  {person.view ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      Lo empezó el {day(person.view.openedAt)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            <CopyButton
              value={shareUrl}
              label="Copiar el link para mandárselo"
              copiedLabel="¡Copiado!"
              size="default"
              className="h-11 w-full"
            />
          </section>
        ) : null}

        {done.length > 0 ? (
          <section aria-labelledby="lo-vieron" className="space-y-2">
            <h3 id="lo-vieron" className="text-sm font-semibold">
              Lo vieron
            </h3>
            <ul className="divide-y divide-border/60">
              {done.map((person) => (
                <li
                  key={person.userId}
                  className="flex min-h-10 items-center justify-between gap-3 py-1.5 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Check aria-hidden className="size-4 shrink-0 text-success" />
                    <span className="truncate">{person.name}</span>
                  </span>
                  {person.view.finishedAt ? (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {day(person.view.finishedAt)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {others.length > 0 ? (
          <p className="text-xs text-muted-foreground text-pretty">
            También lo {others.length === 1 ? 'vio' : 'vieron'}{' '}
            {others.map((person) => person.name).join(', ')}.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
