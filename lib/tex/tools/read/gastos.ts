import 'server-only'

import { z } from 'zod'
import {
  buildSheet,
  parseSheetMonth,
  type SheetBranchTotals,
  sheetTotalsByBranch,
} from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla'
import {
  installmentWords,
  type Sheet,
  type SheetItem,
  type SheetPayroll,
  type SheetTotals,
  sheetPayroll,
  sheetTotals,
} from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla-words'
import {
  type AccrualBranch,
  type AccrualOffer,
  accrualOffer,
  branchAccruals,
  END_OF_MONTH_SCHEDULE,
  employeeBalanceCents,
  hoursWords,
  monthWord,
  PAY_FREQUENCY_LABELS,
  type PayrollEmployee,
  type PayrollReport,
  type PayrollSchedule,
  type PayrollTotals,
  payrollDueDate,
  payrollTotals,
  payrollWorkMonthFor,
  pendingCashSums,
  scheduleWords,
} from '@/lib/accounting/payroll'
import { listRecurringExpenses } from '@/lib/accounting/queries/documents'
import { getPayrollReport, getPayrollSchedule } from '@/lib/accounting/queries/payroll'
import { listRecurringPayments } from '@/lib/accounting/queries/recurring'
import { settleQuery } from '@/lib/accounting/queries/shared'
import type { RecurringLineState } from '@/lib/accounting/recurring-status'
import { formatMonthLabel, monthOf } from '@/lib/dates'
import { branchReadId, isMultiBranch, rowBranchTag, withViewedBranch } from '../../branch'
import { capped, dayText, defineTool, money, monthField, type TexBranch } from '../types'
import { cappedBySize, compact, moneyIf, plain, texMonth } from './common'

/** Lo que se muestra de una lista. */
const LIST_MAX = 40
/** Son dos listas en una respuesta: cada una con su parte, y primero lo que falta. */
const PENDING_MAX_CHARS = 7_000
const PAID_MAX_CHARS = 4_000

// ─── Lo puro: gastos fijos ───────────────────────────────────────────────────

const LINE_STATE_WORDS: Readonly<Record<RecurringLineState, string>> = {
  paid: 'Pagado',
  partial: 'Pago parcial',
  unpaid: 'Sin pagar',
  overdue: 'Vencido',
  no_amount: 'Sin monto',
  upcoming: 'Vence más adelante',
  skipped: 'Este mes no se paga',
  ended: 'Terminó',
  paused: 'Pausado',
}

/** Lo que pide que alguien haga algo: cargar o pagar. */
const NEEDS_DOING: ReadonlySet<RecurringLineState> = new Set<RecurringLineState>([
  'overdue',
  'unpaid',
  'partial',
  'no_amount',
])

/** Un renglón de la planilla. `sucursal`, solo cuando la lectura trae más de una (mirando «Todas»). */
export function sheetRow(item: SheetItem, sucursal: string | null = null) {
  const { row, line } = item
  return compact({
    id: row.id,
    nombre: row.name,
    sucursal,
    proveedor: row.partyName,
    estado: LINE_STATE_WORDS[line.state],
    vence: dayText(line.dueDate ?? item.day),
    monto: line.dueCents === null ? 'Variable: todavía sin monto' : money(line.dueCents),
    pagado: moneyIf(line.paidCents),
    falta: moneyIf(line.remainingCents),
    // Se paga en partes: lo pagado de menos es un adelanto y el vencimiento sigue pendiente por lo que falta.
    adelantado: line.advance ? money(line.advance.paidCents) : null,
    se_paga_en_partes: row.allowsAdvances
      ? 'Sí: lo que se paga de menos queda como adelanto del mes'
      : null,
    cuota: installmentWords(line.installment),
    comprobante_id: line.documentId,
    caja: row.treasuryName,
    de_antes_sin_pagar: moneyIf(line.priorOpenCents),
  })
}

/**
 * Cuáles faltan y cuáles se pagaron, con los totales de la pantalla (que suman los sueldos). `branchOf` dice de
 * qué sucursal es cada renglón cuando hace falta (mirando «Todas»).
 */
