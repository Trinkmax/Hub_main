/**
 * Las horas extra (audios de un socio, 14/12/2026): «cargar la hora extra, cuántas, el empleado y el monto que se pagó,
 * para poder hacer también un control mensual», por sucursal, y que «los encargados lo carguen al final del turno».
 *
 * Acá lo puro: cómo se lee el control del mes, qué suma y qué no, quién puede, qué se manda, y que Sueldos cuente lo
 * que cargó el equipo desde que se carga.
 */

import { describe, expect, it } from 'vitest'
import { gateAllows } from '@/components/shell/nav-gate'
import { visibleSalonTabs } from '@/components/shell/salon/salon-nav'
import {
  cellLevel,
  hoursInput,
  hoursLabel,
  medianRate,
  monthDays,
  type OvertimeEvent,
  overtimeAsPosCash,
  overtimeCounts,
  overtimeHref,
  overtimeMonths,
  overtimeRows,
  overtimeRpcEntry,
  overtimeSaveSchema,
  overtimeTotals,
  overtimeVoidSchema,
  parseOvertimeForm,
  parseOvertimeHours,
  parseOvertimeMonth,
  parseOvertimeReport,
  rateCents,
  rateOutlier,
  stateLabel,
  suggestedCents,
} from '@/lib/accounting/overtime'
import { overtimeAccess } from '@/lib/accounting/overtime-access'
import { parsePayrollReport, payrollExtras } from '@/lib/accounting/payroll'
import { getTenantFeatures } from '@/lib/platform/features'
import type { AccountingAccess } from '@/lib/tenant/types'
import { viewerAs } from './_permissions'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CERRO = uuid(902)
const ALTA = uuid(901)

function event(over: Partial<OvertimeEvent> = {}): OvertimeEvent {
  return {
    id: uuid(1),
    source: 'entry',
    employeeId: uuid(11),
    employeeName: 'Bruno Pérez',
    branchId: CERRO,
    day: '2026-12-13',
    hours: 2,
    amountCents: 1_000_000,
    note: null,
    byName: 'Simón',
    at: '2026-12-14T03:10:00-03:00',
    fromRegister: false,
    mine: true,
    state: 'waiting',
    voidedByName: null,
    voidReason: null,
    canEdit: true,
    canVoid: true,
    canPass: false,
    documentId: null,
    ...over,
  }
}

describe('el control del mes, como lo manda la base', () => {
  const raw = {
    month: '2026-12-01',
    level: 'staff',
    service_day: '2026-12-15',
    events: [
      {
        id: uuid(1),
        source: 'entry',
        employee_id: uuid(11),
        employee_name: 'Bruno Pérez',
        branch_id: CERRO,
        day: '2026-12-13',
        hours: '2.00',
        amount_cents: '1000000',
        note: '  Se quedó a cerrar ',
        by_name: 'Simón',
        at: '2026-12-14T03:10:00-03:00',
        from_register: true,
        mine: true,
        state: 'waiting',
        can_edit: true,
        can_void: true,
        can_pass: false,
      },
      // Un renglón que no se puede leer se saltea: el resto se ve igual.
      { id: 'x', source: 'entry' },
      {
        id: uuid(2),
        source: 'cash',
        employee_id: uuid(12),
        employee_name: '',
        branch_id: CERRO,
        day: '2026-12-02',
        hours: null,
        amount_cents: 800000,
        by_name: null,
        at: '2026-12-02T23:00:00-03:00',
        from_register: true,
        state: 'voided',
        voided_by_name: 'Tomás',
        void_reason: 'Estaba repetida',
      },
    ],
  }

  it('lee lo que sirve, sin coma flotante ni textos vacíos', () => {
    const report = parseOvertimeReport(raw)
    expect(report?.month).toBe('2026-12')
    expect(report?.level).toBe('staff')
    expect(report?.serviceDay).toBe('2026-12-15')
    expect(report?.events).toHaveLength(2)
    expect(report?.events[0]).toMatchObject({
      hours: 2,
      amountCents: 1_000_000,
      note: 'Se quedó a cerrar',
      fromRegister: true,
      canPass: false,
      documentId: null,
    })
    expect(report?.events[1]).toMatchObject({
      employeeName: 'Sin nombre',
      hours: null,
      state: 'voided',
      voidReason: 'Estaba repetida',
    })
  })

  it('sin informe, nada (la pantalla dice que no pudo)', () => {
    expect(parseOvertimeReport(null)).toBeNull()
    expect(parseOvertimeReport({ month: 'diciembre', level: 'full', events: [] })).toBeNull()
    expect(parseOvertimeReport({ ...raw, level: 'mozo' })).toBeNull()
  })
})

