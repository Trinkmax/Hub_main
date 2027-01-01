import { describe, expect, it } from 'vitest'
import {
  comboListRange,
  draftIssues,
  draftOf,
  draftPayload,
  draftPromo,
  type EditorMenu,
  flatPriceWords,
  newDraft,
  type PromoDraft,
  priceRange,
  promoExample,
  savingWords,
  suggestLabel,
  suggestName,
} from '@/lib/promos/draft'
import { savePromoSchema } from '@/lib/promos/schemas'
import { parseStats, statWords } from '@/lib/promos/stats'
import { EMPTY_SCOPE, parsePromo } from '@/lib/promos/types'

const read = (text: string | null | undefined) => text?.replace(/ /g, ' ') ?? null
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [BURGERS, LOMOS] = [uuid(1), uuid(2)]
const [BACON, CLASICA, CHEF, VEGGIE, FERNET, COCA, VIEJO] = [10, 11, 12, 13, 14, 15, 16].map(
  uuid,
) as [string, string, string, string, string, string, string]
const item = (id: string, name: string, category: string | null, price: number, active = true) => ({
  id,
  name,
  category_id: category,
  price_cents: price,
  active,
})
const menu: EditorMenu = {
  categories: [
    { id: BURGERS, name: 'Hamburguesas', parent_id: null },
    { id: LOMOS, name: 'Lomitos', parent_id: null },
  ],
  items: [
    item(BACON, 'Bacon TRIPLE', BURGERS, 1_750_000),
    item(CLASICA, 'Clásica', BURGERS, 1_550_000),
    item(CHEF, 'Lomo del Chef', LOMOS, 2_100_000),
    item(VEGGIE, 'Lomito Veggie', LOMOS, 1_450_000),
    item(FERNET, 'Branca y Cola', null, 1_200_000),
    item(COCA, 'Coca 1,25', null, 1_100_000),
    item(VIEJO, 'Uno viejo', LOMOS, 9_900_000, false),
  ],
}

const lomito = (patch: Partial<PromoDraft> = {}): PromoDraft => ({
  ...newDraft('combo'),
  priceCents: 2_700_000,
  methods: ['cash', 'qr'],
  parts: [
    {
      key: 'a',
      label: 'Lomito',
      qty: 1,
      free: false,
      freeMax: null,
      scope: { ...EMPTY_SCOPE, categories: [LOMOS] },
    },
    {
      key: 'b',
      label: 'Fernet',
      qty: 1,
      free: true,
      freeMax: null,
      scope: { ...EMPTY_SCOPE, items: [FERNET] },
    },
  ],
  ...patch,
})
const burgers = (patch: Partial<PromoDraft> = {}): PromoDraft => ({
  ...newDraft('nxm'),
  methods: ['cash'],
  scope: { ...EMPTY_SCOPE, categories: [BURGERS] },
  ...patch,
})

describe('el armador — lo que propone solo', () => {
  it('el nombre, como lo diría el dueño', () => {
    expect(suggestName(lomito(), menu)).toBe('Lomito + fernet libre')
    expect(suggestName(burgers(), menu)).toBe('2x1 en Hamburguesas')
    expect(read(suggestName(burgers({ bp: 5_000 }), menu))).toBe('2.ª al 50 % en Hamburguesas')
    expect(read(suggestName({ ...newDraft('percent'), methods: ['cash'] }, menu))).toBe(
      '20 % en efectivo',
    )
    expect(
      read(
        suggestName(
          { ...newDraft('price'), priceCents: 700_000, scope: { ...EMPTY_SCOPE, items: [COCA] } },
          menu,
        ),
      ),
    ).toBe('Coca 1,25 a $ 7.000')
    expect(suggestName(newDraft('nxm'), menu)).toBe('')
  })

  it('cómo se llama cada cosa, según lo que se eligió', () => {
    expect(suggestLabel({ ...EMPTY_SCOPE, items: [FERNET] }, menu)).toBe('Branca y Cola')
    expect(suggestLabel({ ...EMPTY_SCOPE, categories: [BURGERS] }, menu)).toBe('Hamburguesa')
    // Con varios sueltos no hay nombre que valga: lo escribe el dueño.
    expect(suggestLabel({ ...EMPTY_SCOPE, items: [CHEF, VEGGIE] }, menu)).toBe('')
    expect(suggestLabel(EMPTY_SCOPE, menu)).toBe('')
  })

  it('el precio con otro medio: si no se escribe, lo que suma la carta con lo que elijan', () => {
    // La más barata y la más cara que se puede armar (sin lo que no se vende).
    expect(comboListRange(lomito(), menu)).toEqual({ min: 2_650_000, max: 3_300_000 })
    // Un número fijo le cobraría $ 33.000 a quien elige el lomito barato, que suelto sale $ 26.500.
    expect(draftPromo(lomito(), menu).other_price_cents).toBeNull()
    expect(
      promoExample(draftPromo(lomito(), menu), menu, 0)?.totals.map((each) => each.cents),
    ).toEqual([2_700_000, 3_300_000])
    expect(draftPromo(lomito({ otherPriceCents: 3_000_000 }), menu).other_price_cents).toBe(
      3_000_000,
    )
    // Con cualquier medio no hay otro precio.
    expect(draftPromo(lomito({ methods: null }), menu).other_price_cents).toBeNull()
    expect(read(savingWords(2_700_000, 3_300_000))).toBe('18 % menos')
    expect(savingWords(3_400_000, 3_300_000)).toBeNull()
  })
})

