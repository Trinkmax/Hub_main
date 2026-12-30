/**
 * Lo que se vendió en un período y lo que dejó: los números de Resumen › Ganancia, leídos por Claude. Acá, que diga lo
 * mismo que la pantalla, que no invente una ganancia donde falta el costo y que solo lo vean los socios.
 */
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CostCatalog, DaySale, MenuProduct, Recipe, SalesByDay } from '@/lib/costs/types'
import type { TexToolContext } from '@/lib/tex/tools/types'

const { requireTenantAccess, texContext, getSalesByDay, getCostCatalog, getMenuProducts } =
  vi.hoisted(() => ({
    requireTenantAccess: vi.fn(),
    texContext: vi.fn(),
    getSalesByDay: vi.fn(),
    getCostCatalog: vi.fn(),
    getMenuProducts: vi.fn(),
  }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))
vi.mock('@/lib/tenant', async (original) => ({
  ...(await original<typeof import('@/lib/tenant')>()),
  requireTenantAccess,
}))
vi.mock('@/lib/tex/context', () => ({ texContext }))
vi.mock('@/lib/costs/queries', () => ({ getSalesByDay, getCostCatalog, getMenuProducts }))

import { evaluate } from '@/lib/costs/engine'
import { buildProfit, profitSentence, resolveProfitPeriod } from '@/lib/costs/profit'
import { DEFAULT_SETTINGS, NO_EQUIV } from '@/lib/costs/types'
import { offersSales, SALES_TOOL, salesTool } from '@/lib/mcp/sales-tool'
import { todayTool } from '@/lib/mcp/today-tool'
import { runActing } from '@/lib/supabase/acting'
import { ActionsDb, connectorCall, ORIGIN, only, person, textOf } from './mcp-kit'
import { ALTA, CERRO, viewing, viewingAll } from './tex-branch-kit'

// ─── Un bar chico: la pinta cuesta $ 1.000 y la hamburguesa, $ 2.000. El agua no tiene ficha. ───

const dish = (id: string, itemId: string): Recipe => ({
  id,
  kind: 'dish',
  name: id,
  category: null,
  description: null,
  yieldQty: 1,
  yieldUnit: 'u',
  yieldLabel: null,
  equiv: NO_EQUIV,
  steps: [],
  notes: null,
  reviewedAt: null,
  updatedAt: '2026-12-01T00:00:00Z',
  lines: [
    {
      id: `l-${id}`,
      position: 1,
      itemId,
      subRecipeId: null,
      label: itemId,
      qty: 1,
      unit: 'u',
      qtyText: null,
      note: null,
      noCost: false,
    },
  ],
})
const CATALOG: CostCatalog = {
  items: ['cerveza', 'medallon'].map((id) => ({
    id,
    code: null,
    name: id,
    unit: 'unidad',
    packLabel: null,
    packSize: null,
    supplierId: null,
    supplierName: null,
    active: true,
  })),
  costs: [
    ['cerveza', 100_000],
    ['medallon', 200_000],
  ].map(([itemId, priceCents]) => ({
    itemId: String(itemId),
    priceCents: Number(priceCents),
    packQty: 1,
    contentQty: 1,
    contentUnit: 'u' as const,
    yieldPct: 100,
    equiv: NO_EQUIV,
    pricedOn: '2026-12-01',
    needsReview: false,
    source: 'manual' as const,
    note: null,
  })),
  recipes: [dish('pinta', 'cerveza'), dish('hamburguesa', 'medallon')],
  products: [
    { menuItemId: 'm-pinta', recipeId: 'pinta', portions: 1 },
    { menuItemId: 'm-burger', recipeId: 'hamburguesa', portions: 1 },
  ],
  settings: DEFAULT_SETTINGS,
}
const product = (id: string, name: string, category: string): MenuProduct => ({
  id,
  name,
  category,
  group: null,
  priceCents: 0,
  active: true,
  posOnly: false,
  position: 1,
})
const MENU = [
  product('m-pinta', 'Quilmes Pinta', 'Cervezas'),
  product('m-burger', 'Hamburguesa Clásica', 'Hamburguesas'),
  product('m-agua', 'Agua', 'Sin alcohol'),
]
const sale = (
  day: string,
  menuItemId: string,
  kind: DaySale['kind'],
  units: number,
  pesos: number,
): DaySale => ({ day, menuItemId, kind, units, revenueCents: pesos * 100 })

