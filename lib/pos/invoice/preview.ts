import { todayInCordoba } from '@/lib/dates'
import { p } from '@/lib/pos/print/doc'
import { renderPrintJob } from '@/lib/pos/print/html'
import { emitterCuit, invoicingEnvironment } from './model'
import type { InvoicingSetup } from './setup'
import { invoiceDetail, invoiceTicketDoc } from './ticket'

/**
 * La factura de ejemplo de «Ver cómo sale» (ajustes del punto de venta): el tique de la comandera con los
 * datos del bar, una cuenta chica de ejemplo y la marca «Ejemplo» arriba, ya dibujado en HTML.
 * `null` si el bar todavía no tiene ni la CUIT (no hay qué mostrar que se parezca a lo de verdad).
 */
export function invoicingPreviewHtml(
  setup: InvoicingSetup,
  bar: { tradeName: string; logoUrl: string | null; timeZone: string },
): string | null {
  const connection = setup.connections[invoicingEnvironment(setup.connections)]
  const cuit = emitterCuit(connection?.representedCuit ?? null, setup.issuer?.cuit ?? null)
  if (!cuit) return null
  const branch = setup.branches.find((b) => b.enabled) ?? setup.branches[0]
  const lines = [
    {
      id: 'a',
      name: 'Café con leche',
      quantity: 2,
      unit_price_cents: 350_000,
      line_total_cents: 700_000,
      modifiers: [],
    },
    {
      id: 'b',
      name: 'Tostado de jamón y queso',
      quantity: 1,
      unit_price_cents: 690_000,
      line_total_cents: 690_000,
      modifiers: [],
    },
    {
      id: 'c',
      name: 'Limonada',
      quantity: 1,
      unit_price_cents: 420_000,
      line_total_cents: 420_000,
      modifiers: [],
    },
  ]
  const total = 1_810_000
  const detail = invoiceDetail({
    kind: 'invoice',
    totalCents: total,
    lines,
    discounts: [],
    bill: { subtotal_cents: total, discount_cents: 0, deposit_cents: 0, due_cents: total },
    payment: { amount_cents: total, surcharge_cents: 0, item_ids: [] },
    paymentsOk: 1,
    place: 'Mesa 12',
  })
  const today = todayInCordoba()
  const doc = invoiceTicketDoc({
    environment: 'produccion',
    kind: 'invoice',
    cbteTipo: 6,
    pointOfSale: branch?.pointOfSale ?? 1,
    number: 1,
    issueDate: today,
    issuedAt: new Date().toISOString(),
    cae: '00000000000000',
    caeDue: today,
    totalCents: total,
    receiver: {},
    issuer: {
      tradeName: bar.tradeName,
      legalName: setup.issuer?.legalName ?? bar.tradeName,
      cuit,
      ivaCondition: setup.issuer?.ivaCondition ?? 'responsable_inscripto',
      iibbNumber: setup.issuer?.iibbNumber ?? null,
      activityStartDate: setup.issuer?.activityStartDate ?? null,
      address: branch?.address ?? null,
    },
    place: 'Mesa 12',
    waiter: 'Luz',
    method: 'debit',
    detail,
    credited: null,
    timeZone: bar.timeZone,
  })
  return renderPrintJob({
    paper: 80,
    docs: [{ ...doc, lines: [p.banner('Ejemplo · no es una factura'), ...doc.lines] }],
    logo: bar.logoUrl,
  })
}