describe('draftIssues — qué falta', () => {
  const fields = (draft: PromoDraft) => draftIssues(draft, menu).map((issue) => issue.field)

  it('recién empezada', () => {
    expect(fields(newDraft('combo'))).toEqual(['parts', 'parts', 'price', 'name'])
    expect(fields(newDraft('nxm'))).toEqual(['scope', 'name'])
    expect(fields(newDraft('price'))).toEqual(['scope', 'amount', 'name'])
    expect(fields(newDraft('percent'))).toEqual([])
  })

  it('lista, y lo que no se puede guardar', () => {
    expect(fields(lomito())).toEqual([])
    expect(fields(lomito({ otherPriceCents: 2_000_000 }))).toEqual(['other'])
    expect(fields({ ...newDraft('percent'), bp: 9_500 })).toEqual(['amount'])
    expect(fields(burgers({ startsOn: '2026-12-10', endsOn: '2026-12-01' }))).toEqual(['dates'])
    expect(fields(burgers({ branchIds: [] }))).toEqual(['branches'])
    // Un producto que no se vende no cuenta como elegido.
    expect(fields(burgers({ scope: { ...EMPTY_SCOPE, items: [VIEJO] } }))).toEqual(['scope'])
  })

  it('lo que se guarda pasa el control del servidor, y al volver a abrirla es la misma', () => {
    for (const draft of [lomito(), burgers({ pays: 'same' }), newDraft('percent')]) {
      const promo = draftPayload(draft, menu)
      const parsed = savePromoSchema.safeParse({ id: null, active: true, promo })
      expect(parsed.success).toBe(true)
      const back = draftOf(parsePromo({ id: uuid(99), ...promo }) as never)
      expect(draftPayload(back, menu)).toEqual(promo)
    }
  })
})

describe('un precio especial que no baja nada (Año Nuevo, 31/12/2026)', () => {
  const special = (priceCents: number | null, scope: Partial<PromoDraft['scope']>): PromoDraft => ({
    ...newDraft('price'),
    priceCents,
    scope: { ...EMPTY_SCOPE, ...scope },
  })
  const flat = (draft: PromoDraft) => read(flatPriceWords(draftPromo(draft, menu), menu))

  it('se dice con el precio de la carta', () => {
    expect(flat(special(1_100_000, { items: [COCA] }))).toBe(
      'No baja nada: en la carta ya sale $ 11.000.',
    )
    expect(flat(special(1_200_000, { items: [COCA] }))).toBe(
      'No baja nada: en la carta sale $ 11.000.',
    )
    expect(flat(special(1_800_000, { categories: [BURGERS] }))).toBe(
      'No baja nada: en la carta, lo más caro sale $ 17.500.',
    )
  })

  it('si a alguno le baja, o falta elegir algo, no hay nada que avisar', () => {
    expect(flat(special(1_000_000, { items: [COCA] }))).toBeNull()
    expect(flat(special(1_600_000, { categories: [BURGERS] }))).toBeNull()
    expect(flat(special(null, { items: [COCA] }))).toBeNull()
    expect(flat(special(1_100_000, {}))).toBeNull()
    expect(flat(burgers())).toBeNull()
    expect(flat(lomito())).toBeNull()
  })

  it('no frena el guardado: una opción que se cobra aparte sale más que la carta, y ahí sí baja', () => {
    expect(draftIssues({ ...special(1_100_000, { items: [COCA] }), name: 'Coca' }, menu)).toEqual(
      [],
    )
  })

  it('cuánto sale en la carta lo elegido, y a cuántos no les baja', () => {
    const range = (draft: PromoDraft) => priceRange(draftPromo(draft, menu), menu)
    expect(range(special(1_600_000, { categories: [BURGERS] }))).toEqual({
      min: 1_550_000,
      max: 1_750_000,
      count: 2,
      same: 1,
    })
    expect(range(special(null, { items: [COCA] }))).toMatchObject({ count: 1, same: 0 })
    // Uno que no se vende no cuenta.
    expect(range(special(1_000_000, { items: [VIEJO] }))).toBeNull()
  })
})

