import { describe, expect, it } from 'vitest'
import {
  buildCartaRoots,
  cartaGreeting,
  cartaHash,
  daypartOf,
  describe as describeDish,
  foldText,
  parseCartaHash,
  placeOfCategory,
  resolveCartaPlace,
  rootSummary,
  slugify,
} from '@/lib/menu/carta'
import { item, node, sampleTree } from './menu-carta-fixtures'

describe('los rubros y sus secciones', () => {
  const roots = buildCartaRoots(sampleTree())

  it('un rubro sin productos no existe para el cliente', () => {
    expect(roots.map((root) => root.name)).toEqual(['Comida', 'Bebidas', 'Vinos', 'Postres'])
  })

  it('las secciones salen en el orden del árbol y solo las que tienen algo', () => {
    const comida = roots[0]
    expect(comida?.sections.map((section) => section.title)).toEqual([
      'Hamburguesas',
      'Pizza',
      'Tablas y milanesas',
      'Pastas Hub',
    ])
    expect(comida?.itemCount).toBe(10)
    // «Postres» tiene sus productos sueltos y un subrubro vacío: queda una sola sección.
    const postres = roots[3]
    expect(postres?.sections).toHaveLength(1)
    expect(postres?.sections[0]?.title).toBe('Postres')
  })

  it('cada lugar tiene una dirección única, aunque se llamen igual', () => {
    const bebidas = roots[1]
    expect(bebidas?.slug).toBe('bebidas')
    expect(bebidas?.sections.map((section) => section.slug)).toEqual([
      'tragos-hub',
      'bebidas',
      'bebidas-calientes',
    ])
    const twins = buildCartaRoots([
      node('Bebidas', { items: [item('Agua')] }),
      node('Bebidas', { items: [item('Soda')] }),
      node('¡¡!!', { items: [item('Sorpresa')] }),
    ])
    expect(twins.map((root) => root.slug)).toEqual(['bebidas', 'bebidas-2', 'rubro'])
  })

  it('un rubro con productos propios y subrubros muestra primero los suyos', () => {
    const [root] = buildCartaRoots([
      node('Bebidas', {
        items: [item('Agua')],
        children: [node('Tragos', { items: [item('Mojito')] })],
      }),
    ])
    expect(root?.sections.map((section) => section.title)).toEqual(['Bebidas', 'Tragos'])
  })

  it('más abajo del segundo nivel, la sección dice de dónde viene', () => {
    const [root] = buildCartaRoots([
      node('Vinos', {
        children: [
          node('Tintos', {
            items: [item('Malbec de la casa')],
            children: [node('Reserva', { items: [item('Gran reserva')] })],
          }),
        ],
      }),
    ])
    expect(root?.sections.map((section) => section.title)).toEqual(['Tintos', 'Tintos · Reserva'])
  })

  it('dice corto lo que hay adentro', () => {
    expect(rootSummary(roots[0] ?? { sections: [], itemCount: 0 })).toBe('4 secciones')
    expect(rootSummary(roots[3] ?? { sections: [], itemCount: 0 })).toBe('3 opciones')
    expect(rootSummary({ sections: [{} as never], itemCount: 1 })).toBe('1 opción')
  })
})

describe('placeOfCategory — a dónde lleva una promo', () => {
  const tree = [
    node('Comida', {
      children: [
        node('Para picar', { children: [node('Tablas', { items: [item('Tabla crunch')] })] }),
        node('Hamburguesas', { items: [item('Clásica')] }),
        node('Vacío'),
      ],
    }),
  ]
  const roots = buildCartaRoots(tree)
  const idOf = (name: string): string => {
    const find = (nodes: typeof tree): string | null => {
      for (const each of nodes) {
        if (each.name === name) return each.id
        const inside = find(each.children)
        if (inside) return inside
      }
      return null
    }
    return find(tree) ?? ''
  }

  it('a su sección, al rubro entero, o a la primera sección que cuelga de un grupo', () => {
    expect(placeOfCategory(tree, roots, idOf('Hamburguesas'))).toEqual({
      root: 'comida',
      section: 'hamburguesas',
    })
    expect(placeOfCategory(tree, roots, idOf('Comida'))).toEqual({ root: 'comida', section: null })
    expect(placeOfCategory(tree, roots, idOf('Para picar'))).toEqual({
      root: 'comida',
      section: 'tablas',
    })
  })

  it('lo que hoy no se ve no lleva a ningún lado', () => {
    expect(placeOfCategory(tree, roots, idOf('Vacío'))).toBeNull()
    expect(placeOfCategory(tree, roots, 'otro')).toBeNull()
  })
})

