/**
 * El Excel de «Cuenta corriente» (`lib/accounting/supplier-accounts-sheet.ts`). Lo que se fija:
 * - cada fórmula da el número que lleva escrito: se vuelven a calcular acá una por una, como lo hace Excel al abrirlo;
 * - lo que se debía a cada uno es lo mismo en «Saldos» que en el último renglón de sus movimientos;
 * - los saldos iniciales van con su fecha y su sucursal, y lo que se pagó en el momento va aparte y no suma;
 * - se arma el archivo de verdad y se vuelve a leer.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { groupAccounts, type SupplierAccounts } from '@/lib/accounting/supplier-accounts'
import {
  SUPPLIER_ACCOUNTS_FONT,
  supplierAccountsFileName,
  supplierAccountsSheets,
} from '@/lib/accounting/supplier-accounts-sheet'
import { readWorkbookSheet } from '@/lib/imports/xlsx'
import { buildXlsx, type XlsxCell, type XlsxSheetSpec } from '@/lib/xlsx/write'
import { bookWordsIn } from './_books-words'
import {
  ALTA_ID,
  accountsOf,
  BRANCH_NAMES,
  CERRO_ID,
  movement,
  sampleSuppliers,
  spot,
  supplier,
} from './_supplier-accounts'

const DOWNLOADED = '31/12/2026 14:43'

function workbook(accounts: SupplierAccounts, branchName: string | null = null): XlsxSheetSpec[] {
  return supplierAccountsSheets({
    accounts,
    barName: 'Bar de prueba',
    branchName,
    branchNames: BRANCH_NAMES,
    downloadedAt: DOWNLOADED,
  })
}

// ─── Leer las hojas ──────────────────────────────────────────────────────────

type Value = string | number | null

function part(cell: XlsxCell | undefined): { value: Value; formula?: string } {
  if (cell === undefined || cell === null) return { value: null }
  return typeof cell === 'object' ? { value: cell.value, formula: cell.formula } : { value: cell }
}

function sheetNamed(sheets: readonly XlsxSheetSpec[], name: string): XlsxSheetSpec {
  const found = sheets.find((sheet) => sheet.name === name)
  if (!found) throw new Error(`no está la hoja «${name}»: ${sheets.map((s) => s.name).join(', ')}`)
  return found
}

/** Los renglones de la tabla, cada uno como «título → valor». */
function records(sheet: XlsxSheetSpec): Record<string, Value>[] {
  const header = sheet.table?.headerRow ?? 0
  const titles = (sheet.rows[header - 1] ?? []).map((cell) => String(part(cell).value))
  return sheet.rows
    .slice(header, sheet.table?.lastRow)
    .map((row) => Object.fromEntries(titles.map((title, i) => [title, part(row[i]).value])))
}

/** Todo lo que se lee en el libro. */
function textOf(sheets: readonly XlsxSheetSpec[]): string {
  return sheets
    .flatMap((sheet) => [
      sheet.name,
      sheet.print?.footer,
      ...sheet.rows.flat().map((c) => part(c).value),
    ])
    .filter((value) => typeof value === 'string')
    .join('\n')
}

// ─── Calcular como Excel ─────────────────────────────────────────────────────

