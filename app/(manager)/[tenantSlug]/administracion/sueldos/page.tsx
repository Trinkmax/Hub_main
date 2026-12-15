import Link from 'next/link'
import { MoneyBranchSplit } from '@/components/administracion/branch-bits'
import { PanelError } from '@/components/administracion/kit'
import { PlanillaBar, SimplePage } from '@/components/administracion/planilla'
import { Totalizer, type TotalizerItem } from '@/components/administracion/planilla/totalizer'
import { ReadOnlyBadge } from '@/components/administracion/read-only'
import { overtimeHref } from '@/lib/accounting/overtime'
import {
  END_OF_MONTH_SCHEDULE,
  hoursWords,
  parsePayrollMonth,
  payrollDueDate,
  payrollExtras,
  payrollHref,
  payrollMonths,
  payrollTotals,
  payrollTotalsByBranch,
  settleHint,
} from '@/lib/accounting/payroll'
import { posCashFor } from '@/lib/accounting/pos-cash'
import { settleQuery } from '@/lib/accounting/queries'
import { getPayrollReport } from '@/lib/accounting/queries/payroll'
import { listPosCashPending } from '@/lib/accounting/queries/pos-cash'
import { inBranchFilter } from '@/lib/branches/filter'
import { formatWeekdayDayMonth, todayInCordoba } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { firstParam } from '../compras/_lib/links'
import { requireComprasAccess } from '../compras/_lib/page-access'
import { MonthSeg } from '../gastos-fijos/_components/month-seg'
import { PayrollSheet } from './_components/payroll-sheet'

export const metadata = { title: 'Sueldos' }

/** «$ 50.000 de la caja»: la parte de un total que salió de la caja del salón y falta pasar. */
function cashHint(cents: number): string | undefined {
  return cents > 0 ? `${formatCentsShort(cents)} de la caja` : undefined
}

/**
 * Sueldos: la planilla del personal (reunión del 29/10/2026, Luciano: «lo que más me importa es saber
 * cuánto le debo a fin de mes»). Un empleado por fila, con su sueldo, sus adelantos, lo pagado y el
 * saldo. El sueldo se escribe en su celda y los meses siguientes lo heredan.
 *
 * Desde el 22/11/2026 (pedido de los socios): el sueldo se puede abrir en blanco y en negro, cada
 * adelanto o pago dice de qué parte fue y qué fechas cubre, hay horas extra (aparte del saldo) y,
 * arriba, la bandeja «De la caja del salón» con los retiros para el personal que esperan su
 * comprobante (la planilla ya los cuenta desde que salen).
 *
 * La misma puerta que Gastos fijos: leen los dueños con acceso y la contadora, y solo a quien carga se
 * le dibujan los controles que escriben. El mes vive en la URL (`?mes=yyyy-MM`).
 *
 * Cuándo cobran (pedido de los socios del 30/11/2026): la regla de todos («el 6 del mes siguiente») se ve y se
 * cambia al pie, cada persona puede tener su día (Editar › Cobra el día) y la fila dice cuándo cobra lo del mes.
 *
 * Por sucursal (pedido de Nacho, 30/11/2026): con el selector de arriba en una sucursal, la planilla es la de su
 * gente (`acc_report_payroll` con `p_branch_id`) y la bandeja de la caja, la de su salón; en «Todas», todo, con la
 * sucursal de cada uno y la parte de cada sucursal debajo de cada número. «Devengar» es uno por mes y por sucursal
 * («uno por sucursal», Nacho): mirando una se devenga esa; en «Todas», cada una con su estado y su botón.
 */
