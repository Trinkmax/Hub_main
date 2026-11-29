import { describe, expect, it } from 'vitest'
import { barSectionName, branchScopeForPath } from '@/lib/branches/sections'
import {
  countSold,
  coverageOf,
  indexBranchSales,
  isSoldIn,
  itemsToChange,
  joinNames,
  ownPriceIn,
  priceIn,
  productsWord,
  saleKey,
  subtreeItemIds,
  whereSold,
  whereSoldNote,
  whereSoldText,
  withAvailability,
} from '@/lib/menu/branch-sales'

const AC = { id: 'b-ac', name: 'Alta Córdoba' }
const CERRO = { id: 'b-cerro', name: 'Cerro' }
const CENTRO = { id: 'b-centro', name: 'Centro' }

/** En el Cerro no va la Tabla Mixta ni la Palangana; el Flan tiene precio propio; el Lomo tiene una fila «sí». */
const sales = indexBranchSales([
  { branchId: CERRO.id, itemId: 'tabla-mixta', available: false, priceCents: null },
  { branchId: CERRO.id, itemId: 'palangana', available: false, priceCents: null },
  { branchId: CERRO.id, itemId: 'flan', available: true, priceCents: 650_000 },
  { branchId: CERRO.id, itemId: 'lomo', available: true, priceCents: null },
  { branchId: AC.id, itemId: 'solo-cerro', available: false, priceCents: null },
])

