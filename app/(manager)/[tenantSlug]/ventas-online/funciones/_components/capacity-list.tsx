'use client'

import {
  CalendarPlus,
  Loader2,
  Megaphone,
  Minus,
  Pencil,
  Plus,
  TriangleAlert,
  Users,
} from 'lucide-react'
import Link from 'next/link'
import {
  type CSSProperties,
  type FormEvent,
  useId,
  useOptimistic,
  useState,
  useTransition,
} from 'react'
import { toast } from 'sonner'
import { BranchTag } from '@/components/branches/branch-tag'
import { ElsewhereNote } from '@/components/branches/elsewhere-note'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { reach } from '@/lib/actions/reach'
import { extraLine } from '@/lib/commissions/event-extra'
import { setEventAdvertised } from '@/lib/commissions/event-extra-actions'
import { eventInk } from '@/lib/salon/event-ink'
import { setFunctionCapacity, setFunctionSales, setFunctionShowLeft } from '@/lib/ticketing/actions'
import { availabilityLabel } from '@/lib/ticketing/availability'
import {
  type CapacityTone,
  capacityBelowReserved,
  capacityPercent,
  capacityView,
  FUNCTION_CAPACITY_MAX,
  filmsOf,
  groupByMonth,
  parseCapacityDraft,
  parseShowLeftDraft,
} from '@/lib/ticketing/capacity'
import { formatShortDate } from '@/lib/ticketing/dates'
import type { BranchCount, CapacityFunction } from '@/lib/ticketing/queries'
import { cn } from '@/lib/utils'
import { RetryButton } from '../../_components/retry-button'

export type CapacityResult = { ok: true; functions: CapacityFunction[] } | { ok: false }

const TONE_CLASS: Record<CapacityTone, string> = {
  open: 'text-muted-foreground',
  last: 'font-medium text-warning-text',
  full: 'font-medium text-destructive',
  over: 'font-medium text-destructive',
}

/**
 * Las funciones que vienen, mes por mes, con su cupo a un toque y el interruptor de su venta.
 * Arriba, una película por chip para ver solo esa (`?pelicula=`). Cada cambio se guarda solo y
 * la página se vuelve a pedir con los números nuevos.
 */
