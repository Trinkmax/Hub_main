import { notFound, redirect } from 'next/navigation'
import { PanelError } from '@/components/administracion/kit'
import { SimplePage } from '@/components/administracion/planilla'
import { Totalizer, type TotalizerItem } from '@/components/administracion/planilla/totalizer'
import { ReadOnlyBadge } from '@/components/administracion/read-only'
import { accBranchView } from '@/lib/accounting/branch'
import {
  hoursLabel,
  overtimeHref,
  overtimeMonths,
  overtimeTotals,
  parseOvertimeMonth,
  peopleWords,
  rateLabel,
} from '@/lib/accounting/overtime'
import { loadsOvertime, overtimeAccess } from '@/lib/accounting/overtime-access'
import { settleQuery } from '@/lib/accounting/queries'
import { getOvertimeForm, getOvertimeReport } from '@/lib/accounting/queries/overtime'
import { getPayrollReport } from '@/lib/accounting/queries/payroll'
import { getBranchScope } from '@/lib/branches/scope'
import { serviceDayInCordoba } from '@/lib/dates'
import {
  requireTenantAccess,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { firstParam } from '../compras/_lib/links'
import { MonthSeg } from '../gastos-fijos/_components/month-seg'
import { OvertimeBoard } from './_components/overtime-board'

export const metadata = { title: 'Horas extra' }

/**
 * Horas extra (audios de un socio, 14/12/2026): «necesito un espacio en el sistema para poder cargar las horas extra de
 * los empleados […] separar eso en ambas sucursales […] cuántas, el empleado y el monto que se pagó, para poder hacer
 * también un control mensual de eso», y «darle el permiso a los encargados […] ellos lo van a cargar al final del
 * turno».
 *
 * La misma pantalla para los dos:
 * - El encargado (permiso «Horas extra», de fábrica en el Encargado) carga al cerrar y ve las del mes de su sucursal. No
 *   ve sueldos ni libros.
 * - Los socios la tienen al lado de Sueldos (Gastos y sueldos › Horas extra): el control del mes por sucursal (el
 *   selector de arriba), lo raro marcado, y pasan a los libros lo que cargó el equipo. La contadora mira.
 *
 * La puerta: sesión + bar + `overtimeAccess` (los socios por su acceso a Administración, el equipo por su permiso); la
 * base vuelve a decidir todo en cada lectura y en cada carga (`private.acc_overtime_level`). El mes vive en la URL
 * (`?mes=yyyy-MM`); `?cargar=1` abre la hoja de carga (el lanzador «Cargar» y la barra del salón).
 */
export default async function HorasExtraPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug }, sp] = await Promise.all([params, searchParams])

  let access: TenantAccess
  try {
    access = await requireTenantAccess(tenantSlug)
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      redirect(`/login?reason=session&redirectTo=${encodeURIComponent(overtimeHref(tenantSlug))}`)
    }
    if (error instanceof TenantNotFoundError) notFound()
    throw error
  }
  const level = overtimeAccess(access)
  if (!level) notFound()
  const loads = loadsOvertime(level)

  const today = serviceDayInCordoba()
  const month = parseOvertimeMonth(firstParam(sp.mes), today)
  const branch = accBranchView(await getBranchScope(tenantSlug))
  const bar = (
    <>
      <MonthSeg
        label="Mes de las horas extra"
        months={overtimeMonths(today, month)}
        active={month}
        hrefOf={(m) => overtimeHref(tenantSlug, { month: m })}
      />
      <ReadOnlyBadge show={level === 'read'} className="ml-auto" />
    </>
  )

  const [outcome, formOutcome, payrollOutcome] = await Promise.all([
    settleQuery(getOvertimeReport(access.tenant.id, month, branch.id)),
    // El formulario: la lista del equipo (solo nombres), lo que se suele pagar y los turnos abiertos. Si no llega, la
    // hoja lo vuelve a pedir al abrirse.
    loads ? settleQuery(getOvertimeForm(access.tenant.id)) : null,
    // Para pasar a los libros con el formulario de Sueldos (en blanco o en negro, como el resto): solo los socios.
    level === 'full' ? settleQuery(getPayrollReport(access.tenant.id, month, null)) : null,
  ])

  if (!outcome.ok) {
    return (
      <SimplePage>
        <h1 className="sr-only">Horas extra</h1>
        <PanelError title="Las horas extra" message={outcome.message} />
      </SimplePage>
    )
  }

  const report = outcome.data
  const totals = overtimeTotals(report.events)
  const blank = totals.entries === 0
  const items: TotalizerItem[] = [
    {
      label: 'Horas extra',
      text: blank ? '—' : hoursLabel(totals.hours),
      hint: blank ? undefined : peopleWords(totals.people),
    },
    {
      label: 'Se pagó',
      cents: blank ? null : totals.cents,
      hint: totals.rateCents ? rateLabel(totals.rateCents) : undefined,
    },
  ]
  if (level === 'full' || level === 'read') {
    items.push({
      label: 'Falta pasar a los libros',
      cents: blank ? null : totals.waiting.cents,
      tone: totals.waiting.cents > 0 ? 'warn' : 'default',
      hint:
        totals.waiting.count > 0
          ? totals.waiting.count === 1
            ? '1 renglón'
            : `${totals.waiting.count} renglones`
          : undefined,
    })
  }
  if (totals.centsWithoutHours > 0) {
    items.push({
      label: 'Sin decir las horas',
      cents: totals.centsWithoutHours,
      hint: 'Retiros de la caja sin horas',
    })
  }

  const branches = branch.scope.branches.map((b) => ({ id: b.id, name: b.name }))

  return (
    <SimplePage>
      <h1 className="sr-only">Horas extra</h1>
      <OvertimeBoard
        tenantSlug={tenantSlug}
        month={month}
        today={report.serviceDay ?? today}
        level={level}
        events={report.events}
        form={formOutcome?.ok ? formOutcome.data : null}
        branches={branches}
        currentBranchId={branch.id}
        showBranch={branch.scope.multi && branch.id === null}
        employees={payrollOutcome?.ok ? payrollOutcome.data.employees : null}
        openLoad={firstParam(sp.cargar) === '1'}
        bar={bar}
        totals={<Totalizer items={items} />}
      />
    </SimplePage>
  )
}
