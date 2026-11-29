import { describe, expect, it } from 'vitest'
import { brandRows, splitBrand } from '@/lib/pos/order/brand'

const item = (name: string) => ({ id: name, name })

describe('marca y medida en la carta del mozo', () => {
  it('separa la marca de la medida', () => {
    expect(splitBrand('Fanta · Vidrio 350 ml')).toEqual({ brand: 'Fanta', size: 'Vidrio 350 ml' })
    expect(splitBrand('Schweppes · Tónica 1,5 L')).toEqual({
      brand: 'Schweppes',
      size: 'Tónica 1,5 L',
    })
  })

  it('lo que no se llama «Marca · Medida» queda como está', () => {
    expect(splitBrand('Negroni')).toBeNull()
    expect(splitBrand(' · 350 ml')).toBeNull()
    expect(splitBrand('Fanta · ')).toBeNull()
  })

  it('cada marca va en un renglón con sus medidas, en el orden de la carta', () => {
    const rows = brandRows([
      item('Coca-Cola · Vidrio 350 ml'),
      item('Coca-Cola · 1,25 L'),
      item('Fanta · Vidrio 350 ml'),
      item('Negroni'),
      item('Fanta · 1,25 L'),
    ])
    expect(rows.map((row) => (row.kind === 'item' ? row.item.name : row.brand))).toEqual([
      'Coca-Cola',
      'Fanta',
      'Negroni',
    ])
    const fanta = rows[1]
    expect(fanta?.kind === 'brand' ? fanta.sizes.map((s) => s.size) : []).toEqual([
      'Vidrio 350 ml',
      '1,25 L',
    ])
  })

  it('«Coca-Cola» y «Coca-Cola Zero» son marcas distintas', () => {
    const rows = brandRows([item('Coca-Cola · 1,25 L'), item('Coca-Cola Zero · 1,25 L')])
    expect(rows).toHaveLength(2)
  })
})