describe('qué suma y qué no', () => {
  const events = [
    event({ id: uuid(1), hours: 2, amountCents: 1_000_000 }),
    event({ id: uuid(2), day: '2026-12-13', hours: 1.5, amountCents: 750_000, state: 'books' }),
    event({
      id: uuid(3),
      employeeId: uuid(12),
      employeeName: 'Ana López',
      hours: 3,
      amountCents: 1_500_000,
    }),
    // Lo anulado y lo que «no va a los libros» se ve, pero no suma.
    event({ id: uuid(4), hours: 9, amountCents: 9_000_000, state: 'voided' }),
    event({
      id: uuid(5),
      employeeId: uuid(13),
      employeeName: 'Caro',
      hours: 1,
      amountCents: 1,
      state: 'dismissed',
    }),
    // Un retiro de una app vieja: plata sin horas.
    event({
      id: uuid(6),
      employeeId: uuid(12),
      employeeName: 'Ana López',
      hours: null,
      amountCents: 400_000,
      source: 'cash',
    }),
  ]

  it('el totalizador: horas, plata, personas y lo que falta pasar', () => {
    const totals = overtimeTotals(events)
    expect(totals.hours).toBe(6.5)
    expect(totals.cents).toBe(3_650_000)
    expect(totals.people).toBe(2)
    expect(totals.entries).toBe(4)
    // La hora sale de lo que dice cuántas horas fueron: 3.250.000 / 6,5 h.
    expect(totals.rateCents).toBe(500_000)
    expect(totals.centsWithoutHours).toBe(400_000)
    expect(totals.waiting).toEqual({ count: 3, cents: 2_900_000 })
    expect(overtimeCounts({ state: 'voided' })).toBe(false)
    expect(overtimeCounts({ state: 'books' })).toBe(true)
  })

  it('la planilla: una fila por persona, lo de cada noche junto, los que más hicieron primero', () => {
    const rows = overtimeRows(events)
    expect(rows.map((row) => row.name)).toEqual(['Bruno Pérez', 'Ana López', 'Caro'])
    const bruno = rows[0]
    expect(bruno?.hours).toBe(3.5)
    expect(bruno?.cents).toBe(1_750_000)
    expect(bruno?.days['2026-12-13']).toEqual({
      hours: 3.5,
      cents: 1_750_000,
      count: 2,
      waiting: true,
    })
    // Su renglón anulado sigue en su ficha (tachado), pero no en la cuenta.
    expect(bruno?.events.map((e) => e.id)).toContain(uuid(4))
    expect(bruno?.rateCents).toBe(500_000)
    // Quien solo tiene algo que no suma, al final y en cero.
    expect(rows[2]).toMatchObject({ hours: 0, cents: 0, lastDay: null })
  })

  it('lo raro se marca para mirar dos veces, no se frena', () => {
    expect(medianRate(events)).toBe(500_000)
    expect(rateOutlier(1_000_000, 500_000)).toBe('high')
    expect(rateOutlier(200_000, 500_000)).toBe('low')
    expect(rateOutlier(600_000, 500_000)).toBeNull()
    expect(rateOutlier(null, 500_000)).toBeNull()
    expect(rateCents(1_000_000, 0)).toBeNull()
  })

  it('el casillero se pinta según las horas', () => {
    expect([0, 0.5, 1.5, 2, 2.5, 3, 8].map(cellLevel)).toEqual([0, 1, 1, 2, 2, 3, 3])
    expect(monthDays('2026-02')).toHaveLength(28)
    expect(monthDays('2026-12').at(-1)).toBe('2026-12-31')
  })
})

