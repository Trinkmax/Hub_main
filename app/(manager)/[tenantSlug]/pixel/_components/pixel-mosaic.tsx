'use client'

import { type CSSProperties, useState } from 'react'
import { count, type Mosaic, type MosaicStage } from '@/lib/ticketing/visit-report-view'
import { cn } from '@/lib/utils'

/**
 * El píxel, literal: cada cuadradito es una visita a la cartelera, pintado según hasta dónde llegó. Los dorados compraron.
 * Es la marquesina de la sala: se prenden de a uno al entrar, y tocando la leyenda quedan encendidos solo los de ese paso.
 *
 * Es un gráfico de unidades, no una lista de personas: con muchas visitas cada cuadradito vale varias (lo dice arriba).
 */

const LOOK: Record<MosaicStage, { cell: string; swatch: string }> = {
  bought: {
    cell: 'bg-adm-gold shadow-[0_0_7px_-1px_var(--adm-gold)]',
    swatch: 'bg-adm-gold',
  },
  started: { cell: 'bg-adm-hero-fg/75', swatch: 'bg-adm-hero-fg/75' },
  looked: { cell: 'bg-adm-hero-fg/35', swatch: 'bg-adm-hero-fg/35' },
  only: { cell: 'bg-adm-hero-fg/12', swatch: 'bg-adm-hero-fg/12 ring-1 ring-adm-hero-fg/25' },
}

/** Pocas visitas, cuadraditos grandes; muchas, chicos. */
function cellSize(cells: number): number {
  if (cells <= 40) return 18
  if (cells <= 120) return 14
  if (cells <= 240) return 11
  return 9
}

export function PixelMosaic({ mosaic }: { mosaic: Mosaic }) {
  // Tocar fija un paso; pasar por encima (o llegar con el teclado) lo muestra mientras tanto.
  const [pinned, setPinned] = useState<MosaicStage | null>(null)
  const [hover, setHover] = useState<MosaicStage | null>(null)
  const focus = hover ?? pinned
  const size = cellSize(mosaic.cells.length)
  // Que se prendan todos en menos de un segundo, sean 8 o 400.
  const step = Math.min(18, 700 / Math.max(1, mosaic.cells.length))
  const summary = mosaic.stages
    .filter((stage) => stage.value > 0)
    .map((stage) => `${stage.label.toLowerCase()}: ${count(stage.value)}`)
    .join(', ')

  return (
    <figure className="min-w-0">
      <figcaption className="mb-3 text-[11px] font-medium uppercase tracking-[0.18em] text-adm-hero-muted">
        {mosaic.unit === 1
          ? 'Cada cuadradito es una visita'
          : `Cada cuadradito son ${count(mosaic.unit)} visitas`}
      </figcaption>
      <div
        role="img"
        aria-label={`Las visitas, según hasta dónde llegaron. ${summary}.`}
        className="grid justify-start gap-[3px]"
        style={{ gridTemplateColumns: `repeat(auto-fill, ${size}px)` } as CSSProperties}
      >
        {mosaic.cells.map((stage, index) => (
          <span
            // Las celdas no se reordenan: el índice es su identidad.
            // biome-ignore lint/suspicious/noArrayIndexKey: ver arriba
            key={index}
            aria-hidden
            style={{ width: size, height: size, animationDelay: `${Math.round(index * step)}ms` }}
            className={cn(
              'rounded-[3px] transition-opacity duration-300 animate-in fade-in-0 zoom-in-50 fill-mode-backwards motion-reduce:animate-none',
              LOOK[stage].cell,
              focus && focus !== stage && 'opacity-15',
            )}
          />
        ))}
      </div>
      <ul className="mt-4 flex flex-wrap gap-1.5">
        {mosaic.stages.map((stage) => (
          <li key={stage.stage}>
            <button
              type="button"
              aria-pressed={pinned === stage.stage}
              onMouseEnter={() => setHover(stage.stage)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(stage.stage)}
              onBlur={() => setHover(null)}
              onClick={() => setPinned((current) => (current === stage.stage ? null : stage.stage))}
              className={cn(
                'inline-flex h-8 items-center gap-2 rounded-full px-3 text-xs text-adm-hero-fg transition-colors pointer-coarse:h-11',
                'outline-none focus-visible:ring-2 focus-visible:ring-adm-gold',
                pinned === stage.stage || hover === stage.stage
                  ? 'bg-white/16'
                  : 'bg-white/8 hover:bg-white/12',
              )}
            >
              <span
                aria-hidden
                className={cn('size-2.5 rounded-[2px]', LOOK[stage.stage].swatch)}
              />
              {stage.label}
              <span className="font-semibold tabular-nums">{count(stage.value)}</span>
            </button>
          </li>
        ))}
      </ul>
    </figure>
  )
}
