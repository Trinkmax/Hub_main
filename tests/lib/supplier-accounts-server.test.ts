import { inflateRawSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Las dos puertas de «Cuenta corriente» que no son la pantalla: «Bajar Excel» (`/api/administracion/cuenta-corriente`) y
 * los movimientos que se piden al abrir un proveedor. Lo que se fija: quién entra, que una sucursal ajena no se cuela,
 * que una fecha que no puede ser no se pregunta, y que queda anotado quién bajó el archivo sin nombrar proveedores.
 */

const mocks = vi.hoisted(() => ({
  requireAccountingAccess: vi.fn(),
  authorizeAccounting: vi.fn(),
  getBranchScope: vi.fn(),
  getSupplierAccounts: vi.fn(),
  logAudit: vi.fn(),
}))
vi.mock('@/lib/accounting/access', async (actual) => ({
  ...(await actual<typeof import('@/lib/accounting/access')>()),
  requireAccountingAccess: mocks.requireAccountingAccess,
  authorizeAccounting: mocks.authorizeAccounting,
}))
vi.mock('@/lib/branches/scope', () => ({ getBranchScope: mocks.getBranchScope }))
vi.mock('@/lib/accounting/queries/supplier-accounts', () => ({
  getSupplierAccounts: mocks.getSupplierAccounts,
}))
vi.mock('@/lib/audit', () => ({ logAudit: mocks.logAudit }))

import { loadSupplierMovements } from '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_lib/actions'
import { GET } from '@/app/api/administracion/cuenta-corriente/route'
import { AccountingForbiddenError } from '@/lib/accounting/access'
import { AccQueryError } from '@/lib/accounting/queries/shared'
import { todayInCordoba } from '@/lib/dates/zone'
import { readWorkbookSheet } from '@/lib/imports/xlsx'
import { UnauthenticatedError } from '@/lib/tenant'
import { ALTA_ID, accountsOf, CERRO_ID, sampleSuppliers } from './_supplier-accounts'

const TENANT = '00000000-0000-4000-8000-000000000001'
const HASTA = '2026-12-31'
const branches = [
  { id: ALTA_ID, name: 'Alta Córdoba', slug: 'alta-cordoba' },
  { id: CERRO_ID, name: 'Cerro', slug: 'cerro' },
]

beforeEach(() => {
  vi.clearAllMocks()
  // «Hoy» fijo: que la prueba diga lo mismo dentro de un año.
  vi.useFakeTimers({ now: new Date('2026-12-31T17:43:00Z'), toFake: ['Date'] })
  mocks.requireAccountingAccess.mockResolvedValue({
    tenant: { id: TENANT, name: 'Bar de prueba', slug: 'hub' },
    user: { id: 'u1' },
  })
  mocks.authorizeAccounting.mockResolvedValue({ ok: true, tenantId: TENANT })
  mocks.getBranchScope.mockResolvedValue({ branches, unrestricted: true })
  mocks.getSupplierAccounts.mockResolvedValue(accountsOf(sampleSuppliers()))
  return () => vi.useRealTimers()
})

const download = (params: Record<string, string>) =>
  GET(
    new Request(
      `https://bar.test/api/administracion/cuenta-corriente?${new URLSearchParams(params)}`,
    ),
  )

describe('«Bajar Excel»', () => {
  it('un libro con el nombre que dice hasta cuándo, sin guardarse en ningún caché', async () => {
    expect(todayInCordoba()).toBe(HASTA)
    const response = await download({ slug: 'hub', hasta: HASTA })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="cuenta-corriente-proveedores-hub-2026-12-31.xlsx"',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    const read = await readWorkbookSheet(
      new Uint8Array(await response.arrayBuffer()),
      async (data) => new Uint8Array(inflateRawSync(data)),
    )
    expect(read.name).toBe('Saldos al 31-12-2026')
    expect(mocks.requireAccountingAccess).toHaveBeenCalledWith('hub', 'read')
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(TENANT, {
      to: HASTA,
      from: null,
      branchId: null,
      movements: true,
    })
  })

  it('con «desde» y una sucursal, la cuenta y el nombre son de eso', async () => {
    const response = await download({
      slug: 'hub',
      hasta: HASTA,
      desde: '2026-12-01',
      branch: CERRO_ID,
    })
    expect(response.headers.get('content-disposition')).toContain(
      'proveedores-hub-cerro-2026-12-01_2026-12-31.xlsx',
    )
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ from: '2026-12-01', branchId: CERRO_ID }),
    )
  })

  it('queda anotado quién lo bajó, sin decir de qué proveedores', async () => {
    await download({ slug: 'hub', hasta: HASTA })
    expect(mocks.logAudit).toHaveBeenCalledTimes(1)
    const entry = mocks.logAudit.mock.calls[0]?.[0]
    expect(entry).toMatchObject({ tenantId: TENANT, userId: 'u1', action: 'acc_export.downloaded' })
    expect(JSON.stringify(entry)).not.toMatch(/Norte|López|Taxi/)
  })

  it.each([
    ['sin bar', { hasta: HASTA }, 400],
    ['sin fecha', { slug: 'hub' }, 400],
    ['una fecha que no existe', { slug: 'hub', hasta: '2026-02-31' }, 400],
    ['una que no llegó', { slug: 'hub', hasta: '2027-01-01' }, 400],
    ['al revés', { slug: 'hub', hasta: '2026-11-01', desde: '2026-11-02' }, 400],
    ['una sucursal que no es de acá', { slug: 'hub', hasta: HASTA, branch: TENANT }, 403],
  ])('no se arma con %s', async (_name, params, status) => {
    const response = await download(params as Record<string, string>)
    expect(response.status).toBe(status)
    expect(typeof (await response.json()).message).toBe('string')
    expect(mocks.getSupplierAccounts).not.toHaveBeenCalled()
    expect(mocks.logAudit).not.toHaveBeenCalled()
  })

  it('quien ve una sola sucursal baja la suya; quien no ve ninguna, nada', async () => {
    mocks.getBranchScope.mockResolvedValue({ branches: branches.slice(1), unrestricted: false })
    await download({ slug: 'hub', hasta: HASTA })
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ branchId: CERRO_ID }),
    )
    mocks.getSupplierAccounts.mockClear()
    mocks.getBranchScope.mockResolvedValue({ branches: [], unrestricted: false })
    expect((await download({ slug: 'hub', hasta: HASTA })).status).toBe(403)
    expect(mocks.getSupplierAccounts).not.toHaveBeenCalled()
  })

  it('sin nada cargado hasta esa fecha, lo dice en vez de bajar un libro vacío', async () => {
    mocks.getSupplierAccounts.mockResolvedValue(accountsOf([]))
    expect((await download({ slug: 'hub', hasta: '2026-10-01' })).status).toBe(404)
  })

  it('cada problema con su respuesta, y nunca el detalle de la base', async () => {
    mocks.requireAccountingAccess.mockRejectedValueOnce(new UnauthenticatedError())
    expect((await download({ slug: 'hub', hasta: HASTA })).status).toBe(401)
    mocks.requireAccountingAccess.mockRejectedValueOnce(new AccountingForbiddenError())
    expect((await download({ slug: 'hub', hasta: HASTA })).status).toBe(403)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.getSupplierAccounts.mockRejectedValueOnce(new Error('relation acc_x of Norte SRL'))
    const response = await download({ slug: 'hub', hasta: HASTA })
    expect(response.status).toBe(500)
    expect(JSON.stringify([await response.json(), log.mock.calls])).not.toContain('Norte')
    log.mockRestore()
  })
})

