import { after, NextResponse } from 'next/server'
import { z } from 'zod'
import { processPosInvoices, sweepPosInvoices } from '@/lib/pos/invoice/worker'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Pedir un CAE puede tardar (ARCA a veces contesta lento): la corrida tiene hasta 52 s.
export const maxDuration = 60

const bodySchema = z.object({ ids: z.array(z.uuid()).max(50).optional() })

/**
 * Las facturas del salón (migración `pos_facturacion`). La base pega acá con `Authorization: Bearer
 * ${CRON_SECRET}`:
 *   · con cada cobro «con factura», con las facturas recién creadas: `{ "ids": [...] }`;
 *   · cada minuto, desde su cron, solo si quedaron facturas para pedir: `{}` (barrida).
 * Contesta enseguida (la base no espera) y pide a ARCA después de responder (`after`). GET, con el mismo
 * secreto, es la barrida a mano (smoke).
 */
async function handle(request: Request) {
  const auth = request.headers.get('authorization')
  const expected = process.env.CRON_SECRET
  if (!expected || auth !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  let ids: string[] | null = null
  if (request.method === 'POST') {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (parsed.success && parsed.data.ids && parsed.data.ids.length > 0) ids = parsed.data.ids
  }

  after(async () => {
    try {
      if (ids) await processPosInvoices({ ids })
      else await sweepPosInvoices()
    } catch (e) {
      console.error('[cron.pos-invoices]', e instanceof Error ? e.name : 'error')
    }
  })
  return NextResponse.json({ ok: true, ids: ids?.length ?? 0 }, { status: 202 })
}

export const POST = handle
export const GET = handle
