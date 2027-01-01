/**
 * Tex y las promos (docs/features/promos.md): las cuenta con sus números y las prende o apaga con un tique. No las arma: eso
 * es en la pantalla, que muestra cómo queda una cuenta antes de prenderla.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listPromos: vi.fn(),
  getPromoStats: vi.fn(),
  getEditorMenu: vi.fn(),
  setPromoActive: vi.fn(),
}))
vi.mock('@/lib/promos/queries', () => ({
  listPromos: mocks.listPromos,
  getPromoStats: mocks.getPromoStats,
  getEditorMenu: mocks.getEditorMenu,
}))
vi.mock('@/lib/promos/actions', () => ({ setPromoActive: mocks.setPromoActive }))

import type { PromoRow } from '@/lib/promos/queries'
import { EMPTY_SCOPE } from '@/lib/promos/types'
import { promosExecutors, promosTools } from '@/lib/tex/tools/negocio/promos'
import type { TexToolContext } from '@/lib/tex/tools/types'

const ID = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const ctx = {
  slug: 'bar',
  tenantId: 't',
  branch: {
    isAll: false,
    currentId: 'cerro',
    branches: [
      { id: 'alta', name: 'Alta Córdoba', shortName: null, isDefault: true },
      { id: 'cerro', name: 'Cerro', shortName: null, isDefault: false },
    ],
    filter: { ids: null },
  },
} as unknown as TexToolContext

const burgers: PromoRow = {
  id: ID,
  name: '2x1 en hamburguesas',
  description: null,
  kind: 'nxm',
  price_cents: null,
  other_price_cents: null,
  take: 2,
  bp: 10_000,
  pays: 'highest',
  parts: [],
  scope: { ...EMPTY_SCOPE, categories: ['b'] },
  needs: null,
  methods: ['cash'],
  schedule: null,
  starts_on: null,
  ends_on: null,
  branch_ids: ['cerro'],
  loaded_by: 'floor',
  manual: false,
  returning_only: false,
  in_menu: false,
  active: true,
  position: 0,
  updated_at: '2026-12-03T20:00:00Z',
}
const lomito: PromoRow = {
  ...burgers,
  id: OTHER,
  name: 'Lomito + fernet libre',
  kind: 'combo',
  take: null,
  bp: null,
  price_cents: 2_700_000,
  methods: ['cash', 'qr'],
  scope: EMPTY_SCOPE,
  parts: [
    {
      label: 'Lomito',
      qty: 1,
      free: false,
      free_max: null,
      scope: { ...EMPTY_SCOPE, items: ['l1', 'l2'] },
    },
    {
      label: 'Fernet',
      qty: 1,
      free: true,
      free_max: null,
      scope: { ...EMPTY_SCOPE, items: ['f'] },
    },
  ],
  branch_ids: null,
  active: false,
}

const run = (name: string, input: unknown) => {
  const tool = promosTools.find((each) => each.name === name)
  if (!tool) throw new Error(name)
  return tool.run(tool.input.parse(input), ctx)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listPromos.mockResolvedValue([burgers, lomito])
  mocks.getPromoStats.mockResolvedValue(
    new Map([[OTHER, { tables: 11, units: 18, refills: 43, soldCents: 48_600_000, offCents: 0 }]]),
  )
  mocks.getEditorMenu.mockResolvedValue({
    categories: [{ id: 'b', name: 'Hamburguesas', parent_id: null }],
    items: [
      { id: 'l1', name: 'Lomo del Chef', category_id: null, price_cents: 1, active: true },
      { id: 'l2', name: 'Lomito Veggie', category_id: null, price_cents: 1, active: true },
      { id: 'f', name: 'Branca y Cola', category_id: null, price_cents: 1, active: true },
    ],
  })
})

describe('ver_promos', () => {
  it('cada una con lo que hace, sus condiciones, su estado y cómo viene en la sucursal que mira', async () => {
    const result = await run('ver_promos', {})
    expect(mocks.getPromoStats).toHaveBeenCalledWith('t', 'America/Argentina/Cordoba', 'cerro')
    if (result.kind !== 'data') throw new Error(result.kind)
    expect(result.data).toMatchObject({
      sucursal: 'Cerro',
      promos: [
        {
          nombre: '2x1 en hamburguesas',
          valor: '2x1',
          que_hace: 'Cada 2 hamburguesas, la más barata va gratis',
          condiciones: 'En efectivo · Todos los días · Solo en Cerro',
          estado: 'Corre ahora',
          la_carga: 'se aplica sola',
          ultimos_30_dias: 'sin uso',
        },
        {
          nombre: 'Lomito + fernet libre',
          valor: '$ 27.000',
          que_hace: 'Lomito a elección + Fernet libre',
          estado: 'Apagada',
          la_carga: 'quien atiende',
          ultimos_30_dias: '18 vendidas en 11 cuentas · $ 486.000 vendidos · 3,4 fernet por promo',
        },
      ],
    })
  })

  it('si los números no se pueden leer, lo dice y no inventa un cero', async () => {
    mocks.getPromoStats.mockResolvedValue(null)
    const result = await run('ver_promos', {})
    expect(JSON.stringify(result)).toContain('no se pudo leer')
  })
})

describe('preparar_prender_promo', () => {
  it('arma el tique por nombre y, al confirmar, usa la acción de la pantalla', async () => {
    const result = await run('preparar_prender_promo', { promo: 'lomito', prender: true })
    if (result.kind !== 'prepared') throw new Error(JSON.stringify(result))
    expect(result.prepared.payload).toEqual({ id: OTHER, name: 'Lomito + fernet libre', on: true })
    expect(result.prepared.ticket.confirmLabel).toBe('Prender la promo')
    expect(mocks.setPromoActive).not.toHaveBeenCalled()

    mocks.setPromoActive.mockResolvedValue({ ok: true, data: { openTables: [] } })
    const done = await promosExecutors['negocio.promo']?.run(result.prepared.payload, ctx)
    expect(mocks.setPromoActive).toHaveBeenCalledWith('bar', OTHER, true)
    expect(done).toMatchObject({
      ok: true,
      message: 'Prendí «Lomito + fernet libre».',
      href: '/bar/menu/promos',
    })
  })

  it('si hay mesas que ya pidieron, avisa que siguen como estaban y dónde se cambia', async () => {
    const table = { label: '1', quick: false, cents: -2000000, asked: false, hand: false }
    mocks.setPromoActive.mockResolvedValue({
      ok: true,
      data: {
        openTables: [table, { ...table, label: '2' }, { ...table, label: '3' }].map(
          (each, index) => ({ ...each, paid: index === 2 }),
        ),
      },
    })
    const done = await promosExecutors['negocio.promo']?.run({ id: ID, name: 'x', on: true }, ctx)
    expect(JSON.stringify(done)).toContain(
      'Hay 2 mesas que ya pidieron y siguen con la cuenta de antes',
    )
    expect(JSON.stringify(done)).toContain('Llevar a las mesas abiertas')

    // No se pudo mirar: la promo quedó prendida igual.
    mocks.setPromoActive.mockResolvedValue({ ok: true, data: { openTables: null } })
    const blind = await promosExecutors['negocio.promo']?.run({ id: ID, name: 'x', on: true }, ctx)
    expect(blind).toMatchObject({ ok: true, message: 'Prendí «x».' })
  })

  it('si ya está así, o no existe, lo dice en lugar de armar un tique', async () => {
    expect(await run('preparar_prender_promo', { promo: ID, prender: true })).toEqual({
      kind: 'error',
      message: '«2x1 en hamburguesas» ya está prendida.',
    })
    const none = await run('preparar_prender_promo', { promo: 'sushi', prender: true })
    expect(none).toMatchObject({ kind: 'error' })
    expect(JSON.stringify(none)).toContain('2x1 en hamburguesas, Lomito + fernet libre')
  })

  it('si la acción lo frena, se dice por qué', async () => {
    mocks.setPromoActive.mockResolvedValue({
      ok: false,
      code: 'forbidden',
      message: 'No tenés permiso para armar promos. Pedíselo a un dueño.',
    })
    const done = await promosExecutors['negocio.promo']?.run({ id: ID, name: 'x', on: false }, ctx)
    expect(done).toMatchObject({ ok: false, kind: 'failed' })
    expect(JSON.stringify(done)).toContain('No tenés permiso')
  })
})
