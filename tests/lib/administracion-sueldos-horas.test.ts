import { describe, expect, it } from 'vitest'
import { hoursWords, movementWords, parseHours, parsePayrollReport } from '@/lib/accounting/payroll'

/**
 * Las horas extra con la cantidad de horas (lista de los socios, 06/12/2026): «Agregar la posibilidad de cargar pago de
 * "Horas extra". Desplegable con nombre de empleado, cantidad de horas, monto abonado».
 */

describe('las horas que se escriben', () => {
  it('se leen como las escribe la gente', () => {
    expect(parseHours('4')).toBe(4)
    expect(parseHours('2,5')).toBe(2.5)
    expect(parseHours('2.5')).toBe(2.5)
    expect(parseHours(' 4 h ')).toBe(4)
    expect(parseHours('4hs')).toBe(4)
    expect(parseHours('1,333')).toBe(1.33)
  })

  it('lo que no es un número razonable, no', () => {
    expect(parseHours('')).toBeNull()
    expect(parseHours('cuatro')).toBeNull()
    expect(parseHours('0')).toBeNull()
    expect(parseHours('-2')).toBeNull()
    expect(parseHours('301')).toBeNull()
  })

  it('se leen «4 h» y «1,5 h»', () => {
    expect(hoursWords(4)).toBe('4 h')
    expect(hoursWords(1.5)).toBe('1,5 h')
    expect(movementWords({ kind: 'overtime', hours: 4 })).toBe('Horas extra · 4 h')
    expect(movementWords({ kind: 'overtime' })).toBe('Horas extra')
  })
})

describe('la planilla de Sueldos con las horas', () => {
  const raw = (extra: Record<string, unknown>) => ({
    month: '2026-12-01',
    employees: [
      {
        id: 'e1',
        name: 'Ana Ríos',
        pay_frequency: 'monthly',
        active: true,
        notes: null,
        salary_cents: 80_000_000,
        advances_cents: 0,
        paid_cents: 0,
        overtime_cents: 4_500_000,
        movements: [
          {
            document_id: 'd1',
            kind: 'overtime',
            date: '2026-12-05',
            amount_cents: 4_500_000,
            treasury: 'Caja',
            off_books: false,
            period_from: null,
            period_to: null,
            hours: '4.50',
          },
        ],
        ...extra,
      },
    ],
    accrual: null,
  })

  it('cada pago de horas extra dice cuántas fueron, y la persona suma las del mes', () => {
    const report = parsePayrollReport(raw({ overtime_hours: '4.50' }), '2026-12')
    const ana = report?.employees[0]
    expect(ana?.movements[0]?.hours).toBe(4.5)
    expect(ana?.overtimeHours).toBe(4.5)
  })

  it('la base de antes no las manda: la planilla queda como siempre', () => {
    const before = raw({})
    const movement = before.employees[0]?.movements[0] as Record<string, unknown>
    delete movement.hours
    const ana = parsePayrollReport(before, '2026-12')?.employees[0]
    expect(ana?.movements[0]).not.toHaveProperty('hours')
    expect(ana?.overtimeHours).toBeUndefined()
  })
})
