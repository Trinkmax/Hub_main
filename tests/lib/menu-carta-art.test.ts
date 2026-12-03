import { describe, expect, it } from 'vitest'
import { artFor, artOfName, bandTone, tileSpots } from '@/lib/menu/carta-art'

describe('el dibujo de cada cosa', () => {
  it('reconoce los rubros de un bar', () => {
    expect(artOfName('Comida')).toBe('burger')
    expect(artOfName('Bebidas')).toBe('highball')
    expect(artOfName('Vinos')).toBe('redWine')
    expect(artOfName('Brunch & Café')).toBe('coffee')
    expect(artOfName('Postres')).toBe('cake')
    expect(artOfName('Sin TACC')).toBe('wheat')
  })

  it('reconoce las secciones, con tildes, plurales y nombres largos', () => {
    const sections: Array<[string, string]> = [
      ['Hamburguesas', 'burger'],
      ['Pizza', 'pizza'],
      ['Lomitos y tostados', 'sandwich'],
      ['Papas, rabas, nuggets y nachos', 'fries'],
      ['Tablas, milas, ensaladas y wraps', 'board'],
      ['Pastas Hub', 'pasta'],
      ['Tragos HUB!', 'cocktail'],
      ['Botellas y combos', 'bottle'],
      ['Vinos tintos', 'redWine'],
      ['Vinos Blancos', 'whiteWine'],
      ['Vinos Rosados', 'roseWine'],
      ['Vinos Espumantes', 'flutes'],
      ['Brunch y Desayunos', 'brunch'],
      ['Bebidas Calientes', 'coffee'],
      ['Té y bebidas frias', 'frappe'],
      ['Pasteleria y Clásicos', 'croissant'],
    ]
    for (const [name, art] of sections) expect([name, artOfName(name)]).toEqual([name, art])
  })

  it('manda lo más particular: el producto, después su sección, después su rubro', () => {
    expect(artFor('Stella Artois · Lata', 'Bebidas', 'Bebidas')).toBe('beer')
    expect(artFor('Branca y Cola', 'Tragos HUB!', 'Bebidas')).toBe('highball')
    expect(artFor('Negroni', 'Tragos HUB!', 'Bebidas')).toBe('cocktail')
    expect(artFor('Clasica DOBLE', 'Hamburguesas', 'Comida')).toBe('burger')
    expect(artFor('HEY!', 'Vinos Blancos', 'Vinos')).toBe('whiteWine')
  })

  it('compara palabras enteras, no pedazos', () => {
    // «te» no está adentro de «Especiales» ni «gin» adentro de «Original».
    expect(artOfName('Platos Especiales')).toBeNull()
    expect(artOfName('Original')).toBeNull()
  })

  it('lo que no se reconoce lleva el plato servido', () => {
    expect(artFor('Menú Ejecutivo Lunes a Viernes')).toBe('plate')
    expect(artFor('', null, undefined)).toBe('plate')
    expect(artFor()).toBe('plate')
  })
})

describe('el mosaico del inicio', () => {
  const spans = (count: number) => tileSpots(count).map((spot) => spot.span)

  it('uno ancho y dos chicos, sin huecos, tenga los rubros que tenga', () => {
    expect(spans(0)).toEqual([])
    expect(spans(1)).toEqual(['row'])
    expect(spans(2)).toEqual(['wide', 'wide'])
    expect(spans(3)).toEqual(['wide', 'half', 'half'])
    expect(spans(6)).toEqual(['wide', 'half', 'half', 'wide', 'half', 'half'])
    expect(spans(7)).toEqual(['wide', 'half', 'half', 'wide', 'half', 'half', 'row'])
    expect(spans(8).slice(6)).toEqual(['wide', 'wide'])
    for (let count = 1; count <= 12; count++) {
      const halves = spans(count).filter((span) => span === 'half').length
      expect(halves % 2).toBe(0)
    }
  })

  it('los anchos van en verde y los chicos en papel, cruzados de una vuelta a la otra', () => {
    expect(tileSpots(6).map((spot) => spot.tone)).toEqual([
      'night',
      'butter',
      'sage',
      'green',
      'sage',
      'butter',
    ])
  })

  it('las franjas de las secciones alternan oscuro y claro', () => {
    expect([0, 1, 2, 3, 4].map(bandTone)).toEqual(['night', 'butter', 'green', 'sage', 'night'])
  })
})
