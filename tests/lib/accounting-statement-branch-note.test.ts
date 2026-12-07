import { describe, expect, it } from 'vitest'
import { toStatementView } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/statement'
import type { PartyStatementRow } from '@/lib/accounting/queries/parties'
import { parseBranchShare, statementBranchNote } from '@/lib/accounting/statement-branch-note'

/** La plata sale con espacio duro entre el signo y el número: para comparar, espacios comunes. */
const plain = (value: string | null | undefined) => value?.replace(/\u00a0/g, ' ') ?? null

/**
 * Mirando una sucursal, el estado de cuenta cuenta cada pago donde está la deuda que pagó (HUB, 07/12/2026: el pago
 * #308 a Waggon, cargado en Alta Córdoba, pagó también cinco facturas del Cerro). La base reparte; acá, la línea que
 * lo explica y que la tabla la muestre.
 */

describe('la línea del reparto entre sucursales', () => {
  it('la parte de un pago de acá que fue a facturas de otra', () => {
    expect(
      plain(
        statementBranchNote({
          share: 'part',
          shownCents: 36_128_484,
          fullCents: 97_106_300,
          otherBranchNames: 'Cerro',
          group: 'payables',
        }),
      ),
    ).toBe('De $ 971.063: $ 609.778 fueron a facturas en Cerro.')
  })

  it('un pago de acá que fue entero a facturas de otra sigue a la vista y lo dice', () => {
    expect(
      plain(
        statementBranchNote({
          share: 'part',
          shownCents: 0,
          fullCents: 2_000_000,
          otherBranchNames: 'Alta Córdoba',
          group: 'payables',
        }),
      ),
    ).toBe('De $ 20.000: todo fue a facturas en Alta Córdoba.')
  })

  it('un pago cargado en otra sucursal que pagó facturas de acá', () => {
    expect(
      plain(
        statementBranchNote({
          share: 'other_branch',
          shownCents: 60_977_816,
          fullCents: 97_106_300,
          otherBranchNames: 'Alta Córdoba',
          group: 'payables',
        }),
      ),
    ).toBe('Cargado en Alta Córdoba: de $ 971.063, esto fue a facturas de acá.')
  })

  it('en Ventas habla de ventas', () => {
    expect(
      plain(
        statementBranchNote({
          share: 'part',
          shownCents: 10_000,
          fullCents: 30_000,
          otherBranchNames: 'Cerro',
          group: 'receivables',
        }),
      ),
    ).toBe('De $ 300: $ 200 fueron a ventas en Cerro.')
  })

  it('sin el nombre de la sucursal no se inventa uno', () => {
    expect(
      plain(
        statementBranchNote({
          share: 'part',
          shownCents: 100,
          fullCents: 300,
          otherBranchNames: null,
          group: 'payables',
        }),
      ),
    ).toBe('De $ 3: $ 2 fueron a facturas de otra sucursal.')
    expect(
      plain(
        statementBranchNote({
          share: 'other_branch',
          shownCents: 100,
          fullCents: 300,
          otherBranchNames: null,
          group: 'payables',
        }),
      ),
    ).toBe('Cargado para todo el bar: de $ 3, esto fue a facturas de acá.')
  })

  it('sin reparto (o en «Todas»), nada', () => {
    expect(
      plain(
        statementBranchNote({
          share: null,
          shownCents: 100,
          fullCents: null,
          otherBranchNames: null,
          group: 'payables',
        }),
      ),
    ).toBeNull()
    expect(parseBranchShare('part')).toBe('part')
    expect(parseBranchShare('other_branch')).toBe('other_branch')
    expect(parseBranchShare('otra cosa')).toBeNull()
    expect(parseBranchShare(null)).toBeNull()
  })
})

function row(patch: Partial<PartyStatementRow>): PartyStatementRow {
  return {
    rowKind: 'line',
    entryId: 'e',
    documentId: '00000000-0000-4000-8000-000000000308',
    documentSeq: 308,
    documentKind: 'payment',
    entryDate: '2026-12-07',
    documentLabel: 'Pago',
    dueDate: null,
    accountId: 'pay',
    memo: null,
    increaseCents: 0,
    decreaseCents: 0,
    runningBalanceCents: 0,
    lineId: 'l',
    openCents: 0,
    fullAmountCents: null,
    branchShare: null,
    otherBranchNames: null,
    ...patch,
  }
}

describe('la tabla del proveedor mirando el Cerro', () => {
  it('el pago de Alta Córdoba aparece por lo que pagó acá, con la aclaración, y el saldo es el de lo abierto', () => {
    const view = toStatementView({
      slug: 'hub',
      rows: [
        row({
          lineId: 'f104',
          documentKind: 'purchase',
          documentLabel: 'Factura A 0003-00084355',
          documentSeq: 104,
          dueDate: '2026-12-16',
          increaseCents: 87_395_207,
          runningBalanceCents: 87_395_207,
          openCents: 26_417_391,
        }),
        row({
          lineId: 'p308',
          decreaseCents: 60_977_816,
          runningBalanceCents: 26_417_391,
          fullAmountCents: 97_106_300,
          branchShare: 'other_branch',
          otherBranchNames: 'Alta Córdoba',
        }),
      ],
      from: '2026-09-09',
      to: '2026-12-07',
      openingCents: 0,
      hasMore: false,
    })
    const pago = view.rows.find((r) => r.id === 'p308')
    expect(pago?.debitCents).toBe(60_977_816)
    expect(plain(pago?.note)).toBe(
      'Cargado en Alta Córdoba: de $ 971.063, esto fue a facturas de acá.',
    )
    expect(view.rows.find((r) => r.id === 'f104')?.note).toBeNull()
    expect(view.closing?.balanceCents).toBe(26_417_391)
  })
})
