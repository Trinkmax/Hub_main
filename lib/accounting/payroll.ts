/**
 * La planilla de Sueldos (reunión del 29/10/2026, Luciano: «lo que más me importa es saber cuánto
 * le debo a fin de mes»). Puro, sin I/O ni `server-only`: lo usan la lectura, las acciones, la
 * pantalla y los tests (`administracion-sueldos-planilla.test.ts`).
 *
 * - El sueldo de un mes es el de ese mes o el último cargado antes: lo resuelve `acc_report_payroll`.
 * - Saldo = sueldo − adelantos − pagado.
 * - Un adelanto o un pago es un `cash_movement`: D Sueldos a pagar [Personal] / H la caja, por el
 *   camino de siempre (vista previa, avisos, impuesto al cheque en el mismo envío).
 * - «Devengar» es un asiento manual: D Sueldos y jornales / H Sueldos a pagar [Personal], con fecha
 *   de fin de mes.
 *
 * Pedido de los socios del 22/11/2026:
 * - **En blanco y en negro.** El sueldo se puede partir en dos (`salaryCents` sigue siendo el total y
 *   `salaryOffBooksCents`, la parte en negro) y cada adelanto o pago dice de qué parte fue. No cambia
 *   el asiento: es una marca.
 * - **Horas extra.** Plata que se paga aparte del sueldo: `cash_movement` D Sueldos y jornales / H la
 *   caja, sin partícipe. No baja el saldo ni entra en «Devengar».
 * - **Las fechas que cubre un pago** (la quincena, la semana): opcionales.
 * - **Lo que salió de la caja del salón** para alguien (`pendingCash`) ya cuenta en sus adelantos, en lo
 *   pagado y en el saldo desde que sale, aunque todavía no tenga comprobante: «cuánto le debo» está
 *   al día sin depender de nadie. La base no lo suma: lo suma `parsePayrollReport`, una sola vez.
 */

import { z } from 'zod'
import type { CashMovementValues, ManualEntryValues } from '@/lib/accounting/server/document-types'
import type { PostingContext } from '@/lib/accounting/types'
import {
  addMonthsToYearMonth,
  capitalizeFirst,
  endOfMonth,
  formatMonthYear,
  isRealIsoDay,
  isRealYearMonth,
  MONTH_NAMES_SHORT,
  monthName,
  monthOf,
  startOfMonth,
} from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { POS_CASH_PAYROLL_PURPOSES, type PosCashPayrollPurpose } from './pos-cash'

// ─── Lo que se lee ───────────────────────────────────────────────────────────

export const PAY_FREQUENCIES = ['monthly', 'biweekly'] as const
export type PayFrequency = (typeof PAY_FREQUENCIES)[number]

export const PAY_FREQUENCY_LABELS: Readonly<Record<PayFrequency, string>> = {
  monthly: 'Mensual',
  biweekly: 'Quincenal',
}

export const PAYROLL_KINDS = ['advance', 'payment', 'overtime'] as const
export type PayrollKind = (typeof PAYROLL_KINDS)[number]

export const PAYROLL_KIND_LABELS: Readonly<Record<PayrollKind, string>> = {
  advance: 'Adelanto',
  payment: 'Pago',
  overtime: 'Horas extra',
}

export type PayrollMovement = {
  documentId: string
  kind: PayrollKind
  date: string
  amountCents: number
  /** La caja o cuenta de la que salió. */
  treasury: string | null
  /** Fue en negro. Falta = en blanco (la base de antes no lo dice). */
  offBooks?: boolean
  /** Las fechas que cubre (la quincena, la semana). Vacío = no se dijo. */
  periodFrom?: string | null
  periodTo?: string | null
  /** Horas extra: cuántas horas fueron (desde el 06/12/2026). Falta = no se dijo. */
  hours?: number
}

/** Un retiro de la caja del salón para esta persona que todavía no tiene comprobante. */
export type PayrollPendingCash = {
  id: string
  purpose: PosCashPayrollPurpose
  amountCents: number
  /** El día de servicio en que salió. */
  date: string
  branchId: string | null
  /** Quién lo anotó en la caja. */
  byName: string | null
  periodFrom: string | null
  periodTo: string | null
  /** Horas extra: cuántas, si se cargaron con sus horas (desde el 15/12/2026, `acc_overtime`). */
  hours?: number | null
}

/**
 * Horas extra que cargó el equipo sin sacar plata del cajón (el encargado, al cerrar; desde el 15/12/2026) y que un
 * socio todavía no pasó a los libros. Como un retiro de la caja: cuentan desde que se cargan.
 */
export type PayrollPendingOvertime = {
  id: string
  amountCents: number
  hours: number
  /** El día de servicio. */
  date: string
  branchId: string | null
  byName: string | null
}

export type PayrollEmployee = {
  id: string
  name: string
  /**
   * El día en que cobra, si no es el de todos (`acc_employees.pay_day`, desde el 01/12/2026). Falta = el de todos
   * (`PayrollSchedule.payDay`).
   */
  payDay?: number | null
  /** Dónde trabaja (`acc_report_payroll` › `branch_id`). Vacía si la base todavía no lo dice. */
  branchId?: string | null
  payFrequency: PayFrequency
  active: boolean
  notes: string | null
  /** El total del mes: la parte en blanco más la parte en negro. */
  salaryCents: number
  /** Adelantos: los que tienen comprobante y los que salieron de la caja del salón y falta pasar. */
  advancesCents: number
  /** Pagos de sueldo: igual, con y sin comprobante todavía. */
  paidCents: number
  movements: PayrollMovement[]
  /** La parte del sueldo que va en negro (adentro de `salaryCents`). Falta = nada. */
  salaryOffBooksCents?: number
  /** Horas extra pagadas en el mes (con comprobante o recién salidas de la caja). No bajan el saldo. */
  overtimeCents?: number
  /** Cuántas horas extra se pagaron en el mes (las que dijeron cuántas fueron). Falta = ninguna dicha. */
  overtimeHours?: number
  /** Adelantos y pagos en negro, con comprobante. */
  settledOffBooksCents?: number
  /** Lo que salió de la caja del salón para esta persona en el mes y falta pasar a los libros. */
  pendingCash?: PayrollPendingCash[]
  /** Las horas extra que cargó el equipo (sin retiro de la caja) y falta pasar a los libros. */
  pendingOvertime?: PayrollPendingOvertime[]
}

export type PayrollAccrual = {
  documentId: string
  date: string
  amountCents: number
  /** De qué sucursal es (uno por sucursal desde el 30/11/2026). Vacía = de todo el bar: vale para todas. */
  branchId?: string | null
}

