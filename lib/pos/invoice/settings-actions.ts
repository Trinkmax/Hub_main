'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { authorizeAccounting } from '@/lib/accounting/access'
import { ARCA_SERVICE } from '@/lib/arca/endpoints'
import { describeArcaError } from '@/lib/arca/errors'
import { loadArcaConnectionRow } from '@/lib/arca/queries'
import {
  arcaDeadline,
  isArcaCooldownError,
  isTicketRejection,
  openArcaSession,
} from '@/lib/arca/session'
import { pointOfSaleStatus } from '@/lib/arca/wsfe'
import { createClient } from '@/lib/supabase/server'

/**
 * El panel «Factura electrónica» de los ajustes del punto de venta: qué punto de venta usa cada sucursal y si
 * factura sola. Lo cambia un socio (acceso completo a Administración): es lo mismo que conectar ARCA.
 */

type Result<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true; data: T })
  | { ok: false; message: string }

const MESSAGES: Readonly<Record<string, string>> = {
  arca_not_connected: 'Primero hay que conectar ARCA (paso 1).',
  arca_emission_disabled: 'La facturación con ARCA está apagada. Prendela y volvé a probar.',
  pos_invoicing_no_point: 'Elegí el punto de venta de esta sucursal.',
  pos_invoicing_point_taken: 'Ese punto de venta ya lo usa otra sucursal: cada una tiene el suyo.',
  invalid_payload: 'Revisá el número del punto de venta.',
  forbidden: 'Esto lo cambia un socio con acceso completo a Administración.',
}

function messageOf(error: { message?: string | null } | null): string {
  const text = error?.message ?? ''
  const key = Object.keys(MESSAGES).find((k) => text.includes(k))
  return key ? (MESSAGES[key] as string) : 'No se pudo guardar. Probá de nuevo.'
}

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    environment: z.enum(['produccion', 'homologacion']).optional(),
    pointOfSale: z.number().int().min(1).max(99998).nullable().optional(),
    autoPrint: z.boolean().optional(),
  })
  .strict()

/** Guardar cómo factura una sucursal (punto de venta, si factura sola, si sale sola por la barra). */
export async function saveBranchInvoicing(
  slug: string,
  branchId: string,
  raw: z.input<typeof patchSchema>,
): Promise<Result> {
  const auth = await authorizeAccounting(slug, 'write')
  if (!auth.ok) return { ok: false, message: auth.state.message }
  if (!z.uuid().safeParse(branchId).success) return { ok: false, message: 'Elegí una sucursal.' }
  const parsed = patchSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, message: 'Revisá los datos.' }
  const v = parsed.data
  const patch: Record<string, unknown> = {}
  if (v.enabled !== undefined) patch.enabled = v.enabled
  if (v.environment !== undefined) patch.environment = v.environment
  if (v.pointOfSale !== undefined) patch.point_of_sale = v.pointOfSale
  if (v.autoPrint !== undefined) patch.auto_print = v.autoPrint
  const supabase = await createClient()
  const { error } = await supabase.rpc('pos_invoicing_save', {
    p_branch_id: branchId,
    p_patch: patch,
  })
  if (error) {
    if (!Object.keys(MESSAGES).some((k) => (error.message ?? '').includes(k))) {
      console.error('[pos.invoicing.save]', error.code ?? 'error')
    }
    return { ok: false, message: messageOf(error) }
  }
  revalidatePath(`/${slug}/local/sucursales`)
  return { ok: true }
}

export type ArcaPointOfSale = {
  readonly number: number
  /** Se puede usar para facturar con la plataforma (web services, CAE, sin bloquear ni dar de baja). */
  readonly usable: boolean
  /** Por qué no, en palabras. */
  readonly note: string | null
}

const POINT_NOTE: Readonly<Record<string, string | null>> = {
  ok: null,
  blocked: 'Bloqueado en ARCA',
  dropped: 'Dado de baja',
  caea: 'Es de CAEA (no sirve)',
  missing: 'No es de web services',
}

/** Los puntos de venta que la SAS tiene en ARCA para facturar con la plataforma («RECE / web services»). */
export async function listArcaPointsOfSale(
  slug: string,
  environment: 'produccion' | 'homologacion' = 'produccion',
): Promise<Result<{ points: ArcaPointOfSale[] }>> {
  const auth = await authorizeAccounting(slug, 'write')
  if (!auth.ok) return { ok: false, message: auth.state.message }
  try {
    const conn = await loadArcaConnectionRow(auth.tenantId, environment)
    if (!conn || (conn.status !== 'connected' && conn.status !== 'error')) {
      return { ok: false, message: MESSAGES.arca_not_connected as string }
    }
    const session = await openArcaSession({
      tenantId: auth.tenantId,
      environment,
      representedCuit: conn.representedCuit,
      deadline: arcaDeadline(25_000),
    })
    let items: Awaited<ReturnType<typeof session.wsfe.ptosVenta>>
    try {
      items = await session.wsfe.ptosVenta()
    } catch (e) {
      if (isTicketRejection(e)) await session.dropTicket(ARCA_SERVICE.wsfe)
      // Que ARCA no conteste se arregla esperando; un certificado o un permiso, en la conexión.
      const view = describeArcaError(e, { environment })
      return {
        ok: false,
        message:
          isArcaCooldownError(e) || view.retry === 'after_fix'
            ? `${view.title}. Se arregla en Administración › ARCA; mientras, escribí el número a mano.`
            : 'ARCA no contestó. Escribí el número a mano o probá en un rato.',
      }
    }
    const points = items
      .map((item) => {
        const status = pointOfSaleStatus(items, item.nro)
        return { number: item.nro, usable: status === 'ok', note: POINT_NOTE[status] ?? null }
      })
      .sort((a, b) => Number(b.usable) - Number(a.usable) || a.number - b.number)
    return { ok: true, data: { points } }
  } catch (e) {
    console.error('[pos.invoicing.points]', e instanceof Error ? e.name : 'error')
    return { ok: false, message: 'No se pudieron buscar. Escribí el número a mano.' }
  }
}
