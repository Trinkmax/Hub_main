'use client'

import type { CSSProperties, ReactNode } from 'react'
import { Explain } from '@/components/administracion/kit/explain'
import { HeroPanel, MoneyHero } from '@/components/administracion/kit/hero'
import type { ProfitPeriod, ProfitTotals } from '@/lib/costs/profit'
import { periodPhrase } from '@/lib/costs/profit'
import { formatCents, formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

const money = (cents: number) => formatCentsShort(Math.round(cents))

type PartKey = 'profit' | 'cost' | 'discount' | 'unknown'

const PART_LOOK: Record<
  PartKey,
  { label: string; fill: string; ink: string; style?: CSSProperties }
> = {
  profit: { label: 'Ganancia', fill: 'bg-adm-gold', ink: 'text-adm-hero' },
  cost: { label: 'Mercadería', fill: 'bg-adm-hero-fg/30', ink: 'text-adm-hero-fg' },
  discount: {
    label: 'Descuentos e invitaciones',
    fill: 'bg-adm-hero-fg/14',
    ink: 'text-adm-hero-fg',
  },
  unknown: {
    label: 'Sin costo todavía',
    fill: 'bg-transparent',
    ink: 'text-adm-hero-fg',
    style: {
      backgroundImage:
        'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklch, var(--adm-hero-fg) 26%, transparent) 4px 7px)',
      boxShadow: 'inset 0 0 0 1px color-mix(in oklch, var(--adm-hero-fg) 30%, transparent)',
    },
  },
}

/**
 * La pizarra de «Ganancia»: lo que quedó después de la mercadería, y una barra que parte lo VENDIDO en ganancia,
 * mercadería, lo que no se cobró y lo que todavía no tiene costo. Es la respuesta a «¿cuánto vendimos y cuánto
 * ganamos?» de un vistazo, con las mismas palabras y la misma forma que «En vivo».
 */
export function ProfitHero({
  totals,
  period,
  branchName,
  onPending,
}: {
  totals: ProfitTotals
  period: ProfitPeriod
  branchName: string | null
  /** Abre «Para completar» (lo que falta para que lo vendido sin costo entre en la cuenta). */
  onPending: () => void
}) {
  const sold = totals.revenueCents
  const hasCost = totals.covered > 0
  // Sin ventas es cero de verdad; con ventas y sin ninguna ficha, no se sabe.
  const profit = hasCost ? Math.round(totals.profitCents) : sold <= 0 ? 0 : null
  const when = periodPhrase(period)
  const where = branchName ? ` en ${branchName}` : ''

  let sentence: ReactNode
  if (sold <= 0) {
    sentence = period.live
      ? period.single
        ? 'Todavía no hay nada comandado.'
        : 'Todavía no hay ventas en este período.'
      : period.single
        ? 'Ese día no hubo ventas.'
        : 'En ese período no hubo ventas.'
  } else if (!hasCost) {
    sentence = `Se vendieron ${money(sold)}, pero ningún producto vendido tiene su ficha con costo: todavía no se puede decir cuánto quedó.`
  } else if (totals.uncoveredCents <= 0) {
    sentence = `Se vendieron ${money(sold)} y hacer eso costó ${money(totals.costCents)} de mercadería: de cada $ 100, quedaron $ ${Math.round((totals.marginPct ?? 0) * 100)}.`
  } else {
    sentence = `De los ${money(sold)} vendidos, ${money(totals.coveredCents)} son de productos con ficha: hacerlos costó ${money(totals.costCents)} de mercadería, y de cada $ 100 de esos quedaron $ ${Math.round((totals.marginPct ?? 0) * 100)}. Del resto todavía no se sabe.`
  }

  const shownProfit = Math.max(profit ?? 0, 0)
  const parts: Array<{ key: PartKey; cents: number }> = [
    { key: 'profit', cents: shownProfit },
    { key: 'cost', cents: totals.costCents },
    { key: 'discount', cents: totals.discountCents },
    { key: 'unknown', cents: totals.uncoveredCents },
  ]
  const total = parts.reduce((sum, part) => sum + Math.max(part.cents, 0), 0)
  const share = (cents: number) => (total > 0 ? Math.round((cents / total) * 100) : 0)

  return (
    <HeroPanel
      tone="bosque"
      className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:items-center"
    >
      <section aria-label="Ganancia bruta" data-testid="ganancia-heroe" className="min-w-0">
        <MoneyHero
          cents={profit}
          label={`Ganancia bruta${where}`}
          sentence={sentence}
          size="xl"
          tone="onHero"
        />
        {hasCost && sold > 0 ? (
          <div className="mt-3">
            <Explain label="¿Qué cuenta y qué no?">
              <p>
                <strong>Vendido</strong> es lo que pidieron las mesas {when}
                {where}, a precio de carta. «En vivo» lo muestra ya sin los descuentos e
                invitaciones, que acá van aparte.
              </p>
              <p>
                <strong>Mercadería</strong> es lo que cuesta hacer cada cosa que se vendió, según su
                ficha técnica y los precios de compra cargados hoy.
              </p>
              <p>
                Es ganancia <strong>bruta</strong>: no descuenta sueldos, alquiler, servicios,
                impuestos ni lo que se tira.
              </p>
            </Explain>
          </div>
        ) : null}
      </section>

      <section
        aria-label="Cómo se reparte lo vendido"
        className="min-w-0"
        data-testid="ganancia-puente"
      >
        <p className="mb-2 flex items-baseline justify-between gap-3 text-adm-hero-muted">
          <span className="text-[11px] font-medium uppercase tracking-[0.18em]">Vendido</span>
          <span className="text-sm tabular-nums">
            <span className="font-serif text-xl font-semibold text-adm-hero-fg">{money(sold)}</span>
            {totals.units > 0
              ? ` · ${totals.units.toLocaleString('es-AR', { maximumFractionDigits: 0 })} unidades`
              : ''}
          </span>
        </p>
        {total > 0 ? (
          <div
            role="img"
            aria-label={parts
              .filter((part) => part.cents > 0)
              .map(
                (part) =>
                  `${PART_LOOK[part.key].label}: ${formatCents(Math.round(part.cents))}, ${share(part.cents)} %`,
              )
              .join('. ')}
            className="flex h-9 w-full gap-0.5"
          >
            {parts.map((part) => {
              if (part.cents <= 0) return null
              const look = PART_LOOK[part.key]
              const pct = share(part.cents)
              return (
                <span
                  key={part.key}
                  className={cn(
                    'flex min-w-1.5 items-center overflow-hidden rounded-[5px] px-2 text-xs font-semibold tabular-nums transition-[flex-grow] duration-500 ease-out motion-reduce:transition-none',
                    look.fill,
                    look.ink,
                  )}
                  style={{ flexGrow: part.cents, flexBasis: 0, ...look.style }}
                  title={`${look.label}: ${money(part.cents)}`}
                >
                  {pct >= 12 ? <span aria-hidden>{pct} %</span> : null}
                </span>
              )
            })}
          </div>
        ) : (
          <div className="flex h-9 w-full items-center justify-center rounded-[5px] border border-dashed border-adm-hero-fg/25 text-xs text-adm-hero-muted">
            {period.live ? 'Todavía no hay nada vendido' : 'Sin ventas'}
          </div>
        )}

        <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Part
            look="profit"
            cents={profit}
            note={hasCost && profit !== null && profit > 0 ? `${share(profit)} %` : null}
          />
          <Part
            look="cost"
            cents={hasCost ? totals.costCents : null}
            note={hasCost ? `${share(totals.costCents)} %` : null}
          />
          {totals.discountCents > 0 ? (
            <Part
              look="discount"
              cents={totals.discountCents}
              note={`${share(totals.discountCents)} % · no se cobró`}
            />
          ) : null}
          {totals.uncoveredCents > 0 ? (
            <Part
              look="unknown"
              cents={totals.uncoveredCents}
              note={`${share(totals.uncoveredCents)} % · ${totals.products - totals.covered} ${totals.products - totals.covered === 1 ? 'producto' : 'productos'}`}
              action={
                <button
                  type="button"
                  onClick={onPending}
                  className="rounded-sm font-medium text-adm-gold underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-adm-gold"
                >
                  Completar
                </button>
              }
            />
          ) : null}
        </dl>
        {totals.partial > 0 ? (
          <p className="mt-3 text-xs text-adm-hero-muted text-pretty">
            {totals.partial === 1
              ? 'Una de las fichas está a medias'
              : `${totals.partial} de las fichas están a medias`}
            : la mercadería es por lo menos esa y la ganancia, como mucho esta.
          </p>
        ) : null}
      </section>
    </HeroPanel>
  )
}

function Part({
  look,
  cents,
  note,
  action,
}: {
  look: PartKey
  cents: number | null
  note: string | null
  action?: ReactNode
}) {
  const style = PART_LOOK[look]
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <span
        aria-hidden
        className={cn('mt-1 size-3 shrink-0 rounded-[3px]', style.fill)}
        style={style.style}
      />
      <div className="min-w-0">
        <dt className="text-xs text-adm-hero-muted">{style.label}</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2 text-adm-hero-fg">
          <span className="font-serif text-lg leading-tight font-semibold tabular-nums">
            {cents === null ? '—' : money(cents)}
          </span>
          {note ? <span className="text-xs text-adm-hero-muted">{note}</span> : null}
          {action ? <span className="text-xs">{action}</span> : null}
        </dd>
      </div>
    </div>
  )
}
