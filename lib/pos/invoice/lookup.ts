import 'server-only'

import { ARCA_SERVICE, type ArcaEnvironment } from '@/lib/arca/endpoints'
import { padronCacheRow } from '@/lib/arca/padron'
import {
  type ArcaConnectionRow,
  CONNECTION_COLUMNS,
  lookupConnection,
  parseConnectionRow,
} from '@/lib/arca/queries'
import { secretsKey } from '@/lib/arca/secrets'
import { arcaDeadline, createArcaSession, isTicketRejection } from '@/lib/arca/session'
import { rpcOf } from '@/lib/arca/store'
import { getTransport } from '@/lib/arca/transport'
import { padronDataFromRow } from '@/lib/arca/views'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * «¿A nombre de quién?» en la cuenta: la constancia de una CUIT para hacerle Factura A (nombre, condición frente
 * al IVA y domicilio), de la caché del bar o de ARCA.
 *
 * EXCEPCIÓN a «service_role solo en webhooks y cron» (como la cuenta por la comandera y el ingreso con PIN):
 * quien cobra (cajero, mozo) no tiene acceso a Administración, y las funciones de ARCA solo dejan pasar a un
 * socio o al servidor. Quien llama (`lookupInvoiceCuit` en `actions.ts`) ya pasó por la sesión, el rol del
 * salón y el bar; acá solo se usa el bar de esa sesión. Lo que vuelve es el dato público de la constancia de
 * inscripción (el mismo que muestra ARCA a cualquiera en su página), nunca nada del certificado.
 *
 * Nunca se loguea la CUIT ni el nombre.
 */

const DAY_MS = 24 * 60 * 60_000
/** La constancia guardada sirve 30 días (la de una CUIT que no existe, 1). */
const FRESH_FOUND_MS = 30 * DAY_MS
const FRESH_MISSING_MS = DAY_MS
const LOOKUP_BUDGET_MS = 25_000

export type SalonCuitLookup =
  | {
      readonly ok: true
      readonly cuit: string
      readonly name: string
      /** Condición frente al IVA para WSFE; `null` = ARCA no la deja clara (hay que elegirla). */
      readonly condicion: number | null
      readonly address: string | null
      readonly active: boolean
      readonly testData: boolean
    }
  | {
      readonly ok: false
      readonly code: 'not_connected' | 'not_found' | 'unavailable' | 'error'
      readonly message: string
    }

async function connectionFor(tenantId: string): Promise<ArcaConnectionRow | null> {
  const db = createServiceClient()
  const { data, error } = await db
    .from('acc_arca_connections')
    .select(CONNECTION_COLUMNS)
    .eq('tenant_id', tenantId)
    .limit(2)
  if (error) throw new Error(`acc_arca_connections ${error.code ?? 'error'}`)
  const rows: Record<ArcaEnvironment, ArcaConnectionRow | null> = {
    produccion: null,
    homologacion: null,
  }
  for (const raw of (data ?? []) as unknown[]) {
    const row = parseConnectionRow(raw)
    if (row) rows[row.environment] = row
  }
  return lookupConnection(rows)
}

function fromData(
  cuit: string,
  data: unknown,
  environment: ArcaEnvironment,
  fetchedAt: string,
): SalonCuitLookup {
  const parsed = padronDataFromRow({
    cuit,
    data,
    environment,
    fetchedAt,
    source: 'cache',
    purpose: 'customer',
  })
  if (!parsed) return { ok: false, code: 'error', message: 'No se pudo leer lo que contestó ARCA.' }
  const address =
    [parsed.address, parsed.locality, parsed.province].filter(Boolean).join(', ') || null
  return {
    ok: true,
    cuit,
    name: parsed.name,
    condicion: parsed.condicionIvaReceptorId,
    address,
    active: parsed.active,
    testData: parsed.testData,
  }
}

/** La constancia de una CUIT ya validada (11 dígitos) para el bar `tenantId`. Nunca tira. */
export async function lookupSalonCuit(tenantId: string, cuit: string): Promise<SalonCuitLookup> {
  try {
    const conn = await connectionFor(tenantId)
    if (!conn) {
      return {
        ok: false,
        code: 'not_connected',
        message: 'Sin la conexión con ARCA no se puede buscar la CUIT: elegí la condición a mano.',
      }
    }
    const db = createServiceClient()
    const { data: cached } = await db
      .from('acc_arca_padron_cache')
      .select('found, data, fetched_at')
      .eq('tenant_id', tenantId)
      .eq('environment', conn.environment)
      .eq('cuit', cuit)
      .maybeSingle()
    const fetchedAt = typeof cached?.fetched_at === 'string' ? cached.fetched_at : null
    const age = fetchedAt ? Date.now() - Date.parse(fetchedAt) : Number.POSITIVE_INFINITY
    if (
      cached &&
      fetchedAt &&
      age >= 0 &&
      age < (cached.found ? FRESH_FOUND_MS : FRESH_MISSING_MS)
    ) {
      if (!cached.found)
        return {
          ok: false,
          code: 'not_found',
          message: 'ARCA no tiene esa CUIT. Revisá los números.',
        }
      return fromData(cuit, cached.data, conn.environment, fetchedAt)
    }

    const session = createArcaSession({
      rpc: rpcOf(db),
      tenantId,
      environment: conn.environment,
      representedCuit: conn.representedCuit,
      secretKey: secretsKey(),
      transport: getTransport(),
      deadline: arcaDeadline(LOOKUP_BUDGET_MS),
    })
    let lookup: Awaited<ReturnType<typeof session.padron.getPersona>>
    try {
      lookup = await session.padron.getPersona(cuit)
    } catch (e) {
      if (isTicketRejection(e)) await session.dropTicket(ARCA_SERVICE.padron)
      return {
        ok: false,
        code: 'unavailable',
        message: 'ARCA no contestó. Elegí la condición a mano o probá en un rato.',
      }
    }
    const row = padronCacheRow(lookup, cuit)
    const { error: putError } = await db.rpc('acc_arca_padron_cache_put', {
      p_tenant_id: tenantId,
      p_environment: conn.environment,
      p_rows: [row],
    })
    if (putError) console.error('[pos.invoice.lookup] cache', putError.code ?? 'error')
    if (!lookup.found)
      return {
        ok: false,
        code: 'not_found',
        message: 'ARCA no tiene esa CUIT. Revisá los números.',
      }
    return fromData(cuit, row.data, conn.environment, new Date().toISOString())
  } catch (e) {
    console.error('[pos.invoice.lookup]', e instanceof Error ? e.name : 'error')
    return {
      ok: false,
      code: 'error',
      message: 'No se pudo buscar la CUIT. Elegí la condición a mano.',
    }
  }
}
