import { describe, expect, it } from 'vitest'
import {
  buildSheet,
  sheetTotalsByBranch,
} from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla'
import {
  payrollRowStatus,
  sheetPayroll,
  sheetTotals,
} from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla-words'
import {
  END_OF_MONTH_SCHEDULE,
  employeeRpcPayload,
  employeeSchema,
  type PayrollEmployee,
  type PayrollSchedule,
  parsePayrollReport,
  parsePayrollSchedule,
  payrollDueDate,
  payrollDueGroups,
  payrollDueMonth,
  payrollOverdueCents,
  payrollScheduleSchema,
  payrollWorkMonthFor,
  scheduleWords,
} from '@/lib/accounting/payroll'
import { employeeValues, payDayWords } from '@/lib/tex/tools/actions/_gastos-values'
import { employeeRow, payrollData, sheetData } from '@/lib/tex/tools/read/gastos'

/**
 * Cuándo vencen los sueldos (pedido de los socios del 30/11/2026, por audio): «los gastos fijos de sueldo de
 * noviembre se pagan el 6 de diciembre y yo lo veo en noviembre … siempre es el 6», «que nos dé la opción de
 * poner el vencimiento como le ponemos a lo otro» y «a cada uno cuándo cobra, porque cobran distintos días».
 *
 * La regla de HUB: el 6 del mes siguiente. Con ella, la hoja de Gastos fijos de diciembre trae los sueldos de
 * noviembre, que vencen el 06/12; y quien cobra el 10, el 10/12.
 */

const HUB: PayrollSchedule = { payDay: 6, nextMonth: true }
/** La plata se escribe con espacio duro: «$ 1». */
const pesos = (text: string) => `$${String.fromCharCode(160)}${text}`
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const AC = uuid(901)
const CERRO = uuid(902)

function employee(over: Partial<PayrollEmployee> = {}): PayrollEmployee {
  return {
    id: uuid(1),
    name: 'Martina Ríos',
    payFrequency: 'monthly',
    active: true,
    notes: null,
    salaryCents: 60_000_000,
    advancesCents: 10_000_000,
    paidCents: 0,
    movements: [],
    ...over,
  }
}

const MARTINA = employee({ branchId: AC })
const JOAQUIN = employee({
  id: uuid(2),
  name: 'Joaquín Paz',
  salaryCents: 40_000_000,
  advancesCents: 0,
  paidCents: 20_000_000,
  branchId: CERRO,
})

describe('cuándo vencen los sueldos de un mes', () => {
  it('con la regla de HUB, los de noviembre el 06/12 y los de diciembre el 06/01', () => {
    expect(payrollDueDate('2026-11', HUB)).toBe('2026-12-06')
    expect(payrollDueDate('2026-12', HUB)).toBe('2027-01-06')
    expect(payrollDueMonth('2026-11', HUB)).toBe('2026-12')
  })

  it('quien cobra otro día, ese día (del mes de la regla)', () => {
    expect(payrollDueDate('2026-11', HUB, 10)).toBe('2026-12-10')
    expect(payrollDueDate('2026-11', HUB, null)).toBe('2026-12-06')
  })

  it('si el mes no tiene ese día, el último', () => {
    expect(payrollDueDate('2027-01', { payDay: 31, nextMonth: true })).toBe('2027-02-28')
    expect(payrollDueDate('2027-02', { payDay: 30, nextMonth: false })).toBe('2027-02-28')
    expect(payrollDueDate('2028-01', { payDay: 30, nextMonth: true })).toBe('2028-02-29')
  })

  it('sin regla, el último día del mes, como siempre; un día propio cae en el mismo mes', () => {
    expect(payrollDueDate('2026-11', END_OF_MONTH_SCHEDULE)).toBe('2026-11-30')
    expect(payrollDueDate('2026-11', END_OF_MONTH_SCHEDULE, 15)).toBe('2026-11-15')
    expect(payrollDueMonth('2026-11', END_OF_MONTH_SCHEDULE)).toBe('2026-11')
  })

  it('qué mes de sueldos vence en la hoja de un mes', () => {
    expect(payrollWorkMonthFor('2026-12', HUB)).toBe('2026-11')
    expect(payrollWorkMonthFor('2027-01', HUB)).toBe('2026-12')
    expect(payrollWorkMonthFor('2026-12', END_OF_MONTH_SCHEDULE)).toBe('2026-12')
    expect(payrollWorkMonthFor('2026-12', { payDay: 30, nextMonth: false })).toBe('2026-12')
  })

  it('la regla, dicha', () => {
    expect(scheduleWords(HUB)).toBe('el 6 del mes siguiente')
    expect(scheduleWords({ payDay: 30, nextMonth: false })).toBe('el 30 del mismo mes')
    expect(scheduleWords(END_OF_MONTH_SCHEDULE)).toBe('el último día del mes')
    expect(payDayWords(10, HUB)).toBe('el 10 del mes siguiente')
    expect(payDayWords(null, HUB)).toBe('el de todos (el 6 del mes siguiente)')
  })
})