const IN_ALTA: SalesByDay = {
  rows: [
    sale('2026-12-26', 'm-pinta', 'drink', 10, 30_000),
    sale('2026-12-27', 'm-burger', 'food', 2, 20_000),
  ],
  discounts: [],
}
const IN_CERRO: SalesByDay = {
  rows: [
    sale('2026-12-26', 'm-pinta', 'drink', 4, 12_000),
    sale('2026-12-26', 'm-agua', 'drink', 3, 6_000),
  ],
  discounts: [{ day: '2026-12-26', cents: 200_000 }],
}
const BOTH: SalesByDay = {
  rows: [...IN_ALTA.rows, ...IN_CERRO.rows],
  discounts: IN_CERRO.discounts,
}

const NIGHT = new Date('2026-12-30T23:00:00-03:00')
const SOCIO = { role: 'owner', accounting: { enabled: true, setUp: true, read: true, full: true } }

beforeEach(() => {
  vi.useFakeTimers({ now: NIGHT })
  requireTenantAccess.mockReset().mockResolvedValue(SOCIO)
  getCostCatalog.mockReset().mockResolvedValue(CATALOG)
  getMenuProducts.mockReset().mockResolvedValue(MENU)
  getSalesByDay.mockReset().mockImplementation(async (_tenant, _from, _to, branchId) => ({
    ok: true,
    sales: branchId === ALTA.id ? IN_ALTA : branchId === CERRO.id ? IN_CERRO : BOTH,
  }))
  texContext
    .mockReset()
    .mockResolvedValue({ ok: true, ctx: person('owner', { branch: viewing(CERRO) }) })
})
afterEach(() => vi.useRealTimers())

const OWNER = person('owner', { branch: viewingAll([ALTA, CERRO]) })

async function ask(args: Record<string, unknown> = {}, ctx: TexToolContext = OWNER) {
  const db = new ActionsDb()
  const [tool] = salesTool(ctx, connectorCall(ctx, db))
  if (!tool) throw new Error('no se la ofrece')
  const session = { client: db.client, slug: 'bar', branch: 'todas', memo: new Map() }
  const said = (await runActing(session, () =>
    tool.run(args, {} as ServerContext),
  )) as CallToolResult
  const text = textOf(said)
  return { error: said.isError === true, text, data: said.isError ? {} : JSON.parse(text) }
}

