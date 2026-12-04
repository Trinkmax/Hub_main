import { beforeEach, describe, expect, it, vi } from 'vitest'
import { arcaTransport, FakeTicketDb, type FakeTransport, ultimoResponse } from './arca-fakes'

/**
 * El servidor que factura el salón, de punta a punta con la base y ARCA simulados: toma la factura, pide el
 * número y el CAE con la saga de siempre (sin login: el ticket ya está guardado), la cierra con su tique y la
 * manda a la comandera de la barra. Y si ARCA no contesta, la deja para reintentar sin haber emitido nada.
 */

const TENANT = '00000000-0000-4000-8000-0000000000aa'
const BRANCH = '00000000-0000-4000-8000-0000000000b1'
const INVOICE = '00000000-0000-4000-8000-0000000000e1'
const PAYMENT = '00000000-0000-4000-8000-0000000000f1'
const SESSION = '00000000-0000-4000-8000-0000000000d1'
const VOUCHER = '00000000-0000-4000-8000-0000000000c9'
const CLIENT_REF = '00000000-0000-4000-8000-0000000000c8'
const SECRET = 'clave-de-prueba-del-servidor-0123456789'

const broadcasts: Array<{ branch: string; event: string; payload: Record<string, unknown> }> = []
vi.mock('@/lib/pos/print/broadcast', () => ({
  broadcastToBranch: async (branch: string, event: string, payload: Record<string, unknown>) => {
    broadcasts.push({ branch, event, payload })
    return true
  },
}))

let transport: FakeTransport
vi.mock('@/lib/arca/transport', async (original) => ({
  ...(await original<typeof import('@/lib/arca/transport')>()),
  getTransport: () => transport,
}))

type Settled = { id: string; status: string; patch: Record<string, unknown> }
let settled: Settled[] = []
let reserves: Array<Record<string, unknown>> = []
let posRow: Record<string, unknown>
let claims = 0
let tickets: FakeTicketDb

function voucherJson(status: string, extra: Record<string, unknown> = {}) {
  return {
    id: VOUCHER,
    environment: 'homologacion',
    status,
    point_of_sale: 3,
    cbte_tipo: 6,
    number: 45,
    client_ref: CLIENT_REF,
    form: {},
    request: null,
    cae: null,
    cae_due: null,
    fch_proceso: null,
    observations: [],
    errors: [],
    document_id: null,
    related_voucher_id: null,
    total_cents: 3_100_000,
    issue_date: null,
    reason: null,
    created_at: '2026-11-28T12:00:00Z',
    updated_at: new Date().toISOString(),
    ...extra,
  }
}

const context = {
  tenant: {
    name: 'HUB! Coffee & Bar',
    slug: 'hub',
    timezone: 'America/Argentina/Cordoba',
    logo_url: null,
  },
  branch: { name: 'Alta Córdoba', address: 'Mariano Fragueiro 2151' },
  issuer: {
    legal_name: 'Hub bar SAS',
    cuit: '30712345671',
    iva_condition: 'responsable_inscripto',
    iibb_number: '280-1',
    activity_start_date: '2024-03-01',
    fiscal_address: null,
  },
  connection: { status: 'connected', represented_cuit: '30712345671', emission_enabled: false },
  credited: null,
  payment: {
    id: PAYMENT,
    method: 'debit',
    amount_cents: 3_100_000,
    surcharge_cents: 0,
    tip_cents: 0,
    item_ids: [],
    status: 'ok',
    created_at: '2026-11-28T12:00:00Z',
    created_by_name: 'Luz',
  },
  session: {
    id: SESSION,
    kind: 'table',
    alias: null,
    party_size: 2,
    table_label: '12',
    waiter: 'Luz',
  },
  bill: { subtotal_cents: 3_100_000, discount_cents: 0, deposit_cents: 0, due_cents: 3_100_000 },
  payments_ok: 1,
  lines: [
    {
      id: 'l1',
      name: 'Mojito',
      quantity: 2,
      unit_price_cents: 1_550_000,
      line_total_cents: 3_100_000,
      modifiers: [],
    },
  ],
  discounts: [],
}

function chain(result: unknown) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    lt: () => builder,
    delete: () => builder,
    maybeSingle: async () => ({ data: result, error: null }),
    // biome-ignore lint/suspicious/noThenProperty: imita el «await» del query builder de supabase-js
    then: (resolve: (value: unknown) => void) => resolve({ data: null, error: null }),
  }
  return builder
}

