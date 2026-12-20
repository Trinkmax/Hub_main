/**
 * El Resumen de Administración por sucursal (entrega 2), lo que se le pide a la base: cada informe va con la
 * sucursal que se mira (`p_branch_id`) y lo de la empresa no; mirando «Todas» no se manda sucursal y, para partir
 * los números del panel, se pide lo de cada una. También lo nuevo que trae la base: el aviso de cierres de cada
 * sucursal y los avisos del cierre de mes con la sucursal de cada cosa. Con la base simulada (sin red).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

import { loadHome } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/home-data'
import { accBranchView } from '@/lib/accounting/branch'
import { getCloseChecklist } from '@/lib/accounting/queries/periods'
import { getSummary } from '@/lib/accounting/queries/summary'
import type { BranchRef, BranchScope } from '@/lib/branches/types'
import { createClient } from '@/lib/supabase/server'

const TENANT = '00000000-0000-4000-8000-0000000000aa'
const AC_ID = '6011ae59-1a30-4119-a45b-4152b1ba10ed'
const CERRO_ID = '6380c468-cf88-495c-a0f3-85e42279a355'
const TODAY = '2026-11-25'

const branch = (id: string, name: string, slug: string, isDefault: boolean): BranchRef => ({
  id,
  name,
  shortName: null,
  slug,
  color: isDefault ? '#2f5d50' : '#a8452d',
  address: null,
  position: isDefault ? 0 : 1,
  isDefault,
  openedOn: null,
  seatCapacity: null,
})
const AC = branch(AC_ID, 'Alta Córdoba', 'alta-cordoba', true)
const CERRO = branch(CERRO_ID, 'Cerro', 'cerro', false)

/** Un dueño mirando una sucursal (o «Todas» con `current: null`). */
function scopeOf(current: BranchRef | null): BranchScope {
  const branches = [AC, CERRO]
  return {
    branches,
    current,
    isAll: current === null,
    ids: current ? [current.id] : branches.map((b) => b.id),
    unrestricted: true,
    multi: true,
    canAll: true,
    needsChoice: false,
    device: current,
    source: 'cookie',
  }
}

type RpcResult = { data: unknown; error: unknown }
const rpc = vi.fn<(fn: string, args: Record<string, unknown>) => Promise<RpcResult>>()
type TableCall = { table: string; eq: Record<string, unknown>; in: Record<string, unknown> }
const tables: TableCall[] = []

/** Cualquier lectura de una tabla: anota los filtros y no trae filas. */
function table(name: string) {
  const call: TableCall = { table: name, eq: {}, in: {} }
  tables.push(call)
  const chain: Record<string, unknown> = {}
  for (const method of ['select', 'is', 'neq', 'order', 'limit', 'gte', 'lte', 'range']) {
    chain[method] = () => chain
  }
  chain.eq = (column: string, value: unknown) => {
    call.eq[column] = value
    return chain
  }
  chain.in = (column: string, values: unknown) => {
    call.in[column] = values
    return chain
  }
  chain.maybeSingle = () => Promise.resolve({ data: null, error: null })
  // biome-ignore lint/suspicious/noThenProperty: imita la promesa de PostgREST (`await query`)
  chain.then = (resolve: (value: { data: unknown[]; error: null; count: number }) => unknown) =>
    resolve({ data: [], error: null, count: 0 })
  return chain
}

beforeEach(() => {
  rpc.mockReset()
  rpc.mockResolvedValue({ data: null, error: null })
  tables.length = 0
  vi.mocked(createClient).mockResolvedValue({ rpc, from: table } as never)
})

/** Los parámetros con que se pidió cada informe, en orden. */
const callsOf = (fn: string) =>
  rpc.mock.calls.filter(([name]) => name === fn).map(([, args]) => args)

async function settleHome(data: ReturnType<typeof loadHome>) {
  await Promise.all([
    data.summary,
    data.settings,
    data.projection,
    data.recurring,
    data.payments,
    data.payroll,
    data.weekPlan,
    data.onboarding,
    data.integration,
    data.agenda,
    data.splits,
  ])
}

