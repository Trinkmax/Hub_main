'use client'

import { ExternalLink, UsersRound } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { RankBars } from '@/components/administracion/charts/rank-bars'
import { Panel } from '@/components/administracion/kit/panel'
import { StatusPill } from '@/components/administracion/kit/status-pill'
import { formatCentsShort } from '@/lib/money'
import { METHOD_LABEL } from '@/lib/pos/cash/types'
import { clockAt } from '@/lib/pos/order/clock'
import { spotWords, tablesAndSales } from '@/lib/pos/place'
import type { LiveReport } from '@/lib/pos/today/live'
import { branchLabel } from '@/lib/pos/today/summary'
import type { SalesPeriod, TodayShift } from '@/lib/pos/today/types'
import { cn } from '@/lib/utils'
import { KIND_SWATCH } from './hour-rhythm'
import { capital, count, dayWords, durationWords } from './words'

const money = (cents: number) => formatCentsShort(cents)

// ─── Cómo pagaron ────────────────────────────────────────────────────────────

/** Por qué medio entró la plata (con el recargo adentro, sin propinas), y cuánto se facturó. */
export function MethodsPanel({ report }: { report: LiveReport }) {
  const { summary } = report
  const top = summary.byMethod.reduce<(typeof summary.byMethod)[number] | null>(
    (best, entry) => (best === null || entry.cents > best.cents ? entry : best),
    null,
  )
  return (
    <Panel
      title={
        top && summary.byMethod.length > 1
          ? `El que más entró: ${METHOD_LABEL[top.method].toLowerCase()} (${top.share} %)`
          : 'Cómo pagaron'
      }
      description="Lo cobrado por cada medio, con el recargo de crédito adentro y sin las propinas."
    >
      {summary.byMethod.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {report.isToday ? 'Todavía no hay cobros.' : 'Ese día no hubo cobros.'}
        </p>
      ) : (
        <>
          <RankBars
            rows={summary.byMethod.map((entry) => ({
              key: entry.method,
              label: METHOD_LABEL[entry.method],
              cents: entry.cents,
              sub: count(entry.count, 'cobro', 'cobros'),
            }))}
            ariaLabel={`Cobrado por medio: ${summary.byMethod.map((entry) => `${METHOD_LABEL[entry.method]} ${money(entry.cents)}`).join(', ')}`}
          />
          <p className="mt-4 border-t border-border/60 pt-3 text-sm text-muted-foreground text-pretty">
            Con factura:{' '}
            <b className="font-semibold text-foreground">{money(summary.invoicedCents)}</b>. Sin
            factura:{' '}
            <b className="font-semibold text-foreground">{money(summary.notInvoicedCents)}</b>.
            {summary.tipCents > 0 ? (
              <>
                {' '}
                Propinas: <b className="font-semibold text-foreground">{money(summary.tipCents)}</b>
                .
              </>
            ) : null}
          </p>
        </>
      )}
    </Panel>
  )
}

// ─── Quién comandó ───────────────────────────────────────────────────────────

