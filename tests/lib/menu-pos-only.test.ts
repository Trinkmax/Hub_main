import { describe, expect, it } from 'vitest'
import { chargeCategoryIds, withoutCharges } from '@/lib/menu/pos-only'

const cat = (id: string, parent_id: string | null = null, pos_only = false) => ({
  id,
  parent_id,
  pos_only,
})
const item = (id: string, category_id: string | null) => ({ id, category_id })

describe('rubros solo para cobrar', () => {
  const categories = [
    cat('noches', 'eventos'),
    cat('eventos', null, true),
    cat('comida'),
    cat('pizza', 'comida'),
  ]

  it('vale para el rubro y para todo lo que tiene adentro', () => {
    expect([...chargeCategoryIds(categories)].sort()).toEqual(['eventos', 'noches'])
    expect(chargeCategoryIds([cat('comida'), cat('pizza', 'comida')]).size).toBe(0)
    // Una base sin la columna, o un rubro que se apunta a sí mismo.
    expect(chargeCategoryIds([{ id: 'a', parent_id: 'a' }]).size).toBe(0)
  })

  it('la carta del cliente no los muestra, y lo demás queda igual', () => {
    const menu = withoutCharges({
      categories,
      items: [item('e-ramen', 'noches'), item('e-pizza', 'eventos'), item('muzza', 'pizza')],
    })
    expect(menu.categories.map((each) => each.id)).toEqual(['comida', 'pizza'])
    expect(menu.items.map((each) => each.id)).toEqual(['muzza'])
  })
})