const columnIndex = (letters: string) =>
  [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1

/** Lo que usa el libro y nada más: `SUMIFS` con criterios iguales, `SUM`, `SUBTOTAL(109,…)` y sumas y restas de celdas. */
function calculator(sheets: readonly XlsxSheetSpec[]) {
  const cellAt = (sheet: XlsxSheetSpec, ref: string): { value: Value; formula?: string } => {
    const [, letters = '', row = ''] = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref) ?? []
    if (!letters) throw new Error(`referencia rara: ${ref}`)
    return part(sheet.rows[Number(row) - 1]?.[columnIndex(letters)])
  }
  const valueAt = (sheet: XlsxSheetSpec, ref: string): Value => {
    const cell = cellAt(sheet, ref)
    return cell.formula === undefined ? cell.value : evaluate(sheet, cell.formula)
  }
  const range = (sheet: XlsxSheetSpec, text: string): Value[] => {
    const [target = '', name] = text.split('!').reverse()
    const from = name === undefined ? sheet : sheetNamed(sheets, name)
    const [, letters = '', first = '', last = ''] =
      /^\$?([A-Z]+)\$?(\d+):\$?[A-Z]+\$?(\d+)$/.exec(target) ?? []
    return Array.from({ length: Number(last) - Number(first) + 1 }, (_, i) =>
      valueAt(from, `${letters}${Number(first) + i}`),
    )
  }
  const total = (values: readonly Value[]) =>
    values.reduce<number>((sum, value) => sum + (typeof value === 'number' ? value : 0), 0)

  function term(sheet: XlsxSheetSpec, text: string): number {
    const [, fn, args = ''] = /^(SUMIFS|SUM|SUBTOTAL)\((.*)\)$/.exec(text) ?? []
    if (!fn) {
      const value = valueAt(sheet, text)
      return typeof value === 'number' ? value : 0
    }
    if (fn === 'SUM') return total(range(sheet, args))
    if (fn === 'SUBTOTAL') {
      expect(args.startsWith('109,')).toBe(true)
      return total(range(sheet, args.slice(4)))
    }
    const [sums = '', ...rules] = args.split(',')
    const matches = range(sheet, sums).map(() => true)
    for (let i = 0; i < rules.length; i += 2) {
      const rule = rules[i + 1] ?? ''
      const wanted = rule.startsWith('"') ? rule.slice(1, -1) : valueAt(sheet, rule)
      range(sheet, rules[i] ?? '').forEach((value, row) => {
        // Excel compara sin mayúsculas.
        if (String(value).toLowerCase() !== String(wanted).toLowerCase()) matches[row] = false
      })
    }
    return total(range(sheet, sums).filter((_, row) => matches[row]))
  }

  function evaluate(sheet: XlsxSheetSpec, formula: string): number {
    const parts = formula.match(/[+-]?(?:[A-Z]+\([^)]*\)|\$?[A-Z]+\$?\d+)/g) ?? []
    expect(parts.join('')).toBe(formula)
    return parts.reduce((sum, piece) => {
      const body = piece.replace(/^[+-]/, '')
      return sum + (piece.startsWith('-') ? -1 : 1) * term(sheet, body)
    }, 0)
  }
  return evaluate
}

/** Cuántas fórmulas hay, después de comprobar que cada una da lo que lleva escrito. */
function checkFormulas(sheets: readonly XlsxSheetSpec[]): number {
  const evaluate = calculator(sheets)
  let count = 0
  for (const sheet of sheets) {
    sheet.rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        const { value, formula } = part(cell)
        if (formula === undefined) return
        count += 1
        const cents = Math.round(evaluate(sheet, formula) * 100)
        expect(cents, `${sheet.name} · fila ${r + 1}, columna ${c + 1}: ${formula}`).toBe(
          Math.round(Number(value) * 100),
        )
      })
    })
  }
  return count
}

// ─── Las pruebas ─────────────────────────────────────────────────────────────

const twins = () => [
  ...sampleSuppliers(),
  supplier('Norte', [movement('purchase', '2026-12-11', 77_00)]),
  // Lo que Excel leería como fórmula o como comodín no va en el nombre: la suma es por nombre.
  supplier('=Hielo* del Centro', [movement('purchase', '2026-12-12', 33_00)]),
  supplier('NORTE', [movement('purchase', '2026-12-12', 11_00)]),
]

