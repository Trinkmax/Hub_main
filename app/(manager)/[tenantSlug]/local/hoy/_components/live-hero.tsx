'use client'

import { Minus, TrendingDown, TrendingUp } from 'lucide-react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { HeroPanel, MoneyHero } from '@/components/administracion/kit/hero'
import { formatCents, formatCentsShort } from '@/lib/money'
import { tablesAndSales } from '@/lib/pos/place'
import {
  type LiveMoney,
  type LivePace,
  type LiveReport,
  type MoneyPartKey,
  moneyParts,
  moneySentence,
} from '@/lib/pos/today/live'
import { cn } from '@/lib/utils'
import { weekdayWords } from './words'

const money = (cents: number) => formatCentsShort(cents)

/**
 * La pizarra de arriba: lo COMANDADO (lo que pidieron las mesas, ya sin los descuentos), y una barra que
 * lo parte en lo que ya se cobró, lo que falta en las mesas abiertas y las señas. Es la respuesta a
 * «¿cuánto vendimos y cuánto está en la caja?» de un vistazo.
 *
 * Cuando lo comandado sube mientras se mira, el número cuenta hasta el nuevo y asoma un «+ $ 12.500».
 */
export function LiveHero({
  report,
  branchName,
}: {
  report: LiveReport
  branchName: string | null
}) {
  const { money: m, pace } = report
  const key = `${report.day}|${report.branchId ?? ''}`
  return (
    <HeroPanel
      tone="bosque"
      className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:items-center"
    >
      <section aria-label="Lo comandado" data-testid="hoy-comandado" className="min-w-0">
        <div className="relative">
          <MoneyHero
            cents={m.orderedCents}
            label={
              <span className="inline-flex items-center gap-2">
                {branchName ? `Comandado en ${branchName}` : 'Comandado'}
                {report.isToday ? <GrowthBubble key={key} cents={m.orderedCents} /> : null}
              </span>
            }
            sentence={moneySentence(report, money)}
            size="xl"
            tone="onHero"
            animate={report.isToday}
          />
        </div>
        {pace ? <PaceLine pace={pace} isToday={report.isToday} /> : null}
      </section>
      <MoneyBridge money={m} isToday={report.isToday} />
    </HeroPanel>
  )
}

/** «+ $ 12.500»: lo que se acaba de comandar. Asoma unos segundos y se va. */
function GrowthBubble({ cents }: { cents: number }) {
  const previous = useRef(cents)
  const [shown, setShown] = useState<{ id: number; cents: number } | null>(null)
  useEffect(() => {
    const grew = cents - previous.current
    previous.current = cents
    if (grew <= 0) return
    const id = Date.now()
    setShown({ id, cents: grew })
    const timer = window.setTimeout(
      () => setShown((current) => (current?.id === id ? null : current)),
      4000,
    )
    return () => window.clearTimeout(timer)
  }, [cents])
  if (!shown) return null
  return (
    <span
      key={shown.id}
      className="inline-flex h-5 items-center rounded-full bg-adm-gold/90 px-2 text-[11px] font-semibold tracking-normal normal-case text-adm-hero tabular-nums animate-in fade-in-0 slide-in-from-bottom-1 duration-300 motion-reduce:animate-none"
    >
      + {formatCentsShort(shown.cents)}
    </span>
  )
}

/** Contra el mismo día de la semana anterior: arriba, abajo o igual, con flecha y palabras. */
function PaceLine({ pace, isToday }: { pace: LivePace; isToday: boolean }) {
  const when = weekdayWords(pace.compareDay)
  const delta = pace.deltaPct
  const Icon = delta === null || delta === 0 ? Minus : delta > 0 ? TrendingUp : TrendingDown
  const words =
    delta === null
      ? `${when} ${isToday ? 'a esta hora todavía no se había comandado nada' : 'no se comandó nada'}`
      : delta === 0
        ? `Igual que ${when}${isToday ? ' a esta hora' : ''}`
        : `${Math.abs(delta)} % ${delta > 0 ? 'más' : 'menos'} que ${when}${isToday ? ' a esta hora' : ''}`
  return (
    <p className="mt-4 inline-flex max-w-full items-center gap-2 rounded-full bg-white/8 px-3 py-1.5 text-sm text-adm-hero-fg">
      <Icon aria-hidden className="size-4 shrink-0 text-adm-gold" />
      <span className="min-w-0 text-pretty">
        {words}
        {delta !== null ? (
          <span className="text-adm-hero-muted"> ({money(pace.compareCents)})</span>
        ) : null}
      </span>
    </p>
  )
}

const PART_LOOK: Record<
  MoneyPartKey,
  { label: string; fill: string; style?: CSSProperties; ink: string }