describe('lo que se vendió y lo que dejó', () => {
  it('los números son los de la pantalla «Ganancia», con su misma oración', async () => {
    const { data } = await ask({ desde: '2026-12-24', hasta: '2026-12-28' })
    const report = buildProfit({
      sales: BOTH,
      menu: MENU,
      products: CATALOG.products,
      recipes: CATALOG.recipes,
      evaluation: evaluate(CATALOG),
      from: '2026-12-24',
      to: '2026-12-28',
    })
    // 14 pintas a $ 1.000 + 2 hamburguesas a $ 2.000 = $ 18.000 de mercadería; $ 62.000 − 18.000 − 2.000 de descuentos.
    expect(data).toMatchObject({
      periodo: '24/12 – 28/12/2026',
      sucursal: 'Todas',
      vendido: '$ 68.000',
      mercaderia: '$ 18.000',
      descuentos_e_invitaciones: '$ 2.000',
      ganancia_bruta: '$ 42.000',
      vendido_sin_costo_cargado: '$ 6.000',
    })
    const period = resolveProfitPeriod({ desde: '2026-12-24', hasta: '2026-12-28' }, '2026-12-30')
    expect(data.en_una_oracion).toBe(profitSentence(report.totals, period).replace(/\u00a0/g, ' '))
    expect(data.en_una_oracion).toContain('Del resto todavía no se sabe')
  })

  it('qué sale más, de cada lado, con lo que deja; sin ficha no inventa un margen', async () => {
    const { data } = await ask({ desde: '2026-12-24' })
    expect(data.lo_que_mas_sale.comida).toEqual([
      {
        producto: 'Hamburguesa Clásica',
        categoria: 'Hamburguesas',
        unidades: 2,
        vendido: '$ 20.000',
        ganancia: '$ 16.000',
        margen: '80 %',
      },
    ])
    expect(data.lo_que_mas_sale.bebida.map((row: { producto: string }) => row.producto)).toEqual([
      'Quilmes Pinta',
      'Agua',
    ])
    expect(data.lo_que_mas_sale.bebida[1]).not.toHaveProperty('ganancia')
    expect(data.lo_que_mas_sale.bebida[1]).not.toHaveProperty('margen')
  })

  it('cada día y cada sucursal, sin los días en que no se vendió', async () => {
    const { data } = await ask({ desde: '2026-12-24', hasta: '2026-12-28' })
    expect(data).toMatchObject({ dias_del_periodo: 5, dias_con_ventas: 2 })
    expect(data.por_dia).toEqual([
      {
        dia: 'sáb 26/12',
        vendido: '$ 48.000',
        ganancia: '$ 26.000',
        'Alta Córdoba': '$ 30.000',
        Cerro: '$ 18.000',
      },
      {
        dia: 'dom 27/12',
        vendido: '$ 20.000',
        ganancia: '$ 16.000',
        'Alta Córdoba': '$ 20.000',
        Cerro: '$ 0',
      },
    ])
    expect(data.por_sucursal).toMatchObject([
      {
        sucursal: 'Alta Córdoba',
        vendido: '$ 50.000',
        lo_que_mas_sale: 'Quilmes Pinta (10), Hamburguesa Clásica (2)',
      },
      { sucursal: 'Cerro', vendido: '$ 18.000', descuentos_e_invitaciones: '$ 2.000' },
    ])
  })

  it('avisa lo que cambia cómo se lee el número', async () => {
    const notes = (await ask({ desde: '2026-12-24' })).data.aclaraciones.join(' ')
    expect(notes).toContain('no descuenta sueldos')
    expect(notes).toContain('ya no tiene los descuentos')
    expect(notes).toContain('hoy, que sigue abierto')
    const past = (await ask({ desde: '2026-12-24', hasta: '2026-12-28' })).data.aclaraciones
    expect(past.join(' ')).not.toContain('sigue abierto')
  })

  it('sin ventas lo dice en una línea', async () => {
    getSalesByDay.mockResolvedValue({ ok: true, sales: { rows: [], discounts: [] } })
    expect((await ask({ desde: '2026-12-01', hasta: '2026-12-02' })).data).toEqual({
      periodo: '01/12 – 02/12/2026',
      sucursal: 'Todas',
      nota: 'En ese período no hubo ventas.',
      ver_en: `${ORIGIN}/bar/ganancia?desde=2026-12-01&hasta=2026-12-02&sucursal=todas`,
    })
  })

  it('los quince que más salen de cada lado, o todos si se piden', async () => {
    const many = Array.from({ length: 20 }, (_, n) => product(`x${n}`, `Trago ${n}`, 'Tragos'))
    getMenuProducts.mockResolvedValue(many)
    getSalesByDay.mockResolvedValue({
      ok: true,
      sales: {
        rows: many.map(({ id }, n) => sale('2026-12-26', id, 'drink', 40 - n, 100)),
        discounts: [],
      },
    })
    const some = (await ask()).data
    expect(some.lo_que_mas_sale.bebida).toHaveLength(15)
    expect(some.productos_que_no_estan_en_la_lista).toBe(5)
    const all = (await ask({ todos: true })).data
    expect(all.lo_que_mas_sale.bebida).toHaveLength(20)
    expect(all).not.toHaveProperty('productos_que_no_estan_en_la_lista')
  })
})

describe('buscar un producto', () => {
  it('cuántos salieron, qué días y en qué sucursal', async () => {
    const { data } = await ask({ desde: '2026-12-24', buscar: 'quilmes' })
    expect(data).toMatchObject({
      busqueda: 'quilmes',
      unidades: 14,
      vendido: '$ 42.000',
      por_sucursal: [
        { sucursal: 'Alta Córdoba', unidades: 10, vendido: '$ 30.000' },
        { sucursal: 'Cerro', unidades: 4, vendido: '$ 12.000' },
      ],
      por_dia: [{ dia: 'sáb 26/12', unidades: 14, vendido: '$ 42.000' }],
    })
    expect(data.productos).toHaveLength(1)
  })

  it('también por la categoría, sin mirar acentos ni mayúsculas', async () => {
    expect((await ask({ buscar: 'HAMBURGUESAS' })).data.unidades).toBe(2)
    expect((await ask({ buscar: 'clasica' })).data.unidades).toBe(2)
  })

  it('en plural y con las palabras en cualquier orden', async () => {
    for (const buscar of ['pintas', 'pinta quilmes', 'Pintas Quilmes', 'quilmes']) {
      expect((await ask({ buscar })).data.unidades, buscar).toBe(14)
    }
    // Lo que se encuentra tal cual no se agranda: «aguas» no trae lo que dice «agua» si hay algo con «aguas».
    expect((await ask({ buscar: 'clásicas' })).data.unidades).toBe(2)
  })

  it('dice cómo leer esos números, y nada de lo que no buscó', async () => {
    const known = (await ask({ buscar: 'quilmes' })).data.aclaraciones.join(' ')
    expect(known).toContain('no descuenta sueldos')
    expect(known).toContain('precio de carta')
    // El agua no tiene ficha: no hay ganancia que aclarar.
    const water = (await ask({ buscar: 'agua' })).data.aclaraciones.join(' ')
    expect(water).not.toContain('sueldos')
  })

  it('si no aparece, lo dice: no contesta con todo', async () => {
    for (const buscar of ['pizza', '¡¿!?']) {
      const { data } = await ask({ buscar })
      expect(data.nota).toContain('No se vendió nada con ese nombre')
      expect(data).not.toHaveProperty('unidades')
    }
  })
})

