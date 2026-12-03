import { describe, expect, it } from 'vitest'
import {
  categoryState,
  onlyItem,
  scopeItemIds,
  scopeLabel,
  toggleCategory,
  toggleItem,
} from '@/lib/promos/scope'
import { EMPTY_SCOPE, type PromoScope } from '@/lib/promos/types'

const menu = {
  categories: [
    { id: 'comida', name: 'Comida', parent_id: null },
    { id: 'burgers', name: 'Hamburguesas', parent_id: 'comida' },
    { id: 'lomos', name: 'Lomitos', parent_id: 'comida' },
    { id: 'tragos', name: 'Tragos', parent_id: null },
  ],
  items: [
    { id: 'bacon', name: 'Bacon', category_id: 'burgers' },
    { id: 'clasica', name: 'Clásica', category_id: 'burgers' },
    { id: 'chef', name: 'Lomo del Chef', category_id: 'lomos' },
    { id: 'fernet', name: 'Branca y Cola', category_id: 'tragos' },
    { id: 'suelto', name: 'Sin grupo', category_id: null },
  ],
}
const scope = (patch: Partial<PromoScope>): PromoScope => ({ ...EMPTY_SCOPE, ...patch })
const ids = (value: PromoScope) => [...scopeItemIds(value, menu)].sort()

describe('scopeItemIds — a qué productos va', () => {
  it('un grupo trae sus subgrupos; los que se sacaron a mano no entran', () => {
    expect(ids(scope({ categories: ['comida'] }))).toEqual(['bacon', 'chef', 'clasica'])
    expect(ids(scope({ categories: ['comida'], except: ['chef'] }))).toEqual(['bacon', 'clasica'])
    expect(ids(scope({ items: ['fernet'] }))).toEqual(['fernet'])
    expect(ids(scope({ all: true, except: ['suelto'] }))).toHaveLength(4)
    expect(ids(EMPTY_SCOPE)).toEqual([])
  })

  it('con una sola cosa no hay nada que elegir', () => {
    expect(onlyItem(scope({ items: ['fernet'] }), menu)).toBe('fernet')
    expect(onlyItem(scope({ categories: ['lomos'] }), menu)).toBe('chef')
    expect(onlyItem(scope({ categories: ['burgers'] }), menu)).toBeNull()
  })
})

describe('tocar en el armador', () => {
  it('un grupo entero, y sacarle un producto sin desarmarlo', () => {
    let value = toggleCategory(EMPTY_SCOPE, 'burgers', menu)
    expect(value).toEqual(scope({ categories: ['burgers'] }))
    expect(categoryState(value, 'burgers', menu)).toBe('all')
    expect(categoryState(value, 'comida', menu)).toBe('some')
    value = toggleItem(value, 'bacon', menu)
    expect(value).toEqual(scope({ categories: ['burgers'], except: ['bacon'] }))
    expect(categoryState(value, 'burgers', menu)).toBe('some')
    // Tocar el grupo otra vez lo completa; y otra, lo saca.
    value = toggleCategory(value, 'burgers', menu)
    expect(value).toEqual(scope({ categories: ['burgers'] }))
    expect(toggleCategory(value, 'burgers', menu)).toEqual(EMPTY_SCOPE)
  })

  it('productos sueltos: elegirlos de a uno no prende el grupo (lo nuevo no entra solo)', () => {
    let value = toggleItem(EMPTY_SCOPE, 'bacon', menu)
    value = toggleItem(value, 'clasica', menu)
    expect(value.items).toEqual(['bacon', 'clasica'])
    expect(value.categories).toEqual([])
    expect(toggleItem(value, 'bacon', menu).items).toEqual(['clasica'])
  })

  it('de «toda la carta» se sacan grupos y productos', () => {
    let value = toggleCategory(scope({ all: true }), 'tragos', menu)
    expect(ids(value)).toEqual(['bacon', 'chef', 'clasica', 'suelto'])
    value = toggleCategory(value, 'tragos', menu)
    expect(value).toEqual(scope({ all: true }))
    expect(ids(toggleItem(scope({ all: true }), 'chef', menu))).not.toContain('chef')
  })
})

describe('scopeLabel — en palabras', () => {
  it('grupos, productos y lo que se sacó', () => {
    expect(scopeLabel(scope({ categories: ['burgers'] }), menu)).toBe('Hamburguesas')
    expect(scopeLabel(scope({ categories: ['burgers'], items: ['fernet'] }), menu)).toBe(
      'Hamburguesas y Branca y Cola',
    )
    expect(scopeLabel(scope({ all: true, except: ['fernet'] }), menu)).toBe(
      'toda la carta, menos Branca y Cola',
    )
    expect(scopeLabel(EMPTY_SCOPE, menu)).toBe('')
  })
})
