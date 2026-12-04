import { describe, expect, it } from 'vitest'
import {
  counterAlias,
  isCounterSale,
  placeNoun,
  placeTitle,
  placeWithName,
  spotWords,
  tablesAndSales,
} from '@/lib/pos/place'

describe('cómo se nombra una cuenta', () => {
  it('una mesa por su número, una venta de mostrador por el suyo', () => {
    expect(placeTitle({ table_label: '12', kind: 'table' })).toBe('Mesa 12')
    expect(placeTitle({ table_label: null, kind: 'quick', counter_number: 205 })).toBe(
      'Mostrador 205',
    )
    // Todavía no se mandó: no tiene número.
    expect(placeTitle({ kind: 'quick' })).toBe('Mostrador')
    expect(placeTitle({ kind: 'delivery' })).toBe('Delivery')
    expect(placeTitle({ kind: 'table' })).toBe('Sin mesa')
  })

  it('con el nombre, si lo hay', () => {
    expect(placeWithName({ kind: 'quick', counter_number: 205, alias: ' Martín ' })).toBe(
      'Mostrador 205 · Martín',
    )
    expect(placeWithName({ kind: 'quick', counter_number: 205, alias: '  ' })).toBe('Mostrador 205')
  })

  it('si al final se sientan, es una mesa', () => {
    expect(isCounterSale({ kind: 'quick' })).toBe(true)
    expect(isCounterSale({ kind: 'quick', table_label: '14' })).toBe(false)
    expect(placeNoun({ kind: 'quick' })).toBe('venta')
    expect(placeNoun({ kind: 'table', table_label: '14' })).toBe('mesa')
  })

  it('saca el nombre de una que llega nombrada entera (así la reciben las comanderas)', () => {
    expect(counterAlias('Mostrador 205 · Martín')).toBe('Martín')
    expect(counterAlias('Mostrador 205')).toBeNull()
    expect(counterAlias('Mostrador · Lu')).toBe('Lu')
    expect(counterAlias('Martín')).toBe('Martín')
    // Alguien que se llama parecido no pierde el nombre.
    expect(counterAlias('Mostradora')).toBe('Mostradora')
    expect(counterAlias(null)).toBeNull()
  })

  it('cuenta las mesas y lo del mostrador por separado', () => {
    const words = (tables: number, sales: number) =>
      tablesAndSales(tables, sales, 'mesa abierta', 'mesas abiertas')
    expect(words(9, 0)).toBe('9 mesas abiertas')
    expect(words(1, 2)).toBe('1 mesa abierta y 2 ventas de mostrador')
    expect(words(0, 1)).toBe('1 venta de mostrador')
    expect(words(0, 0)).toBe('0 mesas abiertas')
  })

  it('en las listas del panel no dice «Mesa Mostrador 205»', () => {
    expect(spotWords('12')).toBe('Mesa 12')
    expect(spotWords('Barra 3')).toBe('Mesa Barra 3')
    expect(spotWords('Mostrador 205')).toBe('Mostrador 205')
    expect(spotWords('Mostrador')).toBe('Mostrador')
  })
})
