import { describe, expect, it } from 'vitest'
import {
  catalogAt,
  hasOwnWeekdays,
  itemAt,
  placeText,
  supplierAt,
  weekdaysAt,
  zonesAt,
} from '@/lib/purchasing/branch-catalog'
import { dataIssues } from '@/lib/purchasing/checks'
import type { PurItem, PurSupplier, PurZone } from '@/lib/purchasing/types'

/**
 * Compras por sucursal, entrega 2 (HUB, 06/12/2026). Tomás: «necesito separar el panel de compras en sucursales. Tengo
 * distintos espacios de guardado y distinta gente que hace el stock»; y los socios: «modificar los días de entrega de
 * PROVEEDORES, según la sucursal». La lista de insumos y los proveedores son del bar; las zonas, la zona y el objetivo
 * de cada insumo y los días de entrega, de cada sucursal.
 */

const ALTA = 'b-alta'
const CERRO = 'b-cerro'

const zone = (id: string, name: string, branchId: string | null, sortOrder = 10): PurZone => ({
  id,
  name,
  area: null,
  sortOrder,
  active: true,
  branchId,
})

const ZONES = [
  zone('z-camara', 'Cámara de frío', ALTA, 10),
  zone('z-almacen', 'Almacén', ALTA, 20),
  zone('z-patio', 'Freezer del patio', CERRO, 10),
]

const cebolla = (over: Partial<PurItem> = {}): PurItem => ({
  id: 'i-cebolla',
  code: null,
  name: 'Cebolla blanca',
  brand: null,
  // Lo guardado en el insumo: lo de la principal.
  zoneId: 'z-camara',
  unit: 'kg',
  frequency: 'frequent',
  targetQty: 15,
  places: {
    [ALTA]: { zoneId: 'z-camara', targetQty: 15 },
    [CERRO]: { zoneId: 'z-patio', targetQty: 6 },
  },
  packLabel: 'Por kg',
  packSize: 1,
  supplierId: 's-mondino',
  notes: null,
  active: true,
  ...over,
})

const mondino = (over: Partial<PurSupplier> = {}): PurSupplier => ({
  id: 's-mondino',
  name: 'Matías Mondino',
  contactName: null,
  whatsapp: '5493511234567',
  deliveryWeekdays: [1, 4],
  branchWeekdays: { [CERRO]: [2, 5] },
  leadDays: 1,
  notes: null,
  active: true,
  ...over,
})

describe('el catálogo visto desde una sucursal', () => {
  it('cada sucursal recorre sus zonas; las de antes de la migración (sin sucursal) entran en todas', () => {
    expect(zonesAt(ZONES, ALTA).map((z) => z.name)).toEqual(['Cámara de frío', 'Almacén'])
    expect(zonesAt(ZONES, CERRO).map((z) => z.name)).toEqual(['Freezer del patio'])
    expect(zonesAt([zone('z-vieja', 'Freezer', null)], CERRO).map((z) => z.name)).toEqual([
      'Freezer',
    ])
    expect(zonesAt(ZONES, null)).toHaveLength(3)
  })

  it('la zona y el objetivo de un insumo son los de la sucursal', () => {
    expect(itemAt(cebolla(), CERRO)).toMatchObject({ zoneId: 'z-patio', targetQty: 6 })
    expect(itemAt(cebolla(), ALTA)).toMatchObject({ zoneId: 'z-camara', targetQty: 15 })
    // Sin sucursal, lo guardado.
    expect(itemAt(cebolla(), null)).toMatchObject({ zoneId: 'z-camara', targetQty: 15 })
  })

  it('sin fila para esa sucursal (antes de la migración) queda lo de la principal; una zona de otra, «sin zona»', () => {
    const before = cebolla({ places: {} })
    expect(itemAt(before, CERRO)).toMatchObject({ zoneId: 'z-camara', targetQty: 15 })
    expect(itemAt(before, CERRO, new Set(['z-patio']))).toMatchObject({
      zoneId: null,
      targetQty: 15,
    })
  })

  it('los días de entrega: los de la sucursal si tiene propios, si no los del proveedor', () => {
    expect(weekdaysAt(mondino(), CERRO)).toEqual([2, 5])
    expect(weekdaysAt(mondino(), ALTA)).toEqual([1, 4])
    expect(hasOwnWeekdays(mondino(), CERRO)).toBe(true)
    expect(hasOwnWeekdays(mondino(), ALTA)).toBe(false)
    expect(supplierAt(mondino(), CERRO).deliveryWeekdays).toEqual([2, 5])
    // Sin días propios, el mismo objeto: nada cambia.
    const own = mondino()
    expect(supplierAt(own, ALTA)).toBe(own)
  })

  it('el catálogo entero de una sucursal: sus zonas, sus objetivos y sus días', () => {
    const stored = { zones: ZONES, items: [cebolla()], suppliers: [mondino()] }
    const cerro = catalogAt(stored, CERRO)
    expect(cerro.zones.map((z) => z.id)).toEqual(['z-patio'])
    expect(cerro.items[0]).toMatchObject({ zoneId: 'z-patio', targetQty: 6 })
    expect(cerro.suppliers[0]?.deliveryWeekdays).toEqual([2, 5])
    expect(catalogAt(stored, null)).toBe(stored)
  })

  it('al lado de la ficha: dónde está en la otra sucursal', () => {
    expect(placeText(cebolla(), { id: CERRO, name: 'Cerro' }, ZONES)).toBe(
      'En Cerro: Freezer del patio · 6 kg',
    )
    expect(
      placeText(
        cebolla({ places: { [CERRO]: { zoneId: null, targetQty: null } } }),
        { id: CERRO, name: 'Cerro' },
        ZONES,
      ),
    ).toBe('En Cerro: sin zona · sin objetivo')
  })
})