/**
 * Cuándo vencen los sueldos de un mes (pedido de los socios del 30/11/2026: «los de noviembre se pagan el 6 de
 * diciembre»). `acc_settings.payroll_pay_day` / `payroll_pay_next_month`.
 */
export type PayrollSchedule = {
  /** El día en que vencen. `null` = el último día del mes (lo de siempre). */
  payDay: number | null
  /** Vencen en el mes siguiente (los de noviembre, el 6 de diciembre). Solo cuenta con día. */
  nextMonth: boolean
}

/** Lo de siempre: los sueldos de un mes vencen el último día de ese mes. */
export const END_OF_MONTH_SCHEDULE: PayrollSchedule = { payDay: null, nextMonth: false }

export type PayrollReport = {
  /** `yyyy-MM`. */
  month: string
  employees: PayrollEmployee[]
  /** El asiento de «Devengar» de ese mes (el último de los que entran); `null` si no se devengó (o se anuló). */
  accrual: PayrollAccrual | null
  /**
   * Los devengamientos vigentes del mes, cada uno con su sucursal (`acc_report_payroll` › `accruals`). Mirando una
   * sucursal, los de esa y los de todo el bar. Falta = la base de antes: el único `accrual`, de todo el bar.
   */
  accruals?: PayrollAccrual[]
  /** Cuándo vencen los sueldos (`acc_report_payroll` › `schedule`). Falta = la base de antes: el último del mes. */
  schedule?: PayrollSchedule
}

const centsField = z.coerce.number().int()

/** Un día del mes (1 a 31) o nada: lo que no lo es, nada (la base ya no lo deja guardar). */
function dayOfMonthOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 31
    ? value
    : null
}

const dayOrNull = z
  .string()
  .nullish()
  .transform((value) => (value && isRealIsoDay(value) ? value : null))

// Las claves nuevas son opcionales: la app puede salir un rato antes que la base que las manda.
const rawMovementSchema = z.object({
  document_id: z.string(),
  kind: z.enum(PAYROLL_KINDS),
  date: z.string(),
  amount_cents: centsField,
  treasury: z.string().nullish(),
  off_books: z.boolean().nullish(),
  period_from: dayOrNull,
  period_to: dayOrNull,
  hours: z.coerce.number().positive().finite().nullish(),
})

const rawPendingCashSchema = z.object({
  id: z.string(),
  purpose: z.enum(POS_CASH_PAYROLL_PURPOSES),
  amount_cents: centsField,
  date: z.string(),
  branch_id: z.string().nullish(),
  by_name: z.string().nullish(),
  period_from: dayOrNull,
  period_to: dayOrNull,
  hours: z.coerce.number().positive().finite().nullish(),
})

const rawPendingOvertimeSchema = z.object({
  id: z.string(),
  amount_cents: centsField,
  hours: z.coerce.number().positive().finite(),
  date: z.string(),
  branch_id: z.string().nullish(),
  by_name: z.string().nullish(),
})

const rawEmployeeSchema = z.object({
  id: z.string(),
  name: z.string(),
  branch_id: z.string().nullish(),
  pay_frequency: z.enum(PAY_FREQUENCIES),
  active: z.boolean(),
  notes: z.string().nullish(),
  salary_cents: centsField,
  advances_cents: centsField,
  paid_cents: centsField,
  movements: z.array(rawMovementSchema),
  salary_off_books_cents: centsField.nullish(),
  overtime_cents: centsField.nullish(),
  overtime_hours: z.coerce.number().nonnegative().finite().nullish(),
  settled_off_books_cents: centsField.nullish(),
  pending_cash: z.array(rawPendingCashSchema).nullish(),
  pending_overtime: z.array(rawPendingOvertimeSchema).nullish(),
  pay_day: z.unknown().optional(),
})

const rawAccrualSchema = z.object({
  document_id: z.string(),
  date: z.string(),
  amount_cents: centsField,
  branch_id: z.string().nullish(),
})

const rawScheduleSchema = z.object({
  pay_day: z.unknown().optional(),
  next_month: z.boolean().nullish(),
})

const rawReportSchema = z.object({
  employees: z.array(rawEmployeeSchema),
  accrual: rawAccrualSchema.nullish(),
  accruals: z.array(rawAccrualSchema).nullish(),
  schedule: rawScheduleSchema.nullish(),
})

/** `{ pay_day, next_month }` → el cronograma. Sin día no hay «mes siguiente». */
export function parsePayrollSchedule(raw: {
  pay_day?: unknown
  next_month?: boolean | null
}): PayrollSchedule {
  const payDay = dayOfMonthOrNull(raw.pay_day)
  return { payDay, nextMonth: payDay !== null && raw.next_month === true }
}

function toAccrual(raw: z.infer<typeof rawAccrualSchema>): PayrollAccrual {
  return {
    documentId: raw.document_id,
    date: raw.date,
    amountCents: raw.amount_cents,
    branchId: raw.branch_id ?? null,
  }
}

