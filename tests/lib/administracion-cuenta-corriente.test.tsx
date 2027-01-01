import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * La pantalla «Cuenta corriente» de Compras y pagos ya dibujada: la fecha y el total arriba, la cuenta escrita en las
 * columnas, primero a quien se le debe, los que están en cero en un renglón, y lo que dice cuando no hay nada. Los
 * movimientos se piden al abrir un proveedor: acá se dibuja con ellos ya traídos.
 */

const ui = vi.hoisted(() => ({ branches: null as unknown }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/hub/administracion/compras/cuenta-corriente',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/branches/branch-scope-provider', () => ({
  useBranchScope: () => ui.branches,
}))
vi.mock(
  '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_lib/actions',
  () => ({ loadSupplierMovements: vi.fn() }),
)

import { documentHref } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/links'
import { AccountBoard } from '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_components/account-board'
import { sheetColumns } from '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_components/account-columns'
import { AccountMovements } from '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_components/account-movements'
import { AccountSheet } from '@/app/(manager)/[tenantSlug]/administracion/compras/cuenta-corriente/_components/account-sheet'
import {
  accountCountText,
  accountSpanOptions,
  groupAccounts,
  resolveAccountPeriod,
  type SupplierAccount,
} from '@/lib/accounting/supplier-accounts'
import { bookWordsIn } from './_books-words'
import {
  ALTA_ID,
  accountsOf,
  BRANCH_NAMES,
  CERRO_ID,
  movement,
  sampleSuppliers,
  supplier,
} from './_supplier-accounts'

const TODAY = '2026-12-31'

afterEach(() => {
  ui.branches = null
})

const html = (node: ReactElement) =>
  renderToStaticMarkup(node).replaceAll(String.fromCharCode(160), ' ')
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    // Los centavos van en letra más chica, en otra etiqueta.
    .replace(/(\d) ,(\d\d)/g, '$1,$2')
    .trim()

/** Los renglones de la planilla, cada uno con lo que dice cada celda. */
function rows(markup: string): string[][] {
  return [...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(([, row = '']) =>
    [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(([, cell = '']) => text(cell)),
  )
}

function screen(
  suppliers: readonly SupplierAccount[] = sampleSuppliers(),
  over: { hasta?: string; desde?: string; openId?: string } = {},
): string {
  const period = resolveAccountPeriod(over, TODAY)
  const accounts = accountsOf(suppliers, { to: period.to, from: period.from })
  const firstOn = '2026-10-12'
  const spanOptions = accountSpanOptions(period, firstOn)
  return html(
    <AccountBoard
      today={TODAY}
      to={period.to}
      desde={spanOptions.find((option) => option.span === period.span)?.param ?? null}
      days={accounts.days}
      firstOn={firstOn}
      countText={accountCountText(groupAccounts(suppliers))}
    >
      <AccountSheet
        tenantSlug="hub"
        today={TODAY}
        to={period.to}
        from={period.from}
        firstOn={firstOn}
        suppliers={suppliers}
        spanOptions={spanOptions}
        openId={over.openId ?? null}
        exportHref="/api/administracion/cuenta-corriente?slug=hub&hasta=2026-12-31"
        exportFileName="cuenta-corriente-proveedores-hub-2026-12-31.xlsx"
      />
    </AccountBoard>,
  )
}

/** Una clase que mira el ancho de la pantalla. */
const BY_SCREEN = /[\s"](max-)?sm:/

describe('la pantalla', () => {
  it('arriba, cuánto se debía y a cuántos', () => {
    const said = text(screen())
    expect(said).toContain('Hoy,')
    expect(said).toContain('les debés')
    expect(said).toContain('769.998,50')
    expect(said).toContain('a 1 proveedor · 1 con $ 2 a tu favor · 1 en cero')
  })

  it('los títulos son la cuenta, y el total de cada columna da el saldo', () => {
    const [titles = [], total = []] = rows(screen())
    expect(titles).toEqual([
      'Proveedor',
      expect.stringContaining('Saldo inicial'),
      expect.stringMatching(/^\+ ?Compras/),
      expect.stringMatching(/^− ?Pagos/),
      expect.stringMatching(/^− ?Notas de crédito/),
      expect.stringMatching(/^= ?Saldo al 31\/12/),
    ])
    expect(titles[1]).toContain('del 12/10')
    expect(total).toEqual([
      'Total',
      '999.998,00',
      '920.000,50',
      '1.100.000,00',
      '50.000,00',
      '769.998,50',
    ])
  })

  it('se acomoda a su propio ancho y no al de la pantalla: con Tex abierto al lado, también se ve el saldo', () => {
    const markup = screen()
    const table = markup.slice(markup.indexOf('<table'), markup.indexOf('</table>'))
    expect(table).toContain('@max-[47.5rem]:min-w-0!')
    expect(table).not.toMatch(BY_SCREEN)
  })

  it('primero a quien se le debe; a favor va dicho, y los que están en cero, en un renglón', () => {
    const body = rows(screen()).slice(2)
    expect(body.map((row) => row[0])).toEqual(['Norte', 'Bebidas López', '1 proveedor en cero'])
    expect(body[1]?.[5]).toContain('a favor')
    expect(body[1]?.[5]).not.toContain('-')
    expect(text(screen())).toContain('Además, 3 compras pagadas en el momento por $ 28.500')
  })

  it('un proveedor que viene en el link llega abierto, aunque esté en cero', () => {
    const list = sampleSuppliers()
    const bakery = list[2]
    if (!bakery) throw new Error('falta')
    const markup = screen(list, { openId: bakery.id })
    expect(rows(markup).map((row) => row[0])).toContain('Panadería Güemes')
    expect(markup).toMatch(/aria-expanded="true"[^>]*aria-controls="cuenta-/)
  })

  it('desde un mes: la primera columna es el saldo del día anterior y el botón queda marcado', () => {
    const markup = screen(sampleSuppliers('2026-12-01'), { desde: 'mes' })
    expect(rows(markup)[0]?.[1]).toContain('Saldo al 30/11')
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Diciembre/)
  })

  it('antes de que hubiera algo, lo explica y ofrece ir al primer día', () => {
    const said = text(screen([], { hasta: '2026-10-01' }))
    expect(said).toContain('todavía no había nada cargado')
    expect(said).toContain('Ir al 12 de octubre')
  })

  it('no dice nada de los libros', () => {
    expect(bookWordsIn(screen())).toEqual([])
    expect(bookWordsIn(screen(sampleSuppliers('2026-12-01'), { desde: 'mes' }))).toEqual([])
  })
})

describe('los movimientos de un proveedor', () => {
  const columns = sheetColumns({ startLabel: 'Saldo inicial', withOther: false })

  /** Ya traídos: la clave es la misma que arma la pantalla. */
  function opened(row: SupplierAccount, from: string | null = null, branch = 'todas'): string {
    const key = [
      row.id,
      TODAY,
      from ?? '',
      branch,
      row.movementCount,
      row.purchasesCents,
      row.paymentsCents,
      row.balanceCents,
      row.spotCents,
    ].join('|')
    const data = { startCents: row.startCents, movements: row.movements, spot: row.spot }
    return html(
      <table>
        <AccountMovements
          id="panel"
          tenantSlug="hub"
          supplier={row}
          columns={columns}
          to={TODAY}
          from={from}
          cache={new Map([[key, data]])}
        />
      </table>,
    )
  }

  it('cada uno en su columna, y al final cómo quedó la cuenta', () => {
    const [norte] = sampleSuppliers()
    if (!norte) throw new Error('falta')
    const list = rows(opened(norte))
    // La primera celda ocupa las columnas que ese movimiento deja vacías.
    expect(list[0]?.[0]).toContain('Saldo inicial')
    expect(list[1]?.[0]).toContain('15/11 Factura A 0003-00001234 Bebidas')
    expect(list[1]?.[1]).toBe('500.000,50')
    expect(list[2]?.[0]).toContain('Pago Con Mercado Pago · transferencia')
    expect(list[2]?.[1]).toBe('800.000,00')
    expect(list[4]?.[0]).toContain('Compra sin factura')
    expect(list[4]?.[1]).toBe('120.000,00 sin pagar')
    expect(list[4]?.slice(-1)[0]).toContain('770.000,50')
    // Cada uno abre su comprobante.
    for (const row of norte.movements) {
      expect(opened(norte)).toContain(`href="${documentHref('hub', row.documentId)}"`)
    }
    expect(text(opened(norte))).toContain('CUIT 30-71876543-5')
    // Como la planilla: miran el ancho de la planilla.
    expect(opened(norte)).not.toMatch(BY_SCREEN)
  })

  it('desde una fecha, el primero es lo que venía de antes', () => {
    const [norte] = sampleSuppliers('2026-12-01')
    if (!norte) throw new Error('falta')
    const [first] = rows(opened(norte, '2026-12-01'))
    expect(first?.[0]).toBe('30/11 Lo que venía de antes')
    expect(first?.slice(-1)[0]).toBe('700.000,50')
  })

  it('lo que se pagó en el momento va aparte, cerrado, y dice que no cambia el saldo', () => {
    const bakery = sampleSuppliers()[2]
    if (!bakery) throw new Error('falta')
    const said = text(opened(bakery))
    expect(said).toContain(
      'Además, 2 compras pagadas en el momento por $ 20.500,00: no cambian el saldo',
    )
    expect(said).not.toContain('Caja Bar')
  })

  it('un pago que se repartió con otra sucursal dice con cuál', () => {
    ui.branches = {
      filter: { ids: [ALTA_ID] },
      scope: { multi: true, isAll: false },
      byId: new Map([...BRANCH_NAMES].map(([id, name]) => [id, { id, name }])),
    }
    const shared = supplier('Norte', [
      movement('payment', '2026-12-02', -300_00, {
        share: 'other_branch',
        fullCents: 900_00,
        branchId: CERRO_ID,
      }),
    ])
    expect(text(opened(shared, null, ALTA_ID))).toContain(
      'Cargado en Cerro: de $ 900, esto fue a facturas de acá.',
    )
  })

  it('no dice nada de los libros', () => {
    for (const row of sampleSuppliers()) expect(bookWordsIn(opened(row))).toEqual([])
  })
})