describe('lo que devuelve `acc_report_payroll`', () => {
  const raw = (over: Record<string, unknown> = {}) => ({
    employees: [
      {
        id: uuid(1),
        name: 'Martina Ríos',
        pay_frequency: 'monthly',
        active: true,
        salary_cents: 100,
        advances_cents: 0,
        paid_cents: 0,
        movements: [],
        ...over,
      },
    ],
    accrual: null,
  })

  it('el día de cada uno y la regla, si la base los trae', () => {
    const report = parsePayrollReport(
      { ...raw({ pay_day: 10 }), schedule: { pay_day: 6, next_month: true } },
      '2026-11',
    )
    expect(report?.employees[0]?.payDay).toBe(10)
    expect(report?.schedule).toEqual(HUB)
  })

  it('la base de antes no los trae: nada de más (la planilla se ve como siempre)', () => {
    const report = parsePayrollReport(raw(), '2026-11')
    expect(report?.employees[0]).not.toHaveProperty('payDay')
    expect(report).not.toHaveProperty('schedule')
  })

  it('un día que no es del 1 al 31 no cuenta; sin día no hay «mes siguiente»', () => {
    for (const bad of [0, 32, '6', 6.5, null]) {
      expect(parsePayrollReport(raw({ pay_day: bad }), '2026-11')?.employees[0]).not.toHaveProperty(
        'payDay',
      )
    }
    expect(parsePayrollSchedule({ pay_day: null, next_month: true })).toEqual(END_OF_MONTH_SCHEDULE)
  })
})

describe('la gente por fecha', () => {
  it('una fecha para todos, y otra para quien cobra otro día, en orden', () => {
    const groups = payrollDueGroups([MARTINA, { ...JOAQUIN, payDay: 10 }], '2026-11', HUB)
    expect(groups.map((g) => [g.dueDate, g.general, g.employees.map((e) => e.name)])).toEqual([
      ['2026-12-06', true, ['Martina Ríos']],
      ['2026-12-10', false, ['Joaquín Paz']],
    ])
    expect(groups[1]?.totals.owedCents).toBe(20_000_000)
  })

  it('una fecha sin sueldos (solo un pago suelto) no hace renglón, pero el pago suma en el total', () => {
    const loose = employee({ id: uuid(4), name: 'Carla', salaryCents: 0, paidCents: 8_000_000 })
    const groups = payrollDueGroups([{ ...MARTINA, payDay: 10 }, loose], '2026-11', HUB)
    expect(groups.map((g) => g.dueDate)).toEqual(['2026-12-10'])
    const sheet = sheetPayroll({
      employees: [{ ...MARTINA, payDay: 10 }, loose],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-01',
    })
    expect(sheet.rows).toHaveLength(1)
    expect(sheet.sums?.paidCents).toBe(8_000_000)
  })

  it('una fecha sin nada que sumar no hace renglón; sin nada en ninguna, queda la de todos', () => {
    const nobody = employee({ id: uuid(3), salaryCents: 0, advancesCents: 0, payDay: 20 })
    expect(payrollDueGroups([MARTINA, nobody], '2026-11', HUB).map((g) => g.dueDate)).toEqual([
      '2026-12-06',
    ])
    const empty = payrollDueGroups([nobody], '2026-11', HUB)
    expect(empty).toHaveLength(1)
    expect(empty[0]).toMatchObject({ dueDate: '2026-12-06', general: true })
    expect(payrollDueGroups([], '2026-11', HUB)[0]?.totals.count).toBe(0)
  })

  it('lo vencido: lo que falta de las fechas que ya pasaron', () => {
    const groups = payrollDueGroups([MARTINA, { ...JOAQUIN, payDay: 10 }], '2026-11', HUB)
    expect(payrollOverdueCents(groups, '2026-12-06')).toBe(0)
    expect(payrollOverdueCents(groups, '2026-12-07')).toBe(50_000_000)
    expect(payrollOverdueCents(groups, '2026-12-11')).toBe(70_000_000)
  })
})

