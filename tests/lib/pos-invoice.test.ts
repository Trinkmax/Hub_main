import { describe, expect, it } from 'vitest'
import { vatWithinMargin } from '@/lib/arca/importes'
import { caeRequestRecord } from '@/lib/arca/wsfe'
import {
  cbteTipoFor,
  invoiceLabel,
  invoiceOfPayment,
  invoiceView,
  isTransientKey,
  type PosInvoice,
  parseSessionInvoices,
  posCaeRequest,
  posInvoiceAmounts,
  receiverLetter,
  receiverName,
  receiverPayload,
} from '@/lib/pos/invoice/model'
import { invoiceDetail, invoiceTicketDoc, toNet } from '@/lib/pos/invoice/ticket'
import {
  notStartedSettle,
  outcomeSettle,
  parseClaimed,
  reconcileSettle,
  retryDelaySeconds,
  salonErrorText,
} from '@/lib/pos/invoice/worker'
import { parsePrintDoc } from '@/lib/pos/print/doc'
import { escposJob } from '@/lib/pos/print/escpos'
import { renderPrintJob } from '@/lib/pos/print/html'
import { qrMatrix, qrRaster, qrSvg } from '@/lib/pos/print/qr'

const SAS = '30719634458'
const RI = { doc_tipo: 80 as const, doc_nro: SAS, condicion: 1, name: 'Hub bar SAS' }
const MONO = { doc_tipo: 80 as const, doc_nro: '20123456786', condicion: 6, name: 'Juan Pérez' }
const EXENTO = { doc_tipo: 80 as const, doc_nro: '20123456786', condicion: 4, name: 'Fundación' }
const DNI = { doc_tipo: 96 as const, doc_nro: '30123456', condicion: 5, name: 'Ana' }

describe('a quién y qué letra', () => {
  it('consumidor final sin datos → Factura B', () => {
    expect(receiverLetter({})).toBe('B')
    expect(cbteTipoFor({}, 'invoice')).toBe(6)
    expect(cbteTipoFor({}, 'credit_note')).toBe(8)
    expect(receiverName({})).toBe('Consumidor final')
    expect(receiverPayload({})).toEqual({})
  })
  it('responsable inscripto y monotributista con CUIT → Factura A (RG 5003)', () => {
    expect(cbteTipoFor(RI, 'invoice')).toBe(1)
    expect(cbteTipoFor(MONO, 'invoice')).toBe(1)
    expect(cbteTipoFor(RI, 'credit_note')).toBe(3)
  })
  it('exento con CUIT y un DNI → Factura B', () => {
    expect(cbteTipoFor(EXENTO, 'invoice')).toBe(6)
    expect(cbteTipoFor(DNI, 'invoice')).toBe(6)
    expect(receiverPayload({ ...DNI, doc_nro: '30.123.456' })).toMatchObject({
      doc_nro: '30123456',
    })
  })
})

describe('importes para ARCA', () => {
  it.each([
    100, 121, 1_000, 1_810_000, 3_333_333, 99_999_999,
  ])('separa el IVA 21 %% de %i centavos y cuadra exacto', (total) => {
    const a = posInvoiceAmounts(total)
    expect(a.netCents + a.vatCents).toBe(total)
    expect(a.totalCents).toBe(total)
    expect(a.iva).toHaveLength(1)
    expect(a.iva[0]).toMatchObject({
      id: 5,
      rateBp: 2100,
      baseCents: a.netCents,
      vatCents: a.vatCents,
    })
    expect(vatWithinMargin(a.netCents, 2100, a.vatCents)).toBe(true)
  })

  it('Factura B a consumidor final: documento 99, número 0, condición 5, concepto productos', () => {
    const req = posCaeRequest({
      pointOfSale: 3,
      cbteTipo: 6,
      number: 45,
      receiver: {},
      totalCents: 1_810_000,
      issueDate: '2026-11-28',
    })
    expect(req).toMatchObject({ docTipo: 99, docNro: '0', condicionIvaReceptorId: 5, concepto: 1 })
    // Lo valida el mismo armado del XML que usa Administración: si estuviera mal, tiraría.
    const record = caeRequestRecord(req)
    expect(JSON.stringify(record)).toContain('"CondicionIVAReceptorId":"5"')
  })

  it('Factura A: CUIT y la condición del receptor; nota de crédito con su factura asociada', () => {
    const req = posCaeRequest({
      pointOfSale: 3,
      cbteTipo: 3,
      number: 7,
      receiver: RI,
      totalCents: 121_000,
      issueDate: '2026-11-28',
      associated: { cbteTipo: 1, ptoVta: 3, number: 6, cuit: SAS, cbteFch: '2026-11-28' },
    })
    expect(req).toMatchObject({ docTipo: 80, docNro: SAS, condicionIvaReceptorId: 1 })
    expect(req.associated).toHaveLength(1)
    expect(() => caeRequestRecord(req)).not.toThrow()
  })
})