> = {
  collected: { label: 'Cobrado', fill: 'bg-adm-gold', ink: 'text-adm-hero' },
  open: {
    label: 'En mesas abiertas',
    fill: 'bg-adm-hero-fg/30',
    ink: 'text-adm-hero-fg',
    style: {
      backgroundImage:
        'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklch, var(--adm-hero-fg) 22%, transparent) 4px 7px)',
    },
  },
  deposit: { label: 'Señas', fill: 'bg-adm-hero-fg/16', ink: 'text-adm-hero-fg' },
  other: {
    label: 'Cuentas de otro día',
    fill: 'bg-transparent',
    ink: 'text-adm-hero-fg',
    style: {
      boxShadow: 'inset 0 0 0 1px color-mix(in oklch, var(--adm-hero-fg) 35%, transparent)',
    },
  },
}

/** Cómo se llama cada parte: un día que ya pasó, lo de las mesas abiertas es lo que nunca se cobró. */
function partLabel(key: MoneyPartKey, isToday: boolean): string {
  if (key === 'open' && !isToday) return 'Mesas que siguen abiertas'
  return PART_LOOK[key].label
}

/**
 * Lo comandado, partido: una barra alta (cada parte con su porcentaje adentro si entra) y debajo la
 * leyenda, que es la tabla. Lo que no es comandado va aparte, en una línea: los descuentos que ya se
 * restaron, las propinas y el recargo.
 */
function MoneyBridge({ money: m, isToday }: { money: LiveMoney; isToday: boolean }) {
  const parts = moneyParts(m)
  const total = parts.reduce((sum, part) => sum + part.cents, 0)
  const share = (cents: number) => (total > 0 ? Math.round((cents / total) * 100) : 0)
  const extras = [
    m.tipCents > 0 ? `${money(m.tipCents)} de propinas` : null,
    m.surchargeCents > 0 ? `${money(m.surchargeCents)} de recargo de crédito` : null,
  ].filter(Boolean)

  return (
    <section aria-label="Comandado contra cobrado" className="min-w-0" data-testid="hoy-puente">
      {total > 0 && m.orderedCents > 0 ? (
        <div
          role="img"
          aria-label={parts
            .map(
              (part) =>
                `${PART_LOOK[part.key].label}: ${formatCents(part.cents)}, ${share(part.cents)} %`,
            )
            .join('. ')}
          className="flex h-9 w-full gap-0.5"
        >
          {parts.map((part) => {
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
                title={`${partLabel(part.key, isToday)}: ${formatCentsShort(part.cents)}`}
              >
                {/* El porcentaje adentro solo si entra con aire: si no, lo dice la leyenda. */}
                {pct >= 12 ? <span aria-hidden>{pct} %</span> : null}
              </span>
            )
          })}
        </div>
      ) : (
        <div className="flex h-9 w-full items-center justify-center rounded-[5px] border border-dashed border-adm-hero-fg/25 text-xs text-adm-hero-muted">
          {m.discountCents > 0
            ? 'Todo lo que salió está bonificado'
            : isToday
              ? 'Todavía no hay nada comandado'
              : 'Ese día no hubo comandas'}
        </div>
      )}

      <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {(['collected', 'open', 'deposit', 'other'] as const).map((key) => {
          const cents = {
            collected: m.collectedCents,
            open: m.openCents,
            deposit: m.depositCents,
            other: m.otherCents,
          }[key]
          // Cobrado y abiertas van siempre (en cero también dicen algo); lo demás, si hubo.
          if (cents <= 0 && (key === 'deposit' || key === 'other')) return null
          if (key === 'open' && !isToday && cents === 0) return null
          const look = PART_LOOK[key]
          return (
            <div key={key} className="flex min-w-0 items-start gap-2.5">
              <span
                aria-hidden
                className={cn('mt-1 size-3 shrink-0 rounded-[3px]', look.fill)}
                style={look.style}
              />
              <div className="min-w-0">
                <dt className="text-xs text-adm-hero-muted">
                  {partLabel(key, isToday)}
                  {key === 'open' && m.openTables + m.openSales > 0
                    ? ` · ${tablesAndSales(m.openTables, m.openSales, 'mesa', 'mesas')}`
                    : ''}
                </dt>
                <dd className="font-serif text-xl font-semibold leading-tight text-adm-hero-fg">
                  {money(cents)}
                  {total > 0 && cents > 0 ? (
                    <span className="ms-2 font-sans text-xs font-medium text-adm-hero-muted tabular-nums">
                      {share(cents)} %
                    </span>
                  ) : null}
                </dd>
              </div>
            </div>
          )
        })}
      </dl>

      {m.discountCents > 0 || extras.length > 0 || m.otherCents !== 0 ? (
        <p className="mt-4 border-t border-adm-hero-fg/12 pt-3 text-xs text-adm-hero-muted text-pretty">
          {m.discountCents > 0
            ? `Lo comandado ya va sin ${money(m.discountCents)} de descuentos e invitaciones. `
            : ''}
          {extras.length > 0 ? `Además entraron ${extras.join(' y ')}.` : ''}
          {m.otherCents > 0
            ? ' «Cuentas de otro día»: mesas que se comandaron antes de las 5 y se cobraron después.'
            : m.otherCents < 0
              ? ` Entre lo cobrado hay ${money(-m.otherCents)} de mesas que se comandaron el día anterior.`
              : ''}
        </p>
      ) : null}
    </section>
  )
}
