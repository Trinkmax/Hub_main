'use client'

import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'
import { formatCost, formatPct } from '@/lib/costs/format'
import { type MatrixCut, type ProductRow, QUADRANT_INFO, type Quadrant } from '@/lib/costs/products'
import { costRoutes } from '@/lib/costs/routes'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

const W = 960
const H = 440
const PAD = { top: 18, right: 22, bottom: 40, left: 62 }

const FILL: Record<Quadrant, string> = {
  star: 'var(--primary)',
  workhorse: 'var(--warning)',
  gem: 'var(--adm-gold)',
  rethink: 'var(--muted-foreground)',
}
const ORDER: Quadrant[] = ['star', 'workhorse', 'gem', 'rethink']

/**
 * La carta en un mapa: hacia la derecha, lo que más se vende; hacia arriba, lo que más deja por unidad. Las dos
 * rayas parten la carta en cuatro grupos. Cada punto es un producto y su tamaño, lo que facturó.
 */
export function MenuMap({
  slug,
  rows,
  cut,
  when,
}: {
  slug: string
  rows: ReadonlyArray<ProductRow>
  cut: MatrixCut | null
  /** El período, como va adentro de una oración: «hoy», «en los últimos 7 días». */
  when: string
}) {
  const router = useRouter()
  const [active, setActive] = useState<string | null>(null)
  const points = useMemo(
    () => rows.filter((r) => r.quadrant !== null && r.marginCents !== null),
    [rows],
  )

  const scale = useMemo(() => {
    const maxUnits = Math.max(1, ...points.map((p) => p.units))
    const margins = points.map((p) => p.marginCents ?? 0)
    const maxMargin = Math.max(1, ...margins)
    const minMargin = Math.min(0, ...margins)
    const maxRevenue = Math.max(1, ...points.map((p) => p.revenueCents))
    const innerW = W - PAD.left - PAD.right
    const innerH = H - PAD.top - PAD.bottom
    // Raíz cuadrada en lo vendido: si no, los dos productos que venden muchísimo aplastan al resto contra el borde.
    const x = (units: number) => PAD.left + Math.sqrt(Math.max(units, 0) / maxUnits) * innerW
    const y = (margin: number) =>
      PAD.top + (1 - (margin - minMargin) / (maxMargin - minMargin || 1)) * innerH
    const r = (revenue: number) => 5 + Math.sqrt(revenue / maxRevenue) * 13
    return { x, y, r, maxUnits, maxMargin, minMargin }
  }, [points])

  const groups = useMemo(() => {
    const map = new Map<Quadrant, ProductRow[]>()
    for (const q of ORDER) map.set(q, [])
    for (const p of points) if (p.quadrant) map.get(p.quadrant)?.push(p)
    for (const list of map.values())
      list.sort((a, b) => (b.contributionCents ?? 0) - (a.contributionCents ?? 0))
    return map
  }, [points])

  if (!cut || points.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-border/80 bg-card/50 px-6 py-12 text-center text-sm text-muted-foreground text-pretty">
        Para armar el mapa hacen falta por lo menos cuatro productos con ficha que se hayan vendido{' '}
        {when}. Probá con un período más largo.
      </p>
    )
  }

  // Los que llevan el nombre escrito: los que más dejaron y los más extremos, sin encimar.
  const labeled = new Set(
    [...points]
      .sort((a, b) => (b.contributionCents ?? 0) - (a.contributionCents ?? 0))
      .slice(0, 12)
      .map((p) => p.menuItemId),
  )
  const current = points.find((p) => p.menuItemId === active) ?? null
  const cx = scale.x(cut.unitsCut)
  const cy = scale.y(cut.marginCut)
  const ticksY = [scale.minMargin, cut.marginCut, scale.maxMargin]

  return (
    <div className="space-y-4">
      <div className="card-hairline relative overflow-hidden rounded-2xl border bg-card shadow-xs">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Mapa de la carta: ${points.length} productos según cuánto se venden y cuánto dejan`}
          className="block h-auto w-full"
        >
          {/* Los cuatro cuadrantes, apenas teñidos */}
          <rect
            x={cx}
            y={PAD.top}
            width={W - PAD.right - cx}
            height={cy - PAD.top}
            fill="var(--primary)"
            opacity="0.06"
          />
          <rect
            x={PAD.left}
            y={PAD.top}
            width={cx - PAD.left}
            height={cy - PAD.top}
            fill="var(--adm-gold)"
            opacity="0.08"
          />
          <rect
            x={cx}
            y={cy}
            width={W - PAD.right - cx}
            height={H - PAD.bottom - cy}
            fill="var(--warning)"
            opacity="0.07"
          />
          <line
            x1={cx}
            x2={cx}
            y1={PAD.top}
            y2={H - PAD.bottom}
            stroke="var(--border)"
            strokeWidth="1.5"
            strokeDasharray="5 5"
          />
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={cy}
            y2={cy}
            stroke="var(--border)"
            strokeWidth="1.5"
            strokeDasharray="5 5"
          />
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={H - PAD.bottom}
            y2={H - PAD.bottom}
            stroke="var(--border)"
          />
          <line
            x1={PAD.left}
            x2={PAD.left}
            y1={PAD.top}
            y2={H - PAD.bottom}
            stroke="var(--border)"
          />

          <g
            className="fill-muted-foreground text-[11px] font-semibold tracking-[0.1em] uppercase"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            <text x={W - PAD.right - 8} y={PAD.top + 16} textAnchor="end">
              Estrellas
            </text>
            <text x={PAD.left + 8} y={PAD.top + 16}>
              Joyas escondidas
            </text>
            <text x={W - PAD.right - 8} y={H - PAD.bottom - 8} textAnchor="end">
              Caballitos de batalla
            </text>
            <text x={PAD.left + 8} y={H - PAD.bottom - 8}>
              Para repensar
            </text>
          </g>
          <g
            className="fill-muted-foreground text-[11px]"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            {ticksY.map((value) => (
              <text key={value} x={PAD.left - 8} y={scale.y(value) + 4} textAnchor="end">
                {formatCost(value)}
              </text>
            ))}
            <text x={PAD.left} y={H - 10}>
              se vende poco
            </text>
            <text x={W - PAD.right} y={H - 10} textAnchor="end">
              se vende mucho →
            </text>
            <text
              x={14}
              y={PAD.top + 4}
              transform={`rotate(-90 14 ${PAD.top + 4})`}
              textAnchor="end"
            >
              deja más por unidad →
            </text>
          </g>

          {[...points]
            .sort((a, b) => b.revenueCents - a.revenueCents)
            .map((p) => {
              const x = scale.x(p.units)
              const y = scale.y(p.marginCents ?? 0)
              const radius = scale.r(p.revenueCents)
              const on = active === p.menuItemId
              const q = p.quadrant as Quadrant
              return (
                // biome-ignore lint/a11y/useSemanticElements: un punto de un gráfico SVG; adentro de un svg no hay <a> de Next
                <g
                  key={p.menuItemId}
                  role="link"
                  tabIndex={0}
                  aria-label={`${p.name}: vendidos ${Math.round(p.units)}, deja ${formatCost(p.marginCents)} por unidad. ${QUADRANT_INFO[q].label}.`}
                  className="cursor-pointer outline-none"
                  onMouseEnter={() => setActive(p.menuItemId)}
                  onMouseLeave={() => setActive((id) => (id === p.menuItemId ? null : id))}
                  onFocus={() => setActive(p.menuItemId)}
                  onBlur={() => setActive((id) => (id === p.menuItemId ? null : id))}
                  onClick={() => p.recipeId && router.push(costRoutes.recipe(slug, p.recipeId))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && p.recipeId)
                      router.push(costRoutes.recipe(slug, p.recipeId))
                  }}
                >
                  <circle
                    cx={x}
                    cy={y}
                    r={radius}
                    fill={FILL[q]}
                    fillOpacity={on ? 0.95 : 0.62}
                    stroke="var(--card)"
                    strokeWidth={on ? 2.5 : 1.5}
                  />
                  {labeled.has(p.menuItemId) || on ? (
                    <text
                      x={x + (x > W * 0.72 ? -radius - 5 : radius + 5)}
                      y={y + 4}
                      textAnchor={x > W * 0.72 ? 'end' : 'start'}
                      className={cn(
                        'text-[12px]',
                        on ? 'fill-foreground font-semibold' : 'fill-foreground/80',
                      )}
                      style={{
                        fontFamily: 'var(--font-sans)',
                        paintOrder: 'stroke',
                        stroke: 'var(--card)',
                        strokeWidth: 3,
                      }}
                    >
                      {p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name}
                    </text>
                  ) : null}
                </g>
              )
            })}
        </svg>
        {current ? (
          <div className="pointer-events-none absolute top-3 left-1/2 w-[min(92%,22rem)] -translate-x-1/2 rounded-xl border bg-popover/95 px-3.5 py-2.5 text-sm shadow-lg backdrop-blur">
            <p className="font-semibold">{current.name}</p>
            <p className="text-xs text-muted-foreground">
              {current.quadrant ? QUADRANT_INFO[current.quadrant].label : ''} · se vende a{' '}
              {formatCentsShort(current.priceCents)}
            </p>
            <p className="mt-1 tabular-nums">
              Cuesta {formatCost(current.costCents)} ({formatPct(current.costPct)}) · te quedan{' '}
              <span className="font-semibold">{formatCost(current.marginCents)}</span>
            </p>
            <p className="tabular-nums text-muted-foreground">
              {Math.round(current.units).toLocaleString('es-AR')} vendidos · dejó{' '}
              {formatCost(current.contributionCents)}
            </p>
          </div>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {ORDER.map((q) => {
          const list = groups.get(q) ?? []
          return (
            <div key={q} className="rounded-2xl border bg-card px-4 py-3.5 shadow-xs">
              <p className="flex items-center gap-2 font-display text-base font-semibold tracking-tight">
                <span
                  className="size-2.5 rounded-full"
                  style={{ background: FILL[q] }}
                  aria-hidden
                />
                {QUADRANT_INFO[q].label}
                <span className="font-sans text-xs font-normal text-muted-foreground tabular-nums">
                  {list.length}
                </span>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{QUADRANT_INFO[q].short}</p>
              <ul className="mt-2 space-y-0.5 text-sm">
                {list.slice(0, 4).map((p) => (
                  <li key={p.menuItemId} className="flex justify-between gap-2">
                    <span className="min-w-0 truncate">{p.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {formatCost(p.contributionCents)}
                    </span>
                  </li>
                ))}
                {list.length > 4 ? (
                  <li className="text-xs text-muted-foreground">y {list.length - 4} más</li>
                ) : null}
                {list.length === 0 ? (
                  <li className="text-xs text-muted-foreground">Ninguno.</li>
                ) : null}
              </ul>
              <p className="mt-2.5 border-t border-border/60 pt-2 text-xs text-muted-foreground text-pretty">
                {QUADRANT_INFO[q].advice}
              </p>
            </div>
          )
        })}
      </div>
      <p className="px-1 text-xs text-muted-foreground text-pretty">
        Se comparan entre sí los {cut.compared} productos con ficha que se vendieron {when}. «Se
        vende mucho» es más de {Math.round(cut.unitsCut)} unidades (el 70 % del promedio); «deja
        bien», más de {formatCost(cut.marginCut)} por unidad (el promedio de lo vendido). El tamaño
        del punto es lo que facturó.
      </p>
    </div>
  )
}