describe('los movimientos de un proveedor', () => {
  const [norte] = sampleSuppliers()
  if (!norte) throw new Error('falta')
  const ask = (over: Partial<Parameters<typeof loadSupplierMovements>[0]> = {}) =>
    loadSupplierMovements({ slug: 'hub', supplierId: norte.id, to: HASTA, from: null, ...over })

  it('los de ese, con lo que venía de antes', async () => {
    const [since] = sampleSuppliers('2026-12-01')
    if (!since) throw new Error('falta')
    mocks.getSupplierAccounts.mockResolvedValue(accountsOf([since]))
    const result = await ask({ from: '2026-12-01' })
    expect(result).toEqual({
      ok: true,
      data: { startCents: 700_000_50, movements: since.movements, spot: [] },
    })
    expect(mocks.authorizeAccounting).toHaveBeenCalledWith('hub', 'read')
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ partyId: norte.id, movements: true, from: '2026-12-01' }),
    )
  })

  it('la sucursal que manda el navegador se recorta a las que la persona ve', async () => {
    mocks.getBranchScope.mockResolvedValue({ branches: branches.slice(1), unrestricted: false })
    await ask({ branch: { ids: null } })
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ branchId: CERRO_ID }),
    )
    mocks.getSupplierAccounts.mockClear()
    expect(await ask({ branch: { ids: [ALTA_ID] } })).toEqual({
      ok: true,
      data: { startCents: 0, movements: [], spot: [] },
    })
    expect(mocks.getSupplierAccounts).not.toHaveBeenCalled()
  })

  it('sin permiso, o con algo mal formado, no pregunta', async () => {
    mocks.authorizeAccounting.mockResolvedValue({
      ok: false,
      state: { message: 'No tenés acceso.' },
    })
    expect(await ask()).toEqual({ ok: false, message: 'No tenés acceso.' })
    expect((await ask({ to: 'ayer' })).ok).toBe(false)
    expect((await ask({ supplierId: 'el de siempre' })).ok).toBe(false)
    expect(mocks.getSupplierAccounts).not.toHaveBeenCalled()
  })

  it('si la base no contesta, un mensaje para probar de nuevo', async () => {
    mocks.getSupplierAccounts.mockRejectedValueOnce(
      new AccQueryError('cuenta', 'invalid', 'Elegí otra fecha.', 'invalid_input'),
    )
    expect(await ask()).toEqual({ ok: false, message: 'Elegí otra fecha.' })
  })
})
