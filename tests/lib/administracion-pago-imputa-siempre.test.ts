import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compareDebts,
  creditPairs,
  type PlanDebt,
  planPayment,
  settlementPairs,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/payment-plan'
import type { OpenItemRef, PartyRef, PostingContext, ProposedBundle } from '@/lib/accounting/types'

/**
 * Pedido de Tomás del 01/12/2026: «necesito que todos los pagos se imputen a las deudas, nunca vamos
 * a tener saldo a favor con ningún proveedor». Había cargado un pago a San José sobre su saldo
 * inicial (sin vencimiento): la hoja no lo tildaba y el pago quedó a cuenta ($ 915.574 a favor).
 */

const rpc = vi.fn()
const loadOpenItems = vi.fn()
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }))
vi.mock('@/lib/accounting/context', () => ({
  loadOpenItems: (...a: unknown[]) => loadOpenItems(...a),
}))

const debt = (
  lineId: string,
  openCents: number,
  dueDate: string | null,
  entryDate: string,
  patch: Partial<PlanDebt> = {},
): PlanDebt => ({
  lineId,
  label: lineId,
  accountId: 'prov',
  openCents,
  targetCents: openCents,
  dueDate,
  entryDate,
  ...patch,
})

// El caso de San José en Alta Córdoba el 01/12: saldo inicial al 12/10 y una factura que vence el 16/12.
const OPENING = debt('saldo-inicial', 452_356_600, null, '2026-10-12')
const INVOICE = debt('fa-60458', 78_183_208, '2026-12-16', '2026-12-01')

describe('el orden: de la deuda más vieja a la más nueva', () => {
  it('el saldo inicial (sin vencimiento) va por su fecha: es lo más viejo', () => {
    expect([INVOICE, OPENING].sort(compareDebts).map((d) => d.lineId)).toEqual([
      'saldo-inicial',
      'fa-60458',
    ])
  })

  it('una compra sin vencimiento cuenta desde su fecha, entre las que vencen', () => {
    const contado = debt('contado', 100, null, '2026-12-05')
    const antes = debt('antes', 100, '2026-12-03', '2026-11-20')
    const despues = debt('despues', 100, '2026-12-10', '2026-11-25')
    expect([despues, contado, antes].sort(compareDebts).map((d) => d.lineId)).toEqual([
      'antes',
      'contado',
      'despues',
    ])
  })
})

describe('planPayment: lo que pasa de lo tildado va a las otras deudas', () => {
  it('el caso de Tomás: sin tildar nada, el pago va entero al saldo inicial', () => {
    const plan = planPayment({
      debts: [],
      credits: [],
      amountCents: 91_557_429,
      writeOff: false,
      others: [INVOICE, OPENING],
    })
    expect(plan.applications).toEqual([{ lineId: 'saldo-inicial', amountCents: 91_557_429 }])
    expect(plan.spilledCents).toBe(91_557_429)
    expect(plan.onAccountCents).toBe(0)
    expect(plan.partials).toEqual([
      { lineId: 'saldo-inicial', label: 'saldo-inicial', pendingCents: 452_356_600 - 91_557_429 },
    ])
  })

  it('tildada una factura y pagando de más: el resto va a la más vieja de las otras', () => {
    const a = debt('a', 1_000, '2026-12-01', '2026-11-01')
    const b = debt('b', 5_000, '2026-12-20', '2026-11-20')
    const c = debt('c', 3_000, '2026-12-10', '2026-11-10')
    const plan = planPayment({
      debts: [b],
      credits: [],
      amountCents: 7_500,
      writeOff: false,
      others: [a, b, c],
    })
    expect(plan.applications).toEqual([
      { lineId: 'b', amountCents: 5_000 },
      { lineId: 'a', amountCents: 1_000 },
      { lineId: 'c', amountCents: 1_500 },
    ])
    expect(plan.spilled.map((s) => s.lineId)).toEqual(['a', 'c'])
    expect(plan.onAccountCents).toBe(0)
    expect(plan.appliedCents).toBe(7_500)
  })

  it('solo queda a cuenta lo que pasa de todo lo que se le debe', () => {
    const plan = planPayment({
      debts: [],
      credits: [],
      amountCents: 10_000,
      writeOff: false,
      others: [debt('a', 4_000, null, '2026-11-01')],
    })
    expect(plan.applications).toEqual([{ lineId: 'a', amountCents: 4_000 }])
    expect(plan.onAccountCents).toBe(6_000)
  })

  it('pagada solo una parte de una factura: lo que sobra completa esa antes que otra más nueva', () => {
    const a = debt('a', 1_000, '2026-12-01', '2026-11-01', { targetCents: 400 })
    const b = debt('b', 1_000, '2026-12-20', '2026-11-20')
    const plan = planPayment({
      debts: [a],
      credits: [],
      amountCents: 1_200,
      writeOff: false,
      others: [b],
    })
    // Una sola partida por factura: lo tildado y lo que sobra se suman.
    expect(plan.applications).toEqual([
      { lineId: 'a', amountCents: 1_000 },
      { lineId: 'b', amountCents: 200 },
    ])
    expect(plan.onAccountCents).toBe(0)
  })

  it('con lo que tenés a favor: también cuenta para lo que sobra (la ecuación cierra)', () => {
    const a = debt('a', 1_000, '2026-12-01', '2026-11-01')
    const b = debt('b', 2_000, '2026-12-20', '2026-11-20')
    const plan = planPayment({
      debts: [a],
      credits: [
        { lineId: 'nc', label: 'nc', accountId: 'prov', openCents: 300, entryDate: '2026-11-05' },
      ],
      amountCents: 1_000,
      writeOff: false,
      others: [b],
    })
    expect(plan.creditUsedCents).toBe(300)
    expect(plan.applications).toEqual([
      { lineId: 'a', amountCents: 1_000 },
      { lineId: 'b', amountCents: 300 },
    ])
    // M + W + C − A: nada a cuenta.
    expect(plan.onAccountCents).toBe(0)
    expect(plan.amountCents + plan.writeOffCents + plan.creditUsedCents).toBe(plan.appliedCents)
  })

  it('sin `others`, como siempre: lo que sobra queda a cuenta', () => {
    const plan = planPayment({
      debts: [],
      credits: [],
      amountCents: 1_000,
      writeOff: false,
    })
    expect(plan.applications).toEqual([])
    expect(plan.onAccountCents).toBe(1_000)
  })
})

