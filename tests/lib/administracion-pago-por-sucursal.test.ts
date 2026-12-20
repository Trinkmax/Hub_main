import { describe, expect, it } from 'vitest'
import {
  branchRank,
  compareDebtsFor,
  creditPairs,
  debtsOfBranch,
  defaultDebtSelection,
  type PlanCredit,
  type PlanDebt,
  planPayment,
  settlementPairs,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/payment-plan'

/**
 * Pedido de Tomás del 10/12/2026: «esta asignación automática nos rompe cosas… ese pago de 370.000 lo
 * cargué a la sucursal Cerro, no sé por qué se asigna un poco para cada sucursal». Los saldos iniciales
 * son todos de Alta Córdoba y son lo más viejo: un pago del Cerro se iba primero ahí. Ahora un pago
 * cancela primero lo de su sucursal y lo de la otra recibe solo lo que sobre (a un proveedor no se le
 * deja plata a favor mientras se le deba algo, pedido del 01/12).
 */

const ALTA = 'sucursal-alta-cordoba'
const CERRO = 'sucursal-cerro'

const debt = (
  lineId: string,
  openCents: number,
  dueDate: string | null,
  entryDate: string,
  branchId: string | null,
  patch: Partial<PlanDebt> = {},
): PlanDebt => ({
  lineId,
  label: lineId,
  accountId: 'prov',
  openCents,
  targetCents: openCents,
  dueDate,
  entryDate,
  branchId,
  ...patch,
})

// Coppento el 08/12: el saldo inicial de Alta Córdoba y la compra #44 del Cerro (vencida el 02/12).
const COPPENTO_INICIAL = debt('saldo-inicial-alta', 15_634_000, null, '2026-10-12', ALTA)
const COPPENTO_44 = debt('compra-44-cerro', 37_764_000, '2026-12-02', '2026-11-25', CERRO)

describe('branchRank y el orden', () => {
  it('la misma sucursal, después la de todo el bar, al final la otra; sin sucursal del pago, todas iguales', () => {
    expect(branchRank(CERRO, CERRO)).toBe(0)
    expect(branchRank(null, CERRO)).toBe(1)
    expect(branchRank(undefined, CERRO)).toBe(1)
    expect(branchRank(ALTA, CERRO)).toBe(2)
    expect(branchRank(ALTA, null)).toBe(0)
    expect(branchRank(ALTA, undefined)).toBe(0)
  })

  it('el saldo inicial de la otra sucursal queda después, aunque sea lo más viejo', () => {
    const todoElBar = debt('todo-el-bar', 100, '2026-12-20', '2026-12-01', null)
    const ordered = [COPPENTO_INICIAL, todoElBar, COPPENTO_44].sort(compareDebtsFor(CERRO))
    expect(ordered.map((d) => d.lineId)).toEqual([
      'compra-44-cerro',
      'todo-el-bar',
      'saldo-inicial-alta',
    ])
    // Sin la sucursal del pago, como antes: de la más vieja a la más nueva.
    expect(
      [COPPENTO_44, COPPENTO_INICIAL].sort(compareDebtsFor(null)).map((d) => d.lineId),
    ).toEqual(['saldo-inicial-alta', 'compra-44-cerro'])
  })

  it('debtsOfBranch: lo de esa sucursal y lo de todo el bar', () => {
    const todoElBar = debt('todo-el-bar', 100, null, '2026-12-01', null)
    expect(
      debtsOfBranch([COPPENTO_INICIAL, COPPENTO_44, todoElBar], CERRO).map((d) => d.lineId),
    ).toEqual(['compra-44-cerro', 'todo-el-bar'])
    expect(debtsOfBranch([COPPENTO_INICIAL, COPPENTO_44], null)).toHaveLength(2)
  })
})

describe('planPayment con la sucursal del pago', () => {
  it('Coppento: $ 370.000 del Cerro con todo tildado van enteros a la compra del Cerro', () => {
    const plan = planPayment({
      debts: [COPPENTO_INICIAL, COPPENTO_44],
      credits: [],
      amountCents: 37_000_000,
      writeOff: false,
      branchId: CERRO,
    })
    expect(plan.applications).toEqual([{ lineId: 'compra-44-cerro', amountCents: 37_000_000 }])
    expect(plan.partials).toEqual([
      { lineId: 'compra-44-cerro', label: 'compra-44-cerro', pendingCents: 764_000 },
      { lineId: 'saldo-inicial-alta', label: 'saldo-inicial-alta', pendingCents: 15_634_000 },
    ])
  })

  it('Coppento: sin tildar nada, lo que se paga también va primero a lo del Cerro', () => {
    const plan = planPayment({
      debts: [],
      credits: [],
      amountCents: 37_000_000,
      writeOff: false,
      others: [COPPENTO_INICIAL, COPPENTO_44],
      branchId: CERRO,
    })
    expect(plan.applications).toEqual([{ lineId: 'compra-44-cerro', amountCents: 37_000_000 }])
    expect(plan.spilled).toEqual([{ lineId: 'compra-44-cerro', amountCents: 37_000_000 }])
  })

  it('sin la sucursal del pago, como hasta el 10/12: lo más viejo primero, aunque sea de la otra', () => {
    const plan = planPayment({
      debts: [COPPENTO_INICIAL, COPPENTO_44],
      credits: [],
      amountCents: 37_000_000,
      writeOff: false,
    })
    expect(plan.applications).toEqual([
      { lineId: 'saldo-inicial-alta', amountCents: 15_634_000 },
      { lineId: 'compra-44-cerro', amountCents: 21_366_000 },
    ])
  })

  it('Carnes La Recta: $ 215.640 de Alta Córdoba con todo tildado se quedan en Alta Córdoba', () => {
    const inicial = debt('saldo-inicial-alta', 14_927_100, null, '2026-10-12', ALTA)
    const compra103 = debt('compra-103-alta', 6_824_000, '2026-12-16', '2026-12-01', ALTA)
    const compra109 = debt('compra-109-cerro', 8_298_827, '2026-12-16', '2026-12-01', CERRO)
    const compra324 = debt('compra-324-alta', 28_863_800, '2026-12-21', '2026-12-06', ALTA)
    const plan = planPayment({
      debts: [inicial, compra109, compra103, compra324],
      credits: [],
      amountCents: 21_564_000,
      writeOff: false,
      branchId: ALTA,
    })
    expect(plan.applications).toEqual([
      { lineId: 'saldo-inicial-alta', amountCents: 14_927_100 },
      { lineId: 'compra-103-alta', amountCents: 6_636_900 },
    ])
  })

  it('si pasa de lo que se le debe en su sucursal, lo que sobra va a la otra (nunca a favor)', () => {
    // Carnicería Norte el 08/12: $ 500.000 del Cerro, que le debía $ 290.131 ahí.
    const c73 = debt('compra-73-cerro', 20_749_600, '2026-12-08', '2026-11-24', CERRO)
    const c58 = debt('compra-58-cerro', 8_263_500, '2026-12-18', '2026-11-27', CERRO)
    const inicial = debt('saldo-inicial-alta', 50_986_900, null, '2026-10-12', ALTA)
    const plan = planPayment({
      debts: [c73],
      credits: [],
      amountCents: 50_000_000,
      writeOff: false,
      others: [inicial, c58],
      branchId: CERRO,
    })
    expect(plan.applications).toEqual([
      { lineId: 'compra-73-cerro', amountCents: 20_749_600 },
      { lineId: 'compra-58-cerro', amountCents: 8_263_500 },
      { lineId: 'saldo-inicial-alta', amountCents: 20_986_900 },
    ])
    expect(plan.onAccountCents).toBe(0)
  })

  it('una factura de la otra sucursal tildada a mano recibe lo que sobra después de las del pago', () => {
    const plan = planPayment({
      debts: [COPPENTO_INICIAL, COPPENTO_44],
      credits: [],
      amountCents: 40_000_000,
      writeOff: false,
      branchId: CERRO,
    })
    expect(plan.applications).toEqual([
      { lineId: 'compra-44-cerro', amountCents: 37_764_000 },
      { lineId: 'saldo-inicial-alta', amountCents: 2_236_000 },
    ])
  })
})

describe('defaultDebtSelection con la sucursal del pago', () => {
  const today = '2026-12-10'
  const debts = [
    { lineId: 'vencida-alta', dueDate: '2026-12-05', branchId: ALTA },
    { lineId: 'vencida-cerro', dueDate: '2026-12-05', branchId: CERRO },
    { lineId: 'semana-todo-el-bar', dueDate: '2026-12-15', branchId: null },
    { lineId: 'lejos-cerro', dueDate: '2026-12-30', branchId: CERRO },
  ]

  it('tilda solo lo de esa sucursal (y lo de todo el bar)', () => {
    expect(defaultDebtSelection(debts, today, { branchId: CERRO })).toEqual([
      'vencida-cerro',
      'semana-todo-el-bar',
    ])
  })

  it('si se le debe una sola cosa, viene tildada aunque venza más adelante', () => {
    const lejos = { lineId: 'lejos-cerro', dueDate: '2026-12-30', branchId: CERRO }
    const ajena = { lineId: 'vencida-alta', dueDate: '2026-12-05', branchId: ALTA }
    expect(defaultDebtSelection([ajena, lejos], today, { branchId: CERRO })).toEqual([
      'lejos-cerro',
    ])
    expect(defaultDebtSelection([{ ...lejos, dueDate: null }], today)).toEqual(['lejos-cerro'])
    // Con dos para elegir y ninguna por vencer, elige la persona.
    const otra = { ...lejos, lineId: 'otra-cerro' }
    expect(defaultDebtSelection([lejos, otra], today, { branchId: CERRO })).toEqual([])
    // Lo de la otra sucursal no se tilda solo, aunque sea lo único.
    expect(defaultDebtSelection([ajena], today, { branchId: CERRO })).toEqual([])
  })

  it('la de `?partida=` va igual, sea de donde sea', () => {
    expect(defaultDebtSelection(debts, today, { branchId: CERRO, extra: 'vencida-alta' })).toEqual([
      'vencida-alta',
      'vencida-cerro',
      'semana-todo-el-bar',
    ])
  })

  it('sin sucursal, como siempre', () => {
    expect(defaultDebtSelection(debts, today)).toEqual([
      'vencida-alta',
      'vencida-cerro',
      'semana-todo-el-bar',
    ])
  })
})

describe('lo que está a favor, primero contra lo de su sucursal', () => {
  const credit = (lineId: string, openCents: number, branchId: string | null): PlanCredit => ({
    lineId,
    label: lineId,
    accountId: 'prov',
    openCents,
    entryDate: '2026-12-08',
    branchId,
  })

  it('creditPairs: dentro de lo tildado, lo de la sucursal del saldo a favor primero', () => {
    const pairs = creditPairs(
      [COPPENTO_INICIAL, COPPENTO_44],
      [credit('a-favor-cerro', 20_000_000, CERRO)],
    )
    expect(pairs).toEqual([
      { debitLineId: 'a-favor-cerro', creditLineId: 'compra-44-cerro', amountCents: 20_000_000 },
    ])
  })

  it('creditPairs: lo tildado sigue antes que lo que no se tildó', () => {
    const pairs = creditPairs(
      [COPPENTO_INICIAL],
      [credit('a-favor-cerro', 20_000_000, CERRO)],
      [COPPENTO_44],
    )
    expect(pairs).toEqual([
      { debitLineId: 'a-favor-cerro', creditLineId: 'saldo-inicial-alta', amountCents: 15_634_000 },
      { debitLineId: 'a-favor-cerro', creditLineId: 'compra-44-cerro', amountCents: 4_366_000 },
    ])
  })

  it('settlementPairs: un pago a cuenta del Cerro va a la compra del Cerro antes que al saldo inicial', () => {
    const item = (
      lineId: string,
      side: 'debit' | 'credit',
      openCents: number,
      entryDate: string,
      dueDate: string | null,
      branchId: string | null,
    ) => ({
      lineId,
      accountId: 'prov',
      side,
      openCents,
      entryDate,
      dueDate,
      label: lineId,
      branchId,
    })
    const pairs = settlementPairs(
      [
        item('saldo-inicial-alta', 'credit', 15_634_000, '2026-10-12', null, ALTA),
        item('compra-cerro', 'credit', 10_000_000, '2026-12-09', '2026-12-16', CERRO),
        item('pago-cerro', 'debit', 12_000_000, '2026-12-08', null, CERRO),
      ],
      '2026-12-10',
    )
    expect(pairs).toEqual([
      {
        debitLineId: 'pago-cerro',
        creditLineId: 'compra-cerro',
        amountCents: 10_000_000,
        date: '2026-12-09',
      },
      {
        debitLineId: 'pago-cerro',
        creditLineId: 'saldo-inicial-alta',
        amountCents: 2_000_000,
        date: '2026-12-08',
      },
    ])
  })
})