describe('los datos para corregir, por sucursal', () => {
  const cerro = { id: CERRO, name: 'Cerro', slug: 'cerro', zoneCount: 1 }

  it('en un bar de una sola sucursal, como siempre (sin nombrarla)', () => {
    const issues = dataIssues({
      items: [cebolla({ zoneId: null, targetQty: null })],
      suppliers: [],
      recipes: [],
      upcoming: [],
    })
    expect(issues.map((i) => i.text)).toEqual([
      'Cebolla blanca: es frecuente y no tiene stock objetivo.',
      'Cebolla blanca: no tiene zona (la cocina lo cuenta al final, en «Sin zona»).',
    ])
  })

  it('con varias, dicen dónde falta y llevan a esa sucursal', () => {
    const issues = dataIssues({
      items: [cebolla({ zoneId: null, targetQty: null })],
      suppliers: [],
      recipes: [],
      upcoming: [],
      branch: cerro,
    })
    expect(issues.map((i) => i.text)).toEqual([
      'Cebolla blanca: es frecuente y no tiene stock objetivo en Cerro.',
      'Cebolla blanca: no tiene zona en Cerro (la cocina lo cuenta al final, en «Sin zona»).',
    ])
    expect(issues.map((i) => i.key)).toEqual([
      `i-target-${CERRO}-i-cebolla`,
      `i-zone-${CERRO}-i-cebolla`,
    ])
    expect(issues[0]?.target).toEqual({ kind: 'item', id: 'i-cebolla', branch: 'cerro' })
  })

  it('una sucursal sin zonas: un aviso para armar su recorrido, no uno por insumo', () => {
    const issues = dataIssues({
      items: [cebolla({ zoneId: null }), cebolla({ id: 'i-harina', name: 'Harina', zoneId: null })],
      suppliers: [],
      recipes: [],
      upcoming: [],
      branch: { ...cerro, zoneCount: 0 },
    })
    expect(issues.map((i) => i.key)).toEqual([`z-none-${CERRO}`])
    expect(issues[0]?.target).toEqual({ kind: 'zones', branch: 'cerro' })
    expect(issues[0]?.text).toMatch(/^Cerro todavía no tiene zonas/)
  })

  it('el WhatsApp es del proveedor (un aviso para todo el bar); los días, de cada sucursal', () => {
    const supplier = mondino({ whatsapp: null, deliveryWeekdays: [] })
    const run = (branch: typeof cerro) =>
      dataIssues({ items: [cebolla()], suppliers: [supplier], recipes: [], upcoming: [], branch })
    const inCerro = run(cerro)
    const inAlta = run({ id: ALTA, name: 'Alta Córdoba', slug: 'alta-cordoba', zoneCount: 2 })
    expect(inCerro.map((i) => i.key)).toEqual(['s-s-mondino', `s-days-${CERRO}-s-mondino`])
    expect(inAlta.map((i) => i.key)).toEqual(['s-s-mondino', `s-days-${ALTA}-s-mondino`])
    expect(inCerro[1]?.text).toBe(
      'Matías Mondino: faltan los días de entrega en Cerro (sin ellos no se calcula cuándo llega).',
    )
  })
})
