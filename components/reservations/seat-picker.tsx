'use client'

import { Armchair, PencilLine, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { normalizeText, splitTableLabel, toggleTableInLabel } from '@/lib/salon/operativo'
import {
  hasUnknownTable,
  OPEN_TABLE_LABEL,
  type SeatDraft,
  type SeatingPlan,
  type SeatingReservation,
  seatOptions,
  seatsOfLabel,
} from '@/lib/salon/seating'
import { TABLE_LABEL_MAX } from '@/lib/salon/types'
import { cn } from '@/lib/utils'

const HEADING = 'text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground'
const PILL =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-[background-color,color,border-color] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60'
const LINK =
  'inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:underline disabled:opacity-60'
const ON = 'border-foreground bg-foreground text-background'
const OFF = 'border-border/70 bg-card hover:bg-(--cream-tint)'

/**
 * Dónde se sientan los que llegaron: el sector y, adentro, sus mesas libres.
 *
 * Pedido de los socios (04/12/2026): no hay que escribir el número. Se toca «Terraza» y aparecen solo las mesas de la
 * terraza que están libres; se toca la mesa y listo. Para un grupo grande se tocan varias. Las tomadas no estorban: se
 * ven con un toque, porque a veces se comparte una mesa o la cuenta quedó abierta.
 *
 * Todo es opcional (se puede marcar «Llegó» y ubicar después). Escribir a mano queda para lo que no está en el plano.
 * Sin plano, o si no se pudo leer, es el campo de siempre.
 */
export function SeatPicker({
  plan,
  value,
  onChange,
  reservations,
  reservationId,
  guests,
  disabled = false,
  onSubmit,
}: {
  /** `undefined` = cargando; `null` = no se pudo leer. */
  plan: SeatingPlan | null | undefined
  value: SeatDraft
  onChange: (next: SeatDraft) => void
  /** Las reservas de la noche, en vivo: quién está sentado en cada mesa. */
  reservations: readonly SeatingReservation[]
  reservationId: string
  guests: number
  disabled?: boolean
  onSubmit?: () => void
}) {
  const sectors = plan?.sectors ?? []
  const [showTaken, setShowTaken] = useState(false)
  const [typing, setTyping] = useState(false)
  // Cambiar de sector y volver no pierde la mesa que ya se había tocado.
  const remembered = useRef(new Map<string, string>())

  const boards = useMemo(
    () =>
      new Map(
        (plan?.sectors ?? []).map((s) => [s.id, seatOptions(s, reservations, reservationId)]),
      ),
    [plan, reservations, reservationId],
  )
  const picked = splitTableLabel(value.label)
  const sector = sectors.find((s) => s.id === value.sectorId) ?? null
  const options = sector ? (boards.get(sector.id) ?? []) : []
  const isPicked = (label: string) => picked.includes(normalizeText(label))
  const takenCount = options.filter((o) => o.takenBy && !isPicked(o.label)).length
  const shown = options.filter((o) => showTaken || !o.takenBy || isPicked(o.label))
  const conflicts = [...boards.values()].flat().filter((o) => o.takenBy && isPicked(o.label))
  const byHand = typing || hasUnknownTable(sectors, value.label)
  const seats = seatsOfLabel(sectors, value.label)
  // Con su propia cuenta abierta, cambiar de mesa la lleva con ellos: a una ocupada no puede ir.
  const ownAccount = sectors.some((s) =>
    s.tables.some((t) => t.openReservationId === reservationId),
  )

  const pickSector = (id: string) => {
    if (id === value.sectorId) return
    if (value.sectorId) remembered.current.set(value.sectorId, value.label)
    setShowTaken(false)
    setTyping(false)
    onChange({ sectorId: id, label: remembered.current.get(id) ?? '' })
  }

  if (plan === undefined) {
    return (
      <div aria-busy className="space-y-2">
        <p className={HEADING}>¿Dónde se sientan?</p>
        <div className="flex flex-wrap gap-1.5">
          {['w-24', 'w-20', 'w-28', 'w-24', 'w-32'].map((w, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: esqueletos fijos
            <Skeleton key={i} className={cn('h-11 rounded-full', w)} />
          ))}
        </div>
      </div>
    )
  }

  if (sectors.length === 0) {
    return (
      <div className="space-y-2">
        <p className={HEADING}>
          ¿A qué mesa van?{' '}
          <span className="normal-case tracking-normal text-muted-foreground/80">(opcional)</span>
        </p>
        <TableInput
          id={`mesa-${reservationId}`}
          value={value.label}
          onChange={(label) => onChange({ ...value, label })}
          disabled={disabled}
          onSubmit={onSubmit}
        />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <fieldset className="min-w-0" disabled={disabled}>
        <legend className={cn(HEADING, 'mb-2')}>
          ¿Dónde se sientan?{' '}
          <span className="normal-case tracking-normal text-muted-foreground/80">(opcional)</span>
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {sectors.map((s) => {
            const free = (boards.get(s.id) ?? []).filter((o) => !o.takenBy).length
            const on = s.id === value.sectorId
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                aria-label={`${s.name}, ${free === 1 ? '1 mesa libre' : `${free} mesas libres`}`}
                onClick={() => pickSector(s.id)}
                className={cn(PILL, on ? ON : OFF)}
              >
                {s.name}
                <span
                  aria-hidden
                  className={cn(
                    'font-mono text-xs font-normal tabular-nums',
                    on ? 'text-background/70' : 'text-muted-foreground',
                  )}
                >
                  {free}
                </span>
              </button>
            )
          })}
        </div>
      </fieldset>

      {sector ? (
        <fieldset className="min-w-0" disabled={disabled}>
          <legend className={cn(HEADING, 'mb-2')}>
            {showTaken ? 'Mesas' : 'Mesas libres'} en {sector.name}
          </legend>
          {shown.length > 0 ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(3.75rem,1fr))] gap-1.5">
              {shown.map((o) => {
                const on = isPicked(o.label)
                return (
                  <button
                    key={o.label}
                    type="button"
                    aria-pressed={on}
                    aria-label={`Mesa ${o.label}, ${o.seats} ${o.seats === 1 ? 'lugar' : 'lugares'}${
                      o.takenBy
                        ? o.takenBy === OPEN_TABLE_LABEL
                          ? ', con la cuenta abierta'
                          : `, la tiene ${o.takenBy}`
                        : ''
                    }`}
                    onClick={() =>
                      onChange({
                        ...value,
                        label: toggleTableInLabel(value.label || null, o.label),
                      })
                    }
                    className={cn(
                      'flex h-14 min-w-0 flex-col items-center justify-center rounded-xl border px-1 transition-[background-color,color,border-color] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
                      on ? ON : o.takenBy ? 'border-dashed border-border bg-secondary/50' : OFF,
                    )}
                  >
                    <span
                      className={cn(
                        'max-w-full truncate font-mono text-lg font-semibold leading-none tabular-nums',
                        o.takenBy && !on && 'text-muted-foreground',
                      )}
                    >
                      {o.label}
                    </span>
                    <span
                      className={cn(
                        'mt-1 max-w-full truncate text-[11px] leading-none',
                        on ? 'text-background/70' : 'text-muted-foreground',
                      )}
                    >
                      {o.takenBy
                        ? o.takenBy.split(' ')[0]
                        : o.seats > 0
                          ? `${o.seats} lug.`
                          : 'libre'}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="rounded-xl bg-secondary/60 px-3 py-3 text-sm text-muted-foreground">
              No queda ninguna mesa libre en {sector.name}.
            </p>
          )}
        </fieldset>
      ) : null}

      {conflicts.length > 0 ? (
        <p className="text-sm text-warning-text" role="status">
          {conflicts
            .map((c) =>
              c.takenBy === OPEN_TABLE_LABEL
                ? `La ${c.label} tiene la cuenta abierta.`
                : `La ${c.label} la tiene ${c.takenBy}.`,
            )
            .join(' ')}{' '}
          {ownAccount && conflicts.some((c) => c.takenBy === OPEN_TABLE_LABEL)
            ? 'Elegí otra, o cobrala o liberala primero.'
            : 'Se guarda igual.'}
        </p>
      ) : seats > 0 && seats < guests ? (
        <p className="text-sm text-muted-foreground" role="status">
          {picked.length === 1 ? 'Esa mesa es' : 'Esas mesas son'} para {seats}. Si juntan mesas,
          tocá las otras también.
        </p>
      ) : null}

      {byHand ? (
        <TableInput
          id={`mesa-${reservationId}`}
          value={value.label}
          onChange={(label) => onChange({ ...value, label })}
          disabled={disabled}
          onSubmit={onSubmit}
          autoFocus={typing}
        />
      ) : null}

      {!byHand || takenCount > 0 || showTaken ? (
        <div className="-mt-2 flex flex-wrap items-center justify-between gap-x-4">
          {takenCount > 0 || showTaken ? (
            <button type="button" onClick={() => setShowTaken((v) => !v)} className={LINK}>
              {showTaken
                ? 'Ver solo las libres'
                : takenCount === 1
                  ? 'Ver 1 ocupada'
                  : `Ver ${takenCount} ocupadas`}
            </button>
          ) : null}
          {byHand ? null : (
            <button
              type="button"
              disabled={disabled}
              onClick={() => setTyping(true)}
              className={LINK}
            >
              <PencilLine className="size-3.5" aria-hidden />
              Escribir otra
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

/** La mesa a mano: texto libre corto («12+13», «Barra»), con un toque para borrarla. */
function TableInput({
  id,
  value,
  onChange,
  disabled,
  onSubmit,
  autoFocus = false,
}: {
  id: string
  value: string
  onChange: (next: string) => void
  disabled: boolean
  onSubmit?: () => void
  autoFocus?: boolean
}) {
  return (
    <div className="relative">
      <Armchair
        className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <input
        id={id}
        type="text"
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={TABLE_LABEL_MAX}
        value={value}
        disabled={disabled}
        // biome-ignore lint/a11y/noAutofocus: se abrió tocando «Escribir otra mesa»
        autoFocus={autoFocus}
        placeholder="Mesa"
        aria-label="Mesa asignada"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          onSubmit?.()
        }}
        className="h-14 w-full rounded-2xl border border-border/70 bg-card pl-12 pr-12 text-center text-xl font-semibold tabular-nums shadow-xs outline-none transition-[box-shadow,border-color] duration-(--duration-fast) placeholder:text-base placeholder:font-normal placeholder:text-muted-foreground/60 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
      />
      {value ? (
        <button
          type="button"
          aria-label="Quitar mesa"
          disabled={disabled}
          onClick={() => onChange('')}
          className="absolute right-1.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  )
}