describe('promoExample — cómo queda una cuenta', () => {
  const example = (draft: PromoDraft, turn = 0) => promoExample(draftPromo(draft, menu), menu, turn)

  it('2x1 con dos distintas: se paga la más cara, la más barata o las dos', () => {
    const paid = (patch: Partial<PromoDraft>) =>
      example(burgers(patch))?.totals.map((each) => each.cents)
    expect(example(burgers())?.lines.map((line) => line.name)).toEqual(['Bacon TRIPLE', 'Clásica'])
    expect(paid({})).toEqual([1_750_000, 3_300_000])
    expect(paid({ pays: 'lowest' })).toEqual([1_550_000, 3_300_000])
    // «Solo iguales» se muestra con dos iguales.
    expect(example(burgers({ pays: 'same' }))?.lines).toEqual([
      { quantity: 2, name: 'Bacon TRIPLE', cents: 3_500_000 },
    ])
    expect(example(burgers())?.totals.map((each) => each.words)).toEqual([
      'en efectivo',
      'con otro medio',
    ])
    expect(example(burgers({ methods: null }))?.totals).toEqual([{ words: null, cents: 1_750_000 }])
  })

  it('con precio propio: su precio, las vueltas sin cargo y lo que sale suelto', () => {
    const shown = example(lomito())
    expect(shown?.lines[0]).toMatchObject({
      cents: 2_700_000,
      detail: 'Lomo del Chef + Branca y Cola',
    })
    expect(shown?.lines[1]).toMatchObject({ quantity: 2, cents: 0 })
    expect(shown?.totals.map((each) => each.cents)).toEqual([2_700_000, 3_300_000])
    expect(read(shown?.note)).toBe('Suelto, en la carta, suma $ 33.000: la promo es 18 % menos.')
  })

  it('con una condición: el precio especial de una por cada dos', () => {
    const shown = example({
      ...newDraft('price'),
      priceCents: 700_000,
      scope: { ...EMPTY_SCOPE, items: [COCA] },
      needs: { per: 2, scope: { ...EMPTY_SCOPE, categories: [BURGERS] } },
      methods: ['cash'],
    })
    expect(shown?.off?.cents).toBe(400_000)
    expect(shown?.totals[0]?.cents).toBe(1_750_000 * 2 + 700_000)
  })

  it('si falta algo, todavía no hay ejemplo', () => {
    expect(example(newDraft('nxm'))).toBeNull()
    expect(example(lomito({ priceCents: null }))).toBeNull()
  })
})

describe('statWords — cómo viene', () => {
  it('dice ventas, mesas, vueltas y lo que se dejó de cobrar', () => {
    const stats = parseStats([
      {
        promo_id: 'p',
        tables: 11,
        units: 18,
        refills: 43,
        sold_cents: 48_600_000,
        off_cents: 10_800_000,
      },
      { promo_id: null },
    ])
    expect(stats.size).toBe(1)
    expect(statWords(draftPromo(lomito(), menu), stats.get('p'))?.map(read)).toEqual([
      '18 vendidas en 11 cuentas',
      '$ 486.000 vendidos',
      '3,4 fernet por promo',
      '$ 108.000 menos que a precio normal',
    ])
    expect(statWords(draftPromo(burgers(), menu), undefined)).toBeNull()
  })
})

describe('«Sola, a quien ya vino» (el precio del cine, 10/12/2026)', () => {
  const cine = (patch: Partial<PromoDraft> = {}): PromoDraft => ({
    ...newDraft('price'),
    priceCents: 1_500_000,
    methods: ['cash'],
    scope: { ...EMPTY_SCOPE, items: [CHEF] },
    ...patch,
  })

  it('viaja a guardar y vuelve igual', () => {
    const payload = draftPayload(cine({ returningOnly: true }), menu)
    expect(payload).toMatchObject({ manual: false, returning_only: true })
    expect(savePromoSchema.safeParse({ id: null, active: true, promo: payload }).success).toBe(true)
    const back = draftOf(parsePromo({ id: 'p', ...payload, active: true, position: 0 }) ?? fail())
    expect(back).toMatchObject({ manual: false, returningOnly: true })
  })

  it('una rebaja desde Promociones o un combo nunca es «a quien ya vino»', () => {
    expect(draftPayload(cine({ manual: true, returningOnly: true }), menu)).toMatchObject({
      manual: true,
      returning_only: false,
    })
    expect(draftPayload(lomito({ returningOnly: true }), menu).returning_only).toBe(false)
  })

  it('una pantalla de antes, sin el dato, se puede guardar igual', () => {
    const { returning_only: _returning, ...old } = draftPayload(cine(), menu)
    expect(savePromoSchema.safeParse({ id: null, active: true, promo: old }).success).toBe(true)
  })
})

function fail(): never {
  throw new Error('no se entendió la promo')
}
