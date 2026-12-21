'use client'

import { AlertTriangle } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { useState } from 'react'
import { UNITS, type Unit } from '@/lib/costs/types'
import { formatNumber, parseQty } from '@/lib/costs/units'
import { cn } from '@/lib/utils'

/**
 * La regla de Costos: el precio de venta de punta a punta; la parte de la izquierda es la mercadería y el resto, lo
 * que queda. La rayita marca el techo que se puso el bar. Pasada del techo, la mercadería se pinta de otro color; con
 * la ficha incompleta va rayada (es «por lo menos esto»).
 */
export function CostBar({
  costPct,
  targetPct,
  incomplete = false,
  size = 'sm',
  className,
}: {
  /** De 0 a 1 (puede pasar de 1 si se vende por debajo del costo). `null`: sin costo. */
  costPct: number | null
  /** El techo, de 0 a 100. */
  targetPct: number
  incomplete?: boolean
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const pct = costPct === null ? 0 : Math.min(Math.max(costPct, 0), 1) * 100
  const over = costPct !== null && costPct * 100 > targetPct + 1e-9
  return (
    <span
      aria-hidden
      className={cn(
        'relative block w-full overflow-hidden rounded-full',
        costPct === null ? 'bg-muted' : 'bg-primary/20',
        size === 'sm' ? 'h-2' : size === 'md' ? 'h-3' : 'h-5',
        className,
      )}
    >
      <span
        className={cn(
          'absolute inset-y-0 left-0 rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none',
          over ? 'bg-destructive' : 'bg-warning',
          incomplete ? 'cst-hatch' : '',
        )}
        style={{ width: `${pct}%` }}
      />
      {costPct !== null ? (
        <span
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground/55"
          style={{ left: `${Math.min(targetPct, 100)}%` }}
        />
      ) : null}
    </span>
  )
}

/** Un aviso corto en ámbar adentro de una lista o de una ficha. */
export function Notice({
  children,
  tone = 'warning',
  className,
}: {
  children: ReactNode
  tone?: 'warning' | 'danger' | 'muted'
  className?: string
}) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-lg px-3 py-2 text-sm leading-snug',
        tone === 'warning'
          ? 'bg-warning/12 text-warning-text'
          : tone === 'danger'
            ? 'bg-destructive/10 text-destructive'
            : 'bg-secondary text-muted-foreground',
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 text-pretty">{children}</span>
    </p>
  )
}

export const CELL_INPUT =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base tabular-nums outline-none transition-colors placeholder:text-muted-foreground/60 hover:border-foreground/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60 pointer-coarse:h-11 md:text-sm'

/**
 * Un número que se escribe como acá («1,5»). Mientras se escribe guarda el texto; avisa el valor cuando es un número
 * (o `null` si quedó vacío).
 */
export function QtyInput({
  value,
  onValue,
  className,
  invalid = false,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'> & {
  value: number | null
  onValue: (value: number | null) => void
  invalid?: boolean
}) {
  const show = (v: number | null) => (v === null ? '' : formatNumber(v, 4).replace(/\./g, ''))
  const [text, setText] = useState(() => show(value))
  // El último valor que salió de acá (o que llegó): si cambia desde afuera (deshacer, otro renglón) y no es lo que
  // dice el texto, se reescribe; si es el eco de lo que se está tipeando, no se toca.
  const [synced, setSynced] = useState<number | null>(value)
  if (value !== synced) {
    setSynced(value)
    if (parseQty(text) !== value) setText(show(value))
  }
  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={text}
      aria-invalid={invalid || undefined}
      onChange={(event) => {
        const raw = event.target.value
        setText(raw)
        if (raw.trim() === '') onValue(null)
        else {
          const parsed = parseQty(raw)
          if (parsed !== null) onValue(parsed)
        }
      }}
      onBlur={(event) => {
        // Lo que no es un número vuelve a lo último válido.
        if (event.target.value.trim() !== '' && parseQty(event.target.value) === null) {
          setText(show(value))
        }
        props.onBlur?.(event)
      }}
      className={cn(CELL_INPUT, 'text-right', invalid ? 'border-destructive' : '', className)}
    />
  )
}

const UNIT_LABELS: Record<Unit, string> = { kg: 'kg', g: 'g', L: 'L', ml: 'ml', u: 'u' }

/** kg · g · L · ml · u. Un `select` de los de siempre: se maneja con el teclado y con el dedo sin sorpresas. */
export function UnitSelect({
  value,
  onValue,
  allowEmpty = false,
  only,
  className,
  ...props
}: Omit<ComponentProps<'select'>, 'value' | 'onChange'> & {
  value: Unit | null
  onValue: (unit: Unit | null) => void
  allowEmpty?: boolean
  /** Para ofrecer solo algunas. */
  only?: ReadonlyArray<Unit>
}) {
  const options = only ?? UNITS
  return (
    <select
      {...props}
      value={value ?? ''}
      onChange={(event) => {
        const next = event.target.value
        onValue(next === '' ? null : (next as Unit))
      }}
      className={cn(CELL_INPUT, 'cursor-pointer appearance-none pr-1.5 pl-2', className)}
    >
      {allowEmpty || value === null ? <option value="">—</option> : null}
      {options.map((unit) => (
        <option key={unit} value={unit}>
          {UNIT_LABELS[unit]}
        </option>
      ))}
    </select>
  )
}

/** El título chico de una parte de la pantalla. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        'text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground',
        className,
      )}
    >
      {children}
    </p>
  )
}