/** Lo que devuelve `acc_report_payroll` → la planilla. `null` si no se puede leer. */
export function parsePayrollReport(raw: unknown, month: string): PayrollReport | null {
  const parsed = rawReportSchema.safeParse(raw)
  if (!parsed.success) return null
  const { employees, accrual, accruals, schedule } = parsed.data
  return {
    month,
    employees: employees.map((e) => {
      const pendingCash: PayrollPendingCash[] = (e.pending_cash ?? []).map((p) => ({
        id: p.id,
        purpose: p.purpose,
        amountCents: p.amount_cents,
        date: p.date,
        branchId: p.branch_id ?? null,
        byName: (p.by_name ?? '').trim() || null,
        periodFrom: p.period_from,
        periodTo: p.period_to,
        ...(p.hours ? { hours: p.hours } : {}),
      }))
      const pendingOvertime: PayrollPendingOvertime[] = (e.pending_overtime ?? []).map((o) => ({
        id: o.id,
        amountCents: o.amount_cents,
        hours: o.hours,
        date: o.date,
        branchId: o.branch_id ?? null,
        byName: (o.by_name ?? '').trim() || null,
      }))
      const pending = pendingCashSums(pendingCash)
      const loaded = pendingOvertimeSums(pendingOvertime)
      // Las horas de lo que espera: las de los retiros que las dijeron y las que cargó el equipo.
      const pendingHours =
        pendingCash.reduce((sum, p) => sum + (p.purpose === 'overtime' ? (p.hours ?? 0) : 0), 0) +
        loaded.hours
      const employee: PayrollEmployee = {
        id: e.id,
        name: e.name,
        branchId: e.branch_id ?? null,
        payFrequency: e.pay_frequency,
        active: e.active,
        notes: e.notes ?? null,
        salaryCents: e.salary_cents,
        // Lo que salió de la caja del salón cuenta desde que sale (ver arriba).
        advancesCents: e.advances_cents + pending.advance,
        paidCents: e.paid_cents + pending.salary,
        movements: e.movements.map((m) => ({
          documentId: m.document_id,
          kind: m.kind,
          date: m.date,
          amountCents: m.amount_cents,
          treasury: m.treasury ?? null,
          ...(m.off_books ? { offBooks: true } : {}),
          ...(m.period_from || m.period_to
            ? { periodFrom: m.period_from, periodTo: m.period_to }
            : {}),
          ...(m.hours ? { hours: m.hours } : {}),
        })),
      }
      // Solo cuando hay algo que decir: una planilla sin partes ni horas extra queda como siempre.
      const offBooks = Math.min(e.salary_off_books_cents ?? 0, e.salary_cents)
      if (offBooks > 0) employee.salaryOffBooksCents = offBooks
      const overtime = (e.overtime_cents ?? 0) + pending.overtime + loaded.cents
      if (overtime > 0) employee.overtimeCents = overtime
      const overtimeHours = Math.round(((e.overtime_hours ?? 0) + pendingHours) * 100) / 100
      if (overtimeHours > 0) employee.overtimeHours = overtimeHours
      if ((e.settled_off_books_cents ?? 0) > 0) {
        employee.settledOffBooksCents = e.settled_off_books_cents ?? 0
      }
      if (pendingCash.length > 0) employee.pendingCash = pendingCash
      if (pendingOvertime.length > 0) employee.pendingOvertime = pendingOvertime
      const payDay = dayOfMonthOrNull(e.pay_day)
      if (payDay !== null) employee.payDay = payDay
      return employee
    }),
    accrual: accrual
      ? {
          documentId: accrual.document_id,
          date: accrual.date,
          amountCents: accrual.amount_cents,
        }
      : null,
    // La base de antes (sin la migración del 30/11/2026) no los trae: queda sin `accruals`.
    ...(accruals ? { accruals: accruals.map(toAccrual) } : {}),
    // La de antes del 01/12/2026 no dice cuándo vencen: queda sin `schedule` (el último del mes).
    ...(schedule ? { schedule: parsePayrollSchedule(schedule) } : {}),
  }
}

// ─── Devengar, por sucursal ──────────────────────────────────────────────────

/** Los devengamientos del mes, el último primero; la base de antes trae uno solo, de todo el bar. */
function reportAccruals(report: Pick<PayrollReport, 'accrual' | 'accruals'>): PayrollAccrual[] {
  if (report.accruals) return report.accruals
  return report.accrual ? [{ ...report.accrual, branchId: null }] : []
}

/**
 * ¿Se puede devengar por sucursal? La base tiene que decir de qué sucursal es cada devengamiento (`accruals`, desde
 * la migración del 30/11/2026): con la de antes, el de una sucursal se leería como de todo el bar.
 */
export function canAccrueByBranch(report: Pick<PayrollReport, 'accruals'>): boolean {
  return report.accruals !== undefined
}

/**
 * El devengamiento que cubre a una sucursal: el suyo o, si no, uno de todo el bar (los de antes del 30/11/2026, y
 * los de un bar de una sola sucursal, que no llevan sucursal). Para alguien sin sucursal, solo uno de todo el bar.
 */
export function accrualFor(
  report: Pick<PayrollReport, 'accrual' | 'accruals'>,
  branchId: string | null | undefined,
): PayrollAccrual | null {
  const all = reportAccruals(report)
  const wide = all.find((accrual) => !accrual.branchId) ?? null
  if (!branchId) return wide
  return all.find((accrual) => accrual.branchId === branchId) ?? wide
}

/**
 * El estado del mes para el cierre: cuántos cobran, si cada sucursal con sueldos ya devengó y, si no, cuántas faltan
 * de cuántas. Alguien sin sucursal cuenta solo con un devengamiento de todo el bar.
 */
export function payrollMonthStatus(
  report: Pick<PayrollReport, 'employees' | 'accrual' | 'accruals'>,
): { employees: number; accrued: boolean; pending: { missing: number; total: number } } {
  const salaried = report.employees.filter((e) => e.active && e.salaryCents > 0)
  const branches = [...new Set(salaried.map((e) => e.branchId ?? null))]
  const missing = branches.filter((id) => accrualFor(report, id) === null).length
  return {
    employees: salaried.length,
    accrued: salaried.length > 0 && missing === 0,
    pending: { missing, total: branches.length },
  }
}

/** ¿El sueldo de esta persona ya quedó fijo? Su sucursal (o todo el bar) ya devengó el mes. */
export function employeeAccrued(
  report: Pick<PayrollReport, 'accrual' | 'accruals'>,
  employee: Pick<PayrollEmployee, 'branchId'>,
): boolean {
  return accrualFor(report, employee.branchId) !== null
}

// ─── Las cuentas ─────────────────────────────────────────────────────────────

/** Lo que falta pagarle (negativo: le pagaste de más). */
export function employeeBalanceCents(
  employee: Pick<PayrollEmployee, 'salaryCents' | 'advancesCents' | 'paidCents'>,
): number {
  return employee.salaryCents - employee.advancesCents - employee.paidCents
}

export type PayrollTotals = {
  count: number
  salaryCents: number
  advancesCents: number
  paidCents: number
  /** Sueldos − adelantos − pagado: lo que da la columna «Saldo». */
  balanceCents: number
  /**
   * «Le debés a fin de mes»: lo que se le debe a cada uno. Lo que uno cobró de más no le baja la
   * deuda a otro.
   */
  owedCents: number
}

export function payrollTotals(employees: readonly PayrollEmployee[]): PayrollTotals {
  const totals: PayrollTotals = {
    count: employees.length,
    salaryCents: 0,
    advancesCents: 0,
    paidCents: 0,
    balanceCents: 0,
    owedCents: 0,
  }
  for (const employee of employees) {
    const balance = employeeBalanceCents(employee)
    totals.salaryCents += employee.salaryCents
    totals.advancesCents += employee.advancesCents
    totals.paidCents += employee.paidCents
    totals.balanceCents += balance
    totals.owedCents += Math.max(0, balance)
  }
  return totals
}

/** Los números del totalizador, de cada sucursal (mirando «Todas»: la barrita debajo de cada uno). */
export type PayrollTotalsByBranch = {
  salaryCents: Record<string, number>
  advancesCents: Record<string, number>
  paidCents: Record<string, number>
  owedCents: Record<string, number>
}