const LINES = [
  {
    id: 'l1',
    name: 'Mojito',
    quantity: 2,
    unit_price_cents: 600_000,
    line_total_cents: 1_200_000,
    modifiers: [],
  },
  {
    id: 'l2',
    name: 'Pizza',
    quantity: 1,
    unit_price_cents: 950_000,
    line_total_cents: 950_000,
    modifiers: [],
  },
  {
    id: 'l3',
    name: 'Hamburguesa',
    quantity: 1,
    unit_price_cents: 800_000,
    line_total_cents: 950_000,
    modifiers: [{ label: 'Extra cheddar', delta_cents: 150_000 }],
  },
]
const BILL = {
  subtotal_cents: 3_100_000,
  discount_cents: 0,
  deposit_cents: 0,
  due_cents: 3_100_000,
}

describe('el detalle de la factura', () => {
  it('un solo cobro de toda la cuenta: todo lo consumido, más el recargo', () => {
    const detail = invoiceDetail({
      kind: 'invoice',
      totalCents: 3_410_000,
      lines: LINES,
      discounts: [],
      bill: BILL,
      payment: { amount_cents: 3_100_000, surcharge_cents: 310_000, item_ids: [] },
      paymentsOk: 1,
      place: 'Mesa 12',
    })
    expect(detail.itemized).toBe(true)
    expect(detail.rows.map((r) => [r.quantity, r.name])).toEqual([
      [2, 'Mojito'],
      [1, 'Pizza'],
      [1, 'Hamburguesa'],
    ])
    expect(detail.rows[2]?.extras).toEqual(['Extra cheddar'])
    expect(detail.adjustments).toEqual([{ label: 'Recargo por pago con crédito', cents: 310_000 }])
  })

  it('con descuento y seña: van restando y suma el total', () => {
    const detail = invoiceDetail({
      kind: 'invoice',
      totalCents: 2_500_000,
      lines: LINES,
      discounts: [{ reason: 'Cumpleaños', amount_cents: 300_000 }],
      bill: {
        subtotal_cents: 3_100_000,
        discount_cents: 300_000,
        deposit_cents: 300_000,
        due_cents: 2_500_000,
      },
      payment: { amount_cents: 2_500_000, surcharge_cents: 0, item_ids: [] },
      paymentsOk: 1,
      place: 'Mesa 12',
    })
    expect(detail.itemized).toBe(true)
    expect(detail.adjustments).toEqual([
      { label: 'Descuento · Cumpleaños', cents: -300_000 },
      { label: 'Seña (ya pagada)', cents: -300_000 },
    ])
  })

  it('cobro por producto: esos productos', () => {
    const detail = invoiceDetail({
      kind: 'invoice',
      totalCents: 1_200_000,
      lines: LINES,
      discounts: [],
      bill: BILL,
      payment: { amount_cents: 1_200_000, surcharge_cents: 0, item_ids: ['l1', 'l1'] },
      paymentsOk: 2,
      place: 'Mesa 12',
    })
    expect(detail.itemized).toBe(true)
    expect(detail.rows).toEqual([
      { quantity: 2, name: 'Mojito', cents: 1_200_000, unitCents: 600_000, extras: [] },
    ])
  })

  it('una parte de la cuenta o una nota de crédito: un renglón suelto que suma el total', () => {
    const part = invoiceDetail({
      kind: 'invoice',
      totalCents: 1_000_000,
      lines: LINES,
      discounts: [],
      bill: BILL,
      payment: { amount_cents: 1_000_000, surcharge_cents: 0, item_ids: [] },
      paymentsOk: 2,
      place: 'Mesa 12',
    })
    expect(part).toEqual({
      rows: [
        {
          quantity: null,
          name: 'Consumo · Mesa 12',
          cents: 1_000_000,
          unitCents: null,
          extras: [],
        },
      ],
      adjustments: [],
      itemized: false,
    })
    const credit = invoiceDetail({
      kind: 'credit_note',
      totalCents: 1_100_000,
      lines: LINES,
      discounts: [],
      bill: BILL,
      payment: { amount_cents: 1_000_000, surcharge_cents: 100_000, item_ids: [] },
      paymentsOk: 1,
      place: 'Mesa 12',
    })
    expect(credit.rows[0]).toMatchObject({
      name: 'Anulación del cobro · Mesa 12',
      cents: 1_000_000,
    })
    expect(credit.adjustments[0]?.cents).toBe(100_000)
  })

  it('si algo no cierra, nunca imprime un detalle que no suma: renglón suelto', () => {
    const detail = invoiceDetail({
      kind: 'invoice',
      totalCents: 3_000_000,
      lines: LINES,
      discounts: [],
      bill: { ...BILL, due_cents: 3_000_000 },
      payment: { amount_cents: 3_000_000, surcharge_cents: 0, item_ids: [] },
      paymentsOk: 1,
      place: 'Mesa 12',
    })
    expect(detail.itemized).toBe(false)
  })

  it('toNet: los netos de la A suman exacto el neto de ARCA', () => {
    const gross = [1_200_000, 950_000, 950_000, 310_000]
    const net = toNet(gross, 3_410_000, posInvoiceAmounts(3_410_000).netCents)
    expect(net.reduce((a, b) => a + b, 0)).toBe(posInvoiceAmounts(3_410_000).netCents)
  })
})

