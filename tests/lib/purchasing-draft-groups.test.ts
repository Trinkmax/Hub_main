import { describe, expect, it } from 'vitest'
import { type DraftGroup, draftGroups, hayText, okProblem } from '@/lib/purchasing/draft-groups'
import type { PurItem, PurOrder, PurOrderLine, PurSupplier, PurZone } from '@/lib/purchasing/types'

/**
 * La planilla de «Para revisar y mandar» (docs/features/compras.md): un producto por renglón, ordenada por proveedor. Lo
 * que se fija acá es lo que pidió Tomás el 02/12/2026: al cambiarle el proveedor a un producto, se va con los de ese, y
 * lo que no tiene proveedor queda arriba.
 */

const supplier = (id: string, name: string): PurSupplier => ({
  id,
  name,
  contactName: null,
  whatsapp: null,
  deliveryWeekdays: [],
  branchWeekdays: {},
  leadDays: 1,
  notes: null,
  active: true,
})
const SUPPLIERS = [
  supplier('s-barracuda', 'Barracuda'),
  supplier('s-facio', 'Facio'),
  supplier('s-alba', 'Álba Panificados'),
]

const item = (id: string, name: string, supplierId: string | null): PurItem => ({
  id,
  code: null,
  name,
  brand: null,
  zoneId: id === 'i-rabas' ? 'z-freezer' : null,
  unit: 'kg',
  frequency: 'frequent',
  targetQty: 10,
  places: {},
  packLabel: null,
  packSize: 1,
  supplierId,
  notes: null,
  active: true,
})
const ITEMS = [
  item('i-mejillones', 'Mejillones', 's-barracuda'),
  item('i-rabas', 'Rabas', 's-barracuda'),
  item('i-queso', 'Queso', 's-facio'),
  item('i-azucar', 'Azúcar', null),
]
const ZONES: PurZone[] = [
  { id: 'z-freezer', name: 'Freezer', area: null, sortOrder: 1, active: true, branchId: null },
]

const line = (id: string, itemId: string, extra: Partial<PurOrderLine> = {}): PurOrderLine => ({
  id,
  itemId,
  name: ITEMS.find((i) => i.id === itemId)?.name ?? itemId,
  unit: 'kg',
  packLabel: null,
  packSize: 1,
  countedQty: 2,
  countState: 'exact',
  targetQty: 10,
  eventQty: 0,
  eventNames: [],
  inTransitQty: 0,
  suggestedPacks: 8,
  orderedPacks: 8,
  confirmedPacks: null,
  receivedState: null,
  receivedPacks: null,
  addedByHand: false,
  sortOrder: 1,
  ...extra,
})

const order = (
  id: string,
  supplierId: string | null,
  lines: PurOrderLine[],
  createdAt = '2026-12-01T10:00:00Z',
) =>
  ({
    id,
    branchId: 'b-alta',
    supplierId,
    status: 'draft',
    createdAt,
    expectedDate: null,
    supplierNote: null,
    lines,
  }) as PurOrder

const ORDERS = [
  order('o-facio', 's-facio', [line('l-queso', 'i-queso')]),
  order('o-barracuda', 's-barracuda', [
    line('l-mejillones', 'i-mejillones'),
    line('l-rabas', 'i-rabas'),
  ]),
  order('o-sin', null, [line('l-azucar', 'i-azucar', { orderedPacks: null })]),
]

const build = (
  touched: { packs?: Array<[string, number | null]>; moves?: Array<[string, string | null]> } = {},
  orders: PurOrder[] = ORDERS,
) =>
  draftGroups({
    orders,
    suppliers: SUPPLIERS,
    items: ITEMS,
    zones: ZONES,
    touched: { packs: new Map(touched.packs), moves: new Map(touched.moves) },
  })
const shape = (groups: DraftGroup[]) =>
  groups.map((g) => [g.supplier?.name ?? 'Sin proveedor', g.rows.map((r) => r.line.name)])

