'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, type ReactNode, useId, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useAccounting } from '@/components/administracion/accounting-provider'
import { ChoiceChips } from '@/components/administracion/cajas-ventas/choice-chips'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ACC_UNREACHABLE } from '@/lib/accounting/action-state'
import { savePayrollSchedule } from '@/lib/accounting/actions/payroll'
import {
  monthWord,
  type PayrollSchedule,
  payrollDueDate,
  payrollWorkMonthFor,
  scheduleWords,
} from '@/lib/accounting/payroll'
import { formatWeekdayDayMonth } from '@/lib/dates'
import { cn } from '@/lib/utils'

type Which = 'next' | 'same'

/**
 * Cuándo vencen los sueldos de un mes, en el lugar (pedido de los socios del 30/11/2026: «que nos dé la opción
 * de poner el vencimiento como le ponemos a lo otro»). La usan la fila de sueldos de Gastos fijos (tocando la
 * fecha) y el pie de Sueldos. Un toque abre la tarjeta: el día, si es del mes siguiente o del mismo, y cómo
 * queda con el mes que se está mirando. Sin día, el último del mes (lo de siempre).
 *
 * Solo para quien carga: a quien mira, la fecha se le dibuja como texto (lo decide quien la usa).
 */
export function PayrollScheduleButton({
  schedule,
  workMonth,
  sheetMonth,
  children,
  label,
  className,
  peopleNote,
}: {
  schedule: PayrollSchedule
  /** El mes de sueldos que se está mirando (Sueldos): la tarjeta dice cuándo vencen esos. */
  workMonth: string
  /**
   * La hoja de Gastos fijos que se mira: la tarjeta dice qué sueldos van a vencer en ese mes con la regla nueva
   * («En diciembre vencen los de noviembre: el 06/12»).
   */
  sheetMonth?: string
  /** Lo que se ve: la fecha, o «Vencen el 06/12». */
  children: ReactNode
  /** Para lectores: «Cambiar cuándo vencen los sueldos». */
  label: string
  className?: string
  /** El renglón de «cada persona puede tener su día»: dónde se cambia, según la pantalla. */
  peopleNote: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            'cursor-pointer rounded-sm underline decoration-dotted decoration-1 underline-offset-4 outline-none hover:text-foreground hover:decoration-solid focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        {open ? (
          <PayrollScheduleForm
            schedule={schedule}
            workMonth={workMonth}
            sheetMonth={sheetMonth}
            peopleNote={peopleNote}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function PayrollScheduleForm({
  schedule,
  workMonth,
  sheetMonth,
  peopleNote,
  onDone,
}: {
  schedule: PayrollSchedule
  workMonth: string
  sheetMonth?: string
  peopleNote: ReactNode
  onDone: () => void
}) {
  const { tenantSlug } = useAccounting()
  const router = useRouter()
  const uid = useId()
  const [day, setDay] = useState<number | null>(schedule.payDay)
  // Sin día todavía, lo más común: el mes siguiente (los de noviembre, en diciembre).
  const [which, setWhich] = useState<Which>(
    schedule.payDay === null || schedule.nextMonth ? 'next' : 'same',
  )
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const draft: PayrollSchedule = { payDay: day, nextMonth: day !== null && which === 'next' }
  // En Gastos fijos, los que vencerían en esa hoja con la regla nueva; en Sueldos, los del mes que se mira.
  const shown = sheetMonth ? payrollWorkMonthFor(sheetMonth, draft) : workMonth
  const due = payrollDueDate(shown, draft)
  const unchanged = draft.payDay === schedule.payDay && draft.nextMonth === schedule.nextMonth

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    if (unchanged) {
      onDone()
      return
    }
    start(async () => {
      try {
        const result = await savePayrollSchedule(tenantSlug, draft)
        if (!result.ok) {
          setError(result.fieldErrors?.payDay ?? result.message)
          return
        }
        toast.success(result.message)
        onDone()
        router.refresh()
      } catch {
        setError(ACC_UNREACHABLE.offline)
      }
    })
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <p id={`${uid}-title`} className="text-sm font-semibold">
        ¿Cuándo vencen los sueldos?
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${uid}-dia`} className="text-sm">
          El día
        </label>
        <Input
          id={`${uid}-dia`}
          value={day === null ? '' : String(day)}
          inputMode="numeric"
          autoComplete="off"
          placeholder="último"
          aria-describedby={`${uid}-preview`}
          onChange={(event) => {
            const digits = event.target.value.replace(/\D/g, '').slice(0, 2)
            setDay(digits === '' ? null : Math.min(31, Math.max(1, Number(digits))))
            setError(null)
          }}
          className="h-11 w-16 text-center text-base tabular-nums md:h-9 md:text-sm"
        />
        <ChoiceChips<Which>
          size="sm"
          label="De qué mes"
          value={day === null ? null : which}
          onChange={(next) => {
            setWhich(next)
            setError(null)
          }}
          options={[
            { value: 'next', label: 'del mes siguiente', disabled: day === null },
            { value: 'same', label: 'del mismo mes', disabled: day === null },
          ]}
        />
      </div>
      <p id={`${uid}-preview`} className="text-sm text-pretty">
        {sheetMonth && shown !== sheetMonth
          ? `En ${monthWord(sheetMonth)} vencen los de ${monthWord(shown)}: el `
          : `Los de ${monthWord(shown)} vencen el `}
        <span className="font-semibold tabular-nums">{formatWeekdayDayMonth(due)}</span>
        {day === null ? ' (el último día del mes).' : '.'}
      </p>
      <p className="text-xs text-muted-foreground text-pretty">{peopleNote}</p>
      {error ? (
        <p role="alert" className="text-xs text-destructive text-pretty">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending} className="pointer-coarse:h-11">
          {pending ? 'Guardando…' : 'Guardar'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          className="pointer-coarse:h-11"
          onClick={onDone}
        >
          Cancelar
        </Button>
        <span className="sr-only">Ahora vencen {scheduleWords(schedule)}.</span>
      </div>
    </form>
  )
}