const ISSUER = {
  tradeName: 'HUB! Coffee & Bar',
  legalName: 'Hub bar SAS',
  cuit: SAS,
  ivaCondition: 'responsable_inscripto',
  iibbNumber: '280-123456-7',
  activityStartDate: '2024-03-01',
  address: 'Mariano Fragueiro 2151, Alta Córdoba',
}

function ticket(overrides: Partial<Parameters<typeof invoiceTicketDoc>[0]> = {}) {
  const detail = invoiceDetail({
    kind: 'invoice',
    totalCents: 3_100_000,
    lines: LINES,
    discounts: [],
    bill: BILL,
    payment: { amount_cents: 3_100_000, surcharge_cents: 0, item_ids: [] },
    paymentsOk: 1,
    place: 'Mesa 12',
  })
  return invoiceTicketDoc({
    environment: 'produccion',
    kind: 'invoice',
    cbteTipo: 6,
    pointOfSale: 3,
    number: 45,
    issueDate: '2026-11-28',
    issuedAt: '2026-11-29T00:34:00Z',
    cae: '76123456789012',
    caeDue: '2026-12-08',
    totalCents: 3_100_000,
    receiver: {},
    issuer: ISSUER,
    place: 'Mesa 12',
    waiter: 'Luz',
    method: 'debit',
    detail,
    credited: null,
    timeZone: 'America/Argentina/Cordoba',
    ...overrides,
  })
}

