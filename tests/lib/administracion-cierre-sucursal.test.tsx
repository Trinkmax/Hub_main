// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * El cierre del día de una sucursal, ya dibujado (entrega 2 de «Administración por sucursal»):
 *
 * - Mirando «Todas», primero se elige de qué sucursal es (y se ve lo que cada una ya cargó ese día).
 * - Con una sucursal sin caja en efectivo, el efectivo no se carga y la pantalla dice cómo seguir.
 * - El aviso de «ya hay un cierre» habla de la sucursal del cierre.
 */

const ui = vi.hoisted(() => ({
  multi: true,
  isAll: false,
  books: true,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/bar/administracion/ventas/cierre',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/accounting/actions/documents', () => ({
  postSalesClose: vi.fn(),
  undoDocument: vi.fn(),
}))
vi.mock('@/lib/accounting/actions/parties', () => ({ createParty: vi.fn(), saveParty: vi.fn() }))
vi.mock('@/components/administracion/accounting-provider', () => ({
  useAccounting: () => ({
    tenantSlug: 'bar',
    today: '2026-10-07',
    access: { read: true, write: true, admin: true },
    readOnly: false,
    openAction: () => {},
    closeAction: () => {},
    books: ui.books,
  }),
  useAccountingOptional: () => null,
  useBooks: () => ui.books,
}))
const AC = '6011ae59-1a30-4119-a45b-4152b1ba10ed'
const CERRO = '6380c468-cf88-495c-a0f3-85e42279a355'
const BRANCHES = [
  {
    id: AC,
    name: 'Alta Córdoba',
    shortName: 'Alta Córdoba',
    slug: 'alta-cordoba',
    color: '#b45309',
    address: null,
    position: 0,
    isDefault: true,
    openedOn: null,
    seatCapacity: null,
  },
  {
    id: CERRO,
    name: 'Cerro',
    shortName: 'Cerro',
    slug: 'cerro',
    color: '#0f766e',
    address: null,
    position: 1,
    isDefault: false,
    openedOn: null,
    seatCapacity: null,
  },
]
vi.mock('@/components/branches/branch-scope-provider', () => ({
  useBranchScope: () => ({
    slug: 'bar',
    surface: 'view',
    scope: {
      branches: ui.multi ? BRANCHES : BRANCHES.slice(0, 1),
      isAll: ui.isAll,
      ids: ui.isAll ? [AC, CERRO] : [CERRO],
      multi: ui.multi,
      canAll: ui.multi,
      unrestricted: true,
      source: 'param',
      currentId: ui.isAll ? null : CERRO,
      deviceId: null,
    },
    current: ui.isAll ? null : BRANCHES[1],
    byId: new Map(BRANCHES.map((b) => [b.id, b])),
    filter: { ids: ui.isAll ? null : [CERRO] },
    switching: false,
    pendingChoice: null,
    switchTo: () => {},
  }),
}))

import { CloseBranchPicker } from '@/app/(manager)/[tenantSlug]/administracion/ventas/cierre/_components/close-branch-picker'
import {
  type CloseMethod,
  SalesCloseForm,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/cierre/_components/sales-close-form'
import { describeCloseMethod } from '@/app/(manager)/[tenantSlug]/administracion/ventas/cierre/_lib/close-view'
import { prepare } from './accounting-fixtures'

afterEach(() => {
  ui.multi = true
  ui.isAll = false
})

function renderText(node: Parameters<typeof renderToString>[0]): string {
  return renderToString(node).replaceAll(' ', ' ').replaceAll('<!-- -->', '')
}

const DAY = '2026-10-07'

describe('el cierre de una sucursal', () => {
  const { ctx } = prepare()
  const methods = (noCashBox: boolean): CloseMethod[] =>
    [...ctx.methods.values()]
      .sort((a, b) => a.sort - b.sort)
      .map((m) => {
        const treasury = m.treasuryAccountId
          ? (ctx.treasuries.get(m.treasuryAccountId) ?? null)
          : null
        const isCash = m.kind === 'treasury' && treasury?.kind === 'cash'
        const view = describeCloseMethod(m, DAY, {
          treasury: isCash && noCashBox ? null : treasury,
          party: null,
          isCash,
          mercadoPago: false,
        })
        return {
          id: m.id,
          name: m.name,
          kind: m.kind,
          channel: m.channel,
          entersTo: view.entersTo,
          destination: view.destination,
          isCash,
          group: view.group,
          payer: view.payer,
          mercadoPago: false,
          noCashBox: isCash && noCashBox,
        }
      })

  const render = (overrides: Partial<Parameters<typeof SalesCloseForm>[0]> = {}) =>
    renderText(
      createElement(SalesCloseForm, {
        tenantSlug: 'bar',
        date: DAY,
        dayLabel: 'miércoles 07/10',
        ctx,
        firstOpenDate: null,
        methods: methods(false),
        salesPoints: [],
        rangeDefaults: [],
        customers: [],
        existing: [],
        branch: { id: CERRO, name: 'Cerro' },
        afterSaveHref: '/bar/administracion/ventas',
        afterSaveLabel: null,
        mercadoPago: null,
        ...overrides,
      }),
    )

  it('sin caja en efectivo, el efectivo no se carga: lo dice y lleva a Ajustes › Cajas', () => {
    const html = render({ methods: methods(true) })
    expect(html).toContain('Cerro no tiene caja en efectivo. Creala en Ajustes › Cajas.')
    expect(html).toContain('href="/bar/administracion/ajustes?tab=cajas"')
    // El campo del efectivo está apagado y no se pide el efectivo contado.
    const cash = [...ctx.methods.values()].find((m) => m.name === 'Efectivo')
    expect(cash).toBeDefined()
    const cashInput = html.split(`id="`).find((chunk) => chunk.includes(`-m-${cash?.id}"`))
    expect(cashInput).toContain('disabled')
    expect(html).not.toContain('Efectivo contado')
  })

  it('con caja en efectivo, como siempre', () => {
    const html = render()
    expect(html).not.toContain('no tiene caja en efectivo')
    expect(html).toContain('Efectivo contado')
  })

  it('el aviso de «ya hay un cierre» habla de la sucursal', () => {
    const html = render({ existing: [{ id: 'c1', title: 'Cierre del día', totalCents: 100_000 }] })
    expect(html).toContain('Cierre del miércoles 07/10 de Cerro')
    // Con una sola sucursal no se nombra.
    ui.multi = false
    const single = render({
      existing: [{ id: 'c1', title: 'Cierre del día', totalCents: 100_000 }],
    })
    expect(single).toContain('Cierre del miércoles 07/10:')
    expect(single).not.toContain('de Cerro')
  })
})

describe('mirando «Todas»: de qué sucursal es el cierre', () => {
  it('se elige acá, y se ve lo que cada sucursal ya cargó ese día', () => {
    ui.isAll = true
    const html = renderText(
      createElement(CloseBranchPicker, {
        value: null,
        date: DAY,
        base: '/bar/administracion',
        closes: [{ id: 'c1', title: 'Cierre del día', totalCents: 150_000_00, branchId: AC }],
      }),
    )
    expect(html).toContain('¿De qué sucursal es el cierre?')
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain('Alta Córdoba')
    expect(html).toContain('Cerro')
    expect(html).toContain('Cada sucursal carga su propio cierre')
    expect(html).toContain('Ya cargó su cierre')
    expect(html).toContain('href="/bar/administracion/comprobantes/c1"')
  })

  it('con una sola sucursal no se ve', () => {
    ui.multi = false
    const html = renderText(
      createElement(CloseBranchPicker, { value: null, date: DAY, base: '/bar/administracion' }),
    )
    expect(html).toBe('')
  })
})