describe('de qué período y de qué sucursal', () => {
  it('sin nada, los últimos 30 días; un futuro se corta en hoy', async () => {
    await ask()
    expect(getSalesByDay).toHaveBeenCalledWith(OWNER.tenantId, '2026-12-01', '2026-12-30', null)
    await ask({ desde: '2026-12-28', hasta: '2027-01-15' })
    expect(getSalesByDay).toHaveBeenLastCalledWith(
      OWNER.tenantId,
      '2026-12-28',
      '2026-12-30',
      CERRO.id,
    )
  })

  it('un período que no se puede mirar se contesta sin leer nada', async () => {
    const asked = [
      [{ desde: '2027-01-02' }, 'todavía no llegó'],
      [{ desde: '2026-12-20', hasta: '2026-12-10' }, 'posterior al último'],
      [{ desde: '2026-01-01' }, 'hasta 93 días'],
      [{ desde: '2026-02-31' }, 'Revisá los datos'],
    ] as const
    for (const [args, words] of asked) {
      expect(await ask(args)).toMatchObject({ error: true, text: expect.stringContaining(words) })
    }
    expect(getSalesByDay).not.toHaveBeenCalled()
  })

  it('en una sola sucursal lee esa, y el link abre la misma', async () => {
    const { data } = await ask({ desde: '2026-12-26', hasta: '2026-12-26', sucursal: 'cerro' })
    expect(getSalesByDay.mock.calls.map((call) => call[3])).toEqual([CERRO.id])
    expect(data).toMatchObject({ sucursal: 'Cerro', vendido: '$ 18.000' })
    expect(data).not.toHaveProperty('por_sucursal')
    expect(data).not.toHaveProperty('por_dia')
    expect(data.ver_en).toBe(`${ORIGIN}/bar/ganancia?dia=2026-12-26&sucursal=cerro`)
  })
})

describe('quién lo ve', () => {
  it('se le ofrece a quien abre la pantalla: un dueño, con el punto de venta y los costos', () => {
    expect(offersSales(OWNER)).toBe(true)
    expect(offersSales(person('owner', { flags: { pos: false } }))).toBe(false)
    expect(offersSales(person('owner', { flags: { costs: false } }))).toBe(false)
    expect(offersSales(person('cashier'))).toBe(false)
    // Los costos solos no alcanzan: cuánto se vendió es de los socios.
    expect(offersSales(only('costs'))).toBe(false)
  })

  it('un dueño que no es socio de Administración no llega a los números', async () => {
    requireTenantAccess.mockResolvedValue({
      ...SOCIO,
      accounting: { enabled: true, setUp: true, read: false, full: false },
    })
    expect(await ask()).toMatchObject({ error: true, text: expect.stringContaining('socios') })
    expect(getSalesByDay).not.toHaveBeenCalled()
  })

  it('si una lectura falla, no se contesta con la mitad', async () => {
    getSalesByDay.mockImplementation(async (_t, _f, _h, branchId) =>
      branchId === CERRO.id ? { ok: false, issue: 'failed' } : { ok: true, sales: BOTH },
    )
    expect(await ask()).toMatchObject({ error: true, text: expect.stringContaining('probá') })
  })

  it('«Hoy en el bar» la nombra solo si la tiene', () => {
    const describe_ = (ctx: TexToolContext) =>
      todayTool(ctx, connectorCall(ctx), false)[0]?.description
    expect(describe_(OWNER)).toContain(SALES_TOOL)
    expect(describe_(person('owner', { flags: { costs: false } }))).not.toContain(SALES_TOOL)
    expect(describe_(person('host'))).not.toContain(SALES_TOOL)
  })
})