describe('lo que se escribe', () => {
  it('las horas, como las dice la gente', () => {
    expect(parseOvertimeHours('2')).toBe(2)
    expect(parseOvertimeHours('1,5')).toBe(1.5)
    expect(parseOvertimeHours('1.25 h')).toBe(1.25)
    expect(parseOvertimeHours('1:30')).toBe(1.5)
    expect(parseOvertimeHours('90 min')).toBe(1.5)
    expect(parseOvertimeHours('3 horas')).toBe(3)
    for (const bad of ['', '0', 'dos', '25', '-1', '1:75']) {
      expect(parseOvertimeHours(bad), bad).toBeNull()
    }
    expect(hoursInput(1.5)).toBe('1,5')
    expect(hoursInput(null)).toBe('')
    expect(hoursLabel(1.5)).toBe('1,5 h')
  })

  it('el monto que se propone: las horas por lo de la última vez, al peso', () => {
    expect(suggestedCents(2, 500_000)).toBe(1_000_000)
    expect(suggestedCents(1.5, 475_050)).toBe(712_600)
    expect(suggestedCents(null, 500_000)).toBeNull()
    expect(suggestedCents(2, null)).toBeNull()
  })

  it('lo que se manda se valida antes del viaje, y va con los nombres de la base', () => {
    const ok = {
      branchId: CERRO,
      employeeId: uuid(11),
      day: '2026-12-13',
      hours: 2,
      amountCents: 1_000_000,
      note: '  cerró ',
      idempotencyKey: 'clave-0001',
    }
    const parsed = overtimeSaveSchema.parse(ok)
    expect(overtimeRpcEntry(parsed)).toEqual({
      id: null,
      branch_id: CERRO,
      employee_id: uuid(11),
      day: '2026-12-13',
      hours: 2,
      amount_cents: 1_000_000,
      note: 'cerró',
      shift_id: null,
      idempotency_key: 'clave-0001',
    })
    for (const bad of [
      { ...ok, hours: 0 },
      { ...ok, hours: 25 },
      { ...ok, amountCents: 0 },
      { ...ok, amountCents: 10.5 },
      { ...ok, employeeId: 'ana' },
      { ...ok, day: '2026-02-30' },
      { ...ok, note: 'x'.repeat(161) },
    ]) {
      expect(overtimeSaveSchema.safeParse(bad).success).toBe(false)
    }
    expect(overtimeVoidSchema.safeParse({ id: uuid(1), reason: 'ok' }).success).toBe(false)
    expect(overtimeVoidSchema.safeParse({ id: uuid(1), reason: 'Estaba repetida' }).success).toBe(
      true,
    )
  })
})

