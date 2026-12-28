import 'server-only'
import { attentionForBar } from '@/lib/accounting/books'
import type { AccBranchView } from '@/lib/accounting/branch'
import {
  buildSetup,
  buildToday,
  type HomeBranchView,
  type SetupStrip,
  type TodayItem,
} from '@/lib/accounting/home'
import {
  END_OF_MONTH_SCHEDULE,
  type PayrollReport,
  type PayrollTotals,
  payrollTotals,
  payrollWorkMonthFor,
} from '@/lib/accounting/payroll'
import { buildProjection, type Projection } from '@/lib/accounting/projection'
import {
  type AccountingSettings,
  type AccSummary,
  getAccountingSettings,
  getSummary,
  getSupplierCategoryCount,
  listPartyBalances,
  listRecurringExpenses,
  type QueryOutcome,
  type RecurringExpenseRow,
  settleQuery,
} from '@/lib/accounting/queries'
import {
  getIntegrationAttention,
  type IntegrationAttentionItem,
} from '@/lib/accounting/queries/integrations'
import { getOnboarding, type OnboardingOverview } from '@/lib/accounting/queries/onboarding'
import { getPayrollReport, getPayrollSchedule } from '@/lib/accounting/queries/payroll'
import {
  getSalesProjection,
  getSalesProjectionByBranch,
  type SalesProjectionByBranch,
} from '@/lib/accounting/queries/projection'
import { listRecurringPayments } from '@/lib/accounting/queries/recurring'
import { getWeekPlan } from '@/lib/accounting/queries/week-plan'
import type { RecurringPaymentFacts } from '@/lib/accounting/recurring-status'
import { mondayOf, type WeekPlanTotals, weekPlanTotals } from '@/lib/accounting/week-plan'
import { WHOLE_BAR } from '@/lib/branches/filter'
import { monthOf, monthRange } from '@/lib/dates'
import { type HeroSplits, heroSplits } from './para-hoy'

/**
 * Las lecturas del Resumen, pedidas todas juntas y SIN esperarlas: la página
 * arma la pantalla y cada bloque espera solo lo que necesita, adentro de su
 * `Suspense`. Así la fecha sale al instante y `acc_report_summary` (la lenta: de
 * 330 ms a 2 s) no frena a lo demás.
 *
 * Cada promesa se crea UNA vez y se reparte: el módulo no cachea lecturas, dos
 * bloques que pidieran lo mismo harían dos viajes. `settleQuery` nunca rechaza,
 * así que una lectura que falla se dice ahí y el resto sale igual.
 *
 * Por sucursal (entrega 2): cada lectura va con la sucursal que se mira (`branch`);
 * en «Todas», todo el bar. Lo de la empresa (los ajustes, la guía, ARCA y los
 * archivos, los proveedores sin categoría) es igual en cualquier sucursal. Sin
 * `branch` (Tex), todo el bar, como siempre.
 */

type Settled<T> = Promise<QueryOutcome<T>>

/** «Para hoy» y la puesta en marcha, ya armados. */
export type HomeAgenda = {
  today: TodayItem[]
  setup: SetupStrip
}

export type HomeData = {
  /** `/<bar>/administracion`. */
  base: string
  /** El bar de la URL, ya validado por `requireAccountingAccess`: va explícito en cada lectura. */
  tenantId: string
  tenantSlug: string
  /** Hoy en Córdoba: la plata y los vencimientos. */
  today: string
  /** El día de servicio (antes de las 5:00 es ayer): las ventas. */
  serviceDay: string
  canWrite: boolean
  summary: Settled<AccSummary>
  /** `null` si el bar todavía no tiene ajustes (no pasa una vez configurada la sección). */
  settings: Settled<AccountingSettings | null>
  /** La proyección del mes ya armada (`buildProjection`): la misma de Ventas › Proyección. */
  projection: Settled<Projection>
  /** La sucursal que se mira; `null`: todo el bar. */
  branch?: AccBranchView | null
  /**
   * Mirando «Todas» con más de una sucursal, la parte de cada una en los números del panel
   * (`heroSplits`); si no, `null`. Nunca rechaza.
   */
  splits?: Promise<HeroSplits | null>
  recurring: Settled<RecurringExpenseRow[]>
  payments: Settled<Map<string, RecurringPaymentFacts>>
  /** Los sueldos del mes: lo que falta pagar es `owedCents`. */
  payroll: Settled<PayrollTotals>
  /** El Plan de la semana en curso, sumado. */
  weekPlan: Settled<WeekPlanTotals>
  onboarding: Settled<OnboardingOverview | null>
  /** Avisos de ARCA, Mercado Pago, el banco y Mis Comprobantes. `null`: quien solo lee. */
  integration: Settled<IntegrationAttentionItem[]> | null
  agenda: Promise<HomeAgenda>
}