describe('la fila de sueldos de Gastos fijos', () => {
  it('una fila con la fecha de todos; con otro día, una por fecha diciendo quiénes', () => {
    const one = sheetPayroll({
      employees: [MARTINA, JOAQUIN],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-01',
    })
    expect(one.rows).toEqual([
      expect.objectContaining({ dueDate: '2026-12-06', general: true, who: null }),
    ])
    expect(one.sums).toMatchObject({ salaryCents: 100_000_000, owedCents: 70_000_000 })

    const two = sheetPayroll({
      employees: [MARTINA, { ...JOAQUIN, payDay: 10 }],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-08',
    })
    expect(two.rows?.map((row) => [row.dueDate, row.who, row.sums.overdueCents])).toEqual([
      ['2026-12-06', 'Martina Ríos', 50_000_000],
      ['2026-12-10', 'Joaquín Paz', 0],
    ])
    expect(two.sums?.overdueCents).toBe(50_000_000)
  })

  it('si no se pudieron leer, no hay filas ni sumas', () => {
    expect(
      sheetPayroll({ employees: null, workMonth: '2026-11', schedule: HUB, today: '2026-12-01' }),
    ).toMatchObject({ rows: null, sums: null, workMonth: '2026-11' })
  })

  it('el estado: falta, vence hoy, vencido o pagado', () => {
    const sums = {
      count: 1,
      salaryCents: 100,
      advancesCents: 0,
      paidCents: 0,
      owedCents: 100,
    }
    expect(payrollRowStatus(sums, { date: '2026-12-06', today: '2026-12-01' })).toEqual({
      label: `Falta ${pesos('1')}`,
      tone: 'muted',
      stamp: false,
    })
    expect(payrollRowStatus(sums, { date: '2026-12-06', today: '2026-12-06' })).toMatchObject({
      label: 'Vence hoy',
      tone: 'warn',
      detail: `falta ${pesos('1')}`,
    })
    expect(payrollRowStatus(sums, { date: '2026-12-06', today: '2026-12-09' })).toMatchObject({
      label: 'Vencido',
      tone: 'bad',
      detail: `falta ${pesos('1')} · venció hace 3 días`,
    })
    expect(
      payrollRowStatus({ ...sums, owedCents: 0 }, { date: '2026-12-06', today: '2026-12-09' }),
    ).toMatchObject({ label: 'Pagado', stamp: true })
  })

  it('lo vencido de los sueldos suma al «Vencido» del totalizador', () => {
    const sheet = buildSheet([], null, { month: '2026-12', today: '2026-12-09' })
    const { sums } = sheetPayroll({
      employees: [MARTINA, JOAQUIN],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-09',
    })
    expect(sheetTotals(sheet, sums)).toMatchObject({
      totalCents: 100_000_000,
      pendingCents: 70_000_000,
      overdueCents: 70_000_000,
    })
    // Antes del 6, nada vencido (con sueldos que suman, el vencido es cero, no «—»).
    const early = sheetPayroll({
      employees: [MARTINA, JOAQUIN],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-01',
    })
    expect(sheetTotals(sheet, early.sums).overdueCents).toBe(0)
  })

  it('en «Todas», cada sucursal con su gente y su vencido', () => {
    const split = sheetTotalsByBranch({
      branchIds: [AC, CERRO],
      rows: [],
      payments: null,
      employees: [MARTINA, JOAQUIN],
      month: '2026-12',
      today: '2026-12-09',
      schedule: HUB,
    })
    expect(split.totalCents).toEqual({ [AC]: 60_000_000, [CERRO]: 40_000_000 })
    expect(split.overdueCents).toEqual({ [AC]: 50_000_000, [CERRO]: 20_000_000 })
  })
})