/**
 * La parte de cada sucursal en los totales de la planilla, en el orden de `branchIds`. Un empleado sin sucursal
 * (la base todavía no lo dice) no suma en ninguna: la suma de las partes nunca inventa a dónde va.
 */
export function payrollTotalsByBranch(
  employees: readonly PayrollEmployee[],
  branchIds: readonly string[],
): PayrollTotalsByBranch {
  const out: PayrollTotalsByBranch = {
    salaryCents: {},
    advancesCents: {},
    paidCents: {},
    owedCents: {},
  }
  for (const id of branchIds) {
    const totals = payrollTotals(employees.filter((employee) => employee.branchId === id))
    out.salaryCents[id] = totals.salaryCents
    out.advancesCents[id] = totals.advancesCents
    out.paidCents[id] = totals.paidCents
    out.owedCents[id] = totals.owedCents
  }
  return out
}

// ─── Lo que salió de la caja del salón ───────────────────────────────────────

/** Cuánto salió de la caja para cada cosa. */
export function pendingCashSums(
  pending: readonly Pick<PayrollPendingCash, 'purpose' | 'amountCents'>[] | undefined,
): Record<PosCashPayrollPurpose, number> & { total: number; count: number } {
  const sums = { advance: 0, overtime: 0, salary: 0, total: 0, count: 0 }
  for (const item of pending ?? []) {
    sums[item.purpose] += item.amountCents
    sums.total += item.amountCents
    sums.count += 1
  }
  return sums
}

/** Cuánto suman las horas extra que cargó el equipo y falta pasar a los libros. */
export function pendingOvertimeSums(
  pending: readonly Pick<PayrollPendingOvertime, 'amountCents' | 'hours'>[] | undefined,
): { cents: number; hours: number; count: number } {
  let cents = 0
  let hours = 0
  for (const item of pending ?? []) {
    cents += item.amountCents
    hours += item.hours
  }
  return { cents, hours: Math.round(hours * 100) / 100, count: pending?.length ?? 0 }
}

/**
 * El mes de sueldos al que más probablemente corresponde un retiro de la caja: el de las fechas que
 * cubre, si la caja las anotó; un pago de sueldo de los primeros diez días, el mes anterior (los
 * sueldos se pagan la primera semana del mes que sigue, `settleHint`); si no, el mes en que salió.
 * Es una propuesta: se pasa a los libros del mes que la persona esté mirando.
 */
export function pendingCashMonth(item: {
  purpose: PosCashPayrollPurpose | 'supplier'
  date: string
  periodFrom: string | null
}): string {
  if (item.periodFrom && isRealIsoDay(item.periodFrom)) return monthOf(item.periodFrom)
  const month = monthOf(item.date)
  return item.purpose === 'salary' && Number(item.date.slice(8, 10)) <= 10
    ? addMonthsToYearMonth(month, -1)
    : month
}

/** El movimiento de Sueldos que le corresponde a un retiro de la caja. */
export const PAYROLL_KIND_OF_PURPOSE: Readonly<Record<PosCashPayrollPurpose, PayrollKind>> = {
  advance: 'advance',
  salary: 'payment',
  overtime: 'overtime',
}

// ─── En blanco y en negro ────────────────────────────────────────────────────

/** Una parte del sueldo: cuánto es, cuánto ya se le pagó (con comprobante) y cuánto falta. */
export type PayrollPart = { salaryCents: number; settledCents: number; owedCents: number }

export type PayrollParts = {
  declared: PayrollPart
  offBooks: PayrollPart
  /**
   * Adelantos y pagos que salieron de la caja del salón y todavía no dicen de qué parte son (lo dicen
   * cuando se pasan a los libros). Ya bajaron el saldo.
   */
  unassignedCents: number
}

/**
 * Cuánto falta de cada parte. `null` si el sueldo no tiene parte en negro: ahí no hay nada que separar y
 * la planilla se ve como siempre (un adelanto o un pago marcado «en negro» igual se lee con su marca).
 */
export function employeeParts(
  employee: Pick<
    PayrollEmployee,
    | 'salaryCents'
    | 'advancesCents'
    | 'paidCents'
    | 'salaryOffBooksCents'
    | 'settledOffBooksCents'
    | 'pendingCash'
  >,
): PayrollParts | null {
  const offSalary = Math.min(employee.salaryOffBooksCents ?? 0, employee.salaryCents)
  const offSettled = employee.settledOffBooksCents ?? 0
  if (offSalary <= 0) return null
  const pending = pendingCashSums(employee.pendingCash)
  const unassigned = pending.advance + pending.salary
  const declaredSalary = employee.salaryCents - offSalary
  // Con comprobante: todo lo anotado menos lo de la caja, y de eso, lo que no fue en negro.
  const settled = Math.max(0, employee.advancesCents + employee.paidCents - unassigned)
  const declaredSettled = Math.max(0, settled - offSettled)
  return {
    declared: {
      salaryCents: declaredSalary,
      settledCents: declaredSettled,
      owedCents: Math.max(0, declaredSalary - declaredSettled),
    },
    offBooks: {
      salaryCents: offSalary,
      settledCents: offSettled,
      owedCents: Math.max(0, offSalary - offSettled),
    },
    unassignedCents: unassigned,
  }
}

/**
 * ¿Se propone «En negro» para lo que se está por cargar? Un adelanto o un pago, la parte a la que más
 * le falta; las horas extra, en negro solo si todo el sueldo lo es. Sin parte en negro, nunca.
 */
export function suggestOffBooks(
  employee: Parameters<typeof employeeParts>[0],
  kind: PayrollKind,
): boolean {
  const parts = employeeParts(employee)
  if (!parts || parts.offBooks.salaryCents <= 0) return false
  if (kind === 'overtime') return parts.declared.salaryCents === 0
  return parts.offBooks.owedCents > parts.declared.owedCents
}

/** Lo que se suma en la planilla además de las cuatro columnas de siempre. */
export type PayrollExtras = {
  /** Horas extra del mes (con comprobante o recién salidas de la caja). */
  overtimeCents: number
  /** Cuántas horas extra (las que dijeron cuántas fueron). */
  overtimeHours: number
  /** La parte en negro de los sueldos del mes. */
  salaryOffBooksCents: number
  /** Lo que salió de la caja del salón y falta pasar a los libros: todo, y cuánto de cada cosa. */
  pendingCashCents: number
  pendingCashCount: number
  pendingAdvancesCents: number
  pendingPaidCents: number
  /** Las horas extra que cargó el equipo y falta pasar a los libros (en Horas extra). */
  pendingOvertimeCents: number
  pendingOvertimeCount: number
}

