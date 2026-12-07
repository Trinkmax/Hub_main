import { describe, expect, it } from 'vitest'
import { barSectionName, branchScopeForPath } from '@/lib/branches/sections'
import { draftOutcome, NO_EDIT } from '@/lib/purchasing/draft'
import { claimMessage, deliveryPlaces, orderMessage } from '@/lib/purchasing/whatsapp'

/**
 * Compras por sucursal (docs/features/compras.md › Por sucursal): el selector de arriba mira los pedidos de cada
 * sucursal, y el WhatsApp al proveedor dice a cuál va cuando hay más de una.
 */

const ALTA = { id: 'b-alta', name: 'Alta Córdoba', address: 'Av. Japón 2000' }
const CERRO = { id: 'b-cerro', name: 'Cerro', address: null }

describe('qué de Compras se mira por sucursal', () => {
  it('los pedidos (el panel) siguen al selector', () => {
    expect(branchScopeForPath('/hub/compras', 'hub')).toBe('branch')
    expect(branchScopeForPath('/hub/compras?tab=x', 'hub')).toBe('branch')
  })

  it('insumos y su planilla siguen al selector: las zonas y los objetivos son de cada sucursal (06/12/2026)', () => {
    expect(branchScopeForPath('/hub/compras/insumos', 'hub')).toBe('branch')
    expect(branchScopeForPath('/hub/compras/insumos/planilla', 'hub')).toBe('branch')
  })

  it('proveedores sigue al selector: los días de entrega son de cada sucursal (07/12/2026)', () => {
    expect(branchScopeForPath('/hub/compras/proveedores', 'hub')).toBe('branch')
  })

  it('el recetario es del bar, y el selector lo dice en una frase que cierra', () => {
    expect(branchScopeForPath('/hub/compras/recetas/abc', 'hub')).toBe('bar')
    expect(barSectionName('/hub/compras/recetas', 'hub')).toBe('El recetario')
  })

  it('el stock de la cocina es del salón: la sucursal del equipo', () => {
    expect(branchScopeForPath('/hub/salon/stock', 'hub')).toBe('branch')
  })
})

describe('a qué sucursal va el pedido, en el WhatsApp', () => {
  it('con una sola sucursal no se dice (el proveedor ya sabe a dónde va)', () => {
    expect(deliveryPlaces([ALTA])).toEqual({})
    expect(deliveryPlaces([])).toEqual({})
  })

  it('con dos, el nombre y la dirección si la tiene', () => {
    expect(deliveryPlaces([ALTA, CERRO])).toEqual({
      'b-alta': 'Alta Córdoba, Av. Japón 2000',
      'b-cerro': 'Cerro',
    })
  })

  const base = {
    senderName: 'HUB',
    contactName: 'Pablo',
    expectedDate: '2026-12-02',
    lines: [{ name: 'Limón', packs: 3, packLabel: 'Por kg', packSize: 1, unit: 'kg' }],
    note: null,
  }

  it('el pedido lo dice al lado del día, y sin sucursal queda como antes', () => {
    const withPlace = orderMessage({ ...base, deliverTo: 'Cerro' })
    expect(withPlace).toContain('Te paso el pedido para el ')
    expect(withPlace).toContain(' (entrega en Cerro):')
    expect(orderMessage({ ...base, deliverTo: null })).not.toContain('entrega en')
    expect(orderMessage(base)).toBe(orderMessage({ ...base, deliverTo: null }))
  })

  it('sin día de entrega también lo dice', () => {
    expect(orderMessage({ ...base, expectedDate: null, deliverTo: 'Cerro' })).toContain(
      'Te paso el pedido (entrega en Cerro):',
    )
  })

  it('el reclamo dice de qué sucursal era el pedido', () => {
    const claim = claimMessage({
      senderName: 'HUB',
      contactName: null,
      receivedDate: '2026-12-02',
      lines: [
        { name: 'Limón', packs: 3, packLabel: 'Por kg', packSize: 1, unit: 'kg', receivedPacks: 1 },
      ],
      deliverTo: 'Alta Córdoba, Av. Japón 2000',
    })
    expect(claim).toContain('(entrega en Alta Córdoba, Av. Japón 2000) hubo diferencias')
  })

  it('el borrador (panel, Tex y el que se guarda) arma el mismo mensaje con la sucursal', () => {
    const outcome = draftOutcome({
      order: {
        expectedDate: '2026-12-02',
        lines: [
          {
            id: 'l1',
            itemId: 'i1',
            name: 'Limón',
            unit: 'kg',
            packLabel: 'Por kg',
            packSize: 1,
            countedQty: null,
            countState: null,
            targetQty: null,
            eventQty: 0,
            eventNames: [],
            inTransitQty: 0,
            suggestedPacks: 3,
            orderedPacks: 3,
            confirmedPacks: null,
            receivedState: null,
            receivedPacks: null,
            addedByHand: false,
            sortOrder: 1,
          },
        ],
      },
      supplier: { contactName: 'Pablo', deliveryWeekdays: [], leadDays: 0 },
      edit: NO_EDIT,
      senderName: 'HUB',
      deliverTo: 'Cerro',
      today: '2026-11-30',
    })
    expect(outcome.message).toBe(
      orderMessage({
        ...base,
        expectedDate: outcome.expectedDate,
        deliverTo: 'Cerro',
      }),
    )
  })
})