describe('lo que se guarda', () => {
  const base = { id: uuid(1), name: 'Martina Ríos', payFrequency: 'monthly' as const }

  it('el día en que cobra: sin la clave no se toca; vacío vuelve al de todos', () => {
    const parse = (input: Record<string, unknown>) => employeeSchema.parse({ ...base, ...input })
    expect(employeeRpcPayload(parse({}))).not.toHaveProperty('pay_day')
    expect(employeeRpcPayload(parse({ payDay: null }))).toMatchObject({ pay_day: null })
    expect(employeeRpcPayload(parse({ payDay: 10 }))).toMatchObject({ pay_day: 10 })
    for (const bad of [0, 32, 6.5]) {
      expect(employeeSchema.safeParse({ ...base, payDay: bad }).success, String(bad)).toBe(false)
    }
  })

  it('la regla: un día del 1 al 31 o ninguno', () => {
    expect(payrollScheduleSchema.parse({ payDay: 6, nextMonth: true })).toEqual(HUB)
    expect(payrollScheduleSchema.parse({ payDay: null })).toEqual(END_OF_MONTH_SCHEDULE)
    expect(payrollScheduleSchema.safeParse({ payDay: 40, nextMonth: true }).success).toBe(false)
  })
})

describe('Tex', () => {
  it('ver_sueldos dice cuándo vencen y quién cobra otro día', () => {
    const data = payrollData(
      {
        month: '2026-11',
        accrual: null,
        employees: [MARTINA, { ...JOAQUIN, payDay: 10 }],
        schedule: HUB,
      },
      '2026-12-01',
    )
    expect(data.vencen).toContain('06/12')
    expect(data.vencen).toContain('el 6 del mes siguiente')
    expect(data.filas[0]).not.toHaveProperty('cobra_el')
    expect(data.filas[1]?.cobra_el).toContain('10/12')
    expect(
      employeeRow({ ...JOAQUIN, payDay: 10 }, () => null, { month: '2026-11', schedule: HUB })
        .cobra_el,
    ).toContain('su día: el 10')
  })

  it('ver_gastos_fijos: de qué mes son los sueldos, cuándo vencen y por fecha', () => {
    const sheet = buildSheet([], null, { month: '2026-12', today: '2026-12-08' })
    const dues = sheetPayroll({
      employees: [MARTINA, { ...JOAQUIN, payDay: 10 }],
      workMonth: '2026-11',
      schedule: HUB,
      today: '2026-12-08',
    })
    const data = sheetData(
      sheet,
      sheetTotals(sheet, dues.sums),
      dues.sums && { ...dues.sums, balanceCents: 0 },
      () => null,
      dues,
    )
    expect(data.sueldos).toMatchObject({
      de: 'noviembre',
      regla: 'vencen el 6 del mes siguiente',
      vencido: '$ 500.000',
    })
    expect(data.sueldos).not.toHaveProperty('vencen')
    expect((data.sueldos as { por_fecha: unknown[] }).por_fecha).toHaveLength(2)
    expect(data.vencido).toBe('$ 500.000')
  })

  it('preparar_empleado: el día en que cobra viaja solo si cambia', () => {
    const ana = { ...MARTINA, payDay: 10 }
    expect(employeeValues(ana, { payDay: 10 })).toBeNull()
    expect(employeeValues(ana, { payDay: 12 })).toMatchObject({ payDay: 12 })
    expect(employeeValues(ana, { payDay: null })).toMatchObject({ payDay: null })
    expect(employeeValues(ana, { name: 'Ana' })).not.toHaveProperty('payDay')
    expect(employeeValues(null, { name: 'Luis Paz', payDay: 15 })).toMatchObject({ payDay: 15 })
  })
})