describe('qué se vende en cada sucursal (editor de la carta)', () => {
  it('sin fila se vende, al precio de la carta', () => {
    expect(isSoldIn(sales, AC.id, 'tabla-mixta')).toBe(true)
    expect(isSoldIn(sales, CERRO.id, 'milanesa')).toBe(true)
    expect(priceIn(sales, CERRO.id, 'milanesa', 1_200_000)).toBe(1_200_000)
    expect(ownPriceIn(sales, CERRO.id, 'milanesa')).toBeNull()
  })

  it('una fila «no se vende» lo apaga solo en su sucursal', () => {
    expect(isSoldIn(sales, CERRO.id, 'tabla-mixta')).toBe(false)
    expect(isSoldIn(sales, AC.id, 'tabla-mixta')).toBe(true)
  })

  it('el precio propio reemplaza al de la carta solo ahí', () => {
    expect(priceIn(sales, CERRO.id, 'flan', 600_000)).toBe(650_000)
    expect(priceIn(sales, AC.id, 'flan', 600_000)).toBe(600_000)
    expect(ownPriceIn(sales, CERRO.id, 'flan')).toBe(650_000)
  })

  it('cuenta cuánto se vende y dice si es todo, una parte o nada', () => {
    const comida = ['tabla-mixta', 'palangana', 'flan', 'lomo', 'milanesa']
    const cerro = countSold(sales, CERRO.id, comida)
    expect(cerro).toEqual({ sold: 3, total: 5 })
    expect(coverageOf(cerro)).toBe('some')
    expect(coverageOf(countSold(sales, AC.id, comida))).toBe('all')
    expect(coverageOf(countSold(sales, CERRO.id, ['tabla-mixta', 'palangana']))).toBe('none')
    expect(coverageOf(countSold(sales, CERRO.id, []))).toBe('empty')
  })

  it('una categoría cuenta lo suyo y lo de sus subcategorías', () => {
    const comida = {
      items: [{ id: 'nachos' }],
      children: [
        { items: [{ id: 'tabla-mixta' }, { id: 'tabla-mila' }], children: [] },
        { items: [], children: [{ items: [{ id: 'lomo' }], children: [] }] },
      ],
    }
    expect(subtreeItemIds(comida)).toEqual(['nachos', 'tabla-mixta', 'tabla-mila', 'lomo'])
  })

  it('«Apagar todo» escribe solo lo que cambia (y sin repetir)', () => {
    const ids = ['tabla-mixta', 'palangana', 'lomo', 'milanesa', 'lomo']
    expect(itemsToChange(sales, CERRO.id, ids, false)).toEqual(['lomo', 'milanesa'])
    expect(itemsToChange(sales, CERRO.id, ids, true)).toEqual(['tabla-mixta', 'palangana'])
    expect(itemsToChange(sales, AC.id, ids, true)).toEqual([])
  })

  it('el cambio optimista no toca el precio propio ni lo de otra sucursal', () => {
    const next = withAvailability(sales, CERRO.id, ['flan', 'milanesa'], false)
    expect(isSoldIn(next, CERRO.id, 'flan')).toBe(false)
    expect(ownPriceIn(next, CERRO.id, 'flan')).toBe(650_000)
    expect(isSoldIn(next, CERRO.id, 'milanesa')).toBe(false)
    expect(isSoldIn(next, AC.id, 'milanesa')).toBe(true)
    // El original queda como estaba.
    expect(isSoldIn(sales, CERRO.id, 'flan')).toBe(true)
    expect(next.get(saleKey(CERRO.id, 'milanesa'))).toEqual({ available: false, priceCents: null })
  })

  it('dónde se vende un producto, en el orden de las sucursales', () => {
    expect(whereSold(sales, [AC, CERRO], 'tabla-mixta')).toEqual({ sold: [AC], missing: [CERRO] })
    expect(whereSold(sales, [AC, CERRO], 'milanesa')).toEqual({ sold: [AC, CERRO], missing: [] })
  })

  it('mirando «Todas», la nota corta: nada si va en todas', () => {
    expect(whereSoldNote(sales, [AC, CERRO], 'milanesa')).toBeNull()
    const soloAc = whereSoldNote(sales, [AC, CERRO], 'tabla-mixta')
    expect(soloAc).toEqual({ kind: 'only', branches: ['Alta Córdoba'] })
    expect(soloAc && whereSoldText(soloAc)).toBe('Solo en Alta Córdoba')
    const soloCerro = whereSoldNote(sales, [AC, CERRO], 'solo-cerro')
    expect(soloCerro && whereSoldText(soloCerro)).toBe('Solo en Cerro')
  })

  it('con tres sucursales dice dónde no va, y si no va en ninguna', () => {
    const three = withAvailability(sales, CENTRO.id, ['palangana'], false)
    const note = whereSoldNote(three, [AC, CERRO, CENTRO], 'tabla-mixta')
    expect(note && whereSoldText(note)).toBe('No va en Cerro')
    const nowhere = withAvailability(three, AC.id, ['palangana'], false)
    const none = whereSoldNote(nowhere, [AC, CERRO, CENTRO], 'palangana')
    expect(none && whereSoldText(none)).toBe('No se vende en ninguna sucursal')
  })

  it('con una sola sucursal no hay nota', () => {
    expect(whereSoldNote(sales, [CERRO], 'tabla-mixta')).toBeNull()
  })

  it('las palabras', () => {
    expect(joinNames(['Alta Córdoba'])).toBe('Alta Córdoba')
    expect(joinNames(['Alta Córdoba', 'Cerro'])).toBe('Alta Córdoba y Cerro')
    expect(joinNames(['Alta Córdoba', 'Cerro', 'Centro'])).toBe('Alta Córdoba, Cerro y Centro')
    expect(productsWord(1)).toBe('1 producto')
    expect(productsWord(12)).toBe('12 productos')
  })
})

describe('la carta se mira por sucursal (selector de arriba)', () => {
  it('la carta y Precios siguen a la sucursal elegida', () => {
    expect(branchScopeForPath('/hub/menu', 'hub')).toBe('branch')
    expect(branchScopeForPath('/hub/menu/precios', 'hub')).toBe('branch')
    expect(branchScopeForPath('/hub/menu?etiquetas=1', 'hub')).toBe('branch')
  })

  it('«Cocina y aclaraciones» sigue siendo de todo el bar, con su nombre', () => {
    expect(branchScopeForPath('/hub/menu/cocina', 'hub')).toBe('bar')
    expect(barSectionName('/hub/menu/cocina', 'hub')).toBe('Cocina y aclaraciones')
  })

  it('«menu» entero, no un prefijo de otra palabra', () => {
    expect(branchScopeForPath('/hub/menus', 'hub')).toBe('bar')
  })
})
