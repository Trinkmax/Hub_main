'use client'

import { Check, X } from 'lucide-react'
import { useOptimistic, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { BranchTag } from '@/components/branches/branch-tag'
import { Button } from '@/components/ui/button'
import { reach } from '@/lib/actions/reach'
import { formatARS } from '@/lib/commissions/calculate'
import { extraChecks, type ManagerExtra } from '@/lib/commissions/event-extra'
import { setEventAdvertised } from '@/lib/commissions/event-extra-actions'
import { formatDayMonth, weekdayShort } from '@/lib/ticketing/dates'
import { cn } from '@/lib/utils'

/** Las que se ven de entrada: el resto, con un toque. */
const SHOWN = 5

/**
 * El extra de cada función, con las condiciones una por una: cuál se cumplió y cuál no. Lo ven igual quien cobra (Mis
 * números) y quien paga (el detalle de la gestora), para que la charla sea sobre el mismo papel. Quien carga la pauta la
 * puede marcar acá mismo: es donde se nota que falta.
 */
export function ExtraFunctions({
  tenantSlug,
  functions,
  rule,
  canAdvertise,
  own = false,
}: {
  tenantSlug: string
  functions: ManagerExtra[]
  /** Las condiciones del bar, en una frase. */
  rule: string | null
  canAdvertise: boolean
  /** Son los números de quien mira (Mis números). */
  own?: boolean
}) {
  const [all, setAll] = useState(false)
  if (functions.length === 0) return null
  const total = functions.reduce((sum, fn) => sum + fn.bonusCents, 0)
  const shown = all ? functions : functions.slice(0, SHOWN)

  return (
    <section
      aria-labelledby="extra-funciones"
      className="card-hairline overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-border/60 px-4 py-3">
        <div className="min-w-0">
          <h2 id="extra-funciones" className="font-serif text-lg font-semibold tracking-tight">
            Extra por función llena
          </h2>
          {rule ? <p className="mt-0.5 text-xs text-muted-foreground text-pretty">{rule}</p> : null}
        </div>
        <p className="shrink-0 font-mono text-sm font-semibold tabular-nums">
          {total > 0 ? formatARS(total) : 'Sin extra'}
        </p>
      </header>
      <ul className="divide-y divide-border/60">
        {shown.map((fn) => (
          <li key={fn.eventId}>
            <ExtraRow tenantSlug={tenantSlug} fn={fn} canAdvertise={canAdvertise} own={own} />
          </li>
        ))}
      </ul>
      {functions.length > SHOWN ? (
        <div className="border-t border-border/60 px-4 py-2 text-center">
          <Button
            type="button"
            variant="ghost"
            className="h-11 sm:h-8"
            onClick={() => setAll(!all)}
            aria-expanded={all}
          >
            {all ? 'Ver menos' : `Ver las ${functions.length} funciones`}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

function ExtraRow({
  tenantSlug,
  fn,
  canAdvertise,
  own,
}: {
  tenantSlug: string
  fn: ManagerExtra
  canAdvertise: boolean
  own: boolean
}) {
  const checks = extraChecks(fn, fn.past)
  return (
    <div className="space-y-1.5 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-sm">
          <span className="font-medium">{fn.title}</span>
          <span className="text-muted-foreground tabular-nums">
            {' '}
            · {weekdayShort(fn.date).toLowerCase()} {formatDayMonth(fn.date)} ·{' '}
            {own ? 'gestionaste' : 'gestionó'}{' '}
            {fn.guests === 1 ? '1 persona' : `${fn.guests} personas`}
          </span>
          <BranchTag branchId={fn.branchId} className="ml-1.5" />
        </p>
        <div className="shrink-0 text-right">
          <ExtraResult fn={fn} />
          {fn.paid ? <p className="text-[11px] text-muted-foreground">ya pagada</p> : null}
        </div>
      </div>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {checks.map((check) => (
          <li
            key={check.key}
            className={cn(
              'flex items-center gap-1 tabular-nums',
              check.ok ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {check.ok ? (
              <Check className="size-3.5 shrink-0 text-success" aria-hidden />
            ) : (
              <X className="size-3.5 shrink-0 text-destructive" aria-hidden />
            )}
            <span className="sr-only">{check.ok ? 'Se cumple: ' : 'No se cumple: '}</span>
            {check.key === 'ads' && canAdvertise ? (
              <AdsChoice tenantSlug={tenantSlug} fn={fn} />
            ) : (
              <span>
                {check.text}
                {check.hint ? <span className="text-muted-foreground"> ({check.hint})</span> : null}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function ExtraResult({ fn }: { fn: ManagerExtra }) {
  if (fn.bonusCents > 0) {
    return (
      <p className="font-mono text-sm font-semibold tabular-nums">+{formatARS(fn.bonusCents)}</p>
    )
  }
  // Por venir y con lo demás cumplido: lo que suma si se llena.
  if (!fn.past && fn.reason === 'not_full') {
    return (
      <p className="text-xs text-muted-foreground">
        Si se llena, <span className="font-mono tabular-nums">+{formatARS(fn.potentialCents)}</span>
      </p>
    )
  }
  return <p className="text-sm text-muted-foreground">Sin extra</p>
}

/** «¿Tuvo pauta?» Sí o No, y sin elegir mientras nadie lo dijo. */
function AdsChoice({ tenantSlug, fn }: { tenantSlug: string; fn: ManagerExtra }) {
  const [pending, startTransition] = useTransition()
  const [value, setValue] = useOptimistic(fn.advertised)

  function choose(next: boolean) {
    if (next === value) return
    startTransition(async () => {
      setValue(next)
      const result = await reach(
        setEventAdvertised(tenantSlug, { event_id: fn.eventId, advertised: next }),
      )
      if (result.ok) {
        toast.success(`${fn.title}, ${formatDayMonth(fn.date)}`, { description: result.message })
      } else {
        toast.error(result.message)
      }
    })
  }

  return (
    <fieldset disabled={pending} className="flex items-center gap-2">
      <legend className="sr-only">
        ¿{fn.title} del {formatDayMonth(fn.date)} {fn.past ? 'tuvo' : 'lleva'} pauta?
      </legend>
      <span aria-hidden>{fn.past ? '¿Tuvo pauta?' : '¿Lleva pauta?'}</span>
      <span className="inline-flex overflow-hidden rounded-lg border border-border">
        {(
          [
            [true, 'Sí'],
            [false, 'No'],
          ] as const
        ).map(([option, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={value === option}
            onClick={() => choose(option)}
            className={cn(
              'h-7 min-w-10 px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11 [&+&]:border-l [&+&]:border-border',
              value === option
                ? 'bg-foreground text-background'
                : 'bg-background text-muted-foreground hover:bg-secondary',
            )}
          >
            {label}
          </button>
        ))}
      </span>
    </fieldset>
  )
}