export function sheetData(
  sheet: Sheet,
  totals: SheetTotals,
  payroll: PayrollTotals | null,
  branchOf: (branchId: string | null | undefined) => string | null = () => null,
  /** Las filas de sueldos de la hoja (los que vencen en el mes, con su fecha). Falta = sin fecha que decir. */
  dues: SheetPayroll | null = null,
) {
  const pending = sheet.items.filter((item) => NEEDS_DOING.has(item.line.state))
  const paid = sheet.items.filter((item) => item.line.state === 'paid')
  const skipped = sheet.items.filter((item) => item.line.state === 'skipped')
  const dash = (cents: number | null) => (cents === null ? null : money(cents))
  const rowOf = (item: SheetItem) => sheetRow(item, branchOf(item.row.branchId))
  const missing = cappedBySize(pending.map(rowOf), LIST_MAX, PENDING_MAX_CHARS)
  const done = cappedBySize(paid.map(rowOf), LIST_MAX, PAID_MAX_CHARS)
  return compact({
    mes: formatMonthLabel(sheet.month),
    oracion: plain(sheet.progress.sentence),
    total_del_mes: dash(totals.totalCents),
    pagado: dash(totals.paidCents),
    falta_pagar: dash(totals.pendingCents),
    vencido: dash(totals.overdueCents),
    sin_monto: totals.noAmount || null,
    fijos: compact({
      pagado: money(sheet.progress.paidCents),
      falta: money(sheet.progress.remainingCents),
      vencido: moneyIf(sheet.progress.overdueCents),
      de_meses_anteriores_sin_pagar: moneyIf(sheet.progress.priorOpenCents),
    }),
    sueldos:
      payroll === null
        ? 'No se pudieron leer: el total no los cuenta.'
        : totals.payrollCents === null
          ? null
          : compact({
              total: money(payroll.salaryCents),
              falta: money(payroll.owedCents),
              ...payrollDueData(sheet.month, dues),
            }),
    faltan: missing.filas,
    faltan_hay_mas: missing.hay_mas || null,
    pagados: done.filas,
    pagados_hay_mas: done.hay_mas || null,
    este_mes_no_se_pagan:
      skipped.length > 0
        ? skipped.map((item) =>
            compact({
              id: item.row.id,
              nombre: item.row.name,
              sucursal: branchOf(item.row.branchId),
            }),
          )
        : null,
    vencen_mas_adelante: sheet.later.length || null,
    pausados_o_terminados: sheet.off.length || null,
  })
}

/**
 * De qué mes son los sueldos de la hoja y cuándo vencen (desde el 01/12/2026: con «el 6 del mes siguiente», la hoja
 * de diciembre trae los de noviembre). Con más de una fecha, cada una con quiénes.
 */
function payrollDueData(sheetMonth: string, dues: SheetPayroll | null) {
  if (!dues?.rows || dues.rows.length === 0) return {}
  const rows = dues.rows
  const first = rows[0]
  return {
    de: dues.workMonth === sheetMonth ? null : monthWord(dues.workMonth),
    vencen: rows.length === 1 && first ? dayText(first.dueDate) : null,
    regla: `vencen ${scheduleWords(dues.schedule)}`,
    vencido: moneyIf(dues.sums?.overdueCents ?? 0),
    por_fecha:
      rows.length > 1
        ? rows.map((row) =>
            compact({
              vence: dayText(row.dueDate),
              quienes: row.who,
              total: money(row.sums.salaryCents),
              falta: money(row.sums.owedCents),
            }),
          )
        : null,
  }
}

/** Mirando «Todas»: la parte de cada sucursal en los números del mes (la barrita del totalizador). */
export function sheetSplitData(split: SheetBranchTotals, branches: readonly TexBranch[]) {
  const of = (sums: Record<string, number>, id: string) => money(sums[id] ?? 0)
  return branches.map((branch) => ({
    sucursal: branch.name,
    total_del_mes: of(split.totalCents, branch.id),
    pagado: of(split.paidCents, branch.id),
    falta_pagar: of(split.pendingCents, branch.id),
    vencido: of(split.overdueCents, branch.id),
  }))
}

// ─── Lo puro: sueldos ────────────────────────────────────────────────────────