const service = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    switch (fn) {
      case 'pos_invoice_claim':
        claims += 1
        return { data: claims === 1 ? [{ ...posRow, status: 'emitting' }] : [], error: null }
      case 'pos_invoice_context':
        return { data: context, error: null }
      case 'acc_arca_voucher_reserve':
        reserves.push(args)
        return { data: { voucher_id: VOUCHER, client_ref: CLIENT_REF }, error: null }
      case 'acc_arca_voucher_update': {
        const patch = (args.p_patch ?? {}) as Record<string, unknown>
        if (args.p_to === 'authorized') {
          // Lo que hace la base: la factura del salón queda autorizada en la misma transacción.
          posRow = {
            ...posRow,
            status: 'authorized',
            number: 45,
            cae: patch.cae,
            cae_due: patch.cae_due,
            issued_on: '2026-11-28',
            authorized_at: new Date().toISOString(),
          }
        }
        return { data: voucherJson(String(args.p_to), patch), error: null }
      }
      case 'pos_invoice_settle':
        settled.push({
          id: String(args.p_id),
          status: String(args.p_status),
          patch: args.p_patch as Record<string, unknown>,
        })
        return { data: [], error: null }
      default:
        return tickets.rpc(fn, args)
    }
  },
  from: (table: string) => chain(table === 'pos_invoices' ? posRow : null),
}
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => service }))

const caeApproved = (number: number) => ({
  status: 200,
  body:
    '<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
    '<FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECAESolicitarResult><FeCabResp><Cuit>30712345671</Cuit>' +
    '<PtoVta>3</PtoVta><CbteTipo>6</CbteTipo><FchProceso>20261128120000</FchProceso><CantReg>1</CantReg><Resultado>A</Resultado>' +
    `<Reproceso>N</Reproceso></FeCabResp><FeDetResp><FECAEDetResponse><Concepto>1</Concepto><DocTipo>99</DocTipo><DocNro>0</DocNro><CbteDesde>${number}</CbteDesde>` +
    `<CbteHasta>${number}</CbteHasta><CbteFch>20261128</CbteFch><Resultado>A</Resultado><CAE>76412345678901</CAE><CAEFchVto>20261208</CAEFchVto>` +
    '</FECAEDetResponse></FeDetResp></FECAESolicitarResult></FECAESolicitarResponse></soap:Body></soap:Envelope>',
})

beforeEach(() => {
  process.env.META_TOKEN_KEY = SECRET
  broadcasts.length = 0
  settled = []
  reserves = []
  claims = 0
  posRow = {
    id: INVOICE,
    tenant_id: TENANT,
    branch_id: BRANCH,
    payment_id: PAYMENT,
    session_id: SESSION,
    kind: 'invoice',
    environment: 'homologacion',
    point_of_sale: 3,
    cbte_tipo: 6,
    amount_cents: 3_100_000,
    receiver: {},
    voucher_id: null,
    attempts: 1,
    print_wanted: true,
    status: 'pending',
  }
  tickets = new FakeTicketDb(() => new Date(), { privateKeyPem: 'x', certificatePem: 'y' })
  // Un ticket de WSFE vigente: no hace falta loguearse al WSAA.
  tickets.storeValid('homologacion', 'wsfe', 'dG9rZW4=', new Date(Date.now() + 6 * 60 * 60_000))
  transport = arcaTransport({
    'wsfe:FECompUltimoAutorizado': () => ultimoResponse(3, 6, 44),
    'wsfe:FECAESolicitar': () => caeApproved(45),
  })
})

