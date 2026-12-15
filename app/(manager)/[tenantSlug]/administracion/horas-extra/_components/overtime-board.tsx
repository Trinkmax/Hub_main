'use client'

import { ArrowUpRight, Banknote, ClockPlus, Plus, X } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ActionSheetBody,
  ActionSheetFooter,
  ActionSheetHeader,
} from '@/components/administracion/action-sheet'
import { StatusPill } from '@/components/administracion/kit/status-pill'
import { Planilla, PlanillaBar, PlanillaTitle } from '@/components/administracion/planilla'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetClose, SheetContent } from '@/components/ui/sheet'
import { dismissOvertime, voidOvertime } from '@/lib/accounting/actions/overtime'
import {
  cellLevel,
  hoursCell,
  hoursLabel,
  medianRate,
  monthDays,
  OVERTIME_VOID_REASONS,
  type OvertimeEvent,
  type OvertimeForm as OvertimeFormData,
  type OvertimeLevel,
  type OvertimeRow,
  overtimeAsPosCash,
  overtimeRows,
  rateCents,
  rateLabel,
  rateOutlier,
  stateLabel,
  waitingWords,
} from '@/lib/accounting/overtime'
import type { PayrollEmployee } from '@/lib/accounting/payroll'
import { monthName, WEEKDAY_NAMES, WEEKDAY_NAMES_MIN, weekdayOf } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { MovementDialog, type MovementSource } from '../../sueldos/_components/payroll-dialogs'
import { type BranchOption, OvertimeForm, shortDay } from './overtime-form'

/** La hoja que se usa en toda la sección: la pantalla entera en el celular, 560 px desde `sm`. */
const SHEET =
  'w-full gap-0 overflow-hidden p-0 sm:max-w-[35rem] sm:rounded-l-3xl ease-(--ease-out) data-[state=closed]:duration-200 data-[state=open]:duration-300 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none'

const QUIET =
  'inline-flex min-h-8 items-center rounded-sm text-sm font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11'

/** El tono de un casillero, de una hora a tres o más. */
const CELL_TONE: Readonly<Record<1 | 2 | 3, string>> = {
  1: 'bg-primary/20 text-foreground',
  2: 'bg-primary/45 text-foreground',
  3: 'bg-primary text-primary-foreground',
}

/** «sábado 13 de diciembre» */
function longDay(iso: string): string {
  return `${WEEKDAY_NAMES[weekdayOf(iso)] ?? ''} ${Number(iso.slice(8, 10))} de ${monthName(Number(iso.slice(5, 7)))}`
}

/** Una persona que no vino en la planilla de Sueldos (de baja, o la planilla no se pudo leer): lo mínimo para pasarla. */
function fallbackEmployee(event: OvertimeEvent): PayrollEmployee {
  return {
    id: event.employeeId,
    name: event.employeeName,
    branchId: event.branchId,
    payFrequency: 'monthly',
    active: true,
    notes: null,
    salaryCents: 0,
    advancesCents: 0,
    paidCents: 0,
    movements: [],
  }
}

type OpenSheet =
  | { kind: 'load'; personId: string | null }
  | { kind: 'edit'; event: OvertimeEvent }
  | { kind: 'person'; employeeId: string; day: string | null }
  | null

/**
 * El cuerpo de «Horas extra» (audios de un socio, 14/12/2026): la barra con el mes y «Cargar horas extra», la bandeja de
 * lo que falta pasar a los libros (los socios), y la planilla del mes: una fila por persona y un casillero por noche,
 * pintado según cuántas horas hizo. Es la forma del control que pidió el socio: quién, cuántas, cuándo y cuánto se pagó,
 * de un vistazo, y lo raro (una hora pagada muy distinto) marcado.
 *
 * Tocar a alguien (o una noche suya) abre su ficha del mes: cada renglón, quién lo cargó, y lo que se puede hacer con él.
 */