describe('las fórmulas', () => {
  it.each([
    ['todo', () => accountsOf(sampleSuppliers())],
    ['desde diciembre', () => accountsOf(sampleSuppliers('2026-12-01'), { from: '2026-12-01' })],
    ['con nombres repetidos', () => accountsOf(twins())],
    [
      'con ajustes',
      () =>
        accountsOf([
          ...sampleSuppliers(),
          supplier('Con ajuste', [
            movement('purchase', '2026-12-01', 500_00),
            movement('other', '2026-12-02', -120_00),
            movement('other', '2026-12-03', 20_00),
          ]),
        ]),
    ],
    ['un solo proveedor', () => accountsOf(sampleSuppliers().slice(1, 2))],
  ])('cada una da lo que lleva escrito: %s', (_name, build) => {
    const accounts = build()
    const sheets = workbook(accounts)
    expect(checkFormulas(sheets)).toBeGreaterThan(5)

    // Y el total es el de la pantalla.
    const balances = sheets[0]
    if (!balances) throw new Error('falta la hoja de saldos')
    const total = part(balances.rows[balances.rows.length - 1]?.slice(-1)[0]).value
    const wanted = accounts.suppliers.reduce((sum, row) => sum + row.balanceCents, 0)
    expect(Math.round(Number(total) * 100)).toBe(wanted)
  })

  it('el saldo de cada uno es el del último renglón de sus movimientos', () => {
    const sheets = workbook(accountsOf(twins()))
    const last = new Map<Value | undefined, Value | undefined>()
    for (const row of records(sheetNamed(sheets, 'Movimientos'))) last.set(row.Proveedor, row.Saldo)
    const balances = records(sheetNamed(sheets, 'Saldos al 31-12-2026'))
    expect(balances).toHaveLength(6)
    for (const row of balances) expect(row['Saldo al 31/12/2026']).toBe(last.get(row.Proveedor))
  })
})