export function loadHome(input: {
  tenantId: string
  tenantSlug: string
  today: string
  serviceDay: string
  canWrite: boolean
  /** Los días sin cierre toman lo que cobró el punto de venta (`projectionUsesPos`). */
  pos: boolean
  /** La sucursal que se mira (`accBranchView(await getBranchScope(slug))`). Sin ella, todo el bar. */
  branch?: AccBranchView | null
  /** El bar lleva la contabilidad en el sistema: la puesta en marcha suma los pasos de la contadora. */
  books: boolean
}): HomeData {
  const { tenantId, tenantSlug, today, serviceDay, canWrite } = input
  const base = `/${tenantSlug}/administracion`
  const branch = input.branch ?? null
  // El `p_branch_id` de los informes (`null` = todas) y el filtro de lo que se lee de las tablas.
  const branchId = branch?.id ?? null
  const filter = branch?.filter ?? WHOLE_BAR

  const summary = settleQuery(
    getSummary(tenantId, { asOf: today }, branchId).then((data) => ({
      ...data,
      attention: attentionForBar(data.attention, input.books),
    })),
  )
  const settings = settleQuery(getAccountingSettings(tenantId))
  // «Todas» con más de una sucursal: la parte de cada una en los números del panel.
  const splitIds =
    branch?.scope.isAll && branch.scope.multi ? branch.scope.branches.map((b) => b.id) : null
  // Lo vendido de todas y el de cada una salen de la misma lectura: se pide una vez y se reparte.
  const soldByBranch = splitIds
    ? settleQuery(
        getSalesProjectionByBranch(tenantId, monthRange(today), { pos: input.pos }, splitIds),
      )
    : null
  const projection = soldByBranch
    ? soldByBranch.then(
        (outcome): QueryOutcome<Projection> =>
          outcome.ok
            ? { ok: true, data: buildProjection(outcome.data.all, { serviceDay }) }
            : outcome,
      )
    : settleQuery(
        getSalesProjection(tenantId, monthRange(today), { pos: input.pos }, branchId).then((rows) =>
          buildProjection(rows, { serviceDay }),
        ),
      )
  // Con los inactivos: un gasto en cuotas que terminó este mes se apaga solo, pero lo que
  // se pagó sigue contando (así el número coincide con el de la pestaña Gastos fijos).
  const recurring = settleQuery(
    listRecurringExpenses(tenantId, { includeInactive: true, today, branch: filter }),
  )
  const payments = settleQuery(listRecurringPayments(tenantId, branchId))
  // Los sueldos que vencen este mes (la misma fila de Gastos fijos): con «el 6 del mes siguiente», en diciembre los de
  // noviembre. Si no se puede leer cuándo vencen, los del mes (lo de siempre).
  const payrollReport = settleQuery(
    getPayrollSchedule(tenantId)
      .catch(() => END_OF_MONTH_SCHEDULE)
      .then((schedule) =>
        getPayrollReport(tenantId, payrollWorkMonthFor(monthOf(today), schedule), branchId),
      ),
  )
  const payroll = payrollReport.then(
    (outcome): QueryOutcome<PayrollTotals> =>
      outcome.ok ? { ok: true, data: payrollTotals(outcome.data.employees) } : outcome,
  )
  const weekPlan = settleQuery(
    getWeekPlan(tenantId, mondayOf(today), branchId).then(weekPlanTotals),
  )
  const onboarding = settleQuery(getOnboarding(tenantId, input.books))
  const integration = canWrite ? settleQuery(getIntegrationAttention(tenantId)) : null
  // Solo para la puesta en marcha, que quien solo lee no recibe con acciones.
  const suppliers = canWrite ? settleQuery(getSupplierCategoryCount(tenantId)) : null
  const splits =
    splitIds && soldByBranch
      ? loadSplits({
          tenantId,
          today,
          serviceDay,
          branchIds: splitIds,
          sold: soldByBranch,
          recurring,
          payments,
          payrollReport,
        })
      : Promise.resolve(null)
  const branchView: HomeBranchView | null = branch
    ? { branches: branch.scope.branches, isAll: branch.scope.isAll }
    : null

  const agenda = Promise.all([
    summary,
    settings,
    projection,
    recurring,
    onboarding,
    integration,
    suppliers,
  ]).then(([s, st, p, r, o, i, sup]): HomeAgenda => {
    const summaryData = s.ok ? s.data : null
    const settingsData = st.ok ? st.data : null
    const recurringRows = r.ok ? r.data : null
    const guide = o.ok ? o.data : null
    return {
      today: buildToday({
        summary: summaryData,
        settings: settingsData,
        projection: p.ok ? p.data : null,
        recurring: recurringRows,
        onboarding: guide,
        integration: i?.ok ? i.data : null,
        today,
        serviceDay,
        canWrite,
        base,
        branch: branchView,
      }),
      setup: buildSetup({
        summary: summaryData,
        settings: settingsData,
        onboarding: guide,
        recurring: recurringRows,
        suppliers: sup?.ok ? sup.data : null,
        canWrite,
        base,
      }),
    }
  })

  return {
    base,
    tenantId,
    tenantSlug,
    today,
    serviceDay,
    canWrite,
    summary,
    settings,
    projection,
    branch,
    splits,
    recurring,
    payments,
    payroll,
    weekPlan,
    onboarding,
    integration,
    agenda,
  }
}

