import { MoneyBranchSplit } from '@/components/administracion/branch-bits'
import { PanelError } from '@/components/administracion/kit'
import { PlanillaBar, SimplePage } from '@/components/administracion/planilla'
import { Totalizer } from '@/components/administracion/planilla/totalizer'
import { ReadOnlyBadge } from '@/components/administracion/read-only'
import { loadPostingCatalog } from '@/lib/accounting/context'
import { END_OF_MONTH_SCHEDULE, payrollWorkMonthFor } from '@/lib/accounting/payroll'
import { listRecurringExpenses, settleQuery } from '@/lib/accounting/queries'
import { getPayrollReport, getPayrollSchedule } from '@/lib/accounting/queries/payroll'
import { listRecurringPayments } from '@/lib/accounting/queries/recurring'
import { addMonthsToYearMonth, monthOf, todayInCordoba } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { BulkRecurringDialog } from '../compras/_components/bulk-recurring-dialog'
import { isPurchaseImputation } from '../compras/_lib/accounts'
import { firstParam, gastosFijosHref, isUuidLike } from '../compras/_lib/links'
import { requireComprasAccess } from '../compras/_lib/page-access'
import { MonthSeg } from './_components/month-seg'
import { SheetView } from './_components/sheet'
import { VoidedNotice } from './_components/voided-notice'
import {
  buildSheet,
  defaultSheetMonth,
  parseSheetMonth,
  sheetTotalsByBranch,
} from './_lib/planilla'
import {
  type AutoTaxPlan,
  autoTaxPlan,
  monthWord,
  type Sheet,
  sheetPayroll,
  sheetTotals,
} from './_lib/planilla-words'

export const metadata = { title: 'Gastos fijos' }

/**
 * Gastos fijos: la planilla de todos los meses, como la que ya llevan los socios. Arriba, el
 * totalizador que pidió Tomi (total, pagado, por pagar y vencido, con los sueldos adentro). Abajo, una
 * fila por gasto: tildar paga («como pagar la EPEC, vas marcando») y el monto se escribe en su celda.
 * El alta y la ficha completa siguen en `/compras/gastos-fijos/[id]` y los montos de corrido, en
 * `./completar`.
 *
 * La misma puerta que Compras: leen los dueños con acceso y la contadora, y solo a quien carga se le
 * dibujan los controles que escriben.
 *
 * El estado vive en la URL: `?mes=` (el de hoy o el que viene) y `?abrir=<uuid>` (el renglón que entra
 * a la vista).
 *
 * Por sucursal (entrega 1): los gastos fijos, sus pagos y la fila de sueldos son los de la sucursal que se
 * mira; en «Todas», cada renglón dice la suya y cada número del totalizador lleva su barrita por sucursal.
 */