describe('lo que se lee', () => {
  const sheets = workbook(accountsOf(sampleSuppliers()))

  it('las cuatro hojas, con la fecha en el nombre de la primera', () => {
    expect(sheets.map((sheet) => sheet.name)).toEqual([
      'Saldos al 31-12-2026',
      'Movimientos',
      'Saldos iniciales',
      'Pagadas en el momento',
    ])
  })

  it('el saldo de cada proveedor con la cuenta en columnas', () => {
    expect(records(sheetNamed(sheets, 'Saldos al 31-12-2026'))).toEqual([
      expect.objectContaining({ Proveedor: 'Bebidas López', 'Saldo al 31/12/2026': -2 }),
      {
        Proveedor: 'Norte (Distribuidora Norte SRL)',
        CUIT: '30-71876543-5',
        'Saldo inicial': 1_000_000,
        Compras: 620_000.5,
        Pagos: 800_000,
        'Notas de crédito': 50_000,
        'Saldo al 31/12/2026': 770_000.5,
      },
      expect.objectContaining({ Proveedor: 'Panadería Güemes', 'Saldo al 31/12/2026': 0 }),
    ])
    const [title, equation, counts] = sheetNamed(sheets, 'Saldos al 31-12-2026').rows.map(
      (row) => part(row[0]).value,
    )
    expect(title).toBe('Cómo se llega al saldo de cada proveedor al 31/12/2026')
    expect(equation).toContain('Saldo inicial + compras − pagos − notas de crédito = saldo.')
    expect(counts).toBe(
      `1 proveedor con saldo, 1 a favor del bar (con «−») y 1 en cero. No incluye impuestos ni sueldos. Bajado el ${DOWNLOADED}.`,
    )
  })

  it('cada movimiento con su fecha, su comprobante, de qué lado fue y cómo quedó la cuenta', () => {
    const rows = records(sheetNamed(sheets, 'Movimientos')).filter((row) =>
      String(row.Proveedor).startsWith('Norte'),
    )
    expect(rows.map((row) => row.Movimiento)).toEqual([
      'Saldo inicial',
      'Compra',
      'Pago',
      'Nota de crédito',
      'Compra',
    ])
    expect(rows[1]).toMatchObject({
      // 15/11/2026, como lo guarda Excel.
      Fecha: 46_341,
      Comprobante: 'Factura A 0003-00001234',
      Detalle: 'Bebidas',
      Sucursal: 'Cerro',
      'Aumenta la deuda': 500_000.5,
      'Baja la deuda': null,
      Saldo: 1_500_000.5,
      'Falta pagar': 'Pagado',
    })
    expect(rows[2]).toMatchObject({
      Detalle: 'Con Mercado Pago · transferencia',
      'Aumenta la deuda': null,
      'Baja la deuda': 800_000,
      'Falta pagar': null,
    })
    expect(rows[4]).toMatchObject({ Comprobante: 'Sin factura', 'Falta pagar': 120_000 })
  })

  it('un pago que quedó a favor resta en «Falta pagar», y el libro explica ese «−»', () => {
    const spare = supplier('Con anticipo', [
      movement('purchase', '2026-12-01', 500_00, { openCents: 500_00 }),
      movement('payment', '2026-12-02', -200_00, { openCents: 200_00 }),
    ])
    const moves = sheetNamed(workbook(accountsOf([spare])), 'Movimientos')
    expect(records(moves).map((row) => row['Falta pagar'])).toEqual([500, -200])
    // Lo que falta menos lo que quedó a favor es el saldo.
    expect(part(moves.rows[4]?.[10]).value).toBe(300)
    expect(part(moves.rows[1]?.[0]).value).toContain('lo que quedó a favor del bar')
    const paid = supplier('Al día', [movement('purchase', '2026-12-01', 500_00)])
    expect(textOf(workbook(accountsOf([paid])))).not.toContain('Falta pagar», con')
  })

  it('los saldos iniciales, con la fecha y la sucursal con las que se cargaron', () => {
    const openings = sheetNamed(sheets, 'Saldos iniciales')
    expect(records(openings)).toEqual([
      expect.objectContaining({ Proveedor: 'Bebidas López', 'Saldo inicial': -2 }),
      expect.objectContaining({
        Proveedor: 'Norte (Distribuidora Norte SRL)',
        // 12/10/2026.
        Fecha: 46_307,
        Sucursal: 'Alta Córdoba',
        'Saldo inicial': 1_000_000,
      }),
    ])
    expect(part(openings.rows[1]?.[0]).value).toContain('el 12/10/2026')
    expect(part(openings.rows[2]?.[0]).value).toContain('2 en Alta Córdoba.')
  })

  it('lo que se pagó en el momento va aparte: está, pero no suma', () => {
    const paid = sheetNamed(sheets, 'Pagadas en el momento')
    expect(records(paid).map((row) => [row.Proveedor, row.Importe, row['Pagada con']])).toEqual([
      ['Panadería Güemes', 15_000, 'Caja Bar'],
      ['Panadería Güemes', 5_500, 'Caja Bar'],
      ['Taxi del Centro', 8_000, 'Caja Bar'],
    ])
    expect(part(paid.rows[paid.rows.length - 1]?.[7]).value).toBe(28_500)
    // Quien nunca quedó debiendo no está en los saldos.
    expect(JSON.stringify(sheetNamed(sheets, 'Saldos al 31-12-2026').rows)).not.toContain('Taxi')
  })

  it('una hoja sin nada adentro no va', () => {
    const only = supplier('Uno', [movement('purchase', '2026-12-01', 100)])
    expect(workbook(accountsOf([only])).map((sheet) => sheet.name)).toEqual([
      'Saldos al 31-12-2026',
      'Movimientos',
    ])
  })

  it('con saldos iniciales de distintas fechas, cada uno dice la suya', () => {
    const later = supplier('Otro', [
      movement('opening', '2026-12-01', 900_00, { branchId: CERRO_ID }),
    ])
    const openings = sheetNamed(
      workbook(accountsOf([...sampleSuppliers(), later])),
      'Saldos iniciales',
    )
    expect(part(openings.rows[1]?.[0]).value).toContain('el día en que arrancó su cuenta')
    expect(part(openings.rows[2]?.[0]).value).toContain('2 en Alta Córdoba y 1 en Cerro.')
  })

  it('desde una fecha: lo de antes es una columna y el primer renglón de cada uno', () => {
    const accounts = accountsOf(sampleSuppliers('2026-12-01'), { from: '2026-12-01' })
    const some = workbook(accounts)
    expect(records(sheetNamed(some, 'Saldos al 31-12-2026'))[1]).toMatchObject({
      'Saldo al 30/11/2026': 700_000.5,
      Compras: 120_000,
      'Saldo al 31/12/2026': 770_000.5,
    })
    const [first] = records(sheetNamed(some, 'Movimientos')).filter((row) =>
      String(row.Proveedor).startsWith('Norte'),
    )
    expect(first).toMatchObject({
      Movimiento: 'Saldo anterior',
      Detalle: 'Lo que venía de antes',
      Saldo: 700_000.5,
    })
    expect(some.map((sheet) => sheet.name)).not.toContain('Saldos iniciales')
  })

  it('mirando una sucursal, lo dice cada hoja y un pago repartido explica con cuál', () => {
    const shared = supplier('Norte', [
      movement('purchase', '2026-12-01', 500_00, { branchId: CERRO_ID }),
      movement('payment', '2026-12-02', -300_00, {
        branchId: ALTA_ID,
        share: 'other_branch',
        fullCents: 900_00,
      }),
    ])
    const some = workbook(accountsOf([shared]), 'Cerro')
    for (const sheet of some) expect(part(sheet.rows[0]?.[0]).value).toMatch(/ · Cerro$/)
    expect(records(sheetNamed(some, 'Movimientos'))[1]?.Detalle).toContain('Alta Córdoba')
  })

  it('dos fichas que se llaman igual no se mezclan', () => {
    const names = records(sheetNamed(workbook(accountsOf(twins())), 'Saldos al 31-12-2026')).map(
      (row) => row.Proveedor,
    )
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('Hielo del Centro')
    expect(names.filter((name) => /^norte( \(2\))?$/i.test(String(name)))).toHaveLength(2)
  })

  it('no dice nada de los libros', () => {
    expect(bookWordsIn(textOf(sheets))).toEqual([])
  })
})

