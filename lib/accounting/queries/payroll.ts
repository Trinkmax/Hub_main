import 'server-only'
import { branchRpcParam } from '@/lib/accounting/branch'
import {
  END_OF_MONTH_SCHEDULE,
  type PayrollReport,
  type PayrollSchedule,
  parsePayrollReport,
  parsePayrollSchedule,
} from '@/lib/accounting/payroll'
import {
  AccQueryError,
  callRpc,
  isRecord,
  QUERY_FAILED_MESSAGE,
  queryError,
  readerClient,
} from './shared'

/**
 * La planilla de Sueldos de un mes (`acc_report_payroll`): los empleados con su sueldo, sus adelantos
 * y pagos con comprobante vigente, y el devengamiento del mes. La leen los dueños con acceso y la
 * contadora (`acc_assert_reader`).
 *
 * Se importa directo de este archivo (no del barrel). `month` es `yyyy-MM`. Con `branchId`, solo los
 * empleados de esa sucursal (la fila de sueldos de Gastos fijos); sin ella, todo el bar (Sueldos).
 */
export async function getPayrollReport(
  tenantId: string,
  month: string,
  branchId: string | null = null,
): Promise<PayrollReport> {
  const raw = await callRpc('acc_report_payroll', {
    p_tenant_id: tenantId,
    p_month: `${month}-01`,
    ...branchRpcParam(branchId),
  })
  const report = parsePayrollReport(raw, month)
  if (!report) {
    console.error('[acc.query] acc_report_payroll', 'respuesta inesperada')
    throw new AccQueryError('acc_report_payroll', 'error', QUERY_FAILED_MESSAGE)
  }
  return report
}

/**
 * Cuándo vencen los sueldos de un mes (`acc_settings.payroll_pay_day` / `payroll_pay_next_month`, desde el
 * 01/12/2026). Hace falta ANTES de leer la planilla: dice qué mes de sueldos vence en el mes que se mira (Gastos
 * fijos, el Resumen). Sin la fila de ajustes, lo de siempre (el último día del mes).
 */
export async function getPayrollSchedule(tenantId: string): Promise<PayrollSchedule> {
  const supabase = await readerClient()
  const { data, error } = await supabase
    .from('acc_settings')
    .select('payroll_pay_day, payroll_pay_next_month')
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (error) throw queryError('acc_settings', error)
  if (!isRecord(data)) return END_OF_MONTH_SCHEDULE
  return parsePayrollSchedule({
    pay_day: data.payroll_pay_day,
    next_month: data.payroll_pay_next_month === true,
  })
}