export function OvertimeBoard({
  tenantSlug,
  month,
  today,
  level,
  events,
  form,
  branches,
  currentBranchId,
  showBranch,
  employees,
  bar,
  totals,
  openLoad,
}: {
  tenantSlug: string
  /** `yyyy-MM`. */
  month: string
  /** Hoy para el bar. */
  today: string
  level: OvertimeLevel
  events: readonly OvertimeEvent[]
  /** Lo que necesita el formulario (`null`: no carga, o no llegó y se pide al abrir). */
  form: OvertimeFormData | null
  /** Las sucursales que ve la pantalla. */
  branches: readonly BranchOption[]
  /** La que se mira arriba; `null` en «Todas». */
  currentBranchId: string | null
  /** Decir de qué sucursal es cada renglón (en «Todas», con varias). */
  showBranch: boolean
  /** La planilla de Sueldos del mes (solo los socios: para pasar a los libros). */
  employees: readonly PayrollEmployee[] | null
  /** Lo de la izquierda de la barra (el mes y la marca de solo lectura). */
  bar: ReactNode
  /** El totalizador del mes (lo arma la página). */
  totals: ReactNode
  /** Abrir la hoja de carga al entrar (`?cargar=1`). */
  openLoad: boolean
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const loads = level === 'full' || level === 'staff'
  const [sheet, setSheet] = useState<OpenSheet>(() =>
    openLoad && loads ? { kind: 'load', personId: null } : null,
  )
  const [voiding, setVoiding] = useState<OvertimeEvent | null>(null)
  const [passing, setPassing] = useState<{ ids: string[]; position: number } | null>(null)

  // El link «cargar» ya abrió la hoja: se saca de la URL para que volver o recargar no la abra de nuevo.
  useEffect(() => {
    if (!searchParams.has('cargar')) return
    const next = new URLSearchParams(searchParams.toString())
    next.delete('cargar')
    const query = next.toString()
    router.replace(`${pathname}${query ? `?${query}` : ''}`, { scroll: false })
  }, [searchParams, pathname, router])

  const rows = useMemo(() => overtimeRows(events), [events])
  const days = useMemo(() => monthDays(month), [month])
  const median = useMemo(() => medianRate(events), [events])
  const branchName = useMemo(() => new Map(branches.map((b) => [b.id, b.name])), [branches])
  const employeesById = useMemo(
    () => new Map((employees ?? []).map((employee) => [employee.id, employee])),
    [employees],
  )
  // Lo que espera un socio, lo más viejo primero (como la bandeja de la caja).
  const waiting = useMemo(
    () =>
      events
        .filter((e) => e.canPass && e.state === 'waiting')
        .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.at < b.at ? -1 : 1)),
    [events],
  )
  const waitingCents = waiting.reduce((sum, e) => sum + e.amountCents, 0)

  const openPerson = (employeeId: string, day: string | null = null) =>
    setSheet({ kind: 'person', employeeId, day })

  const passingEvent = passing
    ? (events.find((e) => e.id === passing.ids[passing.position]) ?? null)
    : null
  const passingSource: MovementSource | null = (() => {
    if (!passingEvent || !passing) return null
    const posCash = overtimeAsPosCash(
      passingEvent,
      passingEvent.branchId ? (branchName.get(passingEvent.branchId) ?? null) : null,
    )
    if (!posCash) return null
    return {
      posCash,
      // Un retiro de una app vieja (`cash`) se pasa como cualquier retiro de la caja; lo cargado acá, por su renglón.
      overtime:
        passingEvent.source === 'entry'
          ? { id: passingEvent.id, fromRegister: passingEvent.fromRegister }
          : null,
      step: { index: passing.position + 1, total: passing.ids.length },
    }
  })()

  const nextPass = () => {
    setPassing((current) => {
      if (!current) return null
      const position = current.position + 1
      return position < current.ids.length ? { ...current, position } : null
    })
  }

  const startPassing = (fromId?: string) => {
    const ids = waiting.map((e) => e.id)
    // Una que no espera (una que se había dicho que no iba a los libros): esa sola.
    if (fromId && !ids.includes(fromId)) {
      setPassing({ ids: [fromId], position: 0 })
      return
    }
    const start = fromId ? Math.max(0, ids.indexOf(fromId)) : 0
    const ordered = [...ids.slice(start), ...ids.slice(0, start)]
    if (ordered.length > 0) setPassing({ ids: ordered, position: 0 })
  }

  const person =
    sheet?.kind === 'person' ? (rows.find((r) => r.employeeId === sheet.employeeId) ?? null) : null

  return (
    <>
      <PlanillaBar>
        {bar}
        {loads ? (
          <Button
            type="button"
            className="ml-auto max-sm:hidden"
            onClick={() => setSheet({ kind: 'load', personId: null })}
          >
            <ClockPlus className="size-4" aria-hidden />
            Cargar horas extra
          </Button>
        ) : null}
      </PlanillaBar>

      {totals}

      {level === 'full' && waiting.length > 0 ? (
        <section
          aria-label="Falta pasar a los libros"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-warning/40 bg-warning/[0.07] px-4 py-3"
        >
          <Banknote className="size-5 shrink-0 text-warning-text" aria-hidden />
          <p className="min-w-0 flex-1 text-sm text-pretty">
            <b className="font-semibold">{waitingWords(waiting.length)}</b> ·{' '}
            {formatCentsShort(waitingCents)}.{' '}
            <span className="text-muted-foreground">
              Sueldos ya las cuenta; falta el comprobante de cada una.
            </span>
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="bg-card pointer-coarse:h-11"
            onClick={() => startPassing()}
          >
            {waiting.length === 1 ? 'Pasarla' : 'Pasarlas, una por una'}
          </Button>
        </section>
      ) : null}

      <Planilla>
        <PlanillaTitle
          title={`${capitalize(monthName(Number(month.slice(5, 7))))}, noche por noche`}
          actions={
            rows.length > 0 ? (
              <span className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden>
                <Legend level={1}>1 h</Legend>
                <Legend level={2}>2 h</Legend>
                <Legend level={3}>3 h o más</Legend>
              </span>
            ) : null
          }
        />
        {rows.length === 0 ? (
          <EmptyMonth
            month={month}
            loads={loads}
            onLoad={() => setSheet({ kind: 'load', personId: null })}
          />
        ) : (
          <>
            <TimeCard
              rows={rows}
              days={days}
              today={today}
              median={median}
              showDots={level === 'full'}
              onPerson={openPerson}
            />
            <PhoneCards
              rows={rows}
              days={days}
              today={today}
              median={median}
              onPerson={openPerson}
            />
          </>
        )}
      </Planilla>

      {loads && rows.length > 0 ? (
        // En el celular, el botón grande abajo (donde llega el pulgar), como «＋ Cargar» en el resto de la sección. Con el
        // mes vacío no hace falta: el botón está en el medio de la pantalla.
        <>
          <div aria-hidden="true" className="h-20 sm:hidden" />
          <Button
            type="button"
            onClick={() => setSheet({ kind: 'load', personId: null })}
            className="fixed right-4 bottom-[max(calc(env(safe-area-inset-bottom)+1rem),calc(var(--dock-space,0px)+0.25rem))] z-30 h-14 rounded-full px-5 text-base shadow-lg ring-4 ring-background sm:hidden"
          >
            <Plus className="size-5" aria-hidden />
            Cargar horas extra
          </Button>
        </>
      ) : null}

      <Sheet
        open={sheet !== null}
        onOpenChange={(open) => {
          if (!open) setSheet(null)
        }}
      >
        <SheetContent side="right" showClose={false} className={SHEET}>
          <div className="flex h-full min-h-0 flex-col">
            {sheet?.kind === 'load' || sheet?.kind === 'edit' ? (
              <OvertimeForm
                key={sheet.kind === 'edit' ? sheet.event.id : `nueva-${sheet.personId ?? ''}`}
                tenantSlug={tenantSlug}
                form={form}
                branches={branches}
                defaultBranchId={currentBranchId}
                editing={sheet.kind === 'edit' ? sheet.event : null}
                personId={sheet.kind === 'load' ? sheet.personId : null}
                today={today}
                onDone={() => setSheet(null)}
              />
            ) : person ? (
              <PersonSheet
                row={person}
                month={month}
                focusDay={sheet?.kind === 'person' ? sheet.day : null}
                level={level}
                median={median}
                branchName={branchName}
                showBranch={showBranch}
                loads={loads}
                onLoad={() => setSheet({ kind: 'load', personId: person.employeeId })}
                onEdit={(event) => setSheet({ kind: 'edit', event })}
                onVoid={setVoiding}
                onPass={(event) => {
                  setSheet(null)
                  startPassing(event.id)
                }}
                onDismissed={() => router.refresh()}
                tenantSlug={tenantSlug}
              />
            ) : null}
            <SheetClose
              className="absolute top-3 right-3 grid size-11 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:top-5 sm:right-5"
              aria-label="Cerrar"
            >
              <X className="size-5" aria-hidden />
            </SheetClose>
          </div>
        </SheetContent>
      </Sheet>

      <VoidDialog
        tenantSlug={tenantSlug}
        event={voiding}
        onClose={() => setVoiding(null)}
        onVoided={() => {
          setVoiding(null)
          router.refresh()
        }}
      />

      {passingEvent && passingSource ? (
        <MovementDialog
          key={passingEvent.id}
          kind="overtime"
          employee={employeesById.get(passingEvent.employeeId) ?? fallbackEmployee(passingEvent)}
          month={passingEvent.day.slice(0, 7)}
          source={passingSource}
          onClose={() => setPassing(null)}
          onSaved={nextPass}
        />
      ) : null}
    </>
  )
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function Legend({ level, children }: { level: 1 | 2 | 3; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('size-3 rounded-[4px]', CELL_TONE[level])} />
      {children}
    </span>
  )
}