describe('el archivo', () => {
  it('se arma de verdad y se vuelve a leer igual', async () => {
    const accounts = accountsOf(twins())
    const bytes = buildXlsx(workbook(accounts), {
      deflateRaw: (data) => new Uint8Array(deflateRawSync(data)),
      at: new Date('2026-12-31T17:43:00Z'),
      font: SUPPLIER_ACCOUNTS_FONT,
    })
    const read = await readWorkbookSheet(
      bytes,
      async (data) => new Uint8Array(inflateRawSync(data)),
    )
    expect(read.name).toBe('Saldos al 31-12-2026')
    const groups = groupAccounts(accounts.suppliers)
    const live = groups.owed.length + groups.credit.length + groups.settled.length
    // Cinco renglones hasta los títulos, uno por proveedor y el total.
    expect(read.rows).toHaveLength(5 + live + 1)
    expect(read.rows[4]?.[0]).toBe('Proveedor')
  })

  it('aguanta un proveedor con cientos de movimientos', () => {
    const many = supplier(
      'Muchos',
      Array.from({ length: 900 }, (_, i) =>
        movement(i % 3 === 2 ? 'payment' : 'purchase', '2026-12-01', i % 3 === 2 ? -150 : 100),
      ),
      { spot: Array.from({ length: 200 }, () => spot('2026-12-02', 50)) },
    )
    expect(checkFormulas(workbook(accountsOf([many])))).toBeGreaterThan(5)
  })

  it('el nombre dice de quién es, qué sucursal y hasta cuándo', () => {
    const name = (over: Partial<Parameters<typeof supplierAccountsFileName>[0]> = {}) =>
      supplierAccountsFileName({ slug: 'hub', to: '2026-12-31', ...over })
    expect(name()).toBe('cuenta-corriente-proveedores-hub-2026-12-31.xlsx')
    expect(name({ from: '2026-12-01' })).toBe(
      'cuenta-corriente-proveedores-hub-2026-12-01_2026-12-31.xlsx',
    )
    expect(name({ branchSlug: 'alta-cordoba' })).toBe(
      'cuenta-corriente-proveedores-hub-alta-cordoba-2026-12-31.xlsx',
    )
    expect(name({ slug: '¡Bar Ñandú!' })).toContain('-bar-nandu-')
  })
})