describe('la planilla, ordenada por proveedor', () => {
  it('lo que no tiene proveedor va primero; después, por nombre', () => {
    expect(shape(build())).toEqual([
      ['Sin proveedor', ['Azúcar']],
      ['Barracuda', ['Mejillones', 'Rabas']],
      ['Facio', ['Queso']],
    ])
    const alba = order('o-alba', 's-alba', [line('l-x', 'i-queso')])
    // Con tilde también ordena como en el diccionario.
    expect(shape(build({}, [...ORDERS, alba])).map(([name]) => name)).toEqual([
      'Sin proveedor',
      'Álba Panificados',
      'Barracuda',
      'Facio',
    ])
  })

  it('cambiarle el proveedor a un producto lo manda con los de ese, al final', () => {
    const groups = build({ moves: [['l-mejillones', 's-facio']] })
    expect(shape(groups)).toEqual([
      ['Sin proveedor', ['Azúcar']],
      ['Barracuda', ['Rabas']],
      ['Facio', ['Queso', 'Mejillones']],
    ])
    const moved = groups[2]?.rows[1]
    expect(moved).toMatchObject({
      moving: true,
      orderId: 'o-barracuda',
      supplierId: 's-facio',
      usualSupplierId: 's-barracuda',
      packs: 8,
    })
    // Sigue siendo el pedido que ya tenía Facio.
    expect(groups[2]?.key).toBe('o-facio')
  })

  it('si el proveedor no tenía pedido, aparece uno nuevo; y el que se queda vacío, desaparece', () => {
    const groups = build({
      moves: [
        ['l-queso', 's-alba'],
        ['l-azucar', 's-barracuda'],
      ],
    })
    expect(shape(groups)).toEqual([
      ['Álba Panificados', ['Queso']],
      ['Barracuda', ['Mejillones', 'Rabas', 'Azúcar']],
    ])
    expect(groups[0]).toMatchObject({ key: 'nuevo:s-alba', order: null })
  })

  it('volver al proveedor en el que ya estaba no es un movimiento', () => {
    const groups = build({ moves: [['l-queso', 's-facio']] })
    expect(groups[2]?.rows[0]?.moving).toBe(false)
  })

  it('dos pedidos para revisar del mismo proveedor quedan aparte; lo movido va al último, como en la base', () => {
    const older = order(
      'o-facio-viejo',
      's-facio',
      [line('l-viejo', 'i-rabas')],
      '2026-11-20T10:00:00Z',
    )
    const groups = build({ moves: [['l-mejillones', 's-facio']] }, [...ORDERS, older])
    const facio = groups.filter((g) => g.supplier?.name === 'Facio')
    expect(facio).toHaveLength(2)
    expect(facio.find((g) => g.key === 'o-facio')?.rows.map((r) => r.line.name)).toEqual([
      'Queso',
      'Mejillones',
    ])
  })

  it('lo recién escrito se ve en el momento, también «a definir» y «no lo pido»', () => {
    const groups = build({
      packs: [
        ['l-queso', null],
        ['l-rabas', 0],
        ['l-azucar', 12.5],
      ],
    })
    const packs = Object.fromEntries(
      groups.flatMap((g) => g.rows).map((r) => [r.line.name, r.packs]),
    )
    expect(packs).toEqual({ Azúcar: 12.5, Mejillones: 8, Rabas: 0, Queso: null })
  })

  it('dice dónde se guarda cada producto, si tiene zona', () => {
    const rows = build().flatMap((g) => g.rows)
    expect(rows.find((r) => r.line.name === 'Rabas')?.zone).toBe('Freezer')
    expect(rows.find((r) => r.line.name === 'Queso')?.zone).toBeNull()
  })
})

describe('lo que hay', () => {
  it('como lo contó la cocina', () => {
    const hay = (extra: Partial<PurOrderLine>) => hayText(line('l', 'i-queso', extra))
    expect(hay({ countState: 'exact', countedQty: 2.5 })).toBe('2,5 kg')
    expect(hay({ countState: 'low', countedQty: 3 })).toBe('≈ 3 kg')
    expect(hay({ countState: 'none', countedQty: 0 })).toBe('0 kg')
    expect(hay({ countState: 'enough', countedQty: null })).toBe('alcanza')
    expect(hay({ countState: null, countedQty: null })).toBe('no se contó')
    expect(hay({ countState: null, countedQty: null, addedByHand: true })).toBe('–')
  })
})

describe('el OK de cada proveedor', () => {
  const groupNamed = (groups: DraftGroup[], name: string): DraftGroup => {
    const found = groups.find((g) => (g.supplier?.name ?? 'Sin proveedor') === name)
    if (!found) throw new Error(name)
    return found
  }

  it('con todo definido, se puede', () => {
    expect(okProblem(groupNamed(build(), 'Barracuda'))).toBeNull()
  })

  it('sin proveedor, con algo a definir o sin nada para pedir, dice qué falta', () => {
    expect(okProblem(groupNamed(build(), 'Sin proveedor'))).toBe(
      'Elegile un proveedor a cada producto.',
    )
    const missing = build({ packs: [['l-rabas', null]] })
    expect(okProblem(groupNamed(missing, 'Barracuda'))).toBe('Falta cuánto pedir de Rabas.')
    const nothing = build({ packs: [['l-queso', 0]] })
    expect(okProblem(groupNamed(nothing, 'Facio'))).toBe(
      'No hay nada para pedirle: usá «Hoy no pido».',
    )
  })
})
