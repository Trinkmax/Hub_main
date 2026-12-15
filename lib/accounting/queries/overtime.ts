import 'server-only'
import { branchRpcParam } from '@/lib/accounting/branch'
import {
  type OvertimeForm,
  type OvertimeReport,
  parseOvertimeForm,
  parseOvertimeReport,
} from '@/lib/accounting/overtime'
import { AccQueryError, callRpc, QUERY_FAILED_MESSAGE } from './shared'

/**
 * Las horas extra de un mes (`acc_overtime_report`): lo cargado por el equipo, lo que un socio cargó directo en Sueldos
 * y los retiros «horas extra» de la caja que no pasaron por la pantalla. La base decide qué ve cada uno: un socio y la
 * contadora, todo el bar; el encargado, sus sucursales.
 *
 * Se importa directo de este archivo (no del barrel). `month` es `yyyy-MM`; con `branchId`, solo esa sucursal.
 */
export async function getOvertimeReport(
  tenantId: string,
  month: string,
  branchId: string | null = null,
): Promise<OvertimeReport> {
  const raw = await callRpc('acc_overtime_report', {
    p_tenant_id: tenantId,
    p_month: `${month}-01`,
    ...branchRpcParam(branchId),
  })
  const report = parseOvertimeReport(raw)
  if (!report) {
    console.error('[acc.query] acc_overtime_report', 'respuesta inesperada')
    throw new AccQueryError('acc_overtime_report', 'error', QUERY_FAILED_MESSAGE)
  }
  return report
}

/**
 * Lo que necesita el formulario de carga (`acc_overtime_people`): el equipo (solo nombres), lo que se le pagó la hora a
 * cada uno la última vez, lo que se suele pagar, las sucursales donde quien carga puede cargar y los turnos abiertos de
 * la caja. La contadora no carga: para ella no se pide.
 */
export async function getOvertimeForm(tenantId: string): Promise<OvertimeForm> {
  const raw = await callRpc('acc_overtime_people', { p_tenant_id: tenantId })
  const form = parseOvertimeForm(raw)
  if (!form) {
    console.error('[acc.query] acc_overtime_people', 'respuesta inesperada')
    throw new AccQueryError('acc_overtime_people', 'error', QUERY_FAILED_MESSAGE)
  }
  return form
}
