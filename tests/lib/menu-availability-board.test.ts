import { describe, expect, it } from 'vitest'
import {
  buildAvailabilityBoard,
  missingIn,
  missingSince,
  wholeBarBranch,
  wholeBarRows,
} from '@/lib/menu/availability-board'
import { type BranchSaleRow, indexBranchSales } from '@/lib/menu/branch-sales'
import type { MenuCategory, MenuItem } from '@/lib/menu/queries'
import { searchMenu } from '@/lib/menu/search'

/** La carta del que la prende y la apaga (el encargado): qué ve, qué no hay y desde cuándo. */

const category = (id: string, name: string, patch: Partial<MenuCategory> = {}): MenuCategory => ({
  id,
  name,
  position: 0,
  active: true,
  image_url: null,
  parent_id: null,
  ...patch,
})
const item = (id: string, name: string, patch: Partial<MenuItem> = {}): MenuItem => ({
  id,
  category_id: 'comida',
  name,
  description: null,
  price_cents: 1_000_000,
  points_override: null,
  position: 0,
  active: true,
  image_url: null,
  video_url: null,
  featured: false,
  tags: [],
  ...patch,
})
const menu = {
  categories: [
    category('comida', 'Comida'),
    category('bebidas', 'Bebidas', { position: 1 }),
    category('vieja', 'Navidad 2025', { active: false }),
  ],
  items: [
    item('rabas', 'Rabas'),
    item('pastrami', 'Pastrami', { position: 1 }),
    item('tallarines', 'Tallarines', { position: 2 }),
    item('ipa', 'IPA tirada', { category_id: 'bebidas' }),
    item('sprite', 'Sprite vieja', { category_id: 'bebidas', active: false }),
    item('budin', 'Budín', { category_id: 'vieja' }),
  ],
}
const off = (itemId: string, changedAt: string | null): BranchSaleRow => ({
  branchId: 'cerro',
  itemId,
  available: false,
  priceCents: null,
  changedAt,
})

describe('buildAvailabilityBoard', () => {
  it('con sucursales, solo lo que está en la carta: lo que se sacó del todo no se prende desde acá', () => {
    const board = buildAvailabilityBoard(menu, false)
    expect(board.items.map((entry) => entry.item.id)).toEqual([
      'rabas',
      'pastrami',
      'tallarines',
      'ipa',
    ])
  })

  it('en un bar de una sola sucursal también lo apagado: el interruptor es el de la carta', () => {
    const board = buildAvailabilityBoard(menu, true)
    expect(board.items.map((entry) => entry.item.id)).toContain('sprite')
    // El rubro apagado, no.
    expect(board.items.map((entry) => entry.item.id)).not.toContain('budin')
    expect(wholeBarRows(menu.items)).toEqual([
      { branchId: 'bar', itemId: 'sprite', available: false, priceCents: null },
    ])
    expect(wholeBarBranch('HUB!', null).name).toBe('HUB!')
  })

  it('se busca como en la carta del cliente', () => {
    const { index } = buildAvailabilityBoard(menu, false)
    expect(searchMenu(index, 'pastrmi').items[0]?.entry.item.id).toBe('pastrami')
    expect(searchMenu(index, 'birra').items.map((hit) => hit.entry.item.id)).toContain('ipa')
  })
})

describe('la pizarra: qué no hay', () => {
  const rows = [
    off('tallarines', '2026-11-27T15:00:00Z'),
    off('rabas', '2026-12-02T23:10:00Z'),
    off('pastrami', '2026-12-03T00:40:00Z'),
    { ...off('ipa', '2026-12-03T00:50:00Z'), available: true, priceCents: 500_000 },
  ]
  const board = buildAvailabilityBoard(menu, false)
  const sales = indexBranchSales(rows)
  const since = missingSince(rows)

  it('lo último que se apagó va primero; lo que ahí no se vende nunca, aparte', () => {
    const missing = missingIn(board.items, sales, 'cerro', since, '2026-11-30T00:00:00Z')
    expect(missing.recent.map((entry) => entry.item.id)).toEqual(['pastrami', 'rabas'])
    expect(missing.older.map((entry) => entry.item.id)).toEqual(['tallarines'])
  })

  it('lo que se acaba de tocar todavía no tiene hora: arriba de todo', () => {
    const fresh = indexBranchSales([...rows, off('ipa', null)])
    const missing = missingIn(board.items, fresh, 'cerro', since, '2026-11-30T00:00:00Z')
    expect(missing.recent[0]?.item.id).toBe('ipa')
    expect(missing.recent[0]?.since).toBeNull()
  })

  it('en la otra sucursal hay de todo', () => {
    const missing = missingIn(board.items, sales, 'alta', since, '2026-11-30T00:00:00Z')
    expect(missing).toEqual({ recent: [], older: [] })
  })
})