const textOf = (doc: ReturnType<typeof ticket>) =>
  doc.lines
    .map((l) =>
      l.kind === 'text' || l.kind === 'banner'
        ? l.text
        : l.kind === 'row'
          ? `${l.left} ${l.right}`
          : l.kind === 'qr'
            ? `QR ${l.data}`
            : '',
    )
    .join('\n')

describe('el tique de la factura', () => {
  it('Factura B: la letra, el número, el CAE, el QR de ARCA y la Transparencia Fiscal', () => {
    const doc = ticket()
    const text = textOf(doc)
    expect(doc.title).toBe('Factura B 0003-00000045')
    expect(text).toContain('Factura B')
    expect(text).toContain('N° 0003-00000045')
    expect(text).toContain('CUIT 30-71963445-8 · IVA Responsable Inscripto')
    expect(text).toContain('Ingresos Brutos 280-123456-7 · Inicio de actividades 01/03/2024')
    expect(text).toContain('A: Consumidor final')
    expect(text).toContain('Mesa 12 · Atendió Luz')
    expect(text).toContain('Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)')
    expect(text).toContain('CAE 76123456789012')
    expect(text).toContain('Vence 08/12/2026')
    const qr = doc.lines.find((l) => l.kind === 'qr')
    expect(qr && qr.kind === 'qr' ? qr.data : '').toMatch(
      /^https:\/\/www\.arca\.gob\.ar\/fe\/qr\/\?p=/,
    )
    const json = JSON.parse(
      Buffer.from(
        decodeURIComponent((qr as { data: string }).data.split('?p=')[1] ?? ''),
        'base64',
      ).toString(),
    )
    expect(json).toMatchObject({
      ver: 1,
      cuit: 30719634458,
      ptoVta: 3,
      tipoCmp: 6,
      nroCmp: 45,
      codAut: 76123456789012,
    })
    // Sobrevive al viaje por el canal en vivo hasta la comandera.
    const back = parsePrintDoc(JSON.parse(JSON.stringify(doc)))
    expect(back?.lines).toHaveLength(doc.lines.length)
    expect(back?.lines.find((l) => l.kind === 'qr')).toEqual(qr)
  })

  it('Factura A: a quién, neto e IVA discriminados, sin la leyenda de consumidor final', () => {
    const text = textOf(ticket({ cbteTipo: 1, receiver: RI }))
    expect(text).toContain('A: Hub bar SAS')
    expect(text).toContain('Neto gravado 21 %')
    expect(text).toContain('IVA 21 %')
    expect(text).not.toContain('Transparencia Fiscal')
  })

  it('de prueba (homologación) lo dice; la nota de crédito dice qué factura anula', () => {
    expect(textOf(ticket({ environment: 'homologacion' }))).toContain('Prueba · sin validez fiscal')
    const nc = ticket({
      kind: 'credit_note',
      cbteTipo: 8,
      credited: { cbteTipo: 6, pointOfSale: 3, number: 44, issueDate: '2026-11-28' },
    })
    expect(textOf(nc)).toContain('Anula la Factura B 0003-00000044 del 28/11/2026')
  })

  it('sale en ESC/POS con el QR como imagen y en HTML con el QR como SVG', () => {
    const doc = ticket()
    const bytes = escposJob({ paper: 80, docs: [doc] })
    const gsv0 = bytes.findIndex(
      (b, i) => b === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30,
    )
    expect(gsv0).toBeGreaterThan(-1)
    expect(bytes.length).toBeLessThan(16 * 1024)
    const html = renderPrintJob({ paper: 80, docs: [doc] })
    expect(html).toContain('<div class="qr"><svg')
  })
})