const home = (current: BranchRef | null) =>
  loadHome({
    tenantId: TENANT,
    tenantSlug: 'hub',
    today: TODAY,
    serviceDay: TODAY,
    canWrite: true,
    pos: false,
    books: false,
    branch: accBranchView(scopeOf(current)),
  })

describe('el Resumen pide lo de la sucursal que se mira', () => {
  it('mirando el Cerro, cada informe va con el Cerro y las tablas se filtran por él', async () => {
    await settleHome(home(CERRO))
    for (const fn of [
      'acc_report_summary',
      'acc_report_sales_projection',
      'acc_report_recurring_status',
      'acc_report_payroll',
      'acc_report_week_plan',
    ]) {
      expect(callsOf(fn), fn).toHaveLength(1)
      expect(callsOf(fn)[0], fn).toMatchObject({ p_tenant_id: TENANT, p_branch_id: CERRO_ID })
    }
    expect(callsOf('acc_report_summary')[0]).toMatchObject({ p_as_of: TODAY })
    expect(tables.find((call) => call.table === 'acc_recurring_expenses')?.eq.branch_id).toBe(
      CERRO_ID,
    )
    // Una sola sucursal: no hay números que partir.
    expect(callsOf('acc_report_party_balances')).toHaveLength(0)
  })

  it('lo de la empresa es igual en cualquier sucursal: la guía no lleva sucursal', async () => {
    await settleHome(home(CERRO))
    expect(callsOf('acc_report_onboarding')).toEqual([{ p_tenant_id: TENANT }])
  })

  it('en «Todas» no se manda sucursal (todo el bar) y se pide lo de cada una para partir los números', async () => {
    const data = home(null)
    await settleHome(data)
    expect(callsOf('acc_report_summary')).toHaveLength(1)
    expect(callsOf('acc_report_summary')[0]).not.toHaveProperty('p_branch_id')
    expect(callsOf('acc_report_week_plan')[0]).not.toHaveProperty('p_branch_id')
    expect(tables.find((call) => call.table === 'acc_recurring_expenses')?.eq).not.toHaveProperty(
      'branch_id',
    )
    // Lo que se les debe a los proveedores y lo vendido, de a una sucursal.
    expect(callsOf('acc_report_party_balances').map((args) => args.p_branch_id)).toEqual([
      AC_ID,
      CERRO_ID,
    ])
    expect(callsOf('acc_report_party_balances')[0]).toMatchObject({
      p_group: 'payables',
      p_as_of: TODAY,
    })
    expect(callsOf('acc_report_sales_projection').map((args) => args.p_branch_id ?? null)).toEqual([
      null,
      AC_ID,
      CERRO_ID,
    ])
    // Sin nada que partir (la base simulada no trae nada), ningún número lleva barrita.
    expect(await data.splits).toEqual({})
  })

  it('sin sucursal (Tex), todo el bar como siempre y sin partir nada', async () => {
    const data = loadHome({
      tenantId: TENANT,
      tenantSlug: 'hub',
      today: TODAY,
      serviceDay: TODAY,
      canWrite: true,
      pos: false,
      books: false,
    })
    await settleHome(data)
    expect(callsOf('acc_report_summary')[0]).not.toHaveProperty('p_branch_id')
    expect(callsOf('acc_report_party_balances')).toHaveLength(0)
    expect(await data.splits).toBeNull()
  })
})