function EmptyMonth({
  month,
  loads,
  onLoad,
}: {
  month: string
  loads: boolean
  onLoad: () => void
}) {
  return (
    <div className="grid justify-items-center gap-3 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
        <ClockPlus className="size-6" aria-hidden />
      </span>
      <p className="font-serif text-xl font-semibold tracking-tight">
        Todavía no hay horas extra en {monthName(Number(month.slice(5, 7)))}
      </p>
      <p className="max-w-md text-sm text-pretty text-muted-foreground">
        Cuando alguien se quede después de hora, se carga al cerrar el turno: quién, cuántas horas y
        cuánto se le pagó. Acá se ve todo el mes, persona por persona.
      </p>
      {loads ? (
        <Button type="button" onClick={onLoad} className="mt-1">
          <ClockPlus className="size-4" aria-hidden />
          Cargar horas extra
        </Button>
      ) : null}
    </div>
  )
}

/** Lo que se pagó la hora, con la marca si se va mucho de lo del mes (para mirar dos veces, no para frenar). */
function RateCell({ rate, median }: { rate: number | null; median: number | null }) {
  if (!rate) return <span className="text-muted-foreground">—</span>
  const outlier = rateOutlier(rate, median)
  return (
    <span
      className={cn('inline-flex items-center gap-1', outlier && 'font-semibold text-warning-text')}
      title={
        outlier === 'high'
          ? 'Se le pagó la hora bastante más que lo de este mes: revisá el monto.'
          : outlier === 'low'
            ? 'Se le pagó la hora bastante menos que lo de este mes: revisá el monto.'
            : undefined
      }
    >
      {outlier ? (
        <ArrowUpRight className={cn('size-3.5', outlier === 'low' && 'rotate-90')} aria-hidden />
      ) : null}
      {formatCentsShort(rate)}
      {outlier ? <span className="sr-only">(revisar: se va de lo de este mes)</span> : null}
    </span>
  )
}