describe('«Usar lo que tenés a favor»: también contra las que no se tildaron', () => {
  it('primero lo tildado, después lo más viejo', () => {
    const a = debt('a', 1_000, '2026-12-20', '2026-11-20')
    const b = debt('b', 2_000, '2026-12-01', '2026-11-01')
    const pairs = creditPairs(
      [a],
      [{ lineId: 'nc', label: 'nc', accountId: 'prov', openCents: 1_500, entryDate: '2026-11-05' }],
      [a, b],
    )
    expect(pairs).toEqual([
      { debitLineId: 'nc', creditLineId: 'a', amountCents: 1_000 },
      { debitLineId: 'nc', creditLineId: 'b', amountCents: 500 },
    ])
  })
})

const item = (
  lineId: string,
  side: 'debit' | 'credit',
  openCents: number,
  entryDate: string,
  dueDate: string | null = null,
  accountId = 'prov',
): OpenItemRef => ({
  lineId,
  documentId: `doc-${lineId}`,
  partyId: 'sanjose',
  accountId,
  side,
  amountCents: openCents,
  openCents,
  entryDate,
  dueDate,
  label: lineId,
  salesMethodId: null,
})

describe('settlementPairs: lo que quedó a favor contra lo que se le debe', () => {
  it('el pago a cuenta de San José contra su saldo inicial, con la fecha del pago', () => {
    const pairs = settlementPairs(
      [
        item('saldo-inicial', 'credit', 452_356_600, '2026-10-12'),
        item('fa-60458', 'credit', 78_183_208, '2026-12-01', '2026-12-16'),
        item('pago-98', 'debit', 91_557_429, '2026-12-01'),
      ],
      '2026-12-02',
    )
    expect(pairs).toEqual([
      {
        debitLineId: 'pago-98',
        creditLineId: 'saldo-inicial',
        amountCents: 91_557_429,
        date: '2026-12-01',
      },
    ])
  })

  it('un pago que llegó antes que la factura: se imputa con la fecha de la factura', () => {
    const pairs = settlementPairs(
      [
        item('anticipo', 'debit', 5_000, '2026-11-20'),
        item('fa', 'credit', 3_000, '2026-11-25', '2026-12-10'),
      ],
      '2026-12-02',
    )
    expect(pairs).toEqual([
      { debitLineId: 'anticipo', creditLineId: 'fa', amountCents: 3_000, date: '2026-11-25' },
    ])
  })

  it('el más viejo a favor primero, contra la deuda más vieja; nunca cruza cuentas', () => {
    const pairs = settlementPairs(
      [
        item('nc-nueva', 'debit', 100, '2026-11-30'),
        item('nc-vieja', 'debit', 100, '2026-11-01'),
        item('fa-1', 'credit', 150, '2026-11-02', '2026-11-10'),
        item('fa-2', 'credit', 150, '2026-11-03', '2026-11-20'),
        item('otra-cuenta', 'credit', 999, '2026-10-01', null, 'acreedores'),
      ],
      '2026-12-02',
    )
    expect(pairs.map((p) => [p.debitLineId, p.creditLineId, p.amountCents])).toEqual([
      ['nc-vieja', 'fa-1', 100],
      ['nc-nueva', 'fa-1', 50],
      ['nc-nueva', 'fa-2', 50],
    ])
  })

  it('sin deuda o sin nada a favor, no hay nada que imputar', () => {
    expect(settlementPairs([item('pago', 'debit', 100, '2026-11-01')], '2026-12-02')).toEqual([])
    expect(settlementPairs([item('fa', 'credit', 100, '2026-11-01')], '2026-12-02')).toEqual([])
  })
})