describe('acc_report_summary por sucursal', () => {
  it('con sucursal manda `p_branch_id`; sin ella, lo de siempre', async () => {
    await getSummary(TENANT, { asOf: TODAY }, CERRO_ID)
    await getSummary(TENANT, { asOf: TODAY })
    expect(callsOf('acc_report_summary')).toEqual([
      { p_tenant_id: TENANT, p_as_of: TODAY, p_branch_id: CERRO_ID },
      { p_tenant_id: TENANT, p_as_of: TODAY },
    ])
  })

  it('el aviso de cierres dice de qué sucursal es; las cajas, la suya', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        treasuries: [
          { id: 'caja', name: 'Caja Efectivo', kind: 'cash', balance_cents: 100, branch_id: AC_ID },
          { id: 'mp', name: 'Mercado Pago', kind: 'wallet', balance_cents: 200, branch_id: null },
        ],
        attention: [
          {
            kind: 'missing_daily_close',
            date: '2026-11-20',
            count: 3,
            branch_id: CERRO_ID,
            branch_name: 'Cerro',
          },
          { kind: 'missing_daily_close', date: '2026-11-24', count: 1, branch_id: AC_ID },
          { kind: 'month_ready', label: 'Octubre 2026' },
        ],
      },
      error: null,
    })
    const summary = await getSummary(TENANT, { asOf: TODAY })
    expect(summary.treasuries[0]?.branchId).toBe(AC_ID)
    // Una caja de todo el bar no trae la clave: queda como siempre.
    expect(summary.treasuries[1]).not.toHaveProperty('branchId')
    expect(summary.attention[0]).toMatchObject({
      kind: 'missing_daily_close',
      count: 3,
      date: '2026-11-20',
      branchId: CERRO_ID,
      branchName: 'Cerro',
    })
    expect(summary.attention[1]).toMatchObject({ branchId: AC_ID, branchName: null })
    // Lo de la empresa no dice sucursal.
    expect(summary.attention[2]).not.toHaveProperty('branchId')
  })
})

describe('el cierre de mes es de la empresa, con lo de cada sucursal', () => {
  const CHECKLIST = {
    month: '2026-10-01',
    status: 'open',
    can_close: true,
    blockers: [],
    warnings: [
      {
        key: 'missing_daily_closes',
        count: 3,
        dates: ['2026-10-03', '2026-10-04', '2026-10-11'],
        branches: [
          { branch_id: CERRO_ID, name: 'Cerro', count: 2, dates: ['2026-10-03', '2026-10-04'] },
          { branch_id: AC_ID, name: 'Alta Córdoba', count: 1, dates: ['2026-10-11'] },
        ],
      },
      {
        key: 'treasuries_not_reconciled',
        count: 2,
        treasuries: [
          { treasury_id: 't1', name: 'Caja Efectivo', branch_id: AC_ID },
          { treasury_id: 't2', name: 'Mercado Pago', branch_id: null },
        ],
      },
    ],
    info: [],
  }

  it('la misma llamada de siempre (sin sucursal) y los avisos dicen lo de cada una', async () => {
    rpc.mockResolvedValueOnce({ data: CHECKLIST, error: null })
    const list = await getCloseChecklist(TENANT, '2026-10', { branches: [AC, CERRO] })
    expect(callsOf('acc_report_close_checklist')).toEqual([
      { p_tenant_id: TENANT, p_month: '2026-10-01' },
    ])
    expect(list.warnings.map((w) => w.label)).toEqual([
      'Faltan 3 cierres del día: 2 en el Cerro (el primero, del 03/10) y 1 en Alta Córdoba (el del 11/10).',
      'Sin contar en el mes: Caja Efectivo (Alta Córdoba) y Mercado Pago.',
    ])
    // El detalle sigue llegando tal cual, para quien quiera mostrar más.
    expect(list.warnings[0]?.detail.branches).toHaveLength(2)
  })

  it('sin las sucursales del bar, las cajas van como siempre; los cierres igual se dicen por sucursal', async () => {
    rpc.mockResolvedValueOnce({ data: CHECKLIST, error: null })
    const list = await getCloseChecklist(TENANT, '2026-10')
    expect(list.warnings.map((w) => w.label)).toEqual([
      'Faltan 3 cierres del día: 2 en el Cerro (el primero, del 03/10) y 1 en Alta Córdoba (el del 11/10).',
      'Sin contar en el mes: Caja Efectivo y Mercado Pago.',
    ])
  })
})