describe('el servidor que factura el salón', () => {
  it('pide el CAE, cierra con el tique y lo manda a la comandera de la barra', async () => {
    const { processPosInvoices } = await import('@/lib/pos/invoice/worker')
    const result = await processPosInvoices({ ids: [INVOICE], budgetMs: 45_000 })
    expect(result).toMatchObject({ processed: 1, authorized: 1, failed: 0 })

    // La reserva va atada a la factura del salón, con su punto de venta y su monto.
    expect(reserves).toHaveLength(1)
    expect(reserves[0]).toMatchObject({
      p_point_of_sale: 3,
      p_cbte_tipo: 6,
      p_environment: 'homologacion',
    })
    expect((reserves[0]?.p_payload as Record<string, unknown>).pos_invoice_id).toBe(INVOICE)
    expect(
      ((reserves[0]?.p_payload as Record<string, unknown>).form as Record<string, unknown>).kind,
    ).toBe('pos')

    // ARCA: el último número del punto de venta 3 y un solo pedido de CAE.
    expect(transport.calls.filter((c) => c.method === 'FECAESolicitar')).toHaveLength(1)

    const done = settled.find((s) => s.status === 'authorized')
    expect(done?.id).toBe(INVOICE)
    const doc = done?.patch.print_doc as { title: string; lines: Array<{ kind: string }> }
    expect(doc.title).toBe('Factura B 0003-00000045')
    expect(doc.lines.some((l) => l.kind === 'qr')).toBe(true)

    expect(broadcasts).toHaveLength(1)
    expect(broadcasts[0]).toMatchObject({ branch: BRANCH, event: 'print' })
    expect(broadcasts[0]?.payload).toMatchObject({ kind: 'invoice', invoice_id: INVOICE })
  })

  it('una promo se factura con su nombre, sin las vueltas sin cargo', async () => {
    const use = '00000000-0000-4000-8000-0000000000a9'
    const part = (id: string, name: string, cents: number, over: Record<string, unknown> = {}) => ({
      id,
      name,
      quantity: 1,
      unit_price_cents: cents,
      line_total_cents: cents,
      modifiers: [],
      promo_use: use,
      promo_name: 'Lomito + fernet libre',
      promo_refill: false,
      promo_broken: false,
      ...over,
    })
    const plain = context.lines
    context.lines = [
      part('l1', 'Lomo del Chef', 2_000_000),
      part('l2', 'Branca y Cola', 1_100_000),
      part('l3', 'Branca y Cola', 0, { promo_refill: true }),
    ]
    try {
      const { processPosInvoices } = await import('@/lib/pos/invoice/worker')
      await processPosInvoices({ ids: [INVOICE], budgetMs: 45_000 })
    } finally {
      context.lines = plain
    }
    const doc = JSON.stringify(settled.find((s) => s.status === 'authorized')?.patch.print_doc)
    expect(doc).toContain('Lomito + fernet libre')
    expect(doc).not.toContain('Branca y Cola')
  })

  it('si ARCA no contesta el número, no emite nada y queda para reintentar', async () => {
    // Como lo tira el transporte de verdad cuando se corta la conexión.
    const { ArcaFault } = await import('@/lib/arca/soap')
    transport.routes['wsfe:FECompUltimoAutorizado'] = () => {
      throw new ArcaFault('network', 'ECONNRESET')
    }
    const { processPosInvoices } = await import('@/lib/pos/invoice/worker')
    const result = await processPosInvoices({ ids: [INVOICE], budgetMs: 45_000 })
    expect(result).toMatchObject({ processed: 1, authorized: 0 })
    expect(transport.calls.filter((c) => c.method === 'FECAESolicitar')).toHaveLength(0)
    expect(settled.at(-1)).toMatchObject({
      id: INVOICE,
      status: 'retry',
      patch: { error_key: 'arca_unavailable', error: 'ARCA no contestó. Se reintenta sola.' },
    })
    expect(broadcasts).toHaveLength(0)
  })

  it('el QR y la CUIT impresa son los de la conexión con ARCA, aunque los datos fiscales digan otra', async () => {
    const before = context.issuer.cuit
    context.issuer.cuit = '20123456786'
    try {
      const { processPosInvoices } = await import('@/lib/pos/invoice/worker')
      await processPosInvoices({ ids: [INVOICE], budgetMs: 45_000 })
      const done = settled.find((s) => s.status === 'authorized')
      const doc = done?.patch.print_doc as { lines: Array<{ kind: string; data?: string }> }
      const qr = doc.lines.find((l) => l.kind === 'qr')?.data ?? ''
      const p = decodeURIComponent(qr.slice(qr.indexOf('?p=') + 3))
      const payload = JSON.parse(Buffer.from(p, 'base64').toString('utf8')) as { cuit: number }
      expect(payload.cuit).toBe(30712345671)
      expect(JSON.stringify(doc)).toContain('30-71234567-1')
      expect(JSON.stringify(doc)).not.toContain('20-12345678-6')
    } finally {
      context.issuer.cuit = before
    }
  })

  it('sin la conexión lista, espera 10 minutos y lo dice', async () => {
    context.connection.status = 'error'
    try {
      const { processPosInvoices } = await import('@/lib/pos/invoice/worker')
      await processPosInvoices({ ids: [INVOICE], budgetMs: 45_000 })
      expect(settled.at(-1)).toMatchObject({
        status: 'retry',
        patch: { delay_seconds: 600, error_key: 'arca_not_connected' },
      })
      expect(reserves).toHaveLength(0)
    } finally {
      context.connection.status = 'connected'
    }
  })
})