/**
 * La planilla: una fila por persona, un casillero por noche. Desde `sm`; en el celular van tarjetas. Los días se reparten
 * el ancho (en una compu chica entran todos sin deslizar); el nombre y los totales quedan fijos.
 */
function TimeCard({
  rows,
  days,
  today,
  median,
  showDots,
  onPerson,
}: {
  rows: readonly OvertimeRow[]
  days: readonly string[]
  today: string
  median: number | null
  showDots: boolean
  onPerson: (employeeId: string, day?: string | null) => void
}) {
  const totals = days.map((day) => rows.reduce((sum, row) => sum + (row.days[day]?.hours ?? 0), 0))
  const hours = rows.reduce((sum, row) => sum + row.hours, 0)
  const cents = rows.reduce((sum, row) => sum + row.cents, 0)
  // La hora, de lo que dice cuántas horas fueron: un retiro sin horas no la infla (igual que en el totalizador).
  const rate = rateCents(
    rows.reduce((sum, row) => sum + row.hoursCents, 0),
    rows.reduce((sum, row) => sum + row.hours, 0),
  )
  return (
    <div className="relative overflow-x-auto max-sm:hidden">
      <table className="w-full min-w-[58rem] table-fixed border-collapse text-sm tabular-nums">
        <caption className="sr-only">Horas extra por persona y por noche</caption>
        <colgroup>
          <col className="w-40" />
          {days.map((day) => (
            <col key={day} />
          ))}
          <col className="w-16" />
          <col className="w-28" />
        </colgroup>
        <thead>
          <tr className="border-b border-border bg-secondary/50">
            <th
              scope="col"
              className="sticky left-0 z-[1] bg-secondary px-3 py-1.5 text-left text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              Persona
            </th>
            {days.map((day) => {
              const weekday = weekdayOf(day)
              const isToday = day === today
              return (
                <th
                  key={day}
                  scope="col"
                  className={cn(
                    'px-0 py-1 text-center text-[10px] font-medium leading-tight text-muted-foreground',
                    (weekday === 0 || weekday === 6) && 'bg-secondary',
                  )}
                >
                  <abbr title={WEEKDAY_NAMES[weekday]} className="block no-underline">
                    {WEEKDAY_NAMES_MIN[weekday]?.charAt(0).toUpperCase()}
                  </abbr>
                  <span
                    className={cn(
                      'mx-auto mt-0.5 grid size-5 place-items-center rounded-full text-[11px] font-semibold',
                      isToday ? 'bg-foreground text-background' : 'text-foreground',
                    )}
                  >
                    {Number(day.slice(8, 10))}
                  </span>
                </th>
              )
            })}
            <th
              scope="col"
              className="px-2 py-1.5 text-right text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              Horas
            </th>
            <th
              scope="col"
              className="px-3 py-1.5 text-right text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              Pagado
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.employeeId}
              className="group/row border-b border-border/60 transition-colors last:border-b-0 hover:bg-primary/[0.04] motion-reduce:transition-none"
            >
              <th
                scope="row"
                className="sticky left-0 z-[1] bg-card px-1.5 py-1 text-left font-normal group-hover/row:bg-[color-mix(in_oklab,var(--card),var(--primary)_4%)]"
              >
                <button
                  type="button"
                  onClick={() => onPerson(row.employeeId)}
                  className="block w-full truncate rounded-md px-1.5 py-1.5 text-left font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {row.name}
                </button>
              </th>
              {days.map((day) => {
                const cell = row.days[day]
                const level = cell ? cellLevel(cell.hours) : 0
                const weekend = weekdayOf(day) === 0 || weekdayOf(day) === 6
                return (
                  <td key={day} className={cn('p-[2px] text-center', weekend && 'bg-secondary/60')}>
                    {cell && level > 0 ? (
                      <button
                        type="button"
                        onClick={() => onPerson(row.employeeId, day)}
                        aria-label={`${row.name}, ${longDay(day)}: ${hoursLabel(cell.hours)}, ${formatCentsShort(cell.cents)}`}
                        className={cn(
                          'relative mx-auto grid aspect-square w-full max-w-7 place-items-center rounded-[6px] text-[10px] font-semibold leading-none outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                          CELL_TONE[level as 1 | 2 | 3],
                          day === today &&
                            'ring-2 ring-foreground/70 ring-offset-1 ring-offset-card',
                        )}
                      >
                        {hoursCell(cell.hours)}
                        {showDots && cell.waiting ? (
                          <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-warning ring-2 ring-card" />
                        ) : null}
                      </button>
                    ) : cell ? (
                      // Plata sin horas (un retiro de una app vieja): un casillero con borde, sin número.
                      <button
                        type="button"
                        onClick={() => onPerson(row.employeeId, day)}
                        aria-label={`${row.name}, ${longDay(day)}: ${formatCentsShort(cell.cents)}, sin decir cuántas horas`}
                        className="mx-auto grid aspect-square w-full max-w-7 place-items-center rounded-[6px] border border-dashed border-primary/60 text-[10px] text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        $
                      </button>
                    ) : (
                      <span aria-hidden className="mx-auto block size-1 rounded-full bg-border" />
                    )}
                  </td>
                )
              })}
              <td className="px-2 py-1 text-right font-semibold">
                {row.hours > 0 ? hoursLabel(row.hours) : '—'}
              </td>
              <td className="px-3 py-1 text-right">
                <span className="block">{formatCentsShort(row.cents)}</span>
                <span className="block text-[11px] text-muted-foreground">
                  <RateCell rate={row.rateCents} median={median} />
                  {row.rateCents ? <span>/h</span> : null}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="adm-double-rule bg-secondary/30">
            <th
              scope="row"
              className="sticky left-0 z-[1] bg-secondary px-3 py-1.5 text-left text-[11px] font-semibold tracking-wide uppercase"
            >
              Total
            </th>
            {totals.map((value, index) => (
              <td
                key={days[index]}
                className="px-0 py-1.5 text-center text-[10px] font-medium text-muted-foreground"
              >
                {value > 0 ? hoursCell(Math.round(value * 100) / 100) : ''}
              </td>
            ))}
            <td className="px-2 py-1.5 text-right font-semibold">
              {hoursLabel(Math.round(hours * 100) / 100)}
            </td>
            <td className="px-3 py-1.5 text-right font-semibold">
              <span className="block">{formatCentsShort(cents)}</span>
              {rate ? (
                <span className="block text-[11px] font-normal text-muted-foreground">
                  {formatCentsShort(rate)}/h
                </span>
              ) : null}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** En el celular: una tarjeta por persona, con su mes en una tira de 30 rayitas (la de hoy, marcada). */
function PhoneCards({
  rows,
  days,
  today,
  median,
  onPerson,
}: {
  rows: readonly OvertimeRow[]
  days: readonly string[]
  today: string
  median: number | null
  onPerson: (employeeId: string) => void
}) {
  return (
    <ul className="divide-y divide-border/60 sm:hidden">
      {rows.map((row) => (
        <li key={row.employeeId}>
          <button
            type="button"
            onClick={() => onPerson(row.employeeId)}
            className="grid w-full gap-2 px-4 py-3 text-left outline-none active:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate font-medium">{row.name}</span>
              <span className="shrink-0 font-semibold tabular-nums">
                {row.hours > 0 ? hoursLabel(row.hours) : '—'}
              </span>
            </span>
            <span
              className="grid grid-cols-[repeat(31,minmax(0,1fr))] items-end gap-[2px]"
              aria-hidden
            >
              {days.map((day) => {
                const cell = row.days[day]
                const level = cell ? cellLevel(cell.hours) : 0
                return (
                  <span
                    key={day}
                    className={cn(
                      'rounded-[2px]',
                      level === 0 && (cell ? 'h-2 bg-primary/40' : 'h-1 bg-border'),
                      level === 1 && 'h-2.5 bg-primary/40',
                      level === 2 && 'h-4 bg-primary/65',
                      level === 3 && 'h-5 bg-primary',
                      // Hoy: la rayita vacía un poco más oscura; con horas, con su borde.
                      day === today &&
                        (cell
                          ? 'outline outline-1 outline-offset-1 outline-foreground/60'
                          : 'h-1.5 bg-foreground/35'),
                    )}
                  />
                )
              })}
            </span>
            <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground tabular-nums">
              <span>
                {row.lastDay
                  ? `Última: ${row.lastDay === today ? 'hoy' : shortDay(row.lastDay)}`
                  : 'Nada que sume'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  {formatCentsShort(row.cents)}
                </span>
                {row.rateCents ? (
                  <span>
                    · <RateCell rate={row.rateCents} median={median} />
                    /h
                  </span>
                ) : null}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** La ficha del mes de una persona: cada renglón, con quién lo cargó y lo que se puede hacer con él. */
function PersonSheet({
  tenantSlug,
  row,
  month,
  focusDay,
  level,
  median,
  branchName,
  showBranch,
  loads,
  onLoad,
  onEdit,
  onVoid,
  onPass,
  onDismissed,
}: {
  tenantSlug: string
  row: OvertimeRow
  month: string
  focusDay: string | null
  level: OvertimeLevel
  median: number | null
  branchName: ReadonlyMap<string, string>
  showBranch: boolean
  loads: boolean
  onLoad: () => void
  onEdit: (event: OvertimeEvent) => void
  onVoid: (event: OvertimeEvent) => void
  onPass: (event: OvertimeEvent) => void
  onDismissed: () => void
}) {
  const focused = useRef<HTMLLIElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al abrir con una noche elegida
  useEffect(() => {
    if (!focusDay) return
    const frame = requestAnimationFrame(() => focused.current?.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [])
  const [busy, setBusy] = useState<string | null>(null)
  // «No va a los libros» pregunta antes (deja de esperar y Sueldos deja de contarla).
  const [dismissing, setDismissing] = useState<OvertimeEvent | null>(null)

  const dismiss = async (event: OvertimeEvent) => {
    setBusy(event.id)
    try {
      const result = await dismissOvertime(tenantSlug, { id: event.id })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('Listo: esa no va a los libros.')
      setDismissing(null)
      onDismissed()
    } catch {
      toast.error('Se cortó: no sé si se guardó. Mirá la ficha de nuevo.')
    } finally {
      setBusy(null)
    }
  }

  const monthWord = monthName(Number(month.slice(5, 7)))
  const summary = [
    row.hours > 0 ? hoursLabel(row.hours) : null,
    formatCentsShort(row.cents),
    row.rateCents ? rateLabel(row.rateCents) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <ActionSheetHeader title={row.name} description={`${capitalize(monthWord)} · ${summary}`} />
      <ActionSheetBody>
        <ol className="grid gap-2.5">
          {row.events.map((event) => {
            const voided = event.state === 'voided'
            const dismissed = event.state === 'dismissed'
            const rate = rateCents(event.amountCents, event.hours)
            const outlier = !voided && rateOutlier(rate, median)
            const isFocus = focusDay !== null && event.day === focusDay
            const meta = [
              event.byName ? `Cargó ${event.byName}` : null,
              event.source === 'doc' ? 'Cargada en Sueldos' : null,
              event.fromRegister ? 'Salió del cajón' : null,
              showBranch && event.branchId ? branchName.get(event.branchId) : null,
            ].filter((part): part is string => Boolean(part))
            return (
              <li
                key={event.id}
                ref={isFocus ? focused : undefined}
                className={cn(
                  'grid gap-2 rounded-2xl border bg-card px-4 py-3 shadow-xs',
                  isFocus ? 'border-primary/60 ring-2 ring-primary/20' : 'border-border/70',
                  (voided || dismissed) && 'bg-secondary/40 shadow-none',
                )}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className={cn('text-sm', voided && 'text-muted-foreground line-through')}>
                    <b className="font-semibold">{capitalize(longDay(event.day))}</b>
                  </p>
                  <p
                    className={cn(
                      'shrink-0 text-right tabular-nums',
                      voided && 'text-muted-foreground line-through',
                    )}
                  >
                    <span className="font-semibold">
                      {event.hours ? hoursLabel(event.hours) : '¿horas?'}
                    </span>
                    <span className="text-muted-foreground"> · </span>
                    <span>{formatCentsShort(event.amountCents)}</span>
                  </p>
                </div>
                {event.note ? <p className="text-sm text-pretty">{event.note}</p> : null}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
                  <StatusPill
                    tone={
                      voided
                        ? 'muted'
                        : event.state === 'waiting'
                          ? level === 'staff'
                            ? 'ok'
                            : 'warn'
                          : dismissed
                            ? 'muted'
                            : 'ok'
                    }
                  >
                    {stateLabel(event.state, level)}
                  </StatusPill>
                  {meta.length > 0 ? <span>{meta.join(' · ')}</span> : null}
                  {outlier && rate ? (
                    <span className="font-medium text-warning-text">
                      {formatCentsShort(rate)} la hora:{' '}
                      {outlier === 'high' ? 'bastante más' : 'bastante menos'} que lo del mes
                    </span>
                  ) : null}
                </div>
                {voided && (event.voidedByName || event.voidReason) ? (
                  <p className="text-xs text-muted-foreground">
                    Anulada{event.voidedByName ? ` por ${event.voidedByName}` : ''}
                    {event.voidReason ? `: ${event.voidReason}` : ''}
                  </p>
                ) : null}
                {!voided && (event.canEdit || event.canVoid || event.canPass) ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {event.canPass && level === 'full' ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="bg-card pointer-coarse:h-11"
                        onClick={() => onPass(event)}
                      >
                        Pasar a los libros
                      </Button>
                    ) : null}
                    {event.canEdit && loads ? (
                      <button type="button" className={QUIET} onClick={() => onEdit(event)}>
                        Corregir
                      </button>
                    ) : null}
                    {event.canVoid && loads ? (
                      <button type="button" className={QUIET} onClick={() => onVoid(event)}>
                        Anular
                      </button>
                    ) : null}
                    {event.canPass && event.state === 'waiting' && level === 'full' ? (
                      <button
                        type="button"
                        className={QUIET}
                        disabled={busy === event.id}
                        onClick={() => setDismissing(event)}
                      >
                        No va a los libros
                      </button>
                    ) : null}
                  </div>
                ) : !voided &&
                  event.fromRegister &&
                  level === 'staff' &&
                  event.state === 'waiting' ? (
                  <p className="text-xs text-muted-foreground">
                    Salió del cajón de un turno que ya cerró: si hay que anularla, avisale a un
                    socio.
                  </p>
                ) : null}
              </li>
            )
          })}
        </ol>
      </ActionSheetBody>
      <AlertDialog
        open={dismissing !== null}
        onOpenChange={(open) => {
          if (!open) setDismissing(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Esta no va a los libros?</AlertDialogTitle>
            <AlertDialogDescription>
              {dismissing
                ? `${capitalize(longDay(dismissing.day))} · ${formatCentsShort(dismissing.amountCents)}. Deja de esperar y Sueldos deja de contarla. Si fue un error, se puede pasar igual desde acá.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy !== null}
              onClick={(e) => {
                e.preventDefault()
                if (dismissing) void dismiss(dismissing)
              }}
            >
              No va a los libros
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {loads ? (
        <ActionSheetFooter>
          <Button type="submit" onClick={onLoad}>
            <ClockPlus className="size-4" aria-hidden />
            Cargar horas extra a {row.name.split(' ')[0]}
          </Button>
        </ActionSheetFooter>
      ) : null}
    </>
  )
}

/** Anular: con un motivo de un toque (queda a la vista, tachada, con quién y por qué). */
function VoidDialog({
  tenantSlug,
  event,
  onClose,
  onVoided,
}: {
  tenantSlug: string
  event: OvertimeEvent | null
  onClose: () => void
  onVoided: () => void
}) {
  const [reason, setReason] = useState<string>(OVERTIME_VOID_REASONS[0])
  const [other, setOther] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: cada vez que se abre, de cero
  useEffect(() => {
    setReason(OVERTIME_VOID_REASONS[0])
    setOther('')
    setError(null)
    setBusy(false)
  }, [event?.id])

  const text = reason === 'otro' ? other.trim() : reason
  const confirm = async () => {
    if (!event || busy) return
    if (text.length < 3) {
      setError('Contá en dos palabras por qué.')
      return
    }
    setBusy(true)
    try {
      const result = await voidOvertime(tenantSlug, { id: event.id, reason: text })
      if (!result.ok) {
        setError(result.message)
        return
      }
      toast.success('Anulada.')
      onVoided()
    } catch {
      setError('Se cortó antes de saber si se anuló. Mirá la ficha y probá de nuevo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog
      open={event !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {event
              ? `¿Anular ${event.hours ? hoursLabel(event.hours) : 'las horas extra'} de ${event.employeeName}?`
              : 'Anular'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {event
              ? `${capitalize(longDay(event.day))} · ${formatCentsShort(event.amountCents)}. ${
                  event.fromRegister
                    ? `También se anula el retiro de la caja: los ${formatCentsShort(event.amountCents)} vuelven a contar en el cajón.`
                    : 'Queda a la vista, tachada, con tu nombre y el motivo.'
                }`
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* Botones que se prenden (uno a la vez): grandes para el celular y de a uno con Tab. */}
        <fieldset className="grid gap-2">
          <legend className="sr-only">Por qué</legend>
          {[...OVERTIME_VOID_REASONS, 'otro'].map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={reason === option}
              onClick={() => setReason(option)}
              className={cn(
                'flex min-h-11 items-center rounded-xl border px-3.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none md:min-h-10',
                reason === option
                  ? 'border-primary bg-primary/[0.07] font-medium'
                  : 'border-border hover:bg-secondary',
              )}
            >
              {option === 'otro' ? 'Otro motivo' : option}
            </button>
          ))}
          {reason === 'otro' ? (
            <Input
              autoFocus
              value={other}
              maxLength={200}
              onChange={(e) => setOther(e.target.value)}
              placeholder="Por qué se anula"
              aria-label="Por qué se anula"
              className="h-11 text-base md:h-10 md:text-sm"
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </fieldset>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Volver</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-white hover:bg-destructive/90"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            Anular
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
