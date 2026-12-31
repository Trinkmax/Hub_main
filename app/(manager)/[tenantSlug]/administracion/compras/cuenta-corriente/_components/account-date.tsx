'use client'

import { Check, ChevronDown } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { type AccountDatePick, longDay, shortDay } from '@/lib/accounting/supplier-accounts'
import { isRealIsoDay } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

/**
 * La fecha, adentro de la oración: «Al [30 de noviembre] les debías». Al tocarla, las que se piden siempre (hoy y los
 * últimos fines de mes), cada una con lo que se debía ese día, y abajo una fecha a mano.
 */
export function AccountDate({
  day,
  today,
  firstOn,
  picks,
  onPick,
}: {
  day: string
  today: string
  firstOn: string | null
  picks: readonly AccountDatePick[]
  onPick: (iso: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState(day)
  const valid = isRealIsoDay(typed) && typed <= today

  const pick = (iso: string) => {
    setOpen(false)
    onPick(iso)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setTyped(day)
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Fecha de la cuenta: ${longDay(day, today)}. Elegir otra.`}
          className="inline-flex h-9 items-center gap-1 rounded-full bg-secondary pr-2 pl-3 text-sm font-medium whitespace-nowrap text-foreground outline-none transition-colors hover:bg-primary hover:text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-primary data-[state=open]:text-primary-foreground motion-reduce:transition-none md:pointer-fine:h-7"
        >
          {longDay(day, today)}
          <ChevronDown aria-hidden className="size-3.5 opacity-70" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={12}
        className="w-[min(21.5rem,calc(100vw-2rem))] rounded-xl p-1.5"
      >
        <ul aria-label="Fechas de siempre">
          {picks.map((item) => {
            const active = item.iso === day
            return (
              <li key={item.iso}>
                <button
                  type="button"
                  aria-current={active ? 'date' : undefined}
                  onClick={() => pick(item.iso)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none md:pointer-fine:min-h-9"
                >
                  <Check
                    aria-hidden
                    className={cn('size-4 shrink-0 text-primary', !active && 'invisible')}
                  />
                  <span className="min-w-0 flex-1">
                    {item.label}
                    <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">
                      {shortDay(item.iso, today)}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">{formatCentsShort(item.cents)}</span>
                </button>
              </li>
            )
          })}
        </ul>
        <form
          className="mt-1.5 border-t border-border/70 px-2 pt-2.5 pb-1.5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            if (valid) pick(typed)
          }}
        >
          <label htmlFor={id} className="text-xs text-muted-foreground">
            Otra fecha
          </label>
          <div className="mt-1 flex items-center gap-2">
            <Input
              id={id}
              type="date"
              value={typed}
              min={firstOn ?? undefined}
              max={today}
              onChange={(event) => setTyped(event.target.value)}
              // El calendario del navegador sigue al tema del panel, no al de la compu.
              className="h-10 flex-1 text-base [color-scheme:light] md:text-sm md:pointer-fine:h-9 dark:[color-scheme:dark]"
            />
            <Button type="submit" size="sm" disabled={!valid} className="h-10 md:pointer-fine:h-9">
              Ver
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