export function payrollExtras(employees: readonly PayrollEmployee[]): PayrollExtras {
  const extras: PayrollExtras = {
    overtimeCents: 0,
    overtimeHours: 0,
    salaryOffBooksCents: 0,
    pendingCashCents: 0,
    pendingCashCount: 0,
    pendingAdvancesCents: 0,
    pendingPaidCents: 0,
    pendingOvertimeCents: 0,
    pendingOvertimeCount: 0,
  }
  for (const employee of employees) {
    const pending = pendingCashSums(employee.pendingCash)
    const loaded = pendingOvertimeSums(employee.pendingOvertime)
    extras.pendingOvertimeCents += loaded.cents
    extras.pendingOvertimeCount += loaded.count
    extras.overtimeCents += employee.overtimeCents ?? 0
    extras.overtimeHours += employee.overtimeHours ?? 0
    extras.salaryOffBooksCents += Math.min(employee.salaryOffBooksCents ?? 0, employee.salaryCents)
    extras.pendingCashCents += pending.total
    extras.pendingCashCount += pending.count
    extras.pendingAdvancesCents += pending.advance
    extras.pendingPaidCents += pending.salary
  }
  extras.overtimeHours = Math.round(extras.overtimeHours * 100) / 100
  return extras
}

// ─── Las fechas que cubre un pago ────────────────────────────────────────────

export type PayrollPeriod = { from: string; to: string }

export const PERIOD_SHORTCUTS = ['first_half', 'second_half', 'month'] as const
export type PeriodShortcut = (typeof PERIOD_SHORTCUTS)[number]

export const PERIOD_SHORTCUT_LABELS: Readonly<Record<PeriodShortcut, string>> = {
  first_half: '1.ª quincena',
  second_half: '2.ª quincena',
  month: 'Todo el mes',
}

/** Las fechas de cada atajo en ese mes (`yyyy-MM`). */
export function periodOfShortcut(month: string, shortcut: PeriodShortcut): PayrollPeriod {
  const first = startOfMonth(month)
  const last = endOfMonth(month)
  if (shortcut === 'first_half') return { from: first, to: `${month}-15` }
  if (shortcut === 'second_half') return { from: `${month}-16`, to: last }
  return { from: first, to: last }
}

/** A qué atajo corresponden esas fechas; `null` si no son las de ninguno. */
export function shortcutOfPeriod(
  month: string,
  period: { from: string | null; to: string | null },
): PeriodShortcut | null {
  for (const shortcut of PERIOD_SHORTCUTS) {
    const range = periodOfShortcut(month, shortcut)
    if (range.from === period.from && range.to === period.to) return shortcut
  }
  return null
}

const shortDay = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${MONTH_NAMES_SHORT[Number(iso.slice(5, 7)) - 1] ?? ''}`.trim()

/**
 * Las fechas que cubre, como se dicen: «1 al 15 nov», «28 oct al 3 nov», «todo noviembre», «desde el
 * 5 nov». `null` si no se dijo nada.
 */
export function periodWords(from: string | null | undefined, to: string | null | undefined) {
  const start = from && isRealIsoDay(from) ? from : null
  const end = to && isRealIsoDay(to) ? to : null
  if (!start && !end) return null
  if (start && end) {
    if (start === end) return shortDay(start)
    const month = monthOf(start)
    if (month === monthOf(end)) {
      if (start === startOfMonth(month) && end === endOfMonth(month)) {
        return `todo ${monthWord(month)}`
      }
      return `${Number(start.slice(8, 10))} al ${shortDay(end)}`
    }
    return `${shortDay(start)} al ${shortDay(end)}`
  }
  return start ? `desde el ${shortDay(start)}` : `hasta el ${shortDay(end ?? '')}`
}

/**
 * Lo que se escribe en «Horas» → horas: «4», «2,5», «2.5», «4 h», «4hs». `null` si no es un número razonable
 * (más de cero y hasta 300, con dos decimales como mucho).
 */
export function parseHours(text: string): number | null {
  const clean = text
    .trim()
    .toLowerCase()
    .replace(/\s*(h|hs|hrs|horas?)\.?$/, '')
    .replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(clean)) return null
  const value = Math.round(Number(clean) * 100) / 100
  return Number.isFinite(value) && value > 0 && value <= 300 ? value : null
}

/** «4 h», «1,5 h»: las horas extra como se leen. */
export function hoursWords(hours: number): string {
  return `${hours.toLocaleString('es-AR', { maximumFractionDigits: 2 })} h`
}

/** «Pago · 1 al 15 nov · en negro», «Horas extra · 4 h»: un movimiento como se lee en el detalle de una persona. */
export function movementWords(
  movement: Pick<PayrollMovement, 'kind' | 'offBooks' | 'periodFrom' | 'periodTo' | 'hours'>,
): string {
  return [
    PAYROLL_KIND_LABELS[movement.kind],
    movement.hours ? hoursWords(movement.hours) : null,
    periodWords(movement.periodFrom, movement.periodTo),
    movement.offBooks ? 'en negro' : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
}

/** «Le debés $ 680.000 de noviembre.», en el diálogo de un adelanto o un pago. */
export function owedSentence(balanceCents: number, month: string): string {
  const mes = monthWord(month)
  if (balanceCents > 0) return `Le debés ${formatCentsShort(balanceCents)} de ${mes}.`
  if (balanceCents < 0) return `Le pagaste ${formatCentsShort(-balanceCents)} de más en ${mes}.`
  return `No le debés nada de ${mes}.`
}

// ─── Los meses ───────────────────────────────────────────────────────────────

/** `'2026-11'` → `'noviembre'`. */
export function monthWord(month: string): string {
  return monthName(Number(month.slice(5, 7)))
}

/** `'2026-11'` → `'Noviembre'`. */
export function monthTitle(month: string): string {
  return capitalizeFirst(monthWord(month))
}

/** `?mes=`: cualquier mes real; si no, el de hoy. */
export function parsePayrollMonth(raw: string | null | undefined, today: string): string {
  return isRealYearMonth(raw) ? raw : monthOf(today)
}

/**
 * Los meses de la barra: el pasado (en la primera semana de un mes se paga el anterior), este y el
 * que viene. Un mes que vino por el link se suma, para que la barra diga cuál se está mirando.
 */
export function payrollMonths(today: string, selected: string): string[] {
  const current = monthOf(today)
  const months = [addMonthsToYearMonth(current, -1), current, addMonthsToYearMonth(current, 1)]
  return months.includes(selected) ? months : [...months, selected].sort()
}

/** Cuándo se paga lo de ese mes: «1.ª semana de diciembre». */
export function settleHint(month: string): string {
  return `1.ª semana de ${monthWord(addMonthsToYearMonth(month, 1))}`
}

export function payrollHref(slug: string, month?: string | null): string {
  return `/${slug}/administracion/sueldos${month ? `?mes=${month}` : ''}`
}

// ─── Cuándo vencen ───────────────────────────────────────────────────────────

/** El día de ese mes, o el último si el mes no lo tiene (el 31 de noviembre es el 30). */
function dayOfMonth(month: string, day: number): string {
  const last = Number(endOfMonth(month).slice(8, 10))
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`
}

