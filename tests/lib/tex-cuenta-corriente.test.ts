import { beforeEach, describe, expect, it, vi } from 'vitest'

// `ver_cuenta_corriente`: lo que Tex y Claude contestan cuando les preguntan cuánto se le debía a los proveedores a una
// fecha y cómo se llega. Un pedido del bar (31/12/2026): «la IA no me lo da, solo me dio los saldos».

const mocks = vi.hoisted(() => ({ getSupplierAccounts: vi.fn(), searchParties: vi.fn() }))
vi.mock('@/lib/accounting/queries/supplier-accounts', async (actual) => ({
  ...(await actual<typeof import('@/lib/accounting/queries/supplier-accounts')>()),
  getSupplierAccounts: mocks.getSupplierAccounts,
}))
vi.mock('@/lib/accounting/queries/parties', async (actual) => ({
  ...(await actual<typeof import('@/lib/accounting/queries/parties')>()),
  searchParties: mocks.searchParties,
}))

import {
  cuentaCorrienteReadTools,
  supplierAccountData,
  supplierAccountsData,
} from '@/lib/tex/tools/read/cuenta-corriente'
import { bookWordsIn } from './_books-words'
import {
  accountsOf,
  CERRO_ID,
  movement,
  sampleSuppliers,
  spot,
  supplier,
} from './_supplier-accounts'
import { asError, runTool, TEX_CTX } from './tex-actions-kit'
import { ALTA, CERRO, viewing, viewingAll } from './tex-branch-kit'

const plain = (value: unknown) =>
  JSON.parse(JSON.stringify(value).replaceAll(String.fromCharCode(160), ' '))

const ctx = { ...TEX_CTX, today: '2026-12-31' }
const run = (input: Record<string, unknown>, over: Partial<typeof TEX_CTX> = {}) =>
  runTool(cuentaCorrienteReadTools, 'ver_cuenta_corriente', input, { ...ctx, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSupplierAccounts.mockResolvedValue(accountsOf(sampleSuppliers()))
})

describe('la cuenta de todos', () => {
  it('el total con su cuenta escrita, y un renglón por proveedor', () => {
    const data = plain(supplierAccountsData(accountsOf(sampleSuppliers())))
    expect(data).toMatchObject({
      al: '31/12/2026',
      saldo_inicial: '$ 999.998',
      compras: '$ 920.000,50',
      pagos: '$ 1.100.000',
      notas_de_credito: '$ 50.000',
      saldo_inicial_del: '12/10/2026',
      saldo: '$ 769.998,50',
      con_deuda: 1,
      a_favor: 1,
      en_cero: 1,
      pagado_en_el_momento: { compras: 3, total: '$ 28.500' },
    })
    expect(data.filas).toHaveLength(3)
    expect(data.filas[0]).toMatchObject({
      nombre: 'Norte',
      saldo_inicial: '$ 1.000.000',
      compras: '$ 620.000,50',
      pagos: '$ 800.000',
      notas_de_credito: '$ 50.000',
      saldo: '$ 770.000,50',
    })
    // La fecha es una para todos: va arriba, no en cada renglón.
    expect(data.filas[0]).not.toHaveProperty('saldo_inicial_del')
    expect(data.excel).toContain('compras.cuenta_corriente')
  })

  it('lo que es a favor del bar se dice, no queda en un signo', () => {
    const data = plain(supplierAccountsData(accountsOf(sampleSuppliers())))
    expect(data.filas[1]).toMatchObject({ nombre: 'Bebidas López', a_favor_del_bar: true })
    expect(data).not.toHaveProperty('a_favor_del_bar')
  })

  it('antes de que hubiera algo, dice desde cuándo hay', () => {
    const data = supplierAccountsData(accountsOf([], { to: '2026-10-01', firstOn: '2026-10-12' }))
    expect(data).toMatchObject({ con_deuda: 0, filas: [] })
    expect(String(data.nota)).toContain('12/10/2026')
    expect(data).not.toHaveProperty('excel')
  })
})

