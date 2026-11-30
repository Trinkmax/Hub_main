import { describe, expect, it } from 'vitest'
import {
  canAccrueFrom,
  employeeRpcPayload,
  employeeSchema,
  type PayrollEmployee,
  payrollTotalsByBranch,
} from '@/lib/accounting/payroll'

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

  it('«Devengar» es de todo el bar: con varias sucursales, mirando «Todas»', () => {
    expect(canAccrueFrom({ multi: false, isAll: false })).toBe(true)
    expect(canAccrueFrom({ multi: true, isAll: true })).toBe(true)
    expect(canAccrueFrom({ multi: true, isAll: false })).toBe(false)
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