/** El mes en que vencen los sueldos de `workMonth`: el mismo o, con «del mes siguiente», el que sigue. */
export function payrollDueMonth(workMonth: string, schedule: PayrollSchedule): string {
  return schedule.payDay !== null && schedule.nextMonth
    ? addMonthsToYearMonth(workMonth, 1)
    : workMonth
}

/**
 * Cuándo vencen los sueldos de `workMonth` de alguien: su día (`payDay`) o el de todos, en el mes que dice el
 * cronograma. Sin ningún día, el último del mes (lo de siempre). Si el mes no tiene ese día, el último.
 */
export function payrollDueDate(
  workMonth: string,
  schedule: PayrollSchedule,
  payDay?: number | null,
): string {
  const month = payrollDueMonth(workMonth, schedule)
  const day = payDay ?? schedule.payDay
  return day === null ? endOfMonth(month) : dayOfMonth(month, day)
}

/**
 * Qué mes de sueldos vence en `month` (la fila de sueldos de Gastos fijos y el Resumen): el mismo o, si vencen en
 * el mes siguiente, el anterior. Con la regla de HUB (el 6 del mes siguiente), en diciembre vencen los de noviembre.
 */
export function payrollWorkMonthFor(month: string, schedule: PayrollSchedule): string {
  return schedule.payDay !== null && schedule.nextMonth ? addMonthsToYearMonth(month, -1) : month
}

/** La regla, dicha: «el 6 del mes siguiente», «el 30 del mismo mes», «el último día del mes». */
export function scheduleWords(schedule: PayrollSchedule): string {
  if (schedule.payDay === null) return 'el último día del mes'
  return `el ${schedule.payDay} ${schedule.nextMonth ? 'del mes siguiente' : 'del mismo mes'}`
}

/** La gente que vence en una misma fecha, con sus totales. */
export type PayrollDueGroup = {
  dueDate: string
  /** Es la fecha de todos (no la de alguien que cobra otro día). */
  general: boolean
  employees: PayrollEmployee[]
  totals: PayrollTotals
}

/**
 * La planilla de `workMonth` por fecha de vencimiento (cada uno con su día o el de todos), de la primera a la
 * última. Una fecha sin sueldos (nadie con sueldo ese mes, aunque haya un pago suelto) no hace renglón; si no hay
 * ninguna con sueldos, queda una sola con la fecha de todos y toda la gente (para decir «Sin cargar» o «Sin
 * sueldos», como siempre). Lo que no hace renglón igual suma en el totalizador (`payrollTotals` de todos).
 */
export function payrollDueGroups(
  employees: readonly PayrollEmployee[],
  workMonth: string,
  schedule: PayrollSchedule,
): PayrollDueGroup[] {
  const general = payrollDueDate(workMonth, schedule)
  const byDate = new Map<string, PayrollEmployee[]>()
  for (const employee of employees) {
    const due = payrollDueDate(workMonth, schedule, employee.payDay)
    const list = byDate.get(due)
    if (list) list.push(employee)
    else byDate.set(due, [employee])
  }
  const groups = [...byDate]
    .map(([dueDate, list]) => ({
      dueDate,
      general: dueDate === general,
      employees: list,
      totals: payrollTotals(list),
    }))
    .filter((group) => group.totals.salaryCents > 0)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
  if (groups.length > 0) return groups
  return [
    {
      dueDate: general,
      general: true,
      employees: [...employees],
      totals: payrollTotals(employees),
    },
  ]
}

/** Lo que falta pagar de las fechas que ya pasaron (antes de hoy): suma al «Vencido» de Gastos fijos. */
export function payrollOverdueCents(groups: readonly PayrollDueGroup[], today: string): number {
  return groups.reduce(
    (sum, group) => (group.dueDate < today ? sum + group.totals.owedCents : sum),
    0,
  )
}

// ─── Devengar ────────────────────────────────────────────────────────────────

export type AccrualOffer =
  /** Ya se devengó: el asiento, y las celdas de sueldo de ese mes quedan de solo lectura. */
  | { kind: 'done'; accrual: PayrollAccrual }
  | { kind: 'ready'; totalCents: number; date: string }
  /** Sin total no hay nada que devengar. */
  | { kind: 'no_total' }
  /**
   * Un mes que todavía no empezó: el motor no acepta un asiento manual después del fin del mes en
   * curso (`date_in_future`).
   */
  | { kind: 'future' }

/** ¿Se ofrece «Devengar» para ese mes? */
export function accrualOffer(
  report: Pick<PayrollReport, 'month' | 'employees' | 'accrual' | 'accruals'>,
  today: string,
  /** La sucursal que devenga (su gente): sin ella, la planilla entera, como siempre. */
  branchId: string | null = null,
): AccrualOffer {
  // Sin sucursal, la planilla entera (un bar de una sola): el devengamiento del mes, como siempre.
  const done = branchId ? accrualFor(report, branchId) : report.accrual
  if (done) return { kind: 'done', accrual: done }
  if (report.month > monthOf(today)) return { kind: 'future' }
  const people = branchId
    ? report.employees.filter((employee) => employee.branchId === branchId)
    : report.employees
  const { salaryCents } = payrollTotals(people)
  if (salaryCents <= 0) return { kind: 'no_total' }
  return { kind: 'ready', totalCents: salaryCents, date: endOfMonth(report.month) }
}

/** Una sucursal que devenga: su id y su nombre (para el concepto del asiento y el aviso). */
export type AccrualBranch = { id: string; name: string }

export type BranchAccrual = { branchId: string; name: string; offer: AccrualOffer }

/**
 * Mirando «Todas» (con varias sucursales): cómo está el devengamiento de cada una, con lo que suma su gente. Cada
 * sucursal devenga lo suyo (pedido de Nacho, 30/11/2026: «uno por sucursal»). Solo las que tienen gente en la
 * planilla, o su propio asiento ese mes (aunque su gente se haya ido).
 */