describe('la cuenta de uno', () => {
  const [norte] = sampleSuppliers()
  if (!norte) throw new Error('falta')

  it('sus movimientos, del más viejo al más nuevo, con lo que se le debía después de cada uno', () => {
    const data = plain(supplierAccountData(accountsOf([norte]), norte))
    expect(data).toMatchObject({
      proveedor: 'Norte (Distribuidora Norte SRL)',
      cuit: '30-71876543-5',
      saldo: '$ 770.000,50',
    })
    expect(
      data.movimientos.map((row: Record<string, string>) => [row.fecha, row.que, row.saldo]),
    ).toEqual([
      ['12/10/2026', 'Saldo inicial', '$ 1.000.000'],
      ['15/11/2026', 'Factura A 0003-00001234', '$ 1.500.000,50'],
      ['20/11/2026', 'Pago', '$ 700.000,50'],
      ['03/12/2026', 'Nota de crédito A 0003-00000009', '$ 650.000,50'],
      ['10/12/2026', 'Compra sin factura', '$ 770.000,50'],
    ])
    expect(data.movimientos[2]).toMatchObject({ pago: '$ 800.000' })
    expect(data.movimientos[4]).toMatchObject({ compra: '$ 120.000', falta_pagar: '$ 120.000' })
  })

  it('lo que se pagó en el momento va aparte y dice que no cambia el saldo', () => {
    const paid = supplier('Taxi', [], { spot: [spot('2026-12-20', 8_000_00)] })
    const data = plain(supplierAccountData(accountsOf([paid]), paid))
    expect(data).toMatchObject({
      saldo: '$ 0',
      pagadas_en_el_momento: { compras: 1, total: '$ 8.000' },
    })
    expect(data.pagadas_en_el_momento.nota).toContain('no cambian el saldo')
  })

  it('si no entran todos, quedan los últimos y lo avisa', () => {
    const many = supplier(
      'Muchos',
      Array.from({ length: 400 }, (_, i) => movement('purchase', '2026-12-01', 100 + i)),
    )
    const data = plain(supplierAccountData(accountsOf([many]), many))
    expect(data.movimientos.length).toBeLessThan(400)
    expect(data.movimientos.at(-1).saldo).toBe(data.saldo)
    expect(data.movimientos_nota).toContain('Faltan los más viejos')
  })

  it('un pago que fue a la otra sucursal lo dice con su nombre', () => {
    const shared = supplier('Norte', [
      movement('payment', '2026-12-02', -300_00, {
        share: 'other_branch',
        fullCents: 900_00,
        branchId: CERRO_ID,
      }),
    ])
    const data = plain(
      supplierAccountData(
        accountsOf([shared]),
        shared,
        () => 'Cerro',
        () => 'Cerro',
      ),
    )
    expect(data.movimientos[0].sucursal).toBe('Cerro')
    expect(data.movimientos[0].nota).toContain('Cerro')
  })
})

describe('la herramienta', () => {
  it('sin fecha, hoy y todos; no pide los movimientos de cada uno', async () => {
    const result = await run({})
    expect(result.kind).toBe('data')
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      ctx.tenantId,
      expect.objectContaining({ to: '2026-12-31', from: null, partyId: null, movements: false }),
    )
  })

  it('mira la sucursal que se está mirando', async () => {
    await run({ fecha: '2026-11-30' }, { branch: viewing(CERRO) })
    expect(mocks.getSupplierAccounts).toHaveBeenLastCalledWith(
      ctx.tenantId,
      expect.objectContaining({ to: '2026-11-30', branchId: CERRO.id }),
    )
    const result = await run({}, { branch: viewingAll([ALTA, CERRO]) })
    expect(mocks.getSupplierAccounts).toHaveBeenLastCalledWith(
      ctx.tenantId,
      expect.objectContaining({ branchId: null }),
    )
    expect(result).toMatchObject({ data: { sucursal: 'Todas' } })
  })

  it('con un proveedor trae sus movimientos, aunque ya no se le compre', async () => {
    const [norte] = sampleSuppliers()
    if (!norte) throw new Error('falta')
    mocks.searchParties.mockResolvedValue([
      { id: norte.id, name: norte.name, trade_name: 'Norte', kind: 'supplier', tax_id: null },
    ])
    mocks.getSupplierAccounts.mockResolvedValue(accountsOf([norte]))
    const result = await run({ proveedor: 'norte', desde: '2026-12-01' })
    expect(mocks.searchParties.mock.calls[0]?.[1]).toMatchObject({ includeInactive: true })
    expect(mocks.getSupplierAccounts).toHaveBeenCalledWith(
      ctx.tenantId,
      expect.objectContaining({ partyId: norte.id, movements: true, from: '2026-12-01' }),
    )
    expect(result).toMatchObject({ kind: 'data', data: { proveedor_id: norte.id } })
  })

  it('uno sin compras ni pagos lo dice, en vez de inventar una cuenta', async () => {
    mocks.searchParties.mockResolvedValue([
      { id: CERRO_ID, name: 'Nuevo', trade_name: null, kind: 'supplier', tax_id: null },
    ])
    mocks.getSupplierAccounts.mockResolvedValue(accountsOf([]))
    const result = await run({ proveedor: 'nuevo' })
    expect(JSON.stringify(result)).toContain('No tuvo compras ni pagos hasta esa fecha.')
  })

  it.each([
    [{ fecha: '2026-02-31' }, 'no existe'],
    [{ fecha: '2027-01-01' }, 'todavía no llegó'],
    [{ fecha: '2026-11-01', desde: '2026-11-02' }, 'posterior'],
  ])('una fecha que no puede ser no se pregunta: %j', async (input, words) => {
    expect(asError(await run(input))).toContain(words)
    expect(mocks.getSupplierAccounts).not.toHaveBeenCalled()
  })

  it('no contesta con palabras de los libros', async () => {
    const [norte] = sampleSuppliers()
    if (!norte) throw new Error('falta')
    const said = [
      supplierAccountsData(accountsOf(sampleSuppliers())),
      supplierAccountData(accountsOf([norte]), norte),
      cuentaCorrienteReadTools.map((tool) => tool.description),
    ]
    expect(bookWordsIn(JSON.stringify(said))).toEqual([])
  })
})