describe('el QR', () => {
  it('el de una factura de ARCA entra en el rollo y queda en múltiplos de 8', () => {
    const url = ticket().lines.find((l) => l.kind === 'qr') as { data: string }
    const matrix = qrMatrix(url.data)
    expect(matrix.size).toBeGreaterThanOrEqual(21)
    const raster = qrRaster(url.data, 240)
    expect(raster.width % 8).toBe(0)
    expect(raster.width).toBeLessThanOrEqual(240)
    expect(raster.data.some((b) => b !== 0)).toBe(true)
    expect(qrSvg(url.data)).toMatch(/^<svg/)
  })

  it('solo se leen QR de direcciones https', () => {
    expect(
      parsePrintDoc({
        title: 'x',
        lines: [{ kind: 'qr', data: 'https://www.arca.gob.ar/fe/qr/?p=abc' }],
      }),
    ).not.toBeNull()
    expect(
      parsePrintDoc({ title: 'x', lines: [{ kind: 'qr', data: 'javascript:alert(1)' }] }),
    ).toBeNull()
    expect(
      parsePrintDoc({ title: 'x', lines: [{ kind: 'qr', data: 'http://example.com' }] }),
    ).toBeNull()
  })
})

const INVOICE: PosInvoice = {
  id: 'i1',
  payment_id: 'p1',
  kind: 'invoice',
  status: 'authorized',
  environment: 'produccion',
  point_of_sale: 3,
  cbte_tipo: 6,
  number: 45,
  cae: '76123456789012',
  cae_due: '2026-12-08',
  amount_cents: 3_100_000,
  receiver: {},
  credits_id: null,
  credited_by_id: null,
  attempts: 1,
  next_attempt_at: null,
  last_error_key: null,
  last_error: null,
  printable: true,
  print_wanted: true,
  print_requested_at: null,
  printed_at: '2026-11-29T00:34:05Z',
  printed_on: 'Barra',
  authorized_at: '2026-11-29T00:34:02Z',
  created_at: '2026-11-29T00:34:00Z',
}

describe('cómo se ve en la cuenta', () => {
  it('emitida y salida por la barra', () => {
    expect(invoiceLabel(INVOICE)).toBe('Factura B 0003-00000045')
    expect(invoiceView(INVOICE)).toEqual({
      tone: 'ok',
      title: 'Factura B 0003-00000045',
      detail: 'Salió por Barra.',
    })
  })
  it('haciéndose, ARCA sin contestar, verificando, rechazada', () => {
    expect(invoiceView({ ...INVOICE, status: 'emitting', number: null }).tone).toBe('busy')
    expect(
      invoiceView({
        ...INVOICE,
        status: 'pending',
        number: null,
        attempts: 2,
        last_error_key: 'arca_unavailable',
      }).tone,
    ).toBe('wait')
    // Lo que se arregla en la conexión no es «ARCA no contestó»: dice el motivo que guardó el servidor.
    const waiting = invoiceView({
      ...INVOICE,
      status: 'pending',
      number: null,
      attempts: 1,
      last_error_key: 'arca_not_connected',
      last_error:
        'La conexión con ARCA no está lista. Un socio la revisa en Administración › ARCA.',
    })
    expect(waiting.title).toBe('Factura B en espera')
    expect(waiting.detail).toContain('Un socio la revisa')
    // Esperando su turno (otra factura del mismo punto de venta): sigue «haciéndose».
    expect(
      invoiceView({
        ...INVOICE,
        status: 'pending',
        number: null,
        attempts: 1,
        last_error_key: 'arca_in_flight',
      }).tone,
    ).toBe('busy')
    expect(invoiceView({ ...INVOICE, status: 'checking' }).detail).toContain(
      'No la vuelvas a hacer',
    )
    expect(
      invoiceView({ ...INVOICE, status: 'failed', last_error: 'ARCA dijo que no' }),
    ).toMatchObject({
      tone: 'error',
      detail: 'ARCA dijo que no',
    })
  })
  it('la factura viva del cobro y su nota de crédito', () => {
    const credit: PosInvoice = {
      ...INVOICE,
      id: 'n1',
      kind: 'credit_note',
      cbte_tipo: 8,
      credits_id: 'i1',
      number: 9,
    }
    const items = [{ ...INVOICE, credited_by_id: 'n1' }, credit]
    const { invoice, credit: found } = invoiceOfPayment(items, 'p1')
    expect(invoice?.id).toBe('i1')
    expect(found?.id).toBe('n1')
    expect(invoiceView(invoice as PosInvoice, found).title).toBe('Factura B 0003-00000045 anulada')
  })
  it('lee lo que manda la base sin confiar en su forma', () => {
    const parsed = parseSessionInvoices({
      invoicing: {
        enabled: true,
        ready: true,
        environment: 'produccion',
        point_of_sale: 3,
        auto_print: true,
      },
      items: [INVOICE, { id: 'roto' }, null],
    })
    expect(parsed.invoicing.enabled).toBe(true)
    expect(parsed.items).toHaveLength(1)
    expect(parseSessionInvoices('basura').items).toEqual([])
  })
})