export function employeeRow(
  employee: PayrollEmployee,
  tag: (branchId: string | null | undefined) => string | null = () => null,
  /** El mes de la planilla y cuándo vencen: para decir cuándo cobra si tiene su propio día. */
  due: { month: string; schedule: PayrollSchedule } | null = null,
) {
  const balance = employeeBalanceCents(employee)
  const own = employee.payDay ?? null
  return compact({
    id: employee.id,
    empleado: employee.name,
    // Mirando «Todas»: dónde trabaja.
    sucursal: tag(employee.branchId),
    cobra: PAY_FREQUENCY_LABELS[employee.payFrequency],
    // Solo quien cobra otro día que el de todos: su fecha y su día.
    cobra_el:
      due && own !== null
        ? `${dayText(payrollDueDate(due.month, due.schedule, own))} (su día: el ${own})`
        : null,
    sueldo: money(employee.salaryCents),
    adelantos: moneyIf(employee.advancesCents),
    pagado: moneyIf(employee.paidCents),
    saldo: balance < 0 ? `le pagaste ${money(-balance)} de más` : money(balance),
    // Aparte del saldo: lo que se le pagó de horas extra en el mes.
    horas_extra: moneyIf(employee.overtimeCents ?? 0),
    // Cuántas horas fueron, de las que lo dijeron (06/12/2026).
    horas_extra_horas: employee.overtimeHours ? hoursWords(employee.overtimeHours) : undefined,
    // Ya está contado en adelantos, pagado y saldo, pero todavía no tiene comprobante.
    de_la_caja_sin_pasar: moneyIf(pendingCashSums(employee.pendingCash).total),
    inactivo: employee.active ? null : true,
  })
}

/**
 * De qué se dice si está devengado: la planilla entera (una sola sucursal), la sucursal que se mira, o «Todas» con
 * varias (cada sucursal devenga lo suyo desde el 30/11/2026: el estado de cada una).
 */
export type PayrollAccrualView =
  | { kind: 'whole' }
  | { kind: 'branch'; branchId: string }
  | { kind: 'all'; branches: readonly AccrualBranch[] }

function accrualData(offer: AccrualOffer) {
  return offer.kind === 'done'
    ? { comprobante_id: offer.accrual.documentId, total: money(offer.accrual.amountCents) }
    : false
}

export function payrollData(
  report: PayrollReport,
  today: string,
  tag: (branchId: string | null | undefined) => string | null = () => null,
  view: PayrollAccrualView = { kind: 'whole' },
) {
  const totals = payrollTotals(report.employees)
  const accrual =
    view.kind === 'all'
      ? {
          devengado_por_sucursal: branchAccruals(report, today, view.branches).map((item) => ({
            sucursal: item.name,
            devengado: accrualData(item.offer),
          })),
        }
      : {
          devengado: accrualData(
            accrualOffer(report, today, view.kind === 'branch' ? view.branchId : null),
          ),
        }
  const schedule = report.schedule ?? END_OF_MONTH_SCHEDULE
  const due = { month: report.month, schedule }
  const { filas, hay_mas } = capped(
    report.employees.map((employee) => employeeRow(employee, tag, due)),
    LIST_MAX,
  )
  return {
    mes: formatMonthLabel(report.month),
    sueldos: money(totals.salaryCents),
    adelantos: money(totals.advancesCents),
    pagado: money(totals.paidCents),
    le_debes_a_fin_de_mes: money(totals.owedCents),
    // Cuándo vencen los de este mes (la regla de todos; quien cobra otro día lo dice en su fila).
    vencen: `${dayText(payrollDueDate(report.month, schedule))} (${scheduleWords(schedule)})`,
    ...accrual,
    cuantos: totals.count,
    filas,
    hay_mas,
  }
}

// ─── Las herramientas ────────────────────────────────────────────────────────