export default async function SueldosPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug }, sp] = await Promise.all([params, searchParams])
  const { access, canWrite, branch } = await requireComprasAccess(
    tenantSlug,
    payrollHref(tenantSlug),
  )
  const today = todayInCordoba()
  const month = parsePayrollMonth(firstParam(sp.mes), today)
  const bar = (
    <PlanillaBar>
      <MonthSeg
        label="Mes de la planilla"
        months={payrollMonths(today, month)}
        active={month}
        hrefOf={(m) => payrollHref(tenantSlug, m)}
      />
      <ReadOnlyBadge className="ml-auto" />
    </PlanillaBar>
  )

  const [outcome, cashOutcome] = await Promise.all([
    settleQuery(getPayrollReport(access.tenant.id, month, branch.id)),
    // La bandeja es de quien carga (la contadora no lee la caja del salón). Si no se puede leer, la
    // planilla sigue igual: es un atajo, no un dato de la pantalla.
    canWrite ? settleQuery(listPosCashPending(access.tenant.id)) : null,
  ])
  if (!outcome.ok) {
    return (
      <SimplePage>
        <h1 className="sr-only">Sueldos</h1>
        {bar}
        <PanelError title="La planilla de sueldos" message={outcome.message} />
      </SimplePage>
    )
  }

  const report = outcome.data
  // Los retiros de la caja del salón que se miran: los del salón de esta sucursal (en «Todas», todos).
  const pendingCash = cashOutcome?.ok
    ? posCashFor(cashOutcome.data, 'payroll').filter((item) =>
        inBranchFilter(item.branchId, branch.filter),
      )
    : []
  const totals = payrollTotals(report.employees)
  const extras = payrollExtras(report.employees)
  // Cuándo vencen los de este mes (desde el 01/12/2026). Sin regla, la pista de siempre.
  const schedule = report.schedule ?? END_OF_MONTH_SCHEDULE
  const dueHint =
    schedule.payDay !== null
      ? `Vencen el ${formatWeekdayDayMonth(payrollDueDate(month, schedule))}`
      : settleHint(month)
  // «Todas»: la parte de cada sucursal en cada número.
  const split =
    branch.scope.isAll && branch.scope.multi
      ? payrollTotalsByBranch(
          report.employees,
          branch.scope.branches.map((b) => b.id),
        )
      : null
  // Devengar: con varias sucursales, cada una lo suyo. La que se mira es la misma de la planilla (`branch.id`); en
  // «Todas», cada una con su estado. Nunca un asiento de todo el bar con varias sucursales.
  const named = (b: { id: string; name: string }) => ({ id: b.id, name: b.name })
  const viewed = branch.id
    ? (branch.scope.branches.find((b) => b.id === branch.id) ?? branch.scope.current)
    : null
  const accrualBranches = branch.scope.multi
    ? viewed && !branch.scope.isAll
      ? { current: named(viewed), all: null }
      : { current: null, all: branch.scope.branches.map(named) }
    : null
  // Sin sueldos ni movimientos no hay nada que sumar: nunca «$ 0» por un dato que falta.
  const blank = totals.salaryCents === 0 && totals.advancesCents === 0 && totals.paidCents === 0
  const items: TotalizerItem[] = [
    {
      label: 'Sueldos del mes',
      cents: blank ? null : totals.salaryCents,
      // La apertura en blanco y en negro es de quien carga.
      hint:
        canWrite && extras.salaryOffBooksCents > 0
          ? `${formatCentsShort(extras.salaryOffBooksCents)} en negro`
          : undefined,
      below: split && !blank ? <MoneyBranchSplit values={split.salaryCents} /> : undefined,
    },
    // Lo que salió de la caja del salón ya está contado, aunque falte su comprobante.
    {
      label: 'Adelantos',
      cents: blank ? null : totals.advancesCents,
      hint: cashHint(extras.pendingAdvancesCents),
      below: split && !blank ? <MoneyBranchSplit values={split.advancesCents} /> : undefined,
    },
    {
      label: 'Pagado',
      cents: blank ? null : totals.paidCents,
      tone: 'ok',
      hint: cashHint(extras.pendingPaidCents),
      below: split && !blank ? <MoneyBranchSplit values={split.paidCents} /> : undefined,
    },
    {
      label: 'Le debés a fin de mes',
      cents: blank ? null : totals.owedCents,
      tone: totals.owedCents > 0 ? 'warn' : 'default',
      hint: dueHint,
      below: split && !blank ? <MoneyBranchSplit values={split.owedCents} /> : undefined,
    },
  ]
  // Las horas extra van aparte: no son parte de lo que se le debe. El control del mes (quién, cuándo, cuánto) está en
  // Horas extra, al lado (14/12/2026): el número lleva ahí.
  if (extras.overtimeCents > 0) {
    items.push({
      label: 'Horas extra',
      cents: extras.overtimeCents,
      // Cuántas horas fueron, de las que lo dijeron (06/12/2026).
      hint: extras.overtimeHours > 0 ? hoursWords(extras.overtimeHours) : undefined,
      below: (
        <Link
          href={overtimeHref(tenantSlug, { month })}
          className="mt-0.5 inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          {extras.pendingOvertimeCount > 0
            ? `${extras.pendingOvertimeCount} sin pasar · ver el mes`
            : 'Ver el mes'}
        </Link>
      ),
    })
  }

  return (
    <SimplePage>
      <h1 className="sr-only">Sueldos</h1>
      {bar}
      <Totalizer items={items} />
      <PayrollSheet
        report={report}
        today={today}
        canWrite={canWrite}
        pendingCash={pendingCash}
        accrualBranches={accrualBranches}
      />
    </SimplePage>
  )
}
