import { describe, expect, it } from 'vitest'
import {
  type PurchaseMessageFacts,
  purchaseMessage,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/purchase-message'
import { documentMessageFacts } from '@/app/(manager)/[tenantSlug]/administracion/comprobantes/_lib/document-story'
import type { DocumentDetail } from '@/lib/accounting/queries/documents'

/**
 * El mensaje de una compra para WhatsApp (28/12/2026): a qué proveedor, qué monto y qué fecha. Es el mismo al cargarla y
 * en la ficha del comprobante.
 */

const facts = (over: Partial<PurchaseMessageFacts> = {}): PurchaseMessageFacts => ({
  kind: 'purchase',
  supplier: 'Distribuidora Norte',
  category: 'Bebidas sin alcohol',
  totalCents: 12_540_000,
  date: '2026-12-28',
  note: null,
  ...over,
})

describe('el mensaje de una compra', () => {
  it('dice a quién, cuánto y cuándo, con la sucursal en el título', () => {
    expect(purchaseMessage(facts(), 'Cerro')).toBe(
      [
        '*Compra cargada · Cerro*',
        'Proveedor: Distribuidora Norte',
        'Monto: $ 125.400',
        'Fecha: 28/12/2026',
      ].join('\n'),
    )
  })

  it('en un bar de una sola sucursal no la nombra', () => {
    expect(purchaseMessage(facts(), null).split('\n')[0]).toBe('*Compra cargada*')
  })

  it('lleva la nota si la persona escribió algo: ahí se anota lo que no llegó', () => {
    const message = purchaseMessage(facts({ note: '  Faltaron 2 cajones de Coca  ' }), 'Cerro')
    expect(message.endsWith('\nNota: Faltaron 2 cajones de Coca')).toBe(true)
    expect(purchaseMessage(facts({ note: '   ' }), 'Cerro')).not.toContain('Nota')
  })

  it('el monto es el exacto, con centavos solo si los tiene, y sin el espacio raro de la pantalla', () => {
    expect(purchaseMessage(facts({ totalCents: 1_234_550 }), null)).toContain('Monto: $ 12.345,50')
    expect(purchaseMessage(facts(), 'Cerro')).not.toContain(String.fromCharCode(160))
  })

  it('una nota de crédito, una de débito y un gasto sin proveedor lo dicen en el título', () => {
    expect(purchaseMessage(facts({ kind: 'credit_note' }), 'Cerro')).toContain(
      '*Nota de crédito cargada · Cerro*',
    )
    expect(purchaseMessage(facts({ kind: 'debit_note' }), null)).toContain(
      '*Nota de débito cargada*',
    )
    const loose = purchaseMessage(
      facts({ kind: 'expense', supplier: null, category: 'Hielo' }),
      null,
    )
    expect(loose).toBe(
      ['*Gasto cargado*', 'Concepto: Hielo', 'Monto: $ 125.400', 'Fecha: 28/12/2026'].join('\n'),
    )
    // Con proveedor, en qué fue no hace falta: el mensaje es corto.
    expect(purchaseMessage(facts(), null)).not.toContain('Concepto')
  })
})

type Doc = Parameters<typeof documentMessageFacts>[0]
type Line = DocumentDetail['lines'][number]

const net = (accountName: string, amountCents: number) =>
  ({ role: 'net', side: 'debit', amountCents, accountName, accountId: accountName }) as Line

const purchase = (over: Partial<Doc> = {}): Doc => ({
  kind: 'purchase',
  status: 'posted',
  reversedBy: null,
  title: 'Factura A 0003-00001290',
  description: 'Factura A 0003-00001290 · Norte Bebidas',
  partyName: 'DISTRIBUIDORA NORTE SRL',
  partyTradeName: 'Norte Bebidas',
  lines: [net('Compras: bebidas sin alcohol', 12_540_000)],
  totalCents: 12_540_000,
  issueDate: '2026-12-28',
  notes: null,
  ...over,
})

describe('el mismo mensaje, desde la ficha del comprobante', () => {
  it('usa el nombre con que lo conocen, no la razón social, y no lo repite en la nota', () => {
    const out = documentMessageFacts(purchase())
    expect(out).toMatchObject({ kind: 'purchase', supplier: 'Norte Bebidas', note: null })
    expect(purchaseMessage(out as PurchaseMessageFacts, 'Cerro')).toBe(
      [
        '*Compra cargada · Cerro*',
        'Proveedor: Norte Bebidas',
        'Monto: $ 125.400',
        'Fecha: 28/12/2026',
      ].join('\n'),
    )
    expect(documentMessageFacts(purchase({ partyTradeName: null }))?.supplier).toBe(
      'DISTRIBUIDORA NORTE SRL',
    )
  })

  it('una compra pagada en el momento, sin factura, es una compra; lo que se escribió va en la nota', () => {
    const out = documentMessageFacts(
      purchase({
        kind: 'expense',
        title: 'Remito u otro comprobante',
        description:
          'Remito u otro comprobante (sin factura) · Compras: alimentos · Norte Bebidas · faltó el pan',
        lines: [net('Compras: alimentos', 12_540_000)],
      }),
    )
    expect(out).toMatchObject({
      kind: 'purchase',
      supplier: 'Norte Bebidas',
      note: 'faltó el pan',
    })
  })

  it('un gasto sin proveedor dice en qué fue', () => {
    const out = documentMessageFacts(
      purchase({
        kind: 'expense',
        title: 'Tique',
        description: 'Tique · Compras: hielo',
        partyName: null,
        partyTradeName: null,
        lines: [net('Compras: hielo', 500_000)],
      }),
    )
    expect(out).toMatchObject({ kind: 'expense', supplier: null, category: 'Hielo', note: null })
  })

  it('la nota de crédito por lo que no llegó también se manda', () => {
    const out = documentMessageFacts(
      purchase({ kind: 'purchase_credit_note', notes: 'son syrup que no tienen en stock' }),
    )
    expect(out).toMatchObject({ kind: 'credit_note', note: 'son syrup que no tienen en stock' })
  })

  it('anulada, o si no es una compra, no hay mensaje', () => {
    expect(documentMessageFacts(purchase({ status: 'voided' }))).toBeNull()
    for (const kind of ['payment', 'sales_close', 'transfer', 'opening', 'manual'] as const) {
      expect(documentMessageFacts(purchase({ kind })), kind).toBeNull()
    }
  })
})
