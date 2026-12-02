'use client'

import { Minus, Plus } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { formatQty, parseQty, roundQty } from '@/lib/purchasing/units'
import { cn } from '@/lib/utils'

/**
 * − [ 66 ] +: el número que se corrige con el pulgar. Acepta coma («2,5»), nunca baja de cero y deja
 * escribir libre: el valor se toma al salir del campo o con Enter.
 */
export function QtyStepper({
  value,
  onChange,
  step = 1,
  label,
  suffix,
  placeholder,
  size = 'md',
  missing = false,
  className,
}: {
  value: number | null
  onChange: (next: number | null) => void
  step?: number
  /** Para lectores de pantalla: «Cuánto pedir de Kanikama». */
  label: string
  suffix?: string
  placeholder?: string
  /** `xs`: en la planilla, con el mouse (con el dedo crece sola). */
  size?: 'xs' | 'sm' | 'md'
  /** Falta el número: se marca el campo. */
  missing?: boolean
  className?: string
}) {
  const id = useId()
  const [text, setText] = useState(value == null ? '' : formatQty(value))
  useEffect(() => {
    setText(value == null ? '' : formatQty(value))
  }, [value])

  const commit = (raw: string) => {
    if (!raw.trim()) {
      onChange(null)
      return
    }
    const n = parseQty(raw)
    if (n == null) {
      setText(value == null ? '' : formatQty(value))
      return
    }
    onChange(n)
  }
  const bump = (delta: number) => onChange(Math.max(0, roundQty((value ?? 0) + delta)))
  const h = size === 'xs' ? 'h-9 pointer-coarse:h-11' : size === 'sm' ? 'h-10' : 'h-12'
  const side = size === 'xs' ? 'w-8 pointer-coarse:w-11' : 'w-11'

  return (
    <div
      className={cn(
        'inline-flex items-stretch overflow-hidden border bg-background',
        size === 'xs' ? 'rounded-lg' : 'rounded-xl',
        missing ? 'border-warning' : 'border-input',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => bump(-step)}
        disabled={(value ?? 0) <= 0}
        aria-label={`Restar ${formatQty(step)}`}
        className={cn(
          h,
          side,
          'grid place-items-center text-foreground transition-colors hover:bg-muted/60 active:bg-muted disabled:opacity-35',
        )}
      >
        <Minus className="size-4" aria-hidden />
      </button>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        enterKeyHint="done"
        autoComplete="off"
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit((e.target as HTMLInputElement).value)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        className={cn(
          h,
          size === 'xs' ? 'w-13 text-[0.95rem] pointer-coarse:text-base' : 'w-16 text-base',
          'min-w-0 border-x border-input bg-transparent text-center font-semibold tabular-nums outline-none placeholder:font-normal placeholder:text-muted-foreground focus-visible:bg-accent/40',
        )}
      />
      {suffix ? (
        <span
          className={cn(
            h,
            'grid place-items-center border-r border-input px-2 text-sm text-muted-foreground',
          )}
        >
          {suffix}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => bump(step)}
        aria-label={`Sumar ${formatQty(step)}`}
        className={cn(
          h,
          side,
          'grid place-items-center text-foreground transition-colors hover:bg-muted/60 active:bg-muted',
        )}
      >
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  )
}