/**
 * Lo de cada sucursal para partir los números del panel mirando «Todas»: lo que se les debe a los
 * proveedores y lo vendido en el mes, de a una sucursal; los gastos fijos y los sueldos ya vienen de
 * todas (cada uno dice la suya). Se pide junto con lo demás y no frena nada: lo que falla no parte su
 * número.
 */
async function loadSplits(input: {
  tenantId: string
  today: string
  serviceDay: string
  branchIds: readonly string[]
  /** Lo vendido en el mes, de a una sucursal: la misma lectura del total. */
  sold: Settled<SalesProjectionByBranch>
  recurring: Settled<RecurringExpenseRow[]>
  payments: Settled<Map<string, RecurringPaymentFacts>>
  payrollReport: Settled<PayrollReport>
}): Promise<HeroSplits | null> {
  const { tenantId, today, serviceDay } = input
  const [debts, sold, recurring, payments, payroll] = await Promise.all([
    Promise.all(
      input.branchIds.map((id) =>
        settleQuery(listPartyBalances(tenantId, { group: 'payables', asOf: today, branchId: id })),
      ),
    ),
    input.sold,
    input.recurring,
    input.payments,
    input.payrollReport,
  ])
  const debtsOf = (index: number) => {
    const outcome = debts[index]
    return outcome?.ok ? outcome.data : null
  }
  const soldOf = (id: string) => {
    const rows = sold.ok ? sold.data.branches[id] : undefined
    return rows ? buildProjection(rows, { serviceDay }) : null
  }
  return heroSplits({
    branchIds: input.branchIds,
    today,
    debts: Object.fromEntries(input.branchIds.map((id, index) => [id, debtsOf(index)])),
    sold: Object.fromEntries(input.branchIds.map((id) => [id, soldOf(id)])),
    recurring: recurring.ok ? recurring.data : null,
    payments: payments.ok ? payments.data : null,
    employees: payroll.ok ? payroll.data.employees : null,
  })
}