export function CapacityList({
  tenantSlug,
  result,
  elsewhere = [],
  film,
  canAdvertise = false,
}: {
  tenantSlug: string
  result: CapacityResult
  /** Cuántas funciones vienen en las otras sucursales, si en la que se mira no hay. */
  elsewhere?: BranchCount[]
  /** El slug de la película elegida en los chips, si hay. */
  film: string | null
  /** Puede decir si una fecha tuvo pauta (permiso `event_results`). */
  canAdvertise?: boolean
}) {
  if (!result.ok) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="No pudimos cargar las funciones"
        description="Suele ser algo de un momento. Probá de nuevo."
        action={<RetryButton />}
        className="py-10"
      />
    )
  }

  if (result.functions.length === 0) {
    return (
      <div className="space-y-4">
        <ElsewhereNote counts={elsewhere} one="función por venir" many="funciones por venir" />
        <EmptyState
          icon={Users}
          title={elsewhere.length > 0 ? 'Acá no hay funciones' : 'No hay funciones por delante'}
          description="Cuando una película tenga fechas en el calendario, aparecen acá con su cupo."
          action={
            <Button asChild variant="outline" className="h-11 sm:h-9">
              <Link href={`/${tenantSlug}/eventos/programados`}>
                <CalendarPlus className="size-4" aria-hidden />
                Ir al calendario
              </Link>
            </Button>
          }
          className="py-10"
        />
      </div>
    )
  }

  const films = filmsOf(result.functions)
  const chosen = films.find((f) => f.slug === film) ?? null
  const shown = chosen ? result.functions.filter((fn) => fn.slug === chosen.slug) : result.functions
  const base = `/${tenantSlug}/ventas-online/funciones`

  return (
    <div className="space-y-4">
      {films.length > 1 ? (
        <nav aria-label="Ver por película" className="-mx-1 flex flex-wrap gap-2 px-1">
          <FilmChip href={base} active={!chosen}>
            Todas
            <span className="tabular-nums opacity-70">{result.functions.length}</span>
          </FilmChip>
          {films.map((f) => (
            <FilmChip
              key={f.slug}
              href={`${base}?pelicula=${encodeURIComponent(f.slug)}`}
              active={chosen?.slug === f.slug}
            >
              {f.title}
              <span className="tabular-nums opacity-70">{f.count}</span>
            </FilmChip>
          ))}
        </nav>
      ) : null}

      {groupByMonth(shown).map((month) => {
        const headingId = `mes-${month.key}`
        return (
          <section
            key={month.key}
            aria-labelledby={headingId}
            className="card-hairline overflow-hidden rounded-xl border bg-card"
          >
            <header className="flex items-baseline justify-between gap-4 border-b border-border/60 px-4 py-3 sm:px-5">
              <h2 id={headingId} className="font-serif text-lg font-semibold tracking-tight">
                {month.title}
              </h2>
              <p className="text-sm text-muted-foreground tabular-nums">
                {month.functions.length === 1 ? '1 función' : `${month.functions.length} funciones`}
              </p>
            </header>
            <ul className="divide-y divide-border/60">
              {month.functions.map((fn) => (
                <li key={fn.eventId}>
                  <FunctionRow tenantSlug={tenantSlug} fn={fn} canAdvertise={canAdvertise} />
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function FilmChip({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors sm:h-9',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-card/40 text-muted-foreground hover:bg-secondary',
      )}
    >
      {children}
    </Link>
  )
}

/** «Hay 48 reservados y 2 pagando ahora.» / «Todavía no hay reservas.» */
function reservedHint(fn: Pick<CapacityFunction, 'reserved' | 'paying'>): string {
  const paying = fn.paying > 0 ? ` y ${fn.paying} pagando ahora` : ''
  if (fn.reserved === 0) {
    return fn.paying > 0
      ? `Todavía no hay reservas, y ${fn.paying} están pagando ahora.`
      : 'Todavía no hay reservas.'
  }
  const reserved = fn.reserved === 1 ? 'Hay 1 reservado' : `Hay ${fn.reserved} reservados`
  return `${reserved}${paying}.`
}

/** «Sáb 15 nov · 20:30» */
function whenLabel(fn: Pick<CapacityFunction, 'date' | 'time'>): string {
  return `${formatShortDate(fn.date)} · ${fn.time}`
}

/**
 * Una función: cuándo, qué película, la barrita de lo reservado con la tinta de la película, y a
 * la derecha el interruptor de su venta, el cupo (se toca para cambiarlo) y «Avisar» cuántos
 * quedan. Mirando «Todas», la sucursal al final de la primera línea: el cupo es de esa sala. En el
 * celular los tres controles bajan a su propia fila, así la fecha no se aprieta.
 *
 * Con la venta frenada o «Avisar» prendido, la fila dice qué ve la gente en la cartelera. Los
 * interruptores cambian al toque y, si no se pudo guardar, vuelven solos a como estaban.
 *
 * Si el extra de quien reserva tiene condiciones, la última línea dice cómo viene (la ven las dos
 * partes: quien paga y quien cobra) y quien carga la pauta la marca con el cuarto control.
 */
function FunctionRow({
  tenantSlug,
  fn,
  canAdvertise,
}: {
  tenantSlug: string
  fn: CapacityFunction
  canAdvertise: boolean
}) {
  const [pending, startTransition] = useTransition()
  const [paused, setPaused] = useOptimistic(fn.paused)
  const view = capacityView(fn)
  const ink = eventInk(fn.accent)
  // Frenada y con lugar: lo que cambia para la gente. Una agotada sigue diciendo «Agotado».
  const frozen = paused && fn.left > 0
  // «Avisar» prendido y a la venta: la cartelera dice el número configurado (o el real).
  const announced = fn.showLeft && !paused && fn.left > 0
  const extra = fn.extra ? extraLine(fn.extra) : null

  function setSales(onSale: boolean) {
    startTransition(async () => {
      setPaused(!onSale)
      const result = await reach(
        setFunctionSales(tenantSlug, { event_id: fn.eventId, paused: !onSale }),
      )
      if (result.ok) {
        toast.success(`${fn.title}, ${whenLabel(fn)}`, { description: result.message })
      } else {
        toast.error(result.message)
      }
    })
  }

  return (
    <div
      style={ink ? ({ '--ev-l': ink.light, '--ev-d': ink.dark } as CSSProperties) : undefined}
      className="ev-ink flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5 px-4 py-3.5 sm:gap-x-4 sm:px-5"
    >
      <div className="min-w-[12rem] flex-1 space-y-1.5">
        <div>
          <p className="flex min-w-0 items-center gap-2 text-sm font-semibold tabular-nums">
            <span className="truncate">{whenLabel(fn)}</span>
            <BranchTag branchId={fn.branchId} />
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-(--ev)" />
            <span className="truncate">{fn.title}</span>
            {fn.published ? null : (
              <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px] font-medium uppercase leading-4 tracking-wide">
                Apagada
              </span>
            )}
            {paused ? (
              <span className="shrink-0 rounded-full border border-warning-text/40 px-1.5 text-[10px] font-medium uppercase leading-4 tracking-wide text-warning-text">
                Frenada
              </span>
            ) : null}
          </p>
        </div>
        <div className="flex max-w-sm items-center gap-2.5">
          <div aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                'h-full rounded-full',
                view.tone === 'full' || view.tone === 'over' ? 'bg-destructive' : 'bg-(--ev)',
                frozen && 'opacity-45',
              )}
              style={{ width: `${capacityPercent(fn)}%` }}
            />
          </div>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            <span className="font-medium text-foreground">{fn.reserved}</span> reservados
          </span>
        </div>
        <p className={cn('text-xs tabular-nums', TONE_CLASS[view.tone])}>
          {view.label}
          {frozen ? (
            <span className="font-normal text-muted-foreground">
              {' '}
              · en la cartelera dice «Agotado»
            </span>
          ) : announced ? (
            <span className="font-normal text-muted-foreground">
              {' '}
              · en la cartelera dice «
              {availabilityLabel({
                left: fn.left,
                state: 'last',
                ...(fn.shownLeft !== undefined ? { shownLeft: fn.shownLeft } : {}),
              })}
              »
            </span>
          ) : null}
        </p>
        {extra ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <Megaphone className="size-3 shrink-0" aria-hidden />
            {extra}
          </p>
        ) : null}
      </div>

      <div className="ml-auto flex w-full shrink-0 items-start gap-1.5 sm:w-auto sm:gap-2">
        <SalesSwitch fn={fn} onSale={!paused} pending={pending} onChange={setSales} />
        <CapacityEditor tenantSlug={tenantSlug} fn={fn} />
        <AnnounceEditor tenantSlug={tenantSlug} fn={fn} />
        {canAdvertise && fn.extra?.requiresAds ? (
          <AdsSwitch
            tenantSlug={tenantSlug}
            eventId={fn.eventId}
            advertised={fn.extra.advertised === true}
            label={`${fn.title}, ${whenLabel(fn)}`}
          />
        ) : null}
      </div>
    </div>
  )
}

/**
 * «Avisar»: permite activar el cartel «¡Quedan X lugares! Reservá antes que se agoten!!» y elegir
 * el número X con el que arranca. A medida que entran ventas, ese número se va restando solo
 * (quedando en un mínimo fijo de 2 lugares mientras siga habiendo cupo real en el salón).
 */
function AnnounceEditor({ tenantSlug, fn }: { tenantSlug: string; fn: CapacityFunction }) {
  const ids = useId()
  const [open, setOpen] = useState(false)
  const currentShown = fn.shownLeft ?? (fn.left > 0 ? Math.min(fn.left, 10) : 10)
  const [draft, setDraft] = useState(String(currentShown))
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const inputId = `${ids}-avisar-x`
  const hintId = `${ids}-avisar-ayuda`
  const errorId = `${ids}-avisar-error`
  const parsed = parseShowLeftDraft(draft)
  const displayCount = fn.shownLeft ?? fn.left

  function onOpenChange(next: boolean) {
    if (pending) return
    if (next) {
      setDraft(String(fn.shownLeft ?? (fn.left > 0 ? Math.min(fn.left, 10) : 10)))
      setError(null)
    }
    setOpen(next)
  }

  function step(delta: number) {
    const current = parsed.ok ? parsed.count : currentShown
    const next = Math.min(FUNCTION_CAPACITY_MAX, Math.max(1, current + delta))
    setDraft(String(next))
    setError(null)
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    setError(null)
    startTransition(async () => {
      const result = await reach(
        setFunctionShowLeft(tenantSlug, {
          event_id: fn.eventId,
          show: true,
          count: parsed.count,
        }),
      )
      if (result.ok) {
        setOpen(false)
        toast.success(`${fn.title}, ${whenLabel(fn)}`, { description: result.message })
      } else {
        setError(result.message)
      }
    })
  }

  function turnOff() {
    setError(null)
    startTransition(async () => {
      const result = await reach(
        setFunctionShowLeft(tenantSlug, {
          event_id: fn.eventId,
          show: false,
        }),
      )
      if (result.ok) {
        setOpen(false)
        toast.success(`${fn.title}, ${whenLabel(fn)}`, { description: result.message })
      } else {
        setError(result.message)
      }
    })
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'group flex h-14 min-w-0 flex-1 flex-col items-center justify-center rounded-lg border px-1.5 sm:min-w-[4.75rem] sm:flex-none sm:px-3 transition-[transform,background-color] duration-150 ease-out hover:bg-secondary active:scale-[0.97] sm:h-12',
            fn.showLeft ? 'border-primary/40 bg-primary/5' : 'border-border bg-background',
          )}
          aria-label={`Avisar cuántos lugares quedan de ${fn.title}, ${whenLabel(fn)}: ${fn.showLeft ? `${displayCount} lugares` : 'apagado'}. Configurar`}
        >
          <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Avisar
          </span>
          <span className="flex items-center gap-1.5 font-mono text-lg font-semibold leading-tight tabular-nums">
            {fn.showLeft ? displayCount : 'No'}
            <Pencil
              className="size-3 text-muted-foreground transition-colors group-hover:text-foreground"
              aria-hidden
            />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(21rem,calc(100vw-2rem))] p-4">
        <form onSubmit={save} className="space-y-3">
          <div>
            <p className="font-serif text-base font-semibold leading-tight">{fn.title}</p>
            <p className="text-xs text-muted-foreground tabular-nums">{whenLabel(fn)}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={inputId}>¿Cuántos lugares querés que diga que quedan?</Label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0 sm:size-9"
                onClick={() => step(-1)}
                disabled={pending || (parsed.ok && parsed.count <= 1)}
                aria-label="Uno menos"
              >
                <Minus className="size-4" aria-hidden />
              </Button>
              <Input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={FUNCTION_CAPACITY_MAX}
                step={1}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setError(null)
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                disabled={pending}
                className="h-11 min-w-0 flex-1 text-center font-mono text-lg font-semibold tabular-nums sm:h-9"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0 sm:size-9"
                onClick={() => step(1)}
                disabled={pending || (parsed.ok && parsed.count >= FUNCTION_CAPACITY_MAX)}
                aria-label="Uno más"
              >
                <Plus className="size-4" aria-hidden />
              </Button>
            </div>
            <p id={hintId} className="text-xs text-muted-foreground tabular-nums">
              Muestra «¡Quedan {parsed.ok ? parsed.count : 'X'} lugares! Reservá antes que se
              agoten!!» y se van restando solos a medida que se venden.
            </p>
            {error ? (
              <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <Button type="submit" className="h-11 w-full sm:h-9" disabled={pending}>
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {pending ? 'Guardando…' : fn.showLeft ? 'Guardar número' : 'Activar aviso'}
            </Button>
            {fn.showLeft ? (
              <Button
                type="button"
                variant="ghost"
                className="h-11 w-full text-muted-foreground sm:h-9"
                onClick={turnOff}
                disabled={pending}
              >
                Dejar de avisar
              </Button>
            ) : null}
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/**
 * La venta online de esa fecha, a un toque (pedido de Nacho Badra, 26/11/2026: frenar las fechas
 * lejanas para llenar primero la próxima). Apagado, la fecha sigue en la cartelera como
 * «Agotado» y no se puede comprar; lo que se carga a mano entra igual.
 */
function SalesSwitch({
  fn,
  onSale,
  pending,
  onChange,
}: {
  fn: CapacityFunction
  onSale: boolean
  pending: boolean
  onChange: (onSale: boolean) => void
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: el control es el Switch de adentro (un botón de Radix)
    <label className="flex h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-border bg-background px-1.5 sm:min-w-[4.75rem] sm:flex-none sm:px-3 transition-colors hover:bg-secondary sm:h-12">
      <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
        Venta
      </span>
      <Switch
        checked={onSale}
        onCheckedChange={onChange}
        disabled={pending}
        aria-label={`Venta online de ${fn.title}, ${whenLabel(fn)}: ${onSale ? 'prendida' : 'frenada'}`}
      />
    </label>
  )
}

/**
 * ¿Esta fecha lleva pauta? (pedido de Nacho Badra, 02/12/2026). Sin pauta, quien reserva no cobra el
 * extra por función llena. Cargar el gasto en «Cómo nos fue» la prende sola.
 */
function AdsSwitch({
  tenantSlug,
  eventId,
  advertised,
  label,
}: {
  tenantSlug: string
  eventId: string
  advertised: boolean
  label: string
}) {
  const [pending, startTransition] = useTransition()
  const [on, setOn] = useOptimistic(advertised)

  function change(next: boolean) {
    startTransition(async () => {
      setOn(next)
      const result = await reach(
        setEventAdvertised(tenantSlug, { event_id: eventId, advertised: next }),
      )
      if (result.ok) toast.success(label, { description: result.message })
      else toast.error(result.message)
    })
  }

  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: el control es el Switch de adentro (un botón de Radix)
    <label className="flex h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-border bg-background px-1.5 sm:min-w-[4.75rem] sm:flex-none sm:px-3 transition-colors hover:bg-secondary sm:h-12">
      <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
        Pauta
      </span>
      <Switch
        checked={on}
        onCheckedChange={change}
        disabled={pending}
        aria-label={`Pauta de ${label}: ${on ? 'sí' : 'no'}`}
      />
    </label>
  )
}

/**
 * El cupo, a un toque: un popover con el número, menos y más, y Guardar. No baja de lo
 * reservado (lo dice antes de mandar, y la action lo vuelve a mirar).
 */
function CapacityEditor({ tenantSlug, fn }: { tenantSlug: string; fn: CapacityFunction }) {
  const ids = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(String(fn.capacity))
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const inputId = `${ids}-cupo`
  const hintId = `${ids}-ayuda`
  const errorId = `${ids}-error`
  const min = Math.max(1, fn.reserved)
  const parsed = parseCapacityDraft(draft)
  const dirty = !parsed.ok || parsed.capacity !== fn.capacity

  function onOpenChange(next: boolean) {
    if (pending) return
    if (next) {
      setDraft(String(fn.capacity))
      setError(null)
    }
    setOpen(next)
  }

  function step(delta: number) {
    const current = parsed.ok ? parsed.capacity : fn.capacity
    const next = Math.min(FUNCTION_CAPACITY_MAX, Math.max(min, current + delta))
    setDraft(String(next))
    setError(null)
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }
    const below = capacityBelowReserved(parsed.capacity, fn.reserved)
    if (below) {
      setError(below)
      return
    }
    setError(null)
    startTransition(async () => {
      const result = await reach(
        setFunctionCapacity(tenantSlug, {
          event_id: fn.eventId,
          capacity: parsed.capacity,
        }),
      )
      if (result.ok) {
        setOpen(false)
        toast.success(`${fn.title}, ${whenLabel(fn)}`, { description: result.message })
      } else {
        setError(result.message)
      }
    })
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="group flex h-14 min-w-0 flex-1 flex-col items-center justify-center rounded-lg border border-border bg-background px-1.5 sm:min-w-[4.75rem] sm:flex-none sm:px-3 transition-[transform,background-color] duration-150 ease-out hover:bg-secondary active:scale-[0.97] sm:h-12"
          aria-label={`Cupo de ${fn.title}, ${whenLabel(fn)}: ${fn.capacity}. Cambiar`}
        >
          <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Cupo
          </span>
          <span className="flex items-center gap-1.5 font-mono text-lg font-semibold leading-tight tabular-nums">
            {fn.capacity}
            <Pencil
              className="size-3 text-muted-foreground transition-colors group-hover:text-foreground"
              aria-hidden
            />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-4">
        <form onSubmit={save} className="space-y-3">
          <div>
            <p className="font-serif text-base font-semibold leading-tight">{fn.title}</p>
            <p className="text-xs text-muted-foreground tabular-nums">{whenLabel(fn)}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={inputId}>¿Cuántas personas entran?</Label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0 sm:size-9"
                onClick={() => step(-1)}
                disabled={pending || (parsed.ok && parsed.capacity <= min)}
                aria-label="Uno menos"
              >
                <Minus className="size-4" aria-hidden />
              </Button>
              <Input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={min}
                max={FUNCTION_CAPACITY_MAX}
                step={1}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setError(null)
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                disabled={pending}
                className="h-11 min-w-0 flex-1 text-center font-mono text-lg font-semibold tabular-nums sm:h-9"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0 sm:size-9"
                onClick={() => step(1)}
                disabled={pending || (parsed.ok && parsed.capacity >= FUNCTION_CAPACITY_MAX)}
                aria-label="Uno más"
              >
                <Plus className="size-4" aria-hidden />
              </Button>
            </div>
            <p id={hintId} className="text-xs text-muted-foreground tabular-nums">
              {reservedHint(fn)} La cartelera se actualiza sola.
            </p>
            {error ? (
              <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <Button type="submit" className="h-11 w-full sm:h-9" disabled={pending || !dirty}>
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {pending ? 'Guardando…' : 'Guardar'}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
