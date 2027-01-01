'use client'

import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import {
  round2,
  slotEdge,
  slotX,
  stepAreaPath,
  stepLinePath,
  valueY,
} from '@/components/administracion/charts/scale'
import { type DebtTimeline, longDay, shortDay } from '@/lib/accounting/supplier-accounts'
import { addDays, daysBetween, MONTH_NAMES_SHORT } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

/** Cuánto se mueve el dedo antes de contar como arrastre: menos que esto puede ser alguien bajando la página. */
const TOUCH_SLOP_PX = 6
/** Con el teclado, cuánto se espera después de la última flecha para traer la cuenta de ese día. */
const KEY_DELAY_MS = 450
/** Un mes más angosto que esto (en % del ancho) no lleva nombre: no entra. */
const MIN_LABEL_WIDTH = 7

/** La mitad de la etiqueta de la perilla y lo que mide el nombre de un mes, en píxeles. */
const KNOB_HALF_PX = 26
const MONTH_NAME_PX = 26

/** «31 dic». */
function knobText(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTH_NAMES_SHORT[Number(iso.slice(5, 7)) - 1] ?? ''}`
}

/**
 * La deuda con los proveedores día por día, y la perilla que elige la fecha: se arrastra, se toca un día o un mes, o se
 * mueve con las flechas. Mientras se arrastra, el número grande de al lado va contando; la planilla llega al soltar.
 *
 * Es un escalón y no una línea que une puntos: la deuda no sube «de a poco» entre dos días. Lo que todavía no había
 * pasado a la fecha elegida queda atenuado.
 *
 * El control de verdad es un `<input type="range">` que no se ve: así anda con teclado y con lector de pantalla. En
 * táctil, arrastrar en vertical sigue bajando la página (`touch-action: pan-y`).
 */
export function DebtTimelineStrip({
  timeline,
  day,
  today,
  dragging,
  onDrag,
  onPick,
}: {
  timeline: DebtTimeline
  /** El día que se está mirando (o por el que va la perilla). */
  day: string
  today: string
  dragging: boolean
  /** La perilla pasa por ese día; `null`: se soltó sin elegir. */
  onDrag: (iso: string | null) => void
  onPick: (iso: string) => void
}) {
  const plotRef = useRef<HTMLDivElement>(null)
  const rangeRef = useRef<HTMLInputElement>(null)
  const press = useRef<{ id: number; x: number; live: boolean } | null>(null)
  const keyTimer = useRef<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [width, setWidth] = useState(0)

  const { start, values, months } = timeline
  const count = values.length
  // Antes del primer día no hay perilla: todavía no había cuenta.
  const at = Math.min(daysBetween(start, day), count - 1)

  const drawing = useMemo(() => {
    const high = Math.max(0, ...values)
    const low = Math.min(0, ...values)
    const ys = values.map((value) => valueY(value, low, high))
    return { ys, base: valueY(0, low, high) }
  }, [values])

  useEffect(
    () => () => {
      if (keyTimer.current !== null) window.clearTimeout(keyTimer.current)
    },
    [],
  )

  useEffect(() => {
    const plot = plotRef.current
    if (!plot) return
    const observer = new ResizeObserver(() => setWidth(plot.clientWidth))
    observer.observe(plot)
    return () => observer.disconnect()
  }, [])

  const indexAt = (clientX: number): number => {
    const rect = plotRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return Math.max(at, 0)
    const index = Math.floor(((clientX - rect.left) / rect.width) * count)
    return Math.min(count - 1, Math.max(0, index))
  }
  const dayAt = (clientX: number) => addDays(start, indexAt(clientX))

  const stopWaiting = () => {
    if (keyTimer.current === null) return false
    window.clearTimeout(keyTimer.current)
    keyTimer.current = null
    return true
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    // Los nombres de los meses son botones: se encargan solos.
    if (event.button !== 0 || (event.target as Element).closest('button')) return
    stopWaiting()
    const live = event.pointerType === 'mouse'
    press.current = { id: event.pointerId, x: event.clientX, live }
    setHover(null)
    if (!live) return
    event.currentTarget.setPointerCapture(event.pointerId)
    onDrag(dayAt(event.clientX))
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const held = press.current
    if (!held) {
      if (event.pointerType === 'mouse') setHover(indexAt(event.clientX))
      return
    }
    if (held.id !== event.pointerId) return
    if (!held.live) {
      if (Math.abs(event.clientX - held.x) < TOUCH_SLOP_PX) return
      held.live = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    onDrag(dayAt(event.clientX))
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const held = press.current
    if (!held || held.id !== event.pointerId) return
    press.current = null
    onPick(dayAt(event.clientX))
    // Para afinar después con las flechas, de a un día.
    rangeRef.current?.focus({ preventScroll: true })
  }

  function onPointerCancel(event: PointerEvent<HTMLDivElement>) {
    if (press.current?.id !== event.pointerId) return
    press.current = null
    onDrag(null)
  }

  /** Con el teclado se pasa por los días sin traer la cuenta de cada uno. */
  const step = (iso: string) => {
    stopWaiting()
    onDrag(iso)
    keyTimer.current = window.setTimeout(() => {
      keyTimer.current = null
      onPick(iso)
    }, KEY_DELAY_MS)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      if (stopWaiting()) onPick(day)
      return
    }
    if (event.key === 'Escape') {
      if (stopWaiting()) onDrag(null)
      return
    }
    // De fin de mes en fin de mes: las fechas que más se piden.
    const ends = months.map((month) => month.pick)
    const target =
      event.key === 'PageUp'
        ? ends.find((iso) => iso > day)
        : event.key === 'PageDown'
          ? ends.filter((iso) => iso < day).pop()
          : undefined
    if (event.key !== 'PageUp' && event.key !== 'PageDown') return
    event.preventDefault()
    if (target) step(target)
  }

  const valueText = (index: number) => formatCentsShort(values[index] ?? 0)
  const { ys, base } = drawing
  const past = at >= 0
  const line = stepLinePath(ys)
  const x = past ? slotX(at, count) : 0
  /** La etiqueta de la perilla le pasa por encima al nombre del mes: a medio tapar no se lee, así que se va. */
  const underKnob = (from: number): boolean => {
    if (!past || width === 0) return false
    const name = (slotEdge(from, count) / 100) * width
    const knob = Math.min(Math.max((x / 100) * width, KNOB_HALF_PX), width - KNOB_HALF_PX)
    return knob + KNOB_HALF_PX > name && knob - KNOB_HALF_PX < name + MONTH_NAME_PX
  }

  return (
    <div className="group/line min-w-0">
      <input
        ref={rangeRef}
        type="range"
        min={0}
        max={count - 1}
        step={1}
        value={Math.max(at, 0)}
        aria-label="Fecha de la cuenta"
        aria-valuetext={`${longDay(day, today)}: ${valueText(Math.max(at, 0))}`}
        className="sr-only"
        onChange={(event) => step(addDays(start, Number(event.target.value)))}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (stopWaiting()) onPick(day)
        }}
      />
      {/* La parte que se arrastra. El control con teclado y con lector de pantalla es el rango de arriba. */}
      <div
        className={cn(
          'relative touch-pan-y pt-2 select-none',
          dragging ? 'cursor-grabbing' : 'cursor-pointer',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => setHover(null)}
      >
        <div ref={plotRef} className="relative h-16">
          {months.slice(1).map((month) => (
            <span
              key={month.key}
              aria-hidden
              className="absolute inset-y-0 w-px bg-border/70"
              style={{ left: `${slotEdge(month.from, count)}%` }}
            />
          ))}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="absolute inset-0 size-full overflow-visible text-adm-s1"
          >
            {/* Todo el recorrido, apagado; encima, lo que ya había pasado a esa fecha. */}
            <path d={stepAreaPath(ys, base) ?? ''} className="fill-current opacity-[0.06]" />
            <path
              d={line ?? ''}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
              className="opacity-30"
            />
            {past ? (
              <>
                <path
                  d={stepAreaPath(ys, base, 0, at + 1) ?? ''}
                  className="fill-current opacity-[0.14]"
                />
                <path
                  d={stepLinePath(ys, 0, at + 1) ?? ''}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : null}
          </svg>
          <span
            aria-hidden
            className="absolute inset-x-0 h-px bg-border"
            style={{ top: `${base}%` }}
          />

          {hover !== null && !dragging ? (
            <span aria-hidden className="pointer-events-none">
              <span
                className="absolute inset-y-0 w-px bg-foreground/35"
                style={{ left: `${slotX(hover, count)}%` }}
              />
              <span
                className="absolute bottom-full z-20 mb-0.5 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-sm"
                style={{ left: `clamp(4.5rem, ${slotX(hover, count)}%, calc(100% - 4.5rem))` }}
              >
                <span className="font-medium tabular-nums">{valueText(hover)}</span>
                <span className="ml-1.5 text-muted-foreground">
                  {shortDay(addDays(start, hover), today)}
                </span>
              </span>
            </span>
          ) : null}

          {past ? (
            <span aria-hidden>
              <span
                className="absolute bottom-0 w-px -translate-x-1/2 bg-primary"
                style={{ left: `${x}%`, top: `${ys[at] ?? 100}%` }}
              />
              <span
                className="absolute size-2.5 -translate-1/2 rounded-full bg-primary ring-2 ring-card"
                style={{ left: `${x}%`, top: `${ys[at] ?? 100}%` }}
              />
            </span>
          ) : null}
        </div>

        <div className="relative h-6">
          {months.map((month) =>
            round2(((month.to - month.from) / count) * 100) < MIN_LABEL_WIDTH ? null : (
              // El nombre del mes lleva a su último día. Fuera del Tab: con el teclado, AvPág y RePág hacen lo mismo.
              <button
                key={month.key}
                type="button"
                tabIndex={-1}
                onClick={() => {
                  stopWaiting()
                  onPick(month.pick)
                }}
                title={`Ver el ${longDay(month.pick, today)}`}
                className={cn(
                  'absolute top-0 h-6 rounded-sm pr-2 pl-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground motion-reduce:transition-none',
                  underKnob(month.from) && 'opacity-0',
                )}
                style={{ left: `${slotEdge(month.from, count)}%` }}
              >
                {month.label}
              </button>
            ),
          )}
          {past ? (
            <span
              aria-hidden
              className={cn(
                'absolute top-0.5 z-10 inline-flex h-5 -translate-x-1/2 items-center rounded-full bg-primary px-2 text-[11px] font-medium whitespace-nowrap text-primary-foreground shadow-xs',
                'transition-shadow group-has-[:focus-visible]/line:ring-2 group-has-[:focus-visible]/line:ring-ring group-has-[:focus-visible]/line:ring-offset-2 group-has-[:focus-visible]/line:ring-offset-card motion-reduce:transition-none',
                dragging ? 'cursor-grabbing shadow-md' : 'cursor-grab',
              )}
              style={{ left: `clamp(1.6rem, ${x}%, calc(100% - 1.6rem))` }}
            >
              {knobText(day)}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}
