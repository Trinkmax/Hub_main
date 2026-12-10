import { describe, expect, it } from 'vitest'
import { EMPTY_SCOPE, type Promo } from '@/lib/promos/types'
import {
  branchesWords,
  conditionsWords,
  methodsSuffix,
  methodsWords,
  nxmLabel,
  partsWords,
  promoDoes,
  promoHero,
  whenWords,
} from '@/lib/promos/words'

/** El `$` lleva un espacio duro: acá se compara como se lee. */
const read = (text: string | null) => text?.replace(/\u00a0/g, ' ') ?? null

const menu = {
  categories: [
    { id: 'burgers', name: 'Hamburguesas', parent_id: null },
    { id: 'lomos', name: 'Lomitos', parent_id: null },
  ],
  items: [
    { id: 'fernet', name: 'Branca y Cola', category_id: null },
    { id: 'coca', name: 'Coca-Cola 1,25 L', category_id: null },
  ],
}
const base: Promo = {
  id: 'p',
  name: 'Promo',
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
  in_menu: false,
  active: true,
  position: 0,
}

describe('una promo en palabras', () => {
  it('con qué se paga, como se dice', () => {
    expect(methodsWords(['cash'])).toBe('en efectivo')
    expect(methodsWords(['cash', 'qr'])).toBe('en efectivo o QR')
    expect(methodsWords(['cash', 'transfer', 'qr'])).toBe('en efectivo, transferencia o QR')
    expect(methodsWords(['transfer'])).toBe('por transferencia')
    expect(methodsWords(['debit', 'credit'])).toBe('con débito o crédito')
    expect(methodsWords(['qr', 'other'])).toBe('con QR u otro medio')
    expect(methodsWords(null)).toBe('con cualquier medio')
  })

  it('con qué se paga, al lado del nombre: solo si el nombre no lo dice', () => {
    expect(methodsSuffix({ name: '2x1 en hamburguesas', methods: ['cash'] })).toBe(' · en efectivo')
    expect(methodsSuffix({ name: '20 % en efectivo', methods: ['cash'] })).toBe('')
    expect(methodsSuffix({ name: 'Happy hour', methods: null })).toBe('')
  })

  it('el número grande', () => {
    expect(promoHero(base)).toBe('2x1')
    expect(nxmLabel(3, 10_000)).toBe('3x2')
    expect(read(nxmLabel(2, 5_000))).toBe('2.ª al 50 %')
    expect(read(promoHero({ ...base, kind: 'percent', bp: 2_000 }))).toBe('20 %')
    expect(read(promoHero({ ...base, kind: 'combo', price_cents: 2_700_000 }))).toBe('$ 27.000')
  })

  it('qué hace', () => {
    expect(promoDoes(base, menu)).toBe('Cada 2 hamburguesas, la más barata va gratis')
    expect(promoDoes({ ...base, pays: 'lowest' }, menu)).toBe(
      'Cada 2 hamburguesas, la más cara va gratis',
    )
    expect(promoDoes({ ...base, pays: 'same' }, menu)).toBe(
      'Cada 2 hamburguesas iguales, una va gratis',
    )
    // Un grupo que no se cuenta («Lomitos y tostados») o productos sueltos van con su nombre; toda la carta, en productos.
    expect(promoDoes({ ...base, scope: { ...EMPTY_SCOPE, items: ['fernet'] } }, menu)).toBe(
      'Cada 2 de Branca y Cola, la más barata va gratis',
    )
    expect(promoDoes({ ...base, scope: { ...EMPTY_SCOPE, all: true } }, menu)).toBe(
      'Cada 2 productos, la más barata va gratis',
    )
    expect(
      read(
        promoDoes(
          { ...base, kind: 'percent', bp: 1_000, scope: { ...EMPTY_SCOPE, all: true } },
          menu,
        ),
      ),
    ).toBe('10 % menos en toda la carta')
    expect(
      read(
        promoDoes(
          {
            ...base,
            kind: 'price',
            price_cents: 700_000,
            scope: { ...EMPTY_SCOPE, items: ['coca'] },
            needs: { per: 2, scope: { ...EMPTY_SCOPE, categories: ['burgers'] } },
          },
          menu,
        ),
      ),
    ).toBe('Coca-Cola 1,25 L a $ 7.000, una por cada 2 hamburguesas')
    expect(
      partsWords(
        {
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
        },
        menu,
      ),
    ).toBe('Lomito a elección + Fernet libre')
  })

  it('cuándo y dónde', () => {
    expect(whenWords(base)).toBeNull()
    expect(
      whenWords({ ...base, schedule: { windows: [{ days: [2, 4], from: '19:00', to: '23:00' }] } }),
    ).toBe('Martes y jueves de 19 a 23 h')
    expect(whenWords({ ...base, ends_on: '2026-12-15' })).toBe('Hasta el 15/12')
    expect(
      whenWords({
        ...base,
        schedule: { windows: [{ days: [2], from: null, to: null }] },
        starts_on: '2026-12-01',
        ends_on: '2026-12-31',
      }),
    ).toBe('Martes, del 1/12 al 31/12')
    const branches = [
      { id: 'a', name: 'Alta Córdoba' },
      { id: 'c', name: 'Cerro' },
    ]
    expect(branchesWords({ branch_ids: ['c'] }, branches)).toBe('Solo en Cerro')
    expect(branchesWords({ branch_ids: ['a', 'c'] }, branches)).toBeNull()
    expect(conditionsWords({ ...base, branch_ids: ['c'] }, branches)).toBe(
      'En efectivo · Todos los días · Solo en Cerro',
    )
  })
})
