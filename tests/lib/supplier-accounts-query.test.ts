import { beforeEach, describe, expect, it, vi } from 'vitest'

// La lectura de «Cuenta corriente»: qué se le pide a la base y cómo se lee lo que contesta.

const mocks = vi.hoisted(() => ({ callRpc: vi.fn() }))
vi.mock('@/lib/accounting/queries/shared', async (actual) => ({
  ...(await actual<typeof import('@/lib/accounting/queries/shared')>()),
  callRpc: mocks.callRpc,
}))

import {
  getSupplierAccounts,
  parseSupplierAccounts,
} from '@/lib/accounting/queries/supplier-accounts'

const PARTY = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const BRANCH = '00000000-0000-4000-8000-000000000902'

beforeEach(() => {
  mocks.callRpc.mockReset()
  mocks.callRpc.mockResolvedValue({ suppliers: [] })
})

describe('getSupplierAccounts', () => {
  it('sin más que la fecha, todo el bar y sin los movimientos', async () => {
    await getSupplierAccounts('bar', { to: '2026-12-31' })
    expect(mocks.callRpc).toHaveBeenCalledWith('acc_report_supplier_accounts', {
      p_tenant_id: 'bar',
      p_to: '2026-12-31',
    })
  })

  it('cada cosa va a su parámetro', async () => {
    await getSupplierAccounts('bar', {
      to: '2026-12-31',
      from: '2026-12-01',
      branchId: BRANCH,
      partyId: PARTY,
      movements: true,
    })
    expect(mocks.callRpc).toHaveBeenCalledWith('acc_report_supplier_accounts', {
      p_tenant_id: 'bar',
      p_to: '2026-12-31',
      p_from: '2026-12-01',
      p_branch_id: BRANCH,
      p_party_id: PARTY,
      p_movements: true,
    })
  })

  it('sin una fecha buena, o con un proveedor que no puede ser, no pregunta', async () => {
    await expect(getSupplierAccounts('bar', { to: '' })).rejects.toThrow()
    await expect(
      getSupplierAccounts('bar', { to: '2026-12-31', partyId: 'el de siempre' }),
    ).rejects.toThrow('Ese proveedor no existe.')
    expect(mocks.callRpc).not.toHaveBeenCalled()
  })
})

describe('parseSupplierAccounts', () => {
  const asked = { to: '2026-12-31', from: null }

  it('lo que falta queda en cero o nulo, y nada se inventa', () => {
    expect(parseSupplierAccounts(null, asked)).toEqual({
      to: '2026-12-31',
      from: null,
      firstOn: null,
      days: [],
      suppliers: [],
    })
    const [row] = parseSupplierAccounts(
      { suppliers: [{ id: PARTY, name: 'Norte' }] },
      asked,
    ).suppliers
    expect(row).toMatchObject({
      id: PARTY,
      name: 'Norte',
      tradeName: null,
      openingOn: null,
      balanceCents: 0,
      movements: [],
      spot: [],
    })
  })

  it('la línea de tiempo deja afuera un punto mal formado', () => {
    const { days } = parseSupplierAccounts(
      { days: [['2026-10-12', 100], ['octubre', 5], 'x', ['2026-10-14', '50']] },
      asked,
    )
    expect(days).toEqual([
      ['2026-10-12', 100],
      ['2026-10-14', 50],
    ])
  })

  it('un movimiento entero, con el tipo dicho como en la pantalla', () => {
    const parsed = parseSupplierAccounts(
      {
        to: '2026-12-31',
        from: '2026-12-01',
        first_on: '2026-10-12',
        suppliers: [
          {
            id: PARTY,
            name: 'Norte',
            trade_name: 'Norte',
            tax_id: '30718765435',
            active: true,
            balance_cents: '6500',
            movement_count: 1,
            movements: [
              {
                line_id: 'l1',
                document_id: 'd1',
                seq: 12,
                kind: 'purchase_credit_note',
                date: '2026-12-03',
                label: 'Nota de crédito A',
                voucher: true,
                due_date: null,
                delta_cents: -500,
                running_cents: 6500,
                open_cents: 0,
                branch_id: BRANCH,
                share: 'part',
                full_cents: 900,
                other_branch_ids: [null, BRANCH],
                categories: ['Compras: Bebidas'],
                boxes: null,
                notes: null,
              },
            ],
            spot: [{ document_id: 'd2', date: '2026-12-04', total_cents: 700, voucher: false }],
          },
        ],
      },
      asked,
    )
    expect(parsed).toMatchObject({ from: '2026-12-01', firstOn: '2026-10-12' })
    const [row] = parsed.suppliers
    expect(row?.balanceCents).toBe(6500)
    expect(row?.movements).toEqual([
      {
        lineId: 'l1',
        documentId: 'd1',
        seq: 12,
        kind: 'credit_note',
        date: '2026-12-03',
        label: 'Nota de crédito A',
        hasVoucher: true,
        dueDate: null,
        deltaCents: -500,
        runningCents: 6500,
        openCents: 0,
        branchId: BRANCH,
        share: 'part',
        fullCents: 900,
        // Un comprobante de todo el bar no tiene sucursal: queda el lugar, sin nombre.
        otherBranchIds: [null, BRANCH],
        categories: ['Compras: Bebidas'],
        boxes: [],
        notes: null,
      },
    ])
    expect(row?.spot).toMatchObject([{ documentId: 'd2', totalCents: 700, hasVoucher: false }])
  })
})