describe('la pantalla', () => {
  it('los meses: los dos de antes y este; uno que todavía no empezó, el de hoy', () => {
    expect(overtimeMonths('2026-12-15', '2026-12')).toEqual(['2026-10', '2026-11', '2026-12'])
    expect(overtimeMonths('2027-01-03', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01'])
    expect(overtimeMonths('2026-12-15', '2026-08')).toEqual([
      '2026-08',
      '2026-10',
      '2026-11',
      '2026-12',
    ])
    expect(parseOvertimeMonth('2026-11', '2026-12-15')).toBe('2026-11')
    expect(parseOvertimeMonth('2027-01', '2026-12-15')).toBe('2026-12')
    expect(parseOvertimeMonth('mayo', '2026-12-15')).toBe('2026-12')
    expect(overtimeHref('hub', { month: '2026-11', load: true })).toBe(
      '/hub/administracion/horas-extra?mes=2026-11&cargar=1',
    )
  })

  it('al equipo no se le habla de libros', () => {
    expect(stateLabel('waiting', 'staff')).toBe('Cargada')
    expect(stateLabel('books', 'staff')).toBe('Revisada')
    expect(stateLabel('waiting', 'full')).toBe('Falta pasar a los libros')
    expect(stateLabel('voided', 'staff')).toBe('Anulada')
  })

  it('una que espera abre el formulario de Sueldos con lo suyo puesto', () => {
    const posCash = overtimeAsPosCash(event({ hours: 2.5 }), 'Cerro')
    expect(posCash).toMatchObject({
      purpose: 'overtime',
      date: '2026-12-13',
      branchId: CERRO,
      branchName: 'Cerro',
      amountCents: 1_000_000,
      hours: 2.5,
      byName: 'Simón',
    })
    expect(overtimeAsPosCash(event({ branchId: null }), null)).toBeNull()
  })

  it('el formulario: el equipo, lo de la última vez y los turnos abiertos', () => {
    const form = parseOvertimeForm({
      level: 'staff',
      branches: [CERRO],
      people: [
        { id: uuid(11), name: ' Bruno Pérez ', branch_id: CERRO, rate_cents: '500000', recent: 3 },
        { id: uuid(12), name: 'Ana', branch_id: null, rate_cents: null },
      ],
      usual_rate_cents: 480000,
      shifts: [{ id: uuid(70), branch_id: CERRO, service_day: '2026-12-15', label: 'Noche' }],
      service_day: '2026-12-15',
    })
    expect(form?.people[0]).toEqual({
      id: uuid(11),
      name: 'Bruno Pérez',
      branchId: CERRO,
      rateCents: 500_000,
      recent: 3,
    })
    expect(form?.people[1]?.recent).toBe(0)
    expect(form?.shifts).toEqual([
      { id: uuid(70), branchId: CERRO, serviceDay: '2026-12-15', label: 'Noche' },
    ])
    // La contadora no carga: esa respuesta no sirve para el formulario.
    expect(parseOvertimeForm({ level: 'read', people: [] })).toBeNull()
  })
})

describe('quién puede', () => {
  const ON: AccountingAccess = {
    enabled: true,
    setUp: true,
    read: true,
    write: true,
    admin: true,
    canSetUp: false,
    buyRead: true,
    buyWrite: true,
    scope: 'full',
  }
  const NONE: AccountingAccess = {
    ...ON,
    read: false,
    write: false,
    admin: false,
    buyRead: false,
    buyWrite: false,
    scope: null,
  }
  const PURCHASES: AccountingAccess = { ...NONE, buyRead: true, buyWrite: true, scope: 'purchases' }

  it('un socio, todo; un dueño de «solo compras y pagos», como el encargado; un dueño sin acceso, nada', () => {
    expect(overtimeAccess({ ...viewerAs('owner'), accounting: ON })).toBe('full')
    expect(overtimeAccess({ ...viewerAs('owner'), accounting: PURCHASES })).toBe('staff')
    expect(overtimeAccess({ ...viewerAs('owner'), accounting: NONE })).toBeNull()
  })

  it('el Encargado de fábrica carga; el mozo y la cocina no; la contadora mira', () => {
    expect(overtimeAccess({ ...viewerAs('cashier'), accounting: NONE })).toBe('staff')
    expect(overtimeAccess({ ...viewerAs('waiter'), accounting: NONE })).toBeNull()
    expect(overtimeAccess({ ...viewerAs('kitchen'), accounting: NONE })).toBeNull()
    expect(overtimeAccess({ ...viewerAs('accountant'), accounting: { ...NONE, read: true } })).toBe(
      'read',
    )
    // Un rol que armó el bar con «Horas extra» y sin «Compras y pagos», también.
    expect(overtimeAccess({ ...viewerAs('waiter', ['floor', 'overtime']), accounting: NONE })).toBe(
      'staff',
    )
    // Un Encargado al que le sacaron las horas extra, no.
    expect(
      overtimeAccess({
        ...viewerAs('cashier', ['floor', 'accounting_purchases']),
        accounting: NONE,
      }),
    ).toBeNull()
  })

  it('sin Administración prendida y en marcha no hay a quién pagarle', () => {
    expect(
      overtimeAccess({ ...viewerAs('cashier'), accounting: { ...NONE, enabled: false } }),
    ).toBeNull()
    expect(overtimeAccess({ ...viewerAs('owner'), accounting: { ...ON, setUp: false } })).toBeNull()
  })

  it('la pestaña suelta es del equipo: a los socios les llega adentro de «Gastos y sueldos»', () => {
    const features = { ...getTenantFeatures({ feature_flags: {} }), accounting: true }
    const viewer = (role: Parameters<typeof viewerAs>[0], accounting: AccountingAccess) => ({
      ...viewerAs(role),
      features,
      isPlatformAdmin: false,
      accounting,
    })
    expect(gateAllows({ accounting: 'overtime' }, viewer('cashier', NONE))).toBe(true)
    expect(gateAllows({ accounting: 'overtime' }, viewer('owner', ON))).toBe(false)
    expect(gateAllows({ accounting: 'overtime' }, viewer('waiter', NONE))).toBe(false)
  })

  it('en el salón, «Horas extra» va en «Más» del encargado, después de la carta', () => {
    const features = { ...getTenantFeatures({ feature_flags: {} }), pos: true, accounting: true }
    const keys = (canOvertime: boolean) =>
      visibleSalonTabs({
        viewer: viewerAs('cashier'),
        features,
        isPlatformAdmin: false,
        canBuy: true,
        canOvertime,
      }).map((tab) => tab.key)
    expect(keys(true)).toContain('horas')
    expect(keys(true).indexOf('horas')).toBe(keys(true).indexOf('carta') + 1)
    expect(keys(false)).not.toContain('horas')
    // El dueño entra por el panel.
    expect(
      visibleSalonTabs({
        viewer: viewerAs('owner'),
        features,
        isPlatformAdmin: false,
        canBuy: true,
        canOvertime: true,
      }).map((tab) => tab.key),
    ).not.toContain('horas')
  })
})

describe('Sueldos cuenta lo que cargó el equipo desde que se carga', () => {
  const employee = (over: Record<string, unknown> = {}) => ({
    id: uuid(11),
    name: 'Bruno Pérez',
    branch_id: CERRO,
    pay_frequency: 'monthly',
    active: true,
    salary_cents: 80_000_000,
    advances_cents: 0,
    paid_cents: 0,
    movements: [],
    overtime_cents: 600_000,
    overtime_hours: 1,
    ...over,
  })

  it('las horas extra del mes: con comprobante, de la caja y las que cargó el encargado', () => {
    const report = parsePayrollReport(
      {
        employees: [
          employee({
            pending_cash: [
              {
                id: uuid(501),
                purpose: 'overtime',
                amount_cents: 1_500_000,
                date: '2026-12-15',
                branch_id: CERRO,
                by_name: 'Simón',
                hours: '2.5',
              },
            ],
            pending_overtime: [
              {
                id: uuid(601),
                amount_cents: 750_000,
                hours: '1.5',
                date: '2026-12-14',
                branch_id: ALTA,
                by_name: 'Malena',
              },
            ],
          }),
        ],
      },
      '2026-12',
    )
    const bruno = report?.employees[0]
    expect(bruno?.overtimeCents).toBe(600_000 + 1_500_000 + 750_000)
    expect(bruno?.overtimeHours).toBe(5)
    expect(bruno?.pendingCash?.[0]?.hours).toBe(2.5)
    expect(bruno?.pendingOvertime).toEqual([
      {
        id: uuid(601),
        amountCents: 750_000,
        hours: 1.5,
        date: '2026-12-14',
        branchId: ALTA,
        byName: 'Malena',
      },
    ])
    // No bajan lo que se le debe: van aparte, como siempre.
    expect(bruno?.paidCents).toBe(0)
    const extras = payrollExtras(report?.employees ?? [])
    expect(extras.pendingOvertimeCents).toBe(750_000)
    expect(extras.pendingOvertimeCount).toBe(1)
    expect(extras.overtimeHours).toBe(5)
  })

  it('la base de antes (sin la migración) se lee como siempre', () => {
    const report = parsePayrollReport({ employees: [employee()] }, '2026-12')
    expect(report?.employees[0]?.overtimeCents).toBe(600_000)
    expect(report?.employees[0]?.overtimeHours).toBe(1)
    expect(report?.employees[0]?.pendingOvertime).toBeUndefined()
  })
})
