import { describe, expect, it } from 'vitest'
import { buildOpening } from '@/lib/pos/branches/checklist'
import {
  branchColumns,
  describeBranchChange,
  invertBranchChanges,
  planBranchPatch,
} from '@/lib/pos/branches/patch'
import { updateBranchSchema } from '@/lib/pos/branches/schemas'
import type { Branch, BranchChange } from '@/lib/pos/branches/types'
import { DEFAULT_POS_SETTINGS } from '@/lib/pos/settings/types'

/**
 * El alias para transferencias de cada sucursal (lista de los socios, 06/12/2026): «En "Configuración", "Sucursales",
 * poder diferenciar las sucursales, para modificar el alias de una o la otra». Vacío = el de todo el bar.
 */

const CERRO: Branch = {
  id: '22222222-2222-4222-8222-000000000002',
  name: 'Cerro',
  shortName: null,
  slug: 'cerro',
  color: '#a8452d',
  address: null,
  position: 1,
  isDefault: false,
  active: true,
  updatedAt: '2026-12-06T12:00:00.000+00:00',
  transferAlias: null,
  transferHolder: null,
}

describe('el alias de una sucursal', () => {
  it('se guarda como cualquier dato de la sucursal, en su columna', () => {
    const change: BranchChange = {
      field: 'transferAlias',
      value: 'hub.cerro.mp',
      expected: null,
    }
    const plan = planBranchPatch(CERRO, [change])
    expect(plan).toMatchObject({ kind: 'write', fields: ['transferAlias'] })
    if (plan.kind !== 'write') return
    expect(branchColumns(plan.fields, plan.next)).toEqual({ transfer_alias: 'hub.cerro.mp' })
    expect(describeBranchChange(change, 'Cerro')).toBe('Cerro: alias guardado')
    // Deshacer lo vuelve a dejar con el de todo el bar.
    expect(invertBranchChanges([change])).toEqual([
      { field: 'transferAlias', value: null, expected: 'hub.cerro.mp' },
    ])
    expect(
      describeBranchChange(
        { field: 'transferAlias', value: null, expected: 'hub.cerro.mp' },
        'Cerro',
      ),
    ).toBe('Cerro: usa el alias de todo el bar')
  })

  it('si otra persona lo cambió mientras tanto, no se pisa', () => {
    const now = { ...CERRO, transferAlias: 'otro.alias.mp' }
    expect(
      planBranchPatch(now, [{ field: 'transferAlias', value: 'hub.cerro.mp', expected: null }]),
    ).toEqual({ kind: 'conflict', fields: ['transferAlias'] })
  })

  it('se valida como el del bar: un alias o un CBU; vacío vuelve al de todo el bar', () => {
    const parse = (value: string | null) =>
      updateBranchSchema.safeParse({
        branchId: CERRO.id,
        changes: [{ field: 'transferAlias', value, expected: null }],
      })
    expect(parse(' hub.cerro.mp ').data?.changes[0]?.value).toBe('hub.cerro.mp')
    expect(parse('0000003100012345678901').success).toBe(true)
    expect(parse('').data?.changes[0]?.value).toBeNull()
    expect(parse('abc').success).toBe(false)
    const holder = updateBranchSchema.safeParse({
      branchId: CERRO.id,
      changes: [{ field: 'transferHolder', value: '  HUB   Cerro SAS ', expected: null }],
    })
    expect(holder.data?.changes[0]?.value).toBe('HUB Cerro SAS')
  })
})

describe('la lista de apertura de cada sucursal', () => {
  const open = (settingsAlias: string | null, branchAlias: string | null) =>
    buildOpening({
      facts: {
        sectors: 3,
        tables: 25,
        looseTables: 0,
        openTables: 0,
        hasHistory: false,
        unavailable: 0,
        ownPrices: 0,
        kitchenSeenAt: '2026-12-06T00:40:00Z',
        registers: null,
      },
      menu: { products: 10, stations: [], unassigned: [] },
      team: { owner: 1, cashier: 1, waiter: 1, kitchen: 1, host: 0 },
      settings: { ...DEFAULT_POS_SETTINGS, transferAlias: settingsAlias },
      branchAlias,
      now: new Date('2026-12-06T21:00:00Z'),
      timeZone: 'America/Argentina/Cordoba',
    }).steps.find((step) => step.id === 'charge')

  it('dice el alias de la sucursal si tiene uno propio', () => {
    expect(open('hub.bar.mp', 'hub.cerro.mp')?.detail).toMatch(/^Alias hub\.cerro\.mp\./)
  })

  it('sin uno propio, el de todo el bar; sin ninguno, falta', () => {
    expect(open('hub.bar.mp', null)?.detail).toMatch(/^Alias hub\.bar\.mp\./)
    expect(open(null, null)).toMatchObject({ state: 'todo', issue: 'no_alias' })
    expect(open(null, 'hub.cerro.mp')).toMatchObject({ state: 'done' })
  })
})
