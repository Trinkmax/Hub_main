/**
 * El `.xlsx` escrito a mano (`lib/xlsx/write.ts`): lo que se escribe se vuelve a leer igual con el lector de
 * los importadores, comprimido o no; el ZIP es válido (CRC incluido); y el XML de la hoja respeta el orden
 * del estándar, porque si no Excel ofrece «reparar» el archivo.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readWorkbookSheet } from '@/lib/imports/xlsx'
import { listZip, readZipEntry } from '@/lib/imports/zip'
import {
  buildXlsx,
  columnName,
  type XlsxFormat,
  type XlsxSheetSpec,
  XlsxWriteError,
  xmlText,
  zipFiles,
} from '@/lib/xlsx/write'

const deflateRaw = (data: Uint8Array) => new Uint8Array(deflateRawSync(data))
const inflate = async (data: Uint8Array) => new Uint8Array(inflateRawSync(data))
const decoder = new TextDecoder()

const SHEETS: XlsxSheetSpec[] = [
  {
    name: 'Insumos',
    header: true,
    columns: [
      { width: 11, style: 'text' },
      { width: 30 },
      { width: 10 },
      { width: 38, hidden: true },
    ],
    rows: [
      ['Código', 'Insumo', 'Objetivo', 'Clave HUB'],
      ['INS-006', 'Bondiola de cerdo', 10, 'f0000000-0000-4000-8000-000000000001'],
      ['INS-007', 'Salsa <picante> & "ahumada"', 2.5, null],
      [null, 'Ñoquis   con   espacios ', 0, ''],
    ],
    validations: [
      {
        range: 'B2:B1000',
        source: { sheet: 'Listas', range: 'A2:A3' },
        strict: true,
        error: { title: 'No está', text: 'Elegí uno de la lista.' },
      },
      { range: 'C2:C1000', source: { sheet: 'Mis listas', range: 'B2:B9' }, strict: false },
    ],
  },
  { name: 'Cómo usarla', rows: [[{ value: 'Título', style: 'title' }], [null], ['• Una línea']] },
  { name: 'Listas', hidden: true, rows: [['Zonas'], ['Freezer'], ['Cámara']] },
  { name: 'Mis listas', hidden: true, rows: [['Unidades'], ['kg']] },
]

async function entryText(bytes: Uint8Array, name: string): Promise<string> {
  const entry = listZip(bytes).find((e) => e.name === name)
  if (!entry) throw new Error(`no está ${name}`)
  return decoder.decode(await readZipEntry(bytes, entry, inflate))
}

describe('ida y vuelta con el lector de los importadores', () => {
  it.each([
    ['comprimido', deflateRaw],
    ['sin comprimir', undefined],
  ] as const)('%s: la primera hoja vuelve igual', async (_name, deflate) => {
    const bytes = buildXlsx(SHEETS, { deflateRaw: deflate })
    const sheet = await readWorkbookSheet(bytes, inflate)
    expect(sheet.name).toBe('Insumos')
    expect(sheet.rows).toEqual([
      ['Código', 'Insumo', 'Objetivo', 'Clave HUB'],
      ['INS-006', 'Bondiola de cerdo', 10, 'f0000000-0000-4000-8000-000000000001'],
      ['INS-007', 'Salsa <picante> & "ahumada"', 2.5],
      [null, 'Ñoquis   con   espacios ', 0],
    ])
  })

  it('comprimido pesa menos', () => {
    expect(buildXlsx(SHEETS, { deflateRaw }).length).toBeLessThan(buildXlsx(SHEETS).length)
  })

  it('el ZIP tiene las partes de un libro y cada CRC cierra', async () => {
    const bytes = buildXlsx(SHEETS, { deflateRaw })
    const names = listZip(bytes).map((e) => e.name)
    expect(names).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
      'xl/worksheets/sheet3.xml',
      'xl/worksheets/sheet4.xml',
    ])
    // readZipEntry verifica el CRC-32 de cada uno.
    for (const entry of listZip(bytes)) await readZipEntry(bytes, entry, inflate)
  })
})

describe('el XML', () => {
  it('la hoja va en el orden del estándar', async () => {
    const xml = await entryText(buildXlsx(SHEETS), 'xl/worksheets/sheet1.xml')
    const order = [
      '<dimension',
      '<sheetViews',
      '<sheetFormatPr',
      '<cols',
      '<sheetData',
      '<autoFilter',
      '<dataValidations',
      '<pageMargins',
    ].map((tag) => xml.indexOf(tag))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('títulos fijos, columna oculta, listas con referencias absolutas', async () => {
    const xml = await entryText(buildXlsx(SHEETS), 'xl/worksheets/sheet1.xml')
    expect(xml).toContain('state="frozen"')
    expect(xml).toContain('<col min="4" max="4" width="38" hidden="1" customWidth="1"/>')
    expect(xml).toContain('<col min="1" max="1" width="11" style="4" customWidth="1"/>')
    expect(xml).toContain('<formula1>Listas!$A$2:$A$3</formula1>')
    expect(xml).toContain("<formula1>'Mis listas'!$B$2:$B$9</formula1>")
    expect(xml).toContain(
      'showErrorMessage="1" errorTitle="No está" error="Elegí uno de la lista."',
    )
    expect(xml).toMatch(/showErrorMessage="0" sqref="C2:C1000"/)
    expect(xml).toContain('<c r="A1" s="1" t="inlineStr">')
    expect(xml).toContain('Salsa &lt;picante&gt; &amp; &quot;ahumada&quot;')
  })

  it('una lista que avisa en vez de no dejar (las zonas: un lugar nuevo se puede escribir)', async () => {
    const xml = await entryText(
      buildXlsx([
        {
          name: 'Insumos',
          rows: [['Zona'], ['Almacén']],
          validations: [
            {
              range: 'A2:A100',
              source: { sheet: 'Listas', range: 'A2:A3' },
              strict: true,
              warnOnly: true,
              error: { title: 'No está', text: 'Si es nueva, dejala.' },
            },
          ],
        },
        { name: 'Listas', rows: [['Zonas'], ['Almacén'], ['Cámara']] },
      ]),
      'xl/worksheets/sheet1.xml',
    )
    expect(xml).toContain(
      'errorStyle="warning" allowBlank="1" showInputMessage="1" showErrorMessage="1"',
    )
    expect(xml).not.toContain('errorStyle="stop"')
  })

  it('el libro: hojas ocultas y el rango del filtro', async () => {
    const xml = await entryText(buildXlsx(SHEETS), 'xl/workbook.xml')
    expect(xml).toContain('<sheet name="Listas" sheetId="3" state="hidden" r:id="rId3"/>')
    expect(xml).toContain('<sheet name="Cómo usarla" sheetId="2" r:id="rId2"/>')
    expect(xml).toContain(
      '<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Insumos!$A$1:$D$4</definedName>',
    )
  })

  it('saca lo que no puede ir en un XML', () => {
    expect(xmlText('a\u0001b\u0008c\td\ne')).toBe('abc\td\ne')
  })
})

describe('una planilla que se entrega: formatos, fórmulas y los títulos en otra fila', () => {
  const money: XlsxFormat = { number: '#,##0.00', align: 'right', bold: true, color: '194534' }
  const report: XlsxSheetSpec = {
    name: 'Saldos al 31-12-2026',
    rows: [
      [{ value: 'Cuenta «&» corriente', style: { bold: true, size: 14 } }],
      [],
      ['Proveedor', 'Compras', 'Pagos', 'Saldo'],
      ['Norte', 150.5, 50, { value: 100.5, formula: 'B4-C4', style: money }],
      ['Sur', 20, 20, { value: 0, formula: 'B5-C5', style: money }],
      [
        'Total',
        { value: 170.5, formula: 'SUM(B4:B5)', style: money },
        { value: 70, formula: 'SUM(C4:C5)', style: { ...money, top: { style: 'thin' } } },
        { value: 'sin <deuda>', formula: 'IF(B6>C6,"sin <deuda>","")' },
      ],
    ],
    columns: [{ width: 30 }, { width: 12 }, { width: 12 }, { width: 14 }],
    table: { headerRow: 3, lastRow: 5, freezeColumns: 1 },
    rowHeights: { 1: 24 },
    gridlines: false,
    tabColor: '3F7A5A',
    print: { footer: 'Bar & Café · 31/12/2026' },
  }
  const bytes = buildXlsx([report], { deflateRaw, font: { name: 'Arial', size: 10 } })

  it('se lee igual: de una fórmula, su resultado', async () => {
    const { name, rows } = await readWorkbookSheet(bytes, inflate)
    expect(name).toBe('Saldos al 31-12-2026')
    expect(rows[0]).toEqual(['Cuenta «&» corriente'])
    expect(rows[3]).toEqual(['Norte', 150.5, 50, 100.5])
    expect(rows[5]).toEqual(['Total', 170.5, 70, 'sin <deuda>'])
  })

  it('la fórmula y su resultado van en la celda, y Excel vuelve a calcular al abrir', async () => {
    const xml = await entryText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toMatch(/<c r="D4" s="\d+"><f>B4-C4<\/f><v>100\.5<\/v><\/c>/)
    // Un resultado que es texto lo dice en la celda.
    expect(xml).toContain('<c r="D6" t="str"><f>IF(B6&gt;C6,')
    expect(await entryText(bytes, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"')
    // Sin fórmulas, el libro sale como siempre.
    expect(await entryText(buildXlsx(SHEETS), 'xl/workbook.xml')).not.toContain('calcPr')
  })

  it('en el orden del estándar, con los títulos fijos y el filtro donde van', async () => {
    const xml = await entryText(bytes, 'xl/worksheets/sheet1.xml')
    const order = [
      '<sheetPr>',
      '<dimension',
      '<sheetViews>',
      '<sheetFormatPr',
      '<cols>',
      '<sheetData>',
      '<autoFilter',
      '<pageMargins',
      '<pageSetup',
      '<headerFooter>',
    ].map((tag) => xml.indexOf(tag))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(xml).toContain('showGridLines="0"')
    expect(xml).toContain('<pane xSplit="1" ySplit="3" topLeftCell="B4" activePane="bottomRight"')
    // El total queda afuera del filtro.
    expect(xml).toContain('<autoFilter ref="A3:D5"/>')
    expect(xml).toContain('<row r="1" ht="24" customHeight="1">')
  })

  it('al imprimir, los títulos en cada hoja y el pie con su «&»', async () => {
    const xml = await entryText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toContain('orientation="landscape"')
    expect(xml).toContain('Bar &amp;&amp; Café · 31/12/2026')
    expect(await entryText(bytes, 'xl/workbook.xml')).toContain(
      '<definedName name="_xlnm.Print_Titles" localSheetId="0">\'Saldos al 31-12-2026\'!$3:$3</definedName>',
    )
  })

  it('cada formato va una sola vez, y los de siempre quedan donde estaban', async () => {
    const styles = await entryText(bytes, 'xl/styles.xml')
    expect(styles.match(/formatCode="#,##0\.00"/g)).toHaveLength(1)
    // Los cinco fijos, el del título, el de plata y el de plata con línea arriba.
    expect(styles).toContain('<cellXfs count="8">')
    expect(styles).toContain('<name val="Arial"/>')
    for (const tag of ['fonts', 'fills', 'borders', 'cellXfs']) {
      const [, count, inside = ''] =
        new RegExp(`<${tag} count="(\\d+)">(.*?)</${tag}>`, 's').exec(styles) ?? []
      const item = { fonts: '<font>', fills: '<fill>', borders: '<border>', cellXfs: '<xf ' }[tag]
      expect(inside.split(item ?? '').length - 1, tag).toBe(Number(count))
    }
  })

  it('los títulos no pueden ir en dos lados', () => {
    expect(() => buildXlsx([{ ...report, header: true }])).toThrow(XlsxWriteError)
  })
})

describe('las columnas y los errores', () => {
  it('nombres de columna', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnName)).toEqual([
      'A',
      'B',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ])
  })

  it('no arma un libro roto', () => {
    expect(() => buildXlsx([])).toThrow(XlsxWriteError)
    expect(() => buildXlsx([{ name: 'a/b', rows: [] }])).toThrow(XlsxWriteError)
    expect(() => buildXlsx([{ name: 'Oculta', hidden: true, rows: [] }])).toThrow(XlsxWriteError)
    expect(() =>
      buildXlsx([
        { name: 'Uno', rows: [] },
        { name: 'uno', rows: [] },
      ]),
    ).toThrow(XlsxWriteError)
    expect(() =>
      buildXlsx([
        {
          name: 'Uno',
          rows: [],
          validations: [
            {
              range: 'A1:A2',
              source: { sheet: 'Uno', range: 'B1:B2' },
              strict: true,
              error: { title: 'x', text: 'y'.repeat(256) },
            },
          ],
        },
      ]),
    ).toThrow(XlsxWriteError)
    expect(() => buildXlsx([{ name: 'Uno', rows: [[Number.NaN]] }])).toThrow(XlsxWriteError)
  })

  it('un ZIP guardado cuando comprimir no achica', async () => {
    const data = new Uint8Array([1, 2, 3])
    const bytes = zipFiles([{ name: 'a.bin', data }], { deflateRaw })
    const [entry] = listZip(bytes)
    expect(entry?.method).toBe(0)
    if (entry) expect(await readZipEntry(bytes, entry, inflate)).toEqual(data)
  })
})