/** Gastos fijos y sueldos: de cada sucursal, como sus planillas (en «Todas», de todas). */
export const gastosReadTools = [
  defineTool({
    name: 'ver_gastos_fijos',
    description:
      'Los gastos fijos de un mes: cuáles faltan y cuáles se pagaron, con id, monto y vencimiento, y los totales con los sueldos que vencen ese mes y su fecha. Se puede mirar este mes o el que viene.',
    input: z.object({
      mes: monthField('Este mes o el que viene, yyyy-MM. Si no se dice, este.').optional(),
    }),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando los gastos fijos',
    done: () => 'Miré los gastos fijos',
    run: async (input, ctx) => {
      const month = input.mes ? parseSheetMonth(input.mes, ctx.today) : monthOf(ctx.today)
      if (!month) {
        return {
          kind: 'error',
          message:
            'La planilla de gastos fijos muestra este mes y el que viene. Para otro mes, buscá los comprobantes con buscar_comprobantes.',
        }
      }
      // Con los inactivos: un gasto en cuotas que terminó este mes se apaga solo, pero lo que se
      // pagó sigue contando. Es la misma lectura de la pantalla: los gastos fijos, sus pagos y la fila
      // de sueldos de la sucursal que se mira (en «Todas», los de todas).
      const branchId = branchReadId(ctx.branch)
      // Los sueldos que VENCEN en el mes (la fila de la pantalla): con «el 6 del mes siguiente», los del anterior.
      const schedule = await getPayrollSchedule(ctx.tenantId).catch(() => END_OF_MONTH_SCHEDULE)
      const workMonth = payrollWorkMonthFor(month, schedule)
      const [rows, payments, payroll] = await Promise.all([
        listRecurringExpenses(ctx.tenantId, {
          includeInactive: true,
          today: ctx.today,
          branch: ctx.branch.filter,
        }),
        listRecurringPayments(ctx.tenantId, branchId),
        settleQuery(getPayrollReport(ctx.tenantId, workMonth, branchId)),
      ])
      const sheet = buildSheet(rows, payments, { month, today: ctx.today })
      const salaries = payroll.ok ? payrollTotals(payroll.data.employees) : null
      const dues = sheetPayroll({
        employees: payroll.ok ? payroll.data.employees : null,
        workMonth,
        schedule,
        today: ctx.today,
      })
      const data = sheetData(
        sheet,
        sheetTotals(sheet, dues.sums),
        salaries,
        rowBranchTag(ctx.branch, branchId === null),
        dues,
      )
      // «Todas»: cuánto de cada número es de cada sucursal, como el totalizador de la pantalla.
      const split =
        ctx.branch.isAll && isMultiBranch(ctx.branch)
          ? sheetSplitData(
              sheetTotalsByBranch({
                branchIds: ctx.branch.branches.map((branch) => branch.id),
                rows,
                payments,
                employees: payroll.ok ? payroll.data.employees : null,
                month,
                today: ctx.today,
                schedule,
              }),
              ctx.branch.branches,
            )
          : null
      return {
        kind: 'data',
        data: withViewedBranch(split ? { ...data, por_sucursal: split } : data, ctx.branch),
      }
    },
  }),

  defineTool({
    name: 'ver_sueldos',
    description:
      'La planilla de sueldos de un mes, la de la sucursal que se mira (en «Todas», la de todas): cada empleado con su id, sueldo, adelantos, pagado y saldo, cuándo vencen (y quién cobra otro día), y si se devengó (en «Todas», cada sucursal).',
    input: z.object({
      mes: monthField('Mes yyyy-MM. Si no se dice, el actual.').optional(),
    }),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando los sueldos',
    done: () => 'Miré los sueldos',
    run: async (input, ctx) => {
      const month = texMonth(input.mes, ctx.today)
      if (!month.ok) return { kind: 'error', message: month.message }
      // La planilla de la sucursal que se mira; en «Todas», la de todas con la sucursal de cada uno.
      const branchId = branchReadId(ctx.branch)
      const report = await getPayrollReport(ctx.tenantId, month.month, branchId)
      // Cada sucursal devenga lo suyo: la que se mira, o en «Todas» el estado de cada una.
      const view: PayrollAccrualView = !isMultiBranch(ctx.branch)
        ? { kind: 'whole' }
        : branchId
          ? { kind: 'branch', branchId }
          : {
              kind: 'all',
              branches: ctx.branch.branches.map((branch) => ({ id: branch.id, name: branch.name })),
            }
      return {
        kind: 'data',
        data: withViewedBranch(
          payrollData(report, ctx.today, rowBranchTag(ctx.branch, branchId === null), view),
          ctx.branch,
        ),
      }
    },
  }),
]
