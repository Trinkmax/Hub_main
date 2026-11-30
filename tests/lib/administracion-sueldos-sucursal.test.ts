import { describe, expect, it } from 'vitest'
import {
  accrualFor,
  accrualOffer,
  branchAccruals,
  canAccrueByBranch,
  employeeAccrued,
  employeeRpcPayload,
  employeeSchema,
  type PayrollAccrual,
  type PayrollEmployee,
  type PayrollReport,
  parsePayrollReport,
  payrollAccrualValues,
  payrollMonthStatus,
  payrollTotalsByBranch,
} from '@/lib/accounting/payroll'
import type { PostingContext } from '@/lib/accounting/types'

const ALTA = '00000000-0000-4000-8000-0000000000b1'
const CERRO = '00000000-0000-4000-8000-0000000000b2'
const ANA = '00000000-0000-4000-8000-00000000000a'

function employee(patch: Partial<PayrollEmployee>): PayrollEmployee {
  return {
    id: ANA,
    name: 'Ana Ríos',
    branchId: ALTA,
    payFrequency: 'monthly',
    active: true,
    notes: null,
    salaryCents: 0,
    advancesCents: 0,
    paidCents: 0,
    movements: [],
    ...patch,
  }
}

describe('Sueldos por sucursal', () => {
  it('la parte de cada sucursal en cada número del totalizador', () => {
    const split = payrollTotalsByBranch(
      [
        employee({ branchId: ALTA, salaryCents: 800_00, advancesCents: 100_00, paidCents: 0 }),
        employee({ branchId: ALTA, salaryCents: 600_00, advancesCents: 0, paidCents: 600_00 }),
        employee({ branchId: CERRO, salaryCents: 500_00, advancesCents: 50_00, paidCents: 0 }),
      ],
      [ALTA, CERRO],
    )
    expect(split.salaryCents).toEqual({ [ALTA]: 1400_00, [CERRO]: 500_00 })
    expect(split.advancesCents).toEqual({ [ALTA]: 100_00, [CERRO]: 50_00 })
    expect(split.paidCents).toEqual({ [ALTA]: 600_00, [CERRO]: 0 })
    // Le debés: lo de cada uno que no está pagado ni adelantado.
    expect(split.owedCents).toEqual({ [ALTA]: 700_00, [CERRO]: 450_00 })
  })

  it('alguien sin sucursal no suma en ninguna (la suma nunca inventa a dónde va)', () => {
    const split = payrollTotalsByBranch(
      [employee({ branchId: null, salaryCents: 900_00 })],
      [ALTA, CERRO],
    )
    expect(split.salaryCents).toEqual({ [ALTA]: 0, [CERRO]: 0 })
  })

  it('la sucursal viaja a la base solo si se eligió (vacía en una edición lo pasaría a la principal)', () => {
    const base = employeeSchema.parse({ id: ANA, name: 'Ana Ríos', payFrequency: 'monthly' })
    expect(employeeRpcPayload(base)).toEqual({
      id: ANA,
      name: 'Ana Ríos',
      pay_frequency: 'monthly',
      active: true,
      notes: null,
    })
    expect('branch_id' in employeeRpcPayload(base)).toBe(false)
    const moved = employeeSchema.parse({ ...base, branchId: CERRO })
    expect(employeeRpcPayload(moved)).toMatchObject({ id: ANA, branch_id: CERRO })
  })

  it('una sucursal que no es un id no pasa del borde', () => {
    const bad = employeeSchema.safeParse({
      name: 'Ana',
      payFrequency: 'monthly',
      branchId: 'cerro',
    })
    expect(bad.success).toBe(false)
    expect(bad.error?.issues[0]?.message).toBe('Elegí en qué sucursal trabaja.')
  })
})

// ─── Devengar: uno por mes y por sucursal (Nacho, 30/11/2026) ───────────────

const NOV = '2026-11'
const TODAY = '2026-12-02'
const BRANCHES = [
  { id: ALTA, name: 'Alta Córdoba' },
  { id: CERRO, name: 'Cerro' },
]