export function branchAccruals(
  report: Pick<PayrollReport, 'month' | 'employees' | 'accrual' | 'accruals'>,
  today: string,
  branches: readonly AccrualBranch[],
): BranchAccrual[] {
  return branches
    .map((branch) => ({
      branchId: branch.id,
      name: branch.name,
      offer: accrualOffer(report, today, branch.id),
    }))
    .filter(
      (item) =>
        report.employees.some((employee) => employee.branchId === item.branchId) ||
        (item.offer.kind === 'done' && item.offer.accrual.branchId === item.branchId),
    )
}

// ─── Lo que se guarda ────────────────────────────────────────────────────────

export type PayrollMovementFormValues = Omit<
  CashMovementValues,
  'clientRef' | 'previewHash' | 'warningsAck'
>
export type PayrollMovementTarget = {
  employeeId: string
  month: string
  kind: PayrollKind
  /** Fue en negro. Falta = en blanco. */
  offBooks?: boolean
  /** Las fechas que cubre (opcionales). */
  periodFrom?: string | null
  periodTo?: string | null
  /** El retiro de la caja del salón que este comprobante registra (queda atado antes de guardar). */
  posCashId?: string | null
  /** Horas extra: cuántas horas fueron (06/12/2026). */
  hours?: number | null
}
/** Lo que recibe `postPayrollMovement`: el movimiento de caja y a quién corresponde. */
export type PayrollMovementInput = CashMovementValues & PayrollMovementTarget

export type PayrollAccrualFormValues = Omit<
  ManualEntryValues,
  'clientRef' | 'previewHash' | 'warningsAck'
>
/** Lo que recibe `postPayrollAccrual`: el asiento y de qué mes es. */
export type PayrollAccrualInput = ManualEntryValues & { month: string }

/** El partícipe «Personal» (Sueldos a pagar). `null` si el bar no lo tiene activo. */
export function personalPartyId(ctx: Pick<PostingContext, 'parties' | 'sys'>): string | null {
  const parties = [...ctx.parties.values()].filter((party) => party.active)
  const found =
    parties.find((party) => party.systemKey === 'personal') ??
    parties.find((party) => party.payableAccountId === ctx.sys.payroll_payable.id)
  return found?.id ?? null
}

/** Cómo se nombra cada movimiento en su comprobante y en el título del diálogo. */
export const PAYROLL_KIND_TITLES: Readonly<Record<PayrollKind, string>> = {
  advance: 'Adelanto',
  payment: 'Pago de sueldo',
  overtime: 'Horas extra',
}

/** «Adelanto · Martina Ríos · noviembre»: lo que se lee después en la caja y en el comprobante. */
export function payrollDetail(kind: PayrollKind, employeeName: string, month: string): string {
  return `${PAYROLL_KIND_TITLES[kind]} · ${employeeName.trim()} · ${monthWord(month)}`
}

/**
 * El `cash_movement` de un movimiento de sueldos, siempre una salida de la caja:
 * - un adelanto o un pago, contra Sueldos a pagar [Personal] (baja lo que se le debe);
 * - las horas extra, contra Sueldos y jornales, sin partícipe (es un gasto más: no estaba devengado).
 *
 * `branchId`: la sucursal del comprobante. Va cuando la caja es de una sucursal (una caja de otra
 * sucursal no se mueve desde la principal) o cuando se sabe dónde trabaja la persona.
 */
export function payrollMovementValues(
  input: {
    kind: PayrollKind
    employeeName: string
    month: string
    treasuryAccountId: string | null
    amountCents: number | null
    date: string | null
    personalPartyId: string | null
    branchId?: string | null
  },
  ctx: Pick<PostingContext, 'sys'>,
): PayrollMovementFormValues {
  const overtime = input.kind === 'overtime'
  return {
    treasuryAccountId: input.treasuryAccountId ?? '',
    direction: 'out',
    counterpartAccountId: overtime ? ctx.sys.salaries.id : ctx.sys.payroll_payable.id,
    partyId: overtime ? null : input.personalPartyId,
    amountCents: input.amountCents ?? 0,
    date: input.date ?? '',
    shortcut: 'other',
    detail: payrollDetail(input.kind, input.employeeName, input.month),
    ...(input.branchId ? { branchId: input.branchId } : {}),
  }
}

/**
 * La sucursal de un movimiento de sueldos: la de la caja si tiene (de ahí sale la plata); si la caja es
 * de todo el bar, la de la persona. `null`: la decide la base (la principal).
 */
export function payrollBranchId(
  treasury: { branchId?: string | null } | null | undefined,
  employee: { branchId?: string | null },
): string | null {
  return treasury?.branchId || employee.branchId || null
}

/**
 * El asiento de «Devengar»: D Sueldos y jornales / H Sueldos a pagar [Personal], a fin de mes. Con varias
 * sucursales, uno por sucursal: el comprobante lleva su sucursal (`branchId`) y su nombre en el concepto.
 */
export function payrollAccrualValues(
  input: {
    month: string
    totalCents: number
    personalPartyId: string
    branch?: AccrualBranch | null
  },
  ctx: Pick<PostingContext, 'sys'>,
): PayrollAccrualFormValues {
  const date = endOfMonth(input.month)
  const branch = input.branch ?? null
  return {
    ...(branch ? { branchId: branch.id } : {}),
    entryKind: 'payroll',
    date,
    description: `Sueldos de ${formatMonthYear(date)}${branch ? ` · ${branch.name}` : ''}`,
    lines: [
      {
        accountId: ctx.sys.salaries.id,
        debitCents: input.totalCents,
        creditCents: null,
        partyId: null,
        dueDate: null,
        memo: 'Sueldos del personal',
      },
      {
        accountId: ctx.sys.payroll_payable.id,
        debitCents: null,
        creditCents: input.totalCents,
        partyId: input.personalPartyId,
        dueDate: null,
        memo: 'Sueldos a pagar',
      },
    ],
    correctsDocumentId: null,
  }
}

// ─── Los bordes ──────────────────────────────────────────────────────────────

/** El tope de un importe de un formulario contable: $ 9.999.999.999,99 (`MAX_AMOUNT_CENTS`). */
const MAX_SALARY_CENTS = 999_999_999_999

const BAD_DATA = 'Revisá los datos.'
const yearMonthField = z
  .string({ message: 'Elegí el mes.' })
  .refine((value) => isRealYearMonth(value), { message: 'Elegí el mes.' })
const employeeIdField = z.uuid({ message: 'Ese empleado no existe.' })

const DAY_MESSAGE = 'El día va del 1 al 31.'
const payDayField = z
  .number({ message: DAY_MESSAGE })
  .int(DAY_MESSAGE)
  .min(1, DAY_MESSAGE)
  .max(31, DAY_MESSAGE)