describe('la descripción de un producto', () => {
  it('el renglón de datos de un vino va aparte de sus notas', () => {
    expect(
      describeDish('Malbec · Mendoza, Valle de Uco\nNotas de ciruela. Maridaje: cordero.'),
    ).toEqual({
      lead: 'Malbec · Mendoza, Valle de Uco',
      body: 'Notas de ciruela. Maridaje: cordero.',
    })
  })

  it('un salto en medio de una frase se junta', () => {
    expect(
      describeDish('Café con leche vaporizada y un toque salsa de \ncaramelo. Pura indulgencia.'),
    ).toEqual({
      lead: null,
      body: 'Café con leche vaporizada y un toque salsa de caramelo. Pura indulgencia.',
    })
  })

  it('un salto entre dos frases queda como lo escribió el bar', () => {
    expect(describeDish('Jarra de limonada.\nAzúcar y menta a elección.').body).toBe(
      'Jarra de limonada.\nAzúcar y menta a elección.',
    )
  })

  it('sin descripción no hay nada', () => {
    expect(describeDish(null)).toEqual({ lead: null, body: null })
    expect(describeDish('  \n ')).toEqual({ lead: null, body: null })
  })
})

describe('la dirección de cada lugar', () => {
  const roots = buildCartaRoots(sampleTree())

  it('arma direcciones que se pueden leer', () => {
    expect(slugify('Tragos HUB!')).toBe('tragos-hub')
    expect(slugify('Brunch & Café')).toBe('brunch-cafe')
    expect(slugify('Té y bebidas frías')).toBe('te-y-bebidas-frias')
    expect(foldText('  Ñoquis   de PAPA ')).toBe('noquis de papa')
  })

  it('va y vuelve', () => {
    expect(parseCartaHash('')).toEqual({ root: null, section: null })
    expect(parseCartaHash('#')).toEqual({ root: null, section: null })
    expect(parseCartaHash('#bebidas')).toEqual({ root: 'bebidas', section: null })
    expect(parseCartaHash('#bebidas/tragos-hub')).toEqual({
      root: 'bebidas',
      section: 'tragos-hub',
    })
    expect(cartaHash({ root: null, section: null })).toBe('')
    expect(cartaHash({ root: 'bebidas', section: null })).toBe('#bebidas')
    expect(cartaHash({ root: 'bebidas', section: 'tragos-hub' })).toBe('#bebidas/tragos-hub')
  })

  it('entiende una dirección escrita a mano o mal copiada', () => {
    expect(parseCartaHash('#/Bebidas/Tragos%20HUB!')).toEqual({
      root: 'bebidas',
      section: 'tragos-hub',
    })
    expect(parseCartaHash('#%E0%A4%A')).toEqual({ root: 'e0-a4-a', section: null })
  })

  it('un rubro que ya no está lleva al inicio; una sección que no está, al rubro', () => {
    expect(resolveCartaPlace(roots, { root: 'menu-del-mediodia', section: null })).toEqual({
      root: null,
      section: null,
    })
    const place = resolveCartaPlace(roots, { root: 'comida', section: 'sushi' })
    expect(place.root?.name).toBe('Comida')
    expect(place.section).toBeNull()
    const exact = resolveCartaPlace(roots, { root: 'comida', section: 'pizza' })
    expect(exact.section?.title).toBe('Pizza')
  })
})

describe('el saludo', () => {
  it('sigue la hora del bar', () => {
    expect(daypartOf(6 * 60)).toBe('morning')
    expect(daypartOf(11 * 60 + 59)).toBe('morning')
    expect(daypartOf(12 * 60)).toBe('afternoon')
    expect(daypartOf(19 * 60 + 59)).toBe('afternoon')
    expect(daypartOf(20 * 60)).toBe('night')
    // A las 3 de la mañana en un bar sigue siendo de noche.
    expect(daypartOf(3 * 60)).toBe('night')
    expect(daypartOf(5 * 60 + 59)).toBe('night')
  })

  it('saluda por el nombre si el celular ya es del club', () => {
    expect(cartaGreeting('night')).toBe('Buenas noches')
    expect(cartaGreeting('morning', 'Nacho')).toBe('Buen día, Nacho')
    expect(cartaGreeting('afternoon', '  María José  ')).toBe('Buenas tardes, María')
    expect(cartaGreeting('night', '   ')).toBe('Buenas noches')
  })
})