/** Lo que mandó cada persona del equipo desde su comanda (sin lo dado de baja ni los descuentos). */
export function TeamPanel({ report }: { report: LiveReport }) {
  const first = report.team[0]
  return (
    <Panel
      title={
        first && report.team.length > 1 ? `El que más comandó: ${first.name}` : 'Quién comandó'
      }
      description="Lo que mandó cada uno desde su comanda, sin lo que se dio de baja ni los descuentos."
    >
      {report.team.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {report.isToday ? 'Todavía nadie comandó.' : 'Ese día no hubo comandas.'}
        </p>
      ) : (
        <RankBars
          rows={report.team.map((person) => ({
            key: person.key,
            label: person.name,
            cents: person.cents,
            sub: [
              count(person.tickets, 'comanda', 'comandas'),
              person.tables > 0 || person.counter === 0
                ? count(person.tables, 'mesa', 'mesas')
                : null,
              person.counter > 0 ? `${person.counter} en el mostrador` : null,
              count(person.units, 'producto', 'productos'),
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
          ariaLabel={`Comandado por persona: ${report.team.map((person) => `${person.name} ${money(person.cents)}`).join(', ')}`}
        />
      )}
    </Panel>
  )
}

// ─── La cocina ───────────────────────────────────────────────────────────────

/** Cuánto tarda cada estación en marcar «listo» y, hoy, qué tiene esperando. */
export function KitchenPanel({ report }: { report: LiveReport }) {
  const stations = report.kitchen
  if (stations.length === 0) return null
  const food = report.kitchenByKind.food.medianMinutes
  const drink = report.kitchenByKind.drink.medianMinutes
  const title =
    food !== null && drink !== null
      ? `La comida sale en ${food} min; la bebida, en ${drink}`
      : food !== null
        ? `La comida sale en ${food} min`
        : drink !== null
          ? `La bebida sale en ${drink} min`
          : 'La cocina'
  return (
    <Panel
      title={title}
      description="En la mitad de los casos: desde que llega la comanda hasta que la estación la marca lista."
    >
      <ul className="-my-1 divide-y divide-border/60" data-testid="hoy-cocina">
        {stations.map((station) => (
          <li key={station.stationId} className="flex items-center gap-3 py-2.5">
            <span
              aria-hidden
              className={cn(
                'size-2.5 shrink-0 rounded-[3px]',
                KIND_SWATCH[station.kind === 'drink' ? 'drink' : 'food'],
              )}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{station.name}</p>
              <p className="text-xs text-muted-foreground text-pretty">
                {station.done > 0 ? count(station.done, 'listo', 'listos') : 'Nada marcado listo'}
                {report.isToday && station.queued > 0 ? (
                  <span className="font-medium text-warning-text"> · {station.queued} en cola</span>
                ) : null}
              </p>
            </div>
            <p className="shrink-0 text-right font-serif text-xl font-semibold leading-none">
              {station.medianMinutes === null ? '—' : station.medianMinutes}
              {station.medianMinutes === null ? null : (
                <span className="ms-1 font-sans text-xs font-normal text-muted-foreground">
                  min
                </span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

// ─── Las mesas abiertas ──────────────────────────────────────────────────────

/** Cuántas MESAS ABIERTAS se listan antes de «y N más». */
const OPEN_SHOWN = 8

/** Las mesas abiertas de hoy, de la que más debe a la que menos, con cuánto llevan sentadas. */
export function OpenTablesPanel({
  report,
  tenantSlug,
}: {
  report: LiveReport
  tenantSlug: string
}) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const tables = report.openTables
  const sales = tables.filter((table) => table.counter).length
  const many = report.branchId === null && report.branches.length > 1
  const nameOf = (branchId: string) => {
    const branch = report.branches.find((item) => item.id === branchId)
    return branch ? branchLabel(branch) : null
  }
  return (
    <Panel
      title={
        tables.length === 0
          ? 'No hay mesas abiertas'
          : `${tablesAndSales(tables.length - sales, sales, 'mesa abierta', 'mesas abiertas')}, ${money(report.money.openCents)} por cobrar`
      }
      description="De la que más debe a la que menos."
      action={
        <Link
          href={`/${tenantSlug}/salon`}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1 rounded-md text-sm font-medium underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Ver el salón
          <ExternalLink aria-hidden className="size-3.5" />
        </Link>
      }
    >
      {tables.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Cuando se siente alguien, la mesa aparece acá.
        </p>
      ) : (
        <ul className="-my-1 divide-y divide-border/60" data-testid="hoy-mesas-abiertas">
          {tables.slice(0, OPEN_SHOWN).map((table) => (
            <li key={table.sessionId} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="min-w-16 shrink-0 font-medium">{spotWords(table.label)}</span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {table.partySize ? (
                  <span className="inline-flex items-center gap-1">
                    <UsersRound aria-hidden className="size-3.5" />
                    {table.partySize}
                  </span>
                ) : null}
                <span>
                  {now === null
                    ? clockAt(table.openedAt, report.timeZone)
                    : durationWords(now - Date.parse(table.openedAt))}
                </span>
                {many && nameOf(table.branchId) ? <span>{nameOf(table.branchId)}</span> : null}
                {table.billRequested ? <StatusPill tone="warn">Pidió la cuenta</StatusPill> : null}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">
                {money(table.pendingCents)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {tables.length > OPEN_SHOWN ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Y {count(tables.length - OPEN_SHOWN, 'mesa más', 'mesas más')}.
        </p>
      ) : null}
    </Panel>
  )
}

// ─── Para mirar ──────────────────────────────────────────────────────────────

/** Lo que conviene revisar: no son errores, es lo que alguien decidió a mano (y alguna mesa olvidada). */
export function WatchPanel({ report }: { report: LiveReport }) {
  const { summary, floor } = report
  return (
    <Panel
      title="Para mirar"
      description="No son errores: es lo que alguien decidió a mano, para revisar."
    >
      <ul className="divide-y divide-border/60" data-testid="hoy-para-mirar">
        {floor.stale.length > 0 ? (
          <Watch
            label="Mesas abiertas de otro día"
            value={String(floor.stale.length)}
            note={floor.stale
              .slice(0, 3)
              .map(
                (table) =>
                  `${spotWords(table.label)}, desde el ${new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'numeric', timeZone: report.timeZone }).format(new Date(table.openedAt))}`,
              )
              .join(' · ')}
            flag
          />
        ) : null}
        <Watch
          label="Descuentos"
          value={summary.discountCents > 0 ? money(summary.discountCents) : 'Ninguno'}
          note={
            summary.discountedTables > 0
              ? `En ${count(summary.discountedTables, 'mesa', 'mesas')}`
              : null
          }
          flag={summary.discountCents > 0}
        />
        <Watch
          label="Productos dados de baja"
          value={summary.voidedLines > 0 ? money(summary.voidedCents) : 'Ninguno'}
          note={summary.voidedLines > 0 ? count(summary.voidedLines, 'renglón', 'renglones') : null}
          flag={summary.voidedLines > 0}
        />
        <Watch
          label="Cobros anulados"
          value={summary.voidedPayments > 0 ? String(summary.voidedPayments) : 'Ninguno'}
          note={null}
          flag={summary.voidedPayments > 0}
        />
        <Watch
          label="Cobros corregidos"
          value={summary.correctedPayments > 0 ? String(summary.correctedPayments) : 'Ninguno'}
          note={
            summary.correctedPayments > 0 ? 'Se cambió el medio, la factura o el recargo' : null
          }
          flag={summary.correctedPayments > 0}
        />
        <Watch
          label="Cajas que no cuadraron"
          value={
            summary.shiftsOff > 0
              ? formatCentsShort(summary.shiftDifferenceCents, { sign: 'always' })
              : summary.closedShifts > 0
                ? 'Todas cuadraron'
                : 'Todavía no cerró ninguna'
          }
          note={summary.shiftsOff > 0 ? count(summary.shiftsOff, 'turno', 'turnos') : null}
          flag={summary.shiftsOff > 0}
        />
      </ul>
    </Panel>
  )
}

function Watch({
  label,
  value,
  note,
  flag,
}: {
  label: string
  value: string
  note: string | null
  /** Hay algo para mirar: va resaltado. */
  flag: boolean
}) {
  return (
    <li className="flex items-baseline justify-between gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
      <span className="min-w-0">
        <span className="font-medium">{label}</span>
        {note ? (
          <span className="block text-xs text-muted-foreground text-pretty">{note}</span>
        ) : null}
      </span>
      <span
        className={cn(
          'shrink-0 tabular-nums',
          flag ? 'font-semibold text-warning-text' : 'text-muted-foreground',
        )}
      >
        {value}
      </span>
    </li>
  )
}

// ─── Turnos de caja ──────────────────────────────────────────────────────────

export function ShiftsPanel({
  report,
  tenantSlug,
  many,
}: {
  report: LiveReport
  tenantSlug: string
  /** Hay más de una sucursal a la vista: cada turno dice de cuál es. */
  many: boolean
}) {
  const shifts = report.shifts
  const branchOf = (branchId: string) => report.branches.find((item) => item.id === branchId)
  return (
    <Panel
      title="Turnos de caja"
      description="El detalle de cada uno (la cinta, los retiros, el arqueo) está en Caja."
    >
      {shifts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {report.isToday ? 'Todavía no se abrió ninguna caja.' : 'Ese día no hubo turnos de caja.'}
        </p>
      ) : (
        <ul className="divide-y divide-border/60" data-testid="hoy-turnos">
          {shifts.map((shift) => {
            const branch = branchOf(shift.branchId)
            return (
              <ShiftRow
                key={shift.id}
                shift={shift}
                branchName={many && branch ? branchLabel(branch) : null}
                timeZone={report.timeZone}
                // Un turno cerrado abre directo su cierre (el ticket entero); el abierto, la caja.
                href={`/${tenantSlug}/salon/caja?sucursal=${encodeURIComponent(branch?.slug ?? '')}${
                  shift.status === 'closed' ? `&turno=${shift.id}` : ''
                }`}
              />
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

function ShiftRow({
  shift,
  branchName,
  timeZone,
  href,
}: {
  shift: TodayShift
  branchName: string | null
  timeZone: string
  href: string
}) {
  const diff = shift.differenceCents ?? 0
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-3 text-sm first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium">
          {shift.label ?? 'Turno'}
          {branchName ? (
            <span className="ml-2 font-normal text-muted-foreground">{branchName}</span>
          ) : null}
        </p>
        <p className="text-xs text-muted-foreground text-pretty">
          Abrió {shift.openedByName} a las {clockAt(shift.openedAt, timeZone)}
          {shift.status === 'closed' && shift.closedAt
            ? ` · cerró ${shift.closedByName ?? ''} a las ${clockAt(shift.closedAt, timeZone)}`
            : ''}
        </p>
      </div>
      <div className="flex items-center gap-3">
        {shift.status === 'open' ? (
          <StatusPill tone="info">Abierto</StatusPill>
        ) : diff === 0 ? (
          <StatusPill tone="ok">Cuadró</StatusPill>
        ) : (
          <StatusPill tone="warn">
            {diff > 0 ? 'Sobraron' : 'Faltaron'} {formatCentsShort(Math.abs(diff))}
          </StatusPill>
        )}
        <Link
          href={href}
          className="rounded-md text-sm font-medium underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {shift.status === 'closed' ? 'Ver el cierre' : 'Ver en Caja'}
        </Link>
      </div>
    </li>
  )
}

// ─── Los últimos días ────────────────────────────────────────────────────────

/** Los últimos días como una tira de columnas: cada una lleva a su día. */
export function RecentDaysPanel({
  recent,
  current,
  today,
  todayCents,
  hrefOf,
}: {
  recent: SalesPeriod
  current: string
  today: string
  /** Lo cobrado hoy, al día (la tira se leyó al entrar). `null` = usar lo leído. */
  todayCents: number | null
  hrefOf: (day: string) => string
}) {
  const days = recent.days.map((day) =>
    day.day === today && todayCents !== null ? { ...day, salesCents: todayCents } : day,
  )
  const top = Math.max(1, ...days.map((day) => day.salesCents))
  const weekday = (day: string) =>
    new Intl.DateTimeFormat('es-AR', { weekday: 'narrow', timeZone: 'UTC' }).format(
      new Date(`${day}T12:00:00.000Z`),
    )
  return (
    <Panel
      title={`Los últimos ${days.length} días`}
      description={
        recent.activeDays === 0
          ? 'Todavía no hay ventas en estos días.'
          : `Lo cobrado cada día. ${money(recent.salesCents)} en ${count(recent.activeDays, 'día con ventas', 'días con ventas')}${recent.averageCents === null ? '' : `: ${money(recent.averageCents)} por día`}.${recent.best ? ` El mejor fue el ${dayWords(recent.best.day)}, con ${money(recent.best.salesCents)}.` : ''}`
      }
    >
      <ol className="flex h-28 items-end gap-1 sm:gap-1.5" data-testid="hoy-ultimos-dias">
        {days.map((day) => {
          const selected = day.day === current
          const height =
            day.salesCents > 0 ? Math.max(6, Math.round((day.salesCents / top) * 100)) : 0
          const words = `${capital(dayWords(day.day))}: ${day.salesCents > 0 ? money(day.salesCents) : 'sin ventas'}`
          return (
            <li key={day.day} className="flex h-full min-w-0 flex-1 flex-col justify-end">
              <Link
                href={hrefOf(day.day)}
                scroll={false}
                aria-current={selected ? 'date' : undefined}
                aria-label={words}
                title={words}
                className="group flex h-full flex-col justify-end gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  aria-hidden
                  className={cn(
                    'block w-full rounded-t-[4px] transition-colors duration-(--duration-fast)',
                    height === 0 && 'h-px bg-border',
                    height > 0 &&
                      (selected
                        ? 'bg-foreground'
                        : 'bg-foreground/30 group-hover:bg-foreground/55'),
                  )}
                  style={height > 0 ? { height: `${height}%` } : undefined}
                />
                <span
                  aria-hidden
                  className={cn(
                    'text-center text-[11px] uppercase leading-none tabular-nums',
                    selected ? 'font-semibold text-foreground' : 'text-muted-foreground',
                    day.day === today && 'underline underline-offset-2',
                  )}
                >
                  {weekday(day.day)}
                </span>
              </Link>
            </li>
          )
        })}
      </ol>
    </Panel>
  )
}
