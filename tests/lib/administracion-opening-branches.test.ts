import { describe, expect, it } from 'vitest'
import {
  allBranchesOpened,
  namesList,
  type OpeningDoc,
  openingBranchStates,
  openingForBranch,
  sharedTreasuriesElsewhere,
  treasuriesForOpening,
} from '@/app/(manager)/[tenantSlug]/administracion/configurar/_lib/opening-branches'

/**
 * Los saldos iniciales por sucursal (01/12/2026, «no se puede seleccionar una sola sucursal»): cada sucursal carga
 * los suyos una vez, una apertura sin sucursal vale para todas y las cajas de todo el bar van con la principal.
 */

const ALTA = { id: 'alta', name: 'Alta Córdoba', isDefault: true }
const CERRO = { id: 'cerro', name: 'Cerro', isDefault: false }

function doc(branchId: string | null, seq = 96): OpeningDoc {
  return {
    id: `doc-${branchId ?? 'bar'}`,
    seq,
    branchId,
    totalCents: 3_130_257_342,
    createdByName: 'Ignacio Baldovino',
    createdAt: '2026-12-01T11:10:00Z',
  }
}

const TREASURIES = [
  { id: 'caja', name: 'Caja Efectivo', branchId: 'alta' },
  { id: 'caja-cerro', name: 'Caja Cerro', branchId: 'cerro' },
  { id: 'mp', name: 'Mercado Pago', branchId: null },
  { id: 'bbva', name: 'BBVA SAS', branchId: null },
]

describe('saldos iniciales por sucursal', () => {
  it('cada sucursal con la suya; la que no la tiene, pendiente', () => {
    const states = openingBranchStates([ALTA, CERRO], [doc('alta')])
    expect(states.map((s) => [s.branch.name, s.doc?.id ?? null])).toEqual([
      ['Alta Córdoba', 'doc-alta'],
      ['Cerro', null],
    ])
    expect(allBranchesOpened(states)).toBe(false)
  })

  it('una apertura sin sucursal (de antes de separar) vale para todas', () => {
    expect(openingForBranch([doc(null)], 'cerro')?.id).toBe('doc-bar')
    expect(allBranchesOpened(openingBranchStates([ALTA, CERRO], [doc(null)]))).toBe(true)
  })

  it('la propia gana sobre la de todo el bar', () => {
    expect(openingForBranch([doc(null), doc('cerro', 12)], 'cerro')?.seq).toBe(12)
  })

  it('sin sucursales no hay nada que mirar', () => {
    expect(allBranchesOpened([])).toBe(false)
  })

  it('las cajas: las de la sucursal y, en la principal, las de todo el bar', () => {
    expect(treasuriesForOpening(TREASURIES, ALTA).map((t) => t.id)).toEqual(['caja', 'mp', 'bbva'])
    expect(treasuriesForOpening(TREASURIES, CERRO).map((t) => t.id)).toEqual(['caja-cerro'])
    // Un bar de una sola sucursal: todas, como siempre.
    expect(treasuriesForOpening(TREASURIES, null)).toHaveLength(4)
  })

  it('en otra sucursal se dice dónde van las de todo el bar', () => {
    const elsewhere = sharedTreasuriesElsewhere(TREASURIES, CERRO)
    expect(namesList(elsewhere.map((t) => t.name))).toBe('Mercado Pago y BBVA SAS')
    expect(sharedTreasuriesElsewhere(TREASURIES, ALTA)).toEqual([])
    expect(sharedTreasuriesElsewhere(TREASURIES, null)).toEqual([])
  })

  it('la lista de nombres en castellano', () => {
    expect(namesList([])).toBe('')
    expect(namesList(['Mercado Pago'])).toBe('Mercado Pago')
    expect(namesList(['A', 'B', 'C'])).toBe('A, B y C')
  })
})