describe('el servidor ante cada respuesta de ARCA', () => {
  it('reintenta cada vez más espaciado, hasta 10 minutos', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(retryDelaySeconds)).toEqual([
      15, 30, 60, 120, 240, 480, 600, 600,
    ])
  })
  it('sin tiempo o con otra factura pidiendo número: vuelve a la fila', () => {
    expect(notStartedSettle({ kind: 'timeout' }, 1, 'produccion')).toMatchObject({
      status: 'retry',
      delay: 15,
    })
    const inFlight = notStartedSettle(
      {
        kind: 'store',
        error: Object.assign(new Error('x'), {
          name: 'ArcaStoreError',
          op: 'acc_arca_voucher_reserve',
          key: 'arca_voucher_in_flight',
          pgCode: 'P0001',
          state: { ok: false, code: 'error', message: '' },
        }) as never,
      },
      1,
      'produccion',
    )
    expect(inFlight).toMatchObject({ status: 'retry', delay: 4 })
  })
  it('no se sabe si salió: a verificar, nunca a reemitir', () => {
    expect(
      outcomeSettle({ kind: 'unknown', voucherId: 'v', number: 5 }, 1, 'produccion'),
    ).toMatchObject({
      status: 'checking',
    })
    expect(reconcileSettle({ kind: 'too_soon' }, 1)).toMatchObject({ status: 'checking' })
    expect(reconcileSettle({ kind: 'not_emitted' }, 1)).toBe('emit')
    expect(
      reconcileSettle(
        { kind: 'authorized', cae: '1', caeDue: '2026-12-08', observations: [], persisted: true },
        1,
      ),
    ).toBe('authorized')
  })
  it('rechazada por ARCA: espera a una persona, con el código', () => {
    const out = outcomeSettle(
      {
        kind: 'rejected',
        voucherId: 'v',
        number: 5,
        errorKey: 'arca_pos_not_enabled',
        messages: [{ code: 10004, msg: 'punto de venta' }],
      },
      1,
      'produccion',
    )
    expect(out).toMatchObject({ status: 'failed', key: 'arca_pos_not_enabled' })
    expect(out.status === 'failed' ? out.text : '').toContain('(código 10004)')
    expect(isTransientKey('arca_unavailable')).toBe(true)
    expect(salonErrorText('arca_not_connected', 'produccion')).toContain('Administración › ARCA')
    // Los datos del cliente los corrige quien cobra, en la misma tarjeta.
    expect(salonErrorText('arca_receiver_document', 'produccion')).toBe(
      'Revisá el documento del cliente. Tocá «Cambiar datos» para corregirlo.',
    )
  })
  it('lee la fila que toma', () => {
    expect(
      parseClaimed({
        id: 'i1',
        tenant_id: 't',
        branch_id: 'b',
        payment_id: 'p',
        session_id: 's',
        kind: 'invoice',
        environment: 'produccion',
        point_of_sale: 3,
        cbte_tipo: 1,
        amount_cents: 100,
        receiver: RI,
        voucher_id: null,
        attempts: 2,
        print_wanted: true,
      }),
    ).toMatchObject({ cbte_tipo: 1, receiver: { doc_nro: SAS }, attempts: 2 })
    expect(parseClaimed({ id: 'x' })).toBeNull()
  })
})