describe('settleSupplierCredits: después de guardar, con acc_allocate', () => {
  const ctx = {
    today: '2026-12-02',
    sys: { vat_credit_pending: { id: 'iva-pendiente' } },
  } as unknown as Pick<PostingContext, 'today' | 'sys'>

  beforeEach(() => {
    rpc.mockReset()
    loadOpenItems.mockReset()
  })

  it('imputa por fecha y deja afuera el IVA que espera la factura', async () => {
    const { settleSupplierCredits } = await import('@/lib/accounting/server/settle-credits')
    loadOpenItems.mockResolvedValue([
      item('saldo-inicial', 'credit', 452_356_600, '2026-10-12'),
      item('pago-98', 'debit', 91_557_429, '2026-12-01'),
      item('iva', 'debit', 999, '2026-10-01', null, 'iva-pendiente'),
      item('iva-fa', 'credit', 999, '2026-10-01', null, 'iva-pendiente'),
    ])
    rpc.mockResolvedValue({ data: {}, error: null })
    const settled = await settleSupplierCredits('test', 'hub', ['sanjose'], ctx)
    expect(settled).toBe(91_557_429)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('acc_allocate', {
      p_tenant_id: 'hub',
      p_pairs: [
        { debit_line_id: 'pago-98', credit_line_id: 'saldo-inicial', amount_cents: 91_557_429 },
      ],
      p_date: '2026-12-01',
    })
  })

  it('un mes cerrado: reintenta con hoy; si igual falla, no tira', async () => {
    const { settleSupplierCredits } = await import('@/lib/accounting/server/settle-credits')
    loadOpenItems.mockResolvedValue([
      item('fa', 'credit', 100, '2026-10-05', '2026-10-20'),
      item('nc', 'debit', 100, '2026-10-10'),
    ])
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'period_closed' } })
      .mockResolvedValueOnce({ data: {}, error: null })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await settleSupplierCredits('test', 'hub', ['p'], ctx)).toBe(100)
    expect(rpc.mock.calls.map((c) => (c[1] as { p_date: string }).p_date)).toEqual([
      '2026-10-10',
      '2026-12-02',
    ])

    rpc.mockReset()
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'period_closed' } })
    expect(await settleSupplierCredits('test', 'hub', ['p'], ctx)).toBe(0)
    errors.mockRestore()
  })

  it('los saldos iniciales imputan a TODOS sus proveedores, no a los primeros 20 (09/12/2026)', async () => {
    // Al volver a cargar el asiento de apertura de Alta Córdoba (28 proveedores), cada uno tiene que
    // recuperar los pagos que tenía imputados a su saldo inicial. Con el tope de siempre, del 21 en
    // adelante quedaban «a favor».
    const { OPENING_MAX_PARTIES, settleSupplierCredits } = await import(
      '@/lib/accounting/server/settle-credits'
    )
    const parties = Array.from({ length: 28 }, (_, i) => `prov-${i + 1}`)
    loadOpenItems.mockImplementation(
      async (_tenant: string, refs: { openItemsOf: Array<{ partyId: string }> }) => {
        const partyId = refs.openItemsOf[0]?.partyId ?? 'x'
        return [
          item(`${partyId}:saldo`, 'credit', 1_000, '2026-10-12'),
          item(`${partyId}:pago`, 'debit', 400, '2026-12-05'),
        ]
      },
    )
    rpc.mockResolvedValue({ data: {}, error: null })

    expect(await settleSupplierCredits('test', 'hub', parties, ctx)).toBe(20 * 400)
    expect(loadOpenItems).toHaveBeenCalledTimes(20)

    loadOpenItems.mockClear()
    rpc.mockClear()
    const settled = await settleSupplierCredits('test', 'hub', parties, ctx, {
      maxParties: OPENING_MAX_PARTIES,
    })
    expect(settled).toBe(28 * 400)
    expect(loadOpenItems).toHaveBeenCalledTimes(28)
    expect(rpc).toHaveBeenLastCalledWith('acc_allocate', {
      p_tenant_id: 'hub',
      p_pairs: [
        { debit_line_id: 'prov-28:pago', credit_line_id: 'prov-28:saldo', amount_cents: 400 },
      ],
      p_date: '2026-12-02',
    })
  })

  it('solo los proveedores que ya existían en el comprobante', async () => {
    const { supplierPartiesOf } = await import('@/lib/accounting/server/settle-credits')
    const parties = new Map<string, PartyRef>([
      ['sanjose', { id: 'sanjose', kind: 'supplier' } as PartyRef],
      ['rentas', { id: 'rentas', kind: 'tax_agency' } as PartyRef],
    ])
    const bundle = {
      documents: [
        { party: { id: 'sanjose' }, lines: [{ partyRef: { id: 'rentas' } }, { partyRef: null }] },
        { party: { ref: 'nuevo' }, lines: [] },
      ],
    } as unknown as ProposedBundle
    expect(supplierPartiesOf([bundle], parties)).toEqual(['sanjose'])
  })
})
