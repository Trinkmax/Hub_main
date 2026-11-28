'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { AdmPage } from '@/components/administracion/kit/adm-page'
import { PillLink } from '@/components/administracion/kit/pill'
import { ALL_BRANCHES_PARAM } from '@/lib/branches/resolve'
import { formatCentsShort } from '@/lib/money'
import { readLiveDay } from '@/lib/pos/today/actions'
import type { LiveReport } from '@/lib/pos/today/live'
import { branchLabel, shiftDay } from '@/lib/pos/today/summary'
import type { SalesPeriod } from '@/lib/pos/today/types'
import { useLiveReload } from '@/lib/pos/use-live-reload'
import { type LiveStatus, usePosPoke } from '@/lib/pos/use-poke'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { cn } from '@/lib/utils'
import { HourRhythm } from './hour-rhythm'
import { LiveChip } from './live-chip'
import { LiveFeed } from './live-feed'
import { LiveFigures } from './live-figures'
import { LiveHero } from './live-hero'
import {
  KitchenPanel,
  MethodsPanel,
  OpenTablesPanel,
  RecentDaysPanel,
  ShiftsPanel,
  TeamPanel,
  WatchPanel,
} from './live-panels'
import { ProductRanking } from './product-ranking'
import { UnsoldPanel } from './unsold-panel'
import { capital, dayWords } from './words'

/**
 * «En vivo» (Resumen › En vivo): cómo va el día en el salón, para los socios. Arriba lo comandado
 * contra lo cobrado; después el salón ahora, el ritmo hora por hora, lo último que pasó, lo que más
 * sale (comida y bebida, por turno) y el desglose: medios de pago, el equipo, la cocina, las mesas
 * abiertas, lo que conviene mirar, las cajas y los últimos días.
 *
 * Mientras es hoy se actualiza sola: escucha el canal en vivo de cada sucursal (el mismo que usa el
 * salón) y, cuando algo cambia, vuelve a pedir el informe armado al servidor. Si el canal se cae, lee
 * cada pocos segundos hasta que vuelva.
 */