function accrual(
  documentId: string,
  branchId: string | null,
  amountCents = 1_000_00,
): PayrollAccrual {
  return { documentId, date: '2026-11-30', amountCents, branchId }
}

/** La planilla de «Todas»: dos en Alta Córdoba y una en el Cerro, con los devengamientos que se le pasen. */
function report(
  accruals: PayrollAccrual[] | undefined,
  extra: PayrollEmployee[] = [],
): PayrollReport {
  const people = [
    employee({ id: 'e1', branchId: ALTA, salaryCents: 600_00 }),
    employee({ id: 'e2', branchId: ALTA, salaryCents: 400_00 }),
    employee({ id: 'e3', branchId: CERRO, salaryCents: 550_00 }),
    ...extra,
  ]
  const latest = accruals?.[0]
  return {
    month: NOV,
    employees: people,
    accrual: latest
      ? { documentId: latest.documentId, date: latest.date, amountCents: latest.amountCents }
      : null,
    ...(accruals ? { accruals } : {}),
  }
}

describe('Devengar por sucursal', () => {
  it('lee de la base cada devengamiento con su sucursal; la base de antes no los trae', () => {
    const raw = {
      employees: [],
      accrual: { document_id: 'd2', date: '2026-11-30', amount_cents: 550_00 },
      accruals: [
        { document_id: 'd2', date: '2026-11-30', amount_cents: 550_00, branch_id: CERRO },
        { document_id: 'd1', date: '2026-11-30', amount_cents: 1_000_00, branch_id: null },
      ],
    }
    const parsed = parsePayrollReport(raw, NOV)
    expect(parsed?.accruals).toEqual([accrual('d2', CERRO, 550_00), accrual('d1', null)])
    expect(parsed && canAccrueByBranch(parsed)).toBe(true)

    const old = parsePayrollReport({ employees: [], accrual: raw.accrual }, NOV)
    expect(old?.accruals).toBeUndefined()
    expect(old && canAccrueByBranch(old)).toBe(false)
    // Con la base de antes, el único que hay es de todo el bar: cubre a todas.
    expect(old && accrualFor(old, CERRO)?.documentId).toBe('d2')
  })

  it('a una sucursal la cubre el suyo o uno de todo el bar; a alguien sin sucursal, solo uno de todo el bar', () => {
    const onlyCerro = report([accrual('c', CERRO, 550_00)])
    expect(accrualFor(onlyCerro, CERRO)?.documentId).toBe('c')
    expect(accrualFor(onlyCerro, ALTA)).toBeNull()
    expect(accrualFor(onlyCerro, null)).toBeNull()

    const legacy = report([accrual('todo', null)])
    expect(accrualFor(legacy, CERRO)?.documentId).toBe('todo')
    expect(accrualFor(legacy, ALTA)?.documentId).toBe('todo')
    expect(accrualFor(legacy, null)?.documentId).toBe('todo')
  })

  it('cada sucursal devenga lo de su gente; devengada una, la otra sigue lista', () => {
    const none = report([])
    expect(accrualOffer(none, TODAY, ALTA)).toEqual({
      kind: 'ready',
      totalCents: 1_000_00,
      date: '2026-11-30',
    })
    expect(accrualOffer(none, TODAY, CERRO)).toMatchObject({ kind: 'ready', totalCents: 550_00 })
    // Sin sucursal (un bar de una sola): la planilla entera, como siempre.
    expect(accrualOffer(none, TODAY)).toMatchObject({ kind: 'ready', totalCents: 1_550_00 })

    const cerroDone = report([accrual('c', CERRO, 550_00)])
    expect(accrualOffer(cerroDone, TODAY, CERRO)).toMatchObject({
      kind: 'done',
      accrual: { documentId: 'c' },
    })
    expect(accrualOffer(cerroDone, TODAY, ALTA)).toMatchObject({
      kind: 'ready',
      totalCents: 1_000_00,
    })
  })

  it('«Todas»: el estado de cada sucursal con gente (o con su asiento), y lo de antes cubre a las dos', () => {
    const third = { id: '00000000-0000-4000-8000-0000000000b3', name: 'Güemes' }
    const items = branchAccruals(report([accrual('c', CERRO, 550_00)]), TODAY, [...BRANCHES, third])
    // Güemes no tiene gente ni asiento: no aparece.
    expect(items.map((item) => [item.name, item.offer.kind])).toEqual([
      ['Alta Córdoba', 'ready'],
      ['Cerro', 'done'],
    ])

    // El Cerro devengó y después su gente pasó a Alta Córdoba: su asiento se sigue viendo.
    const moved = report([accrual('c', CERRO, 550_00)])
    moved.employees = moved.employees.map((e) => ({ ...e, branchId: ALTA }))
    expect(branchAccruals(moved, TODAY, BRANCHES).map((item) => item.name)).toEqual([
      'Alta Córdoba',
      'Cerro',
    ])

    const legacy = branchAccruals(report([accrual('todo', null)]), TODAY, BRANCHES)
    expect(legacy.map((item) => item.offer.kind)).toEqual(['done', 'done'])
  })

  it('devengado el Cerro, los sueldos del Cerro quedan fijos y los de Alta Córdoba no', () => {
    const cerroDone = report([accrual('c', CERRO, 550_00)])
    expect(employeeAccrued(cerroDone, { branchId: CERRO })).toBe(true)
    expect(employeeAccrued(cerroDone, { branchId: ALTA })).toBe(false)
    expect(employeeAccrued(cerroDone, { branchId: null })).toBe(false)
    expect(employeeAccrued(report([accrual('todo', null)]), { branchId: ALTA })).toBe(true)
  })

  it('el cierre de mes: devengado cuando lo está cada sucursal con sueldos', () => {
    expect(payrollMonthStatus(report([]))).toEqual({
      employees: 3,
      accrued: false,
      pending: { missing: 2, total: 2 },
    })
    expect(payrollMonthStatus(report([accrual('c', CERRO, 550_00)]))).toEqual({
      employees: 3,
      accrued: false,
      pending: { missing: 1, total: 2 },
    })
    expect(
      payrollMonthStatus(report([accrual('a', ALTA), accrual('c', CERRO, 550_00)])).accrued,
    ).toBe(true)
    expect(payrollMonthStatus(report([accrual('todo', null)])).accrued).toBe(true)
    // Alguien con sueldo y sin sucursal: falta, porque solo lo cubre uno de todo el bar.
    const loose = report(
      [accrual('a', ALTA), accrual('c', CERRO, 550_00)],
      [employee({ id: 'e4', branchId: null, salaryCents: 100_00 })],
    )
    expect(payrollMonthStatus(loose)).toMatchObject({
      accrued: false,
      pending: { missing: 1, total: 3 },
    })
    // Sin sueldos cargados, el cierre no dice nada.
    expect(payrollMonthStatus({ ...report([]), employees: [] }).accrued).toBe(false)
  })

  it('el asiento de una sucursal lleva su sucursal y su nombre; con una sola, como siempre', () => {
    const ctx = {
      sys: { salaries: { id: 'acc-salaries' }, payroll_payable: { id: 'acc-payable' } },
    } as unknown as Pick<PostingContext, 'sys'>
    const cerro = payrollAccrualValues(
      { month: NOV, totalCents: 550_00, personalPartyId: 'personal', branch: BRANCHES[1] },
      ctx,
    )
    expect(cerro.branchId).toBe(CERRO)
    expect(cerro.description).toBe('Sueldos de noviembre de 2026 · Cerro')
    const whole = payrollAccrualValues(
      { month: NOV, totalCents: 1_550_00, personalPartyId: 'personal' },
      ctx,
    )
    expect('branchId' in whole).toBe(false)
    expect(whole.description).toBe('Sueldos de noviembre de 2026')
  })
})
