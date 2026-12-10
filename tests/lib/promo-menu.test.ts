import { describe, expect, it } from 'vitest'
import { promosForMenu } from '@/lib/promos/menu'
import { EMPTY_SCOPE, type Promo } from '@/lib/promos/types'

const TZ = 'America/Argentina/Cordoba'
const at = (text: string) => new Date(`${text}:00-03:00`).getTime()
const read = (text: string | null | undefined) => text?.replace(/ /g, ' ') ?? null

const menu = {
  categories: [
    { id: 'comida', name: 'Comida', parent_id: null },
    { id: 'burgers', name: 'Hamburguesas', parent_id: 'comida' },
    { id: 'lomos', name: 'Lomitos', parent_id: 'comida' },
  ],
  items: [
    { id: 'bacon', name: 'Bacon', category_id: 'burgers', price_cents: 1_750_000 },
    { id: 'chef', name: 'Lomo del Chef', category_id: 'lomos', price_cents: 2_100_000 },
    { id: 'veggie', name: 'Lomito Veggie', category_id: 'lomos', price_cents: 1_450_000 },
    { id: 'fernet', name: 'Branca y Cola', category_id: null, price_cents: 1_200_000 },
  ],
}

const base: Promo = {
  id: 'burgers',
  name: '2x1 en hamburguesas',
  description: null,
  kind: 'nxm',
  price_cents: null,
  other_price_cents: null,
  take: 2,
  bp: 10_000,
  pays: 'highest',
  parts: [],
  scope: { ...EMPTY_SCOPE, categories: ['burgers'] },
  needs: null,
  methods: ['cash'],
  schedule: null,
  starts_on: null,
  ends_on: null,
  branch_ids: null,
  loaded_by: 'floor',
  manual: false,
  returning_only: false,
  in_menu: true,
  active: true,
  position: 0,
}
const lomito: Promo = {
  ...base,
  id: 'lomito',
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
      scope: { ...EMPTY_SCOPE, categories: ['lomos'] },
    },
    {
      label: 'Fernet',
      qty: 1,
      free: true,
      free_max: null,
      scope: { ...EMPTY_SCOPE, items: ['fernet'] },
    },
  ],
}

const show = (
  promos: Promo[],
  { when = '2026-12-03T21:00', branchId = null as string | null, items = menu.items } = {},
) => promosForMenu(promos, { branchId, at: at(when), timeZone: TZ, menu: { ...menu, items } })

describe('promosForMenu — lo que ve el cliente en la carta', () => {
  it('cuánto, qué trae, con qué se paga y lo que sale con otro medio', () => {
    const [shown] = show([lomito]).promos
    expect(read(shown?.hero)).toBe('$ 27.000')
    expect(shown?.does).toBe('Lomito a elección + Fernet libre')
    expect(shown?.conditions).toBe('En efectivo o QR')
    expect(shown?.other).toBe('Con otro medio, a precio de carta')
    expect(read(show([{ ...lomito, other_price_cents: 3_300_000 }]).promos[0]?.other)).toBe(
      'Con otro medio, $ 33.000',
    )
    // Lo que escribió el dueño manda sobre lo que se arma solo.
    expect(show([{ ...lomito, description: 'Con papas' }]).promos[0]?.does).toBe('Con papas')
  })

  it('tocarla lleva a sus productos, si están todos juntos', () => {
    const go = (scope: Partial<Promo['scope']>) =>
      show([{ ...base, scope: { ...EMPTY_SCOPE, ...scope } }]).promos[0]?.go
    expect(go({ categories: ['burgers'] })).toEqual({ categoryId: 'burgers' })
    expect(go({ items: ['bacon'] })).toEqual({ itemId: 'bacon' })
    expect(go({ items: ['chef', 'veggie'] })).toEqual({ categoryId: 'lomos' })
    expect(go({ items: ['chef', 'bacon'] })).toBeNull()
    expect(go({ all: true })).toBeNull()
  })

  it('solo las marcadas, prendidas y de esta sucursal', () => {
    expect(
      show([
        { ...base, in_menu: false },
        { ...base, active: false },
      ]).promos,
    ).toEqual([])
    const cerro = { ...base, branch_ids: ['cerro'] }
    expect(show([cerro], { branchId: 'cerro' }).promos).toHaveLength(1)
    expect(show([cerro], { branchId: 'alta' }).promos).toEqual([])
    // La carta del bar entero no promete lo que es de una sola sucursal.
    expect(show([cerro]).promos).toEqual([])
  })

  it('las de ahora y las que arrancan más tarde hoy; las de otro día, no', () => {
    const happy = {
      ...base,
      schedule: { windows: [{ days: [], from: '19:00', to: '21:00' }] },
    } as Promo
    expect(show([happy], { when: '2026-12-03T18:30' })).toMatchObject({
      promos: [{ starts: 'Desde las 19', conditions: 'En efectivo · De 19 a 21 h' }],
      changeInMs: 30 * 60_000,
    })
    expect(show([happy], { when: '2026-12-03T19:30' }).promos[0]?.starts).toBeNull()
    // Ya pasó: vuelve mañana.
    expect(show([happy], { when: '2026-12-03T22:00' }).promos).toEqual([])
    const tuesdays = {
      ...base,
      schedule: { windows: [{ days: [2], from: null, to: null }] },
    } as Promo
    expect(show([tuesdays]).promos).toEqual([])
  })

  it('si en esa sucursal no se vende una de las partes, la promo no sale', () => {
    const sinFernet = menu.items.filter((item) => item.id !== 'fernet')
    expect(show([lomito], { items: sinFernet }).promos).toEqual([])
    const sinBurgers = menu.items.filter((item) => item.category_id !== 'burgers')
    expect(show([base], { items: sinBurgers }).promos).toEqual([])
  })

  it('sin ninguna, la carta no tiene nada que esperar', () => {
    expect(show([])).toEqual({ promos: [], changeInMs: null })
  })
})