export function LiveBoard({
  tenantSlug,
  initial,
  recent,
  today,
  branchSlug,
}: {
  tenantSlug: string
  initial: LiveReport
  /** Los últimos días (`null` = no se pudo leer). */
  recent: SalesPeriod | null
  /** El día de servicio en curso. */
  today: string
  /** `?sucursal=`: una sola. Sin dato, todas. */
  branchSlug: string | null
}) {
  const router = useRouter()
  const key = `${initial.day}|${initial.branchId ?? ''}`
  // Lo último leído en vivo. Gana lo más nuevo entre esto y lo que trajo la página (al cambiar de día
  // o de sucursal la página trae otro informe: lo leído para el anterior ya no sirve).
  const [latest, setLatest] = useState<{ key: string; report: LiveReport } | null>(null)
  const report =
    latest && latest.key === key && latest.report.loadedAt >= initial.loadedAt
      ? latest.report
      : initial
  const [problem, setProblem] = useState<string | null>(null)

  const live = initial.isToday
  const read = useCallback(async () => {
    if (!live) return
    const result = await readLiveDay({ tenantSlug, day: null, branch: branchSlug })
    if (!result.ok) {
      setProblem(result.message)
      return
    }
    setProblem(null)
    // Pasaron las 5 de la mañana: el día en curso es otro, y la página entera tiene que cambiar.
    if (result.report.day !== initial.day) {
      router.refresh()
      return
    }
    const fresh = {
      key: `${result.report.day}|${result.report.branchId ?? ''}`,
      report: result.report,
    }
    setLatest((current) =>
      current && current.key === fresh.key && current.report.loadedAt > fresh.report.loadedAt
        ? current
        : fresh,
    )
  }, [live, tenantSlug, branchSlug, initial.day, router])

  // Un aviso del salón dispara una lectura (agrupando los que llegan juntos, y nunca más de una cada
  // 5 segundos: en una noche llena el salón avisa a cada rato).
  const { poke, now: reload } = useLiveReload(read, { settleMs: 1200, minGapMs: 5000 })
  // Al entrar, leer ya: volviendo a esta pestaña la página puede venir de la copia del navegador.
  useEffect(() => {
    if (live) void reload()
  }, [live, reload])

  const listenIds = useMemo(
    () => (initial.branchId ? [initial.branchId] : initial.branches.map((branch) => branch.id)),
    [initial.branchId, initial.branches],
  )
  const [statuses, setStatuses] = useState<Record<string, LiveStatus>>({})
  const onStatus = useCallback((branchId: string, status: LiveStatus) => {
    setStatuses((current) =>
      current[branchId] === status ? current : { ...current, [branchId]: status },
    )
  }, [])
  const channel: LiveStatus = !live
    ? 'offline'
    : listenIds.some((id) => statuses[id] === 'offline')
      ? 'offline'
      : listenIds.length > 0 && listenIds.every((id) => statuses[id] === 'live')
        ? 'live'
        : 'connecting'

  // Red de seguridad: con el canal andando, una pasada cada 30 s; caído, cada 10.
  useVisibleInterval(
    () => {
      if (live) void reload()
    },
    channel === 'live' ? 30_000 : 10_000,
  )

  const branch = report.branches.find((item) => item.id === report.branchId) ?? null
  const many = report.branches.length > 1
  const base = `/${tenantSlug}/local/hoy`
  const href = (next: { day?: string; branch?: string | null }) => {
    const day = next.day ?? report.day
    const slug = next.branch === undefined ? (branch?.slug ?? null) : next.branch
    const query = new URLSearchParams()
    if (day !== today) query.set('dia', day)
    // Siempre dicha: sin ella manda la sucursal elegida arriba, y «Todas» tiene que poder ganarle.
    if (many) query.set('sucursal', slug ?? ALL_BRANCHES_PARAM)
    const text = query.toString()
    return text ? `${base}?${text}` : base
  }
  const allOrdered = report.branches.reduce((sum, item) => sum + item.orderedCents, 0)
  const nextDay = shiftDay(report.day, 1)

  return (
    <AdmPage width="default" className="pb-16">
      {live
        ? listenIds.map((branchId) => (
            <PokeListener key={branchId} branchId={branchId} onPoke={poke} onStatus={onStatus} />
          ))
        : null}

      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-serif text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          {report.isToday ? 'Hoy, ' : ''}
          {report.isToday ? dayWords(report.day) : capital(dayWords(report.day))}
        </h1>
        <LiveChip
          isToday={report.isToday}
          channel={channel}
          loadedAt={report.loadedAt}
          problem={problem}
        />
        <nav aria-label="Otro día" className="ms-auto flex items-center gap-1.5">
          <DayLink href={href({ day: shiftDay(report.day, -1) })} label="Día anterior">
            <ChevronLeft aria-hidden className="size-4" />
          </DayLink>
          {report.isToday ? null : (
            <>
              <DayLink
                href={nextDay <= today ? href({ day: nextDay }) : null}
                label="Día siguiente"
              >
                <ChevronRight aria-hidden className="size-4" />
              </DayLink>
              <PillLink href={href({ day: today })} scroll={false}>
                Hoy
              </PillLink>
            </>
          )}
        </nav>
      </header>

      {many ? (
        <nav
          aria-label="Sucursal"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0"
        >
          <PillLink
            href={href({ branch: null })}
            active={branch === null}
            scroll={false}
            count={allOrdered > 0 ? formatCentsShort(allOrdered) : undefined}
          >
            Todas
          </PillLink>
          {report.branches.map((item) => (
            <PillLink
              key={item.id}
              href={href({ branch: item.slug })}
              active={branch?.id === item.id}
              scroll={false}
              count={item.orderedCents > 0 ? formatCentsShort(item.orderedCents) : undefined}
            >
              <span
                aria-hidden
                className="me-1.5 inline-block size-2 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              {branchLabel(item)}
            </PillLink>
          ))}
        </nav>
      ) : null}

      <LiveHero report={report} branchName={branch?.name ?? null} />

      <LiveFigures report={report} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <HourRhythm report={report} className="lg:col-span-7" />
        <LiveFeed report={report} className="lg:col-span-5" many={many && branch === null} />
      </div>

      <ProductRanking report={report} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
        <div className="min-w-0 space-y-6">
          <MethodsPanel report={report} />
          {report.isToday ? <OpenTablesPanel report={report} tenantSlug={tenantSlug} /> : null}
          <WatchPanel report={report} />
        </div>
        <div className="min-w-0 space-y-6">
          <TeamPanel report={report} />
          <KitchenPanel report={report} />
          <ShiftsPanel report={report} tenantSlug={tenantSlug} many={many && branch === null} />
        </div>
      </div>

      <UnsoldPanel report={report.unsold} timeZone={report.timeZone} isToday={report.isToday} />

      {recent && recent.days.length > 0 ? (
        <RecentDaysPanel
          recent={recent}
          current={report.day}
          today={today}
          // Lo de hoy, al día: la tira se leyó al entrar y el cobrado se mueve.
          todayCents={report.isToday ? report.money.collectedCents : null}
          hrefOf={(day) => href({ day })}
        />
      ) : null}
    </AdmPage>
  )
}

/** Escucha el canal en vivo de una sucursal y avisa cómo está. No dibuja nada. */
function PokeListener({
  branchId,
  onPoke,
  onStatus,
}: {
  branchId: string
  onPoke: () => void
  onStatus: (branchId: string, status: LiveStatus) => void
}) {
  const status = usePosPoke(branchId, (what) => {
    // La carta y los pedidos de permiso no cambian lo vendido.
    if (what === 'menu' || what === 'approvals') return
    onPoke()
  })
  useEffect(() => {
    onStatus(branchId, status)
  }, [branchId, status, onStatus])
  return null
}

function DayLink({
  href,
  label,
  children,
}: {
  href: string | null
  label: string
  children: ReactNode
}) {
  const look =
    'inline-flex size-9 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-xs outline-none transition-colors duration-(--duration-fast) hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:size-11'
  if (!href) {
    return (
      <span aria-disabled="true" className={cn(look, 'opacity-40')} title={label}>
        <span className="sr-only">{label}</span>
        {children}
      </span>
    )
  }
  return (
    <Link href={href} scroll={false} aria-label={label} title={label} className={look}>
      {children}
    </Link>
  )
}