/** Cuándo vencen los sueldos de un mes (Gastos fijos › la fila de sueldos, y Sueldos). */
export const payrollScheduleSchema = z.object(
  {
    /** `null` = el último día del mes (lo de siempre). */
    payDay: payDayField.nullable(),
    /** Del mes siguiente. Sin día no cuenta (la base lo apaga). */
    nextMonth: z.boolean({ message: BAD_DATA }).default(false),
  },
  { message: BAD_DATA },
)
export type PayrollScheduleValues = z.input<typeof payrollScheduleSchema>

export const employeeSchema = z.object(
  {
    id: employeeIdField.nullable().default(null),
    name: z
      .string({ message: 'Escribí el nombre.' })
      .trim()
      .min(2, 'Escribí el nombre.')
      .max(80, 'El nombre puede tener hasta 80 letras.'),
    payFrequency: z.enum(PAY_FREQUENCIES, { message: 'Elegí si cobra por mes o por quincena.' }),
    active: z.boolean({ message: BAD_DATA }).default(true),
    notes: z
      .string({ message: BAD_DATA })
      .trim()
      .max(280, 'La nota puede tener hasta 280 letras.')
      .nullable()
      .default(null),
    /**
     * Dónde trabaja. En un alta, la sucursal que se mira (mirando «Todas», la que se eligió); en una edición,
     * solo si se la pasa a otra. Vacía = no se toca (un alta sin sucursal va a la principal, como siempre).
     */
    branchId: z.uuid({ message: 'Elegí en qué sucursal trabaja.' }).nullable().default(null),
    /**
     * El día en que cobra, si no es el de todos. Falta = no se toca (dar de baja no lo cambia); `null` = vuelve al de
     * todos. El formulario de la persona lo manda siempre.
     */
    payDay: payDayField.nullable().optional(),
  },
  { message: BAD_DATA },
)
export type EmployeeValues = z.input<typeof employeeSchema>

/**
 * Lo que recibe `acc_save_employee`. La sucursal va solo si se eligió una: la base, con la clave presente, la
 * valida (`branch_for_write`) y la cambia; sin la clave deja la que tenía. Mandarla vacía en una edición lo
 * pasaría a la principal, por eso nunca se manda `null`.
 */
export function employeeRpcPayload(
  values: z.output<typeof employeeSchema>,
): Record<string, string | number | boolean | null> {
  return {
    id: values.id,
    name: values.name,
    pay_frequency: values.payFrequency,
    active: values.active,
    notes: values.notes,
    ...(values.branchId ? { branch_id: values.branchId } : {}),
    // El día en que cobra: sin la clave, la base no lo toca; vacía, vuelve al de todos.
    ...(values.payDay !== undefined ? { pay_day: values.payDay } : {}),
  }
}

const salaryAmount = (empty: string) =>
  z
    .number({ message: empty })
    .int('El sueldo tiene que estar en centavos enteros.')
    .min(0, 'El sueldo va sin signo menos.')
    .max(MAX_SALARY_CENTS, 'Ese importe es demasiado grande. Revisalo.')

export const employeeSalarySchema = z.object(
  {
    employeeId: employeeIdField,
    month: yearMonthField,
    salaryCents: salaryAmount('Escribí el sueldo.'),
  },
  { message: BAD_DATA },
)
export type EmployeeSalaryValues = z.input<typeof employeeSalarySchema>

/** El sueldo en sus dos partes: lo que va en blanco y lo que va en negro. El total es la suma. */
export const employeeSalaryPartsSchema = z
  .object(
    {
      employeeId: employeeIdField,
      month: yearMonthField,
      declaredCents: salaryAmount('Escribí la parte en blanco (puede ser cero).'),
      offBooksCents: salaryAmount('Escribí la parte en negro (puede ser cero).'),
    },
    { message: BAD_DATA },
  )
  .refine((v) => v.declaredCents + v.offBooksCents <= MAX_SALARY_CENTS, {
    path: ['offBooksCents'],
    message: 'Ese importe es demasiado grande. Revisalo.',
  })
export type EmployeeSalaryPartsValues = z.input<typeof employeeSalaryPartsSchema>

const periodDay = z
  .string({ message: 'Elegí la fecha.' })
  .refine((value) => isRealIsoDay(value), { message: 'Elegí una fecha real.' })
  .nullable()
  .default(null)

/** A quién corresponde el movimiento. El resto lo valida `cashMovementSchema`, en el camino de siempre. */
export const payrollMovementTargetSchema = z
  .looseObject({
    employeeId: employeeIdField,
    month: yearMonthField,
    kind: z.enum(PAYROLL_KINDS, { message: BAD_DATA }),
    offBooks: z.boolean({ message: BAD_DATA }).default(false),
    periodFrom: periodDay,
    periodTo: periodDay,
    posCashId: z.uuid({ message: 'Ese retiro no existe.' }).nullable().default(null),
    /**
     * Una hora extra que cargó el equipo (Horas extra, 15/12/2026): al guardar se ata ella (y su retiro de la caja, si
     * salió del cajón). Va sola: nunca junto con `posCashId`.
     */
    overtimeId: z.uuid({ message: 'Esa hora extra no existe.' }).nullable().default(null),
    clientRef: z.uuid({ message: 'Falta la referencia del formulario. Recargá la página.' }),
    direction: z.literal('out', { message: BAD_DATA }),
    /** Horas extra: cuántas horas fueron (06/12/2026). Solo en las horas extra. */
    hours: z
      .number({ message: 'Escribí cuántas horas, por ejemplo 4 o 2,5.' })
      .positive({ message: 'Escribí cuántas horas, por ejemplo 4 o 2,5.' })
      .max(300, { message: 'Son demasiadas horas para un pago: revisá el número.' })
      .nullable()
      .default(null),
  })
  .refine((v) => !v.periodFrom || !v.periodTo || v.periodTo >= v.periodFrom, {
    path: ['periodTo'],
    message: 'El «hasta» va después del «desde».',
  })
  .refine((v) => v.hours === null || v.kind === 'overtime', {
    path: ['hours'],
    message: 'Las horas van solo en las horas extra.',
  })
  .refine((v) => v.overtimeId === null || (v.kind === 'overtime' && v.posCashId === null), {
    path: ['overtimeId'],
    message: BAD_DATA,
  })

/** De qué mes es el asiento. El resto lo valida `manualEntrySchema`, en el camino de siempre. */
export const payrollAccrualTargetSchema = z.looseObject({
  month: yearMonthField,
  clientRef: z.uuid({ message: 'Falta la referencia del formulario. Recargá la página.' }),
})