export default async function GastosFijosPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug }, sp] = await Promise.all([params, searchParams])
  const { access, canWrite, branch } = await requireComprasAccess(
    tenantSlug,
    gastosFijosHref(tenantSlug),
  )
  const tenantId = access.tenant.id
  const today = todayInCordoba()

  const [rowsOutcome, paymentsOutcome, catalogOutcome, scheduleOutcome] = await Promise.all([
    settleQuery(
      listRecurringExpenses(tenantId, { includeInactive: true, today, branch: branch.filter }),
    ),
    settleQuery(listRecurringPayments(tenantId, branch.id)),
    canWrite ? settleQuery(loadPostingCatalog(tenantId)) : null,
    // Cuándo vencen los sueldos: dice qué mes de sueldos trae la hoja. Si no se lee, lo de siempre.
    settleQuery(getPayrollSchedule(tenantId)),
  ])
  const schedule = scheduleOutcome.ok ? scheduleOutcome.data : END_OF_MONTH_SCHEDULE

  // Sin los pagos no se dibuja la hoja: un pagado que se ve «sin pagar» invita a pagar dos veces.
  if (!rowsOutcome.ok || !paymentsOutcome.ok) {
    const message = !rowsOutcome.ok
      ? rowsOutcome.message
      : !paymentsOutcome.ok
        ? paymentsOutcome.message
        : ''
    return (
      <SimplePage>
        <h1 className="sr-only">Gastos fijos</h1>
        <PanelError title="La planilla del mes" message={message} />
      </SimplePage>
    )
  }

  const rows = rowsOutcome.data
  const payments = paymentsOutcome.data

  // «Pegar una lista»: las cuentas que sirven para un gasto (y sus grupos, para la ruta).
  const catalog = catalogOutcome?.ok ? catalogOutcome.data : null
  const accounts = catalog?.accounts ?? []
  const imputable = new Set(accounts.filter(isPurchaseImputation).map((a) => a.id))
  const miscAccountId = accounts.find((a) => a.systemKey === 'misc_expenses')?.id ?? null
  const pasteList =
    canWrite && catalog ? (
      <BulkRecurringDialog
        key="pegar-lista"
        tenantSlug={tenantSlug}
        today={today}
        trigger={rows.length === 0 ? 'primary' : 'link'}
        accounts={accounts
          .filter((a) => imputable.has(a.id) || !a.postable)
          .map((a) => ({
            id: a.id,
            code: a.code,
            name: a.name,
            postable: a.postable && imputable.has(a.id),
            active: a.active,
            description: a.description,
          }))}
        existing={rows.map((r) => ({ name: r.name, branchId: r.branchId ?? null }))}
        fallbackAccountId={
          miscAccountId !== null && imputable.has(miscAccountId) ? miscAccountId : null
        }
      />
    ) : null
  // Si el catálogo no se pudo leer, la tira de pago lo vuelve a decidir con lo que trae al abrirse.
  const autoTax: AutoTaxPlan = catalog
    ? autoTaxPlan({
        settings: catalog.settings.taxSettings,
        accounts: catalog.accounts,
        parties: catalog.parties,
      })
    : {}

  const currentMonth = monthOf(today)
  const nextMonth = addMonthsToYearMonth(currentMonth, 1)
  const build = (month: string) => buildSheet(rows, payments, { month, today })
  const sheets = { current: build(currentMonth), next: build(nextMonth) }

  const openRaw = firstParam(sp.abrir)
  const openId = isUuidLike(openRaw) ? openRaw : null
  const asked = parseSheetMonth(firstParam(sp.mes), today)
  const fallback = defaultSheetMonth(sheets.current, sheets.next)
  // `?abrir=` sin mes: la hoja donde ese renglón vence.
  const holds = (sheet: Sheet) => sheet.items.some((item) => item.row.id === openId)
  const opened =
    openId === null || asked !== null
      ? null
      : holds(sheets.current)
        ? currentMonth
        : holds(sheets.next)
          ? nextMonth
          : null
  const month = asked ?? opened ?? fallback.month
  const sheet = month === nextMonth ? sheets.next : sheets.current
  const auto = asked === null && opened === null && fallback.auto

  // Los sueldos que VENCEN en el mes (pedido de los socios del 30/11/2026): con «el 6 del mes siguiente», la hoja
  // de diciembre trae la planilla de noviembre. Si no se pueden leer, la planilla igual se dibuja: su fila lo dice y
  // no suman. Son los empleados de la sucursal que se mira (en «Todas», los de todas).
  const workMonth = payrollWorkMonthFor(month, schedule)
  const payrollOutcome = await settleQuery(getPayrollReport(tenantId, workMonth, branch.id))
  const payroll = sheetPayroll({
    employees: payrollOutcome.ok ? payrollOutcome.data.employees : null,
    workMonth,
    schedule,
    today,
  })
  const totals = sheetTotals(sheet, payroll.sums)
  // «Todas»: la parte de cada sucursal en cada número.
  const split =
    branch.scope.isAll && branch.scope.multi
      ? sheetTotalsByBranch({
          branchIds: branch.scope.branches.map((b) => b.id),
          rows,
          payments,
          employees: payrollOutcome.ok ? payrollOutcome.data.employees : null,
          month,
          today,
          schedule,
        })
      : null

  return (
    <SimplePage>
      <h1 className="sr-only">Gastos fijos</h1>
      <PlanillaBar>
        <MonthSeg
          label="Mes de la planilla"
          months={[currentMonth, nextMonth]}
          active={month}
          hrefOf={(m) => gastosFijosHref(tenantSlug, { mes: m })}
        />
        {auto ? (
          <span className="text-sm text-muted-foreground">
            En {monthWord(currentMonth)} no vence ninguno: te muestro {monthWord(nextMonth)}.
          </span>
        ) : null}
        <ReadOnlyBadge className="ml-auto" />
      </PlanillaBar>

      <Totalizer
        items={[
          {
            label: 'Total del mes',
            cents: totals.totalCents,
            hint:
              totals.payrollCents !== null
                ? `Con ${formatCentsShort(totals.payrollCents)} de sueldos`
                : undefined,
            below: split ? <MoneyBranchSplit values={split.totalCents} /> : undefined,
          },
          {
            label: 'Pagado',
            cents: totals.paidCents,
            tone: 'ok',
            below: split ? <MoneyBranchSplit values={split.paidCents} /> : undefined,
          },
          {
            label: 'Por pagar',
            cents: totals.pendingCents,
            hint:
              totals.noAmount === 0
                ? undefined
                : totals.noAmount === 1
                  ? '1 sin monto: no suma'
                  : `${totals.noAmount} sin monto: no suman`,
            below: split ? <MoneyBranchSplit values={split.pendingCents} /> : undefined,
          },
          {
            label: 'Vencido',
            cents: totals.overdueCents,
            tone: (totals.overdueCents ?? 0) > 0 ? 'bad' : 'default',
            below: split ? <MoneyBranchSplit values={split.overdueCents} /> : undefined,
          },
        ]}
      />

      <VoidedNotice items={sheet.voided} canWrite={canWrite} />

      <SheetView
        sheet={sheet}
        totals={totals}
        payroll={payroll}
        autoTax={autoTax}
        tenantSlug={tenantSlug}
        canWrite={canWrite}
        openId={openId}
        miscAccountId={miscAccountId}
        pasteList={pasteList}
      />
    </SimplePage>
  )
}
