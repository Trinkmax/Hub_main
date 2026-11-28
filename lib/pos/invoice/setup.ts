import 'server-only'

import { accountingAllows } from '@/lib/accounting/access'
import { createClient } from '@/lib/supabase/server'
import type { TenantAccess } from '@/lib/tenant'
import type { PosEnvironment } from './model'

/**
 * Lo que muestra el panel «Factura electrónica» de los ajustes del punto de venta: si ARCA está conectado,
 * si están los datos que van en el tique, y el punto de venta de cada sucursal con cómo le fue hoy.
 *
 * Con la sesión de quien mira: un socio (acceso completo a Administración) ve y cambia todo; otro dueño ve
 * cómo está cada sucursal pero no la conexión (las tablas de ARCA son de Administración).
 */

export type ConnectionSummary = {
  readonly status: string
  readonly emissionEnabled: boolean
  readonly representedCuit: string | null
  readonly pointOfSale: number | null
  readonly certNotAfter: string | null
}

export type BranchInvoicing = {
  readonly id: string
  readonly name: string
  readonly address: string | null
  readonly enabled: boolean
  readonly environment: PosEnvironment
  readonly pointOfSale: number | null
  readonly autoPrint: boolean
  /** Lo de hoy (desde las 5 de la mañana): facturas emitidas, su total, en camino y con problemas. */
  readonly today: { authorized: number; totalCents: number; moving: number; failed: number }
}

export type InvoicingSetup = {
  /** Un socio: puede conectar ARCA y prender la facturación. */
  readonly canEdit: boolean
  /** Puede ver la conexión con ARCA (socio o contadora). */
  readonly canSeeConnection: boolean
  readonly connections: Readonly<Record<PosEnvironment, ConnectionSummary | null>>
  readonly issuer: {
    readonly legalName: string
    readonly cuit: string | null
    readonly ivaCondition: string
    readonly iibbNumber: string | null
    readonly activityStartDate: string | null
  } | null
  readonly branches: readonly BranchInvoicing[]
}

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : null
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && /^\d+$/.test(v)
      ? Number(v)
      : null

/** El comienzo del día de servicio (5 AM en Córdoba): lo de «hoy». */
export function serviceDayStart(now: Date, timeZone = 'America/Argentina/Cordoba'): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0')
  const hour = get('hour')
  // Córdoba es UTC−3 todo el año: las 5 de la mañana son las 8 UTC.
  const day = Date.UTC(get('year'), get('month') - 1, get('day'), 8)
  return new Date(hour < 5 ? day - 24 * 60 * 60_000 : day)
}

export async function getInvoicingSetup(access: TenantAccess): Promise<InvoicingSetup> {
  const supabase = await createClient()
  const tenantId = access.tenant.id
  const canSeeConnection = access.accounting.enabled && accountingAllows(access.accounting, 'read')
  const canEdit = access.accounting.enabled && accountingAllows(access.accounting, 'write')
  const since = serviceDayStart(new Date()).toISOString()

  const [branches, configs, today, connections, settings] = await Promise.all([
    supabase
      .from('branches')
      .select('id, name, address, active, position')
      .eq('tenant_id', tenantId)
      .eq('active', true)
      .order('position'),
    supabase
      .from('pos_invoicing')
      .select('branch_id, enabled, environment, point_of_sale, auto_print')
      .eq('tenant_id', tenantId),
    supabase
      .from('pos_invoices')
      .select('branch_id, status, kind, amount_cents, credited_by_id')
      .eq('tenant_id', tenantId)
      .gte('created_at', since)
      .limit(5000),
    canSeeConnection
      ? supabase
          .from('acc_arca_connections')
          .select(
            'environment, status, emission_enabled, represented_cuit, point_of_sale, cert_not_after',
          )
          .eq('tenant_id', tenantId)
      : Promise.resolve({ data: [], error: null }),
    canSeeConnection
      ? supabase
          .from('acc_settings')
          .select('legal_name, cuit, iva_condition, iibb_number, activity_start_date')
          .eq('tenant_id', tenantId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])

  const configByBranch = new Map<string, Rec>()
  for (const raw of (configs.data ?? []) as unknown[]) {
    const row = rec(raw)
    const id = str(row?.branch_id)
    if (row && id) configByBranch.set(id, row)
  }
  const stats = new Map<
    string,
    { authorized: number; totalCents: number; moving: number; failed: number }
  >()
  for (const raw of (today.data ?? []) as unknown[]) {
    const row = rec(raw)
    const id = str(row?.branch_id)
    if (!row || !id) continue
    const entry = stats.get(id) ?? { authorized: 0, totalCents: 0, moving: 0, failed: 0 }
    const status = row.status
    if (row.kind === 'invoice' && status === 'authorized' && row.credited_by_id === null) {
      entry.authorized += 1
      entry.totalCents += num(row.amount_cents) ?? 0
    } else if (status === 'pending' || status === 'emitting' || status === 'checking') {
      entry.moving += 1
    } else if (status === 'failed') {
      entry.failed += 1
    }
    stats.set(id, entry)
  }

  const conns: Record<PosEnvironment, ConnectionSummary | null> = {
    produccion: null,
    homologacion: null,
  }
  for (const raw of (connections.data ?? []) as unknown[]) {
    const row = rec(raw)
    const env = row?.environment
    if (!row || (env !== 'produccion' && env !== 'homologacion')) continue
    conns[env] = {
      status: str(row.status) ?? 'draft',
      emissionEnabled: row.emission_enabled === true,
      representedCuit: str(row.represented_cuit),
      pointOfSale: num(row.point_of_sale),
      certNotAfter: str(row.cert_not_after),
    }
  }
  const s = rec(settings.data)

  return {
    canEdit,
    canSeeConnection,
    connections: conns,
    issuer: s
      ? {
          legalName: str(s.legal_name) ?? access.tenant.name,
          cuit: str(s.cuit),
          ivaCondition: str(s.iva_condition) ?? 'responsable_inscripto',
          iibbNumber: str(s.iibb_number),
          activityStartDate: str(s.activity_start_date),
        }
      : null,
    branches: ((branches.data ?? []) as unknown[]).flatMap((raw) => {
      const row = rec(raw)
      const id = str(row?.id)
      if (!row || !id) return []
      const config = configByBranch.get(id)
      return [
        {
          id,
          name: str(row.name) ?? 'Sucursal',
          address: str(row.address),
          enabled: config?.enabled === true,
          environment: config?.environment === 'homologacion' ? 'homologacion' : 'produccion',
          pointOfSale: num(config?.point_of_sale),
          autoPrint: config?.auto_print !== false,
          today: stats.get(id) ?? { authorized: 0, totalCents: 0, moving: 0, failed: 0 },
        } satisfies BranchInvoicing,
      ]
    }),
  }
}
