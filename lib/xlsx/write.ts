/**
 * Un `.xlsx` chico escrito a mano, sin librería: lo usan las planillas que el bar baja, cambia en Excel o en
 * Google Sheets y vuelve a subir (Compras › Insumos › Planilla). Lo que se escribe acá lo lee
 * `lib/imports/xlsx.ts` (las pruebas hacen la ida y la vuelta).
 *
 * Alcanza para lo que hace falta y nada más: texto y números, la fila de títulos en negrita y fija al bajar,
 * el filtro, el ancho de cada columna, columnas y hojas ocultas, y listas para elegir (validación de datos)
 * que apuntan a otra hoja. Para las que se entregan (la cuenta corriente de los proveedores), además: formatos
 * propios (`XlsxFormat`), fórmulas con su resultado, los títulos en otra fila y cómo se imprime. Los elementos
 * del XML van en el orden que exige el estándar (ECMA-376): Excel «repara» el archivo si no.
 *
 * Puro. El ZIP se arma acá (CRC-32 de `lib/imports/zip.ts`); el que comprime se inyecta (`node:zlib` en el
 * servidor). Sin él, los archivos van guardados sin comprimir, que también es un ZIP válido.
 */

import { crc32 } from '@/lib/imports/zip'

export type XlsxStyle = 'header' | 'title' | 'muted' | 'text'

/** Una línea de borde. `double` es la del total. El color, en `RRGGBB`. */
export type XlsxLine = { readonly style: 'thin' | 'double'; readonly color?: string }

/** El aspecto de una celda en una planilla que se entrega. Lo que no se dice queda como el resto del libro. */
export type XlsxFormat = {
  readonly bold?: boolean
  readonly size?: number
  /** `RRGGBB`. */
  readonly color?: string
  readonly fill?: string
  readonly top?: XlsxLine
  readonly bottom?: XlsxLine
  readonly align?: 'left' | 'right'
  readonly middle?: boolean
  readonly wrap?: boolean
  /** El código de formato de Excel: `dd/mm/yyyy`, `#,##0.00`. */
  readonly number?: string
}

/**
 * Una celda: texto, número, vacía, o con un estilo. Con `formula` (sin el «=»), `value` es su resultado: lo que se ve
 * antes de que Excel recalcule, en la vista previa del celular y en la vista protegida.
 */
export type XlsxCell =
  | string
  | number
  | null
  | {
      readonly value: string | number | null
      readonly style?: XlsxStyle | XlsxFormat
      readonly formula?: string
    }

export type XlsxColumn = {
  /** En caracteres, como el ancho de Excel. */
  readonly width: number
  readonly hidden?: boolean
  /** El formato de lo que se escriba nuevo en la columna (`text`: «0012» no pasa a 12). */
  readonly style?: XlsxStyle
}

/** Una lista para elegir en un rango de celdas, con los valores de otra hoja. */
export type XlsxListValidation = {
  /** «D2:D1000». */
  readonly range: string
  /** De dónde salen las opciones: hoja y rango («A2:A7»). */
  readonly source: { readonly sheet: string; readonly range: string }
  /** `true`: Excel no deja escribir otra cosa. `false`: muestra la lista pero acepta cualquier valor. */
  readonly strict: boolean
  /**
   * Con `strict`, en vez de no dejar, avisa y pregunta si se deja igual (`errorStyle="warning"`): para una lista
   * que se puede agrandar desde la planilla, como las zonas.
   */
  readonly warnOnly?: boolean
  /** El cartel cuando no está en la lista (título hasta 32 letras, texto hasta 255). */
  readonly error?: { readonly title: string; readonly text: string }
}

export type XlsxSheetSpec = {
  /** Hasta 31 letras, sin `[]:*?/\`. */
  readonly name: string
  readonly rows: ReadonlyArray<ReadonlyArray<XlsxCell>>
  readonly columns?: ReadonlyArray<XlsxColumn>
  /** La primera fila son títulos: negrita, con fondo, fija al bajar y con el filtro. */
  readonly header?: boolean
  readonly validations?: ReadonlyArray<XlsxListValidation>
  readonly hidden?: boolean
  /**
   * Los títulos en otra fila (con el nombre de la planilla arriba): se fijan esa y las de arriba, el filtro va desde ahí
   * hasta `lastRow` y se repite en cada hoja impresa. Las filas se cuentan desde 1. No va junto con `header`.
   */
  readonly table?: {
    readonly headerRow: number
    readonly lastRow: number
    /** Cuántas columnas quedan fijas al ir a la derecha. */
    readonly freezeColumns?: number
  }
  /** Alto de cada fila que no lleva el de siempre, en puntos (la fila, desde 1). */
  readonly rowHeights?: Readonly<Record<number, number>>
  /** `false`: sin la cuadrícula gris de fondo. */
  readonly gridlines?: boolean
  /** El color de la solapa, `RRGGBB`. */
  readonly tabColor?: string
  /** Para imprimir: A4 apaisada y todas las columnas en una hoja de ancho. `footer`, al pie, a la izquierda. */
  readonly print?: { readonly footer: string }
}

/** La letra de todo el libro. */
export type XlsxFont = { readonly name: string; readonly size: number }

export type DeflateRaw = (data: Uint8Array) => Uint8Array

const STYLE_INDEX: Record<XlsxStyle, number> = { header: 1, title: 2, muted: 3, text: 4 }

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

export class XlsxWriteError extends Error {}

// ─── Texto y referencias ─────────────────────────────────────────────────────

/** Lo que no puede ir en un XML 1.0 (controles salvo tab y salto) se va; `& < > "` se escapan. */
export function xmlText(value: string): string {
  return (
    value
      // biome-ignore lint/suspicious/noControlCharactersInRegex: justamente, sacarlos.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  )
}

/** 0 → «A», 25 → «Z», 26 → «AA». */
export function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rest = (n - 1) % 26
    name = String.fromCharCode(65 + rest) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

/** El nombre de la hoja en una fórmula: entre comillas si tiene espacios o tildes. */
function sheetRef(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`
}

/** «A2:A7» → «$A$2:$A$7». */
function absolute(range: string): string {
  return range.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')
}

function checkSheetName(name: string): void {
  if (!name || name.length > 31 || /[[\]:*?/\\]/.test(name)) {
    throw new XlsxWriteError(`Nombre de hoja inválido: ${name}`)
  }
}

// ─── Partes del libro ────────────────────────────────────────────────────────

/** Los formatos propios que se usan en el libro, cada uno una sola vez. El índice sigue a los fijos (`STYLE_INDEX`). */
class FormatBook {
  readonly formats: XlsxFormat[] = []
  private readonly index = new Map<string, number>()

  indexOf(style: XlsxStyle | XlsxFormat): number {
    if (typeof style === 'string') return STYLE_INDEX[style]
    const key = JSON.stringify(style, Object.keys(style).sort().concat('style', 'color'))
    const known = this.index.get(key)
    if (known !== undefined) return known
    const next = FIXED_STYLES + this.formats.length
    this.formats.push(style)
    this.index.set(key, next)
    return next
  }
}

function cellXml(cell: XlsxCell, ref: string, book: FormatBook): string {
  const { value, style, formula } =
    cell !== null && typeof cell === 'object'
      ? { style: undefined, formula: undefined, ...cell }
      : { value: cell, style: undefined, formula: undefined }
  const s = style ? ` s="${book.indexOf(style)}"` : ''
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new XlsxWriteError(`Número inválido en ${ref}`)
  }
  if (formula !== undefined) {
    const type = typeof value === 'string' ? ' t="str"' : ''
    const result =
      value === null ? '' : `<v>${typeof value === 'string' ? xmlText(value) : value}</v>`
    return `<c r="${ref}"${s}${type}><f>${xmlText(formula)}</f>${result}</c>`
  }
  if (value === null || value === '') return style ? `<c r="${ref}"${s}/>` : ''
  if (typeof value === 'number') return `<c r="${ref}"${s}><v>${value}</v></c>`
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`
}

/** La celda de arriba a la izquierda de lo que se desplaza, y qué queda fijo. */
function paneXml(rows: number, columns: number): string {
  const split = `${columns > 0 ? ` xSplit="${columns}"` : ''} ySplit="${rows}"`
  const corner = `${columnName(columns)}${rows + 1}`
  const pane = columns > 0 ? 'bottomRight' : 'bottomLeft'
  return `<pane${split} topLeftCell="${corner}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${corner}" sqref="${corner}"/>`
}

/** El ancho de la planilla en columnas. */
function widthOf(sheet: XlsxSheetSpec): number {
  return Math.max(1, sheet.columns?.length ?? 0, ...sheet.rows.map((r) => r.length))
}

/** El rango del filtro: toda la hoja con `header`; de los títulos al último renglón con `table`. */
function filterRange(sheet: XlsxSheetSpec): string | null {
  const last = columnName(widthOf(sheet) - 1)
  if (sheet.table) return `A${sheet.table.headerRow}:${last}${sheet.table.lastRow}`
  return sheet.header && sheet.rows.length > 0 ? `A1:${last}${sheet.rows.length}` : null
}

function sheetXml(sheet: XlsxSheetSpec, selected: boolean, book: FormatBook): string {
  if (sheet.header && sheet.table) {
    throw new XlsxWriteError(
      `«${sheet.name}»: los títulos van en la primera fila o en otra, no en las dos`,
    )
  }
  const lastRow = Math.max(1, sheet.rows.length)
  const lastCol = columnName(widthOf(sheet) - 1)
  const parts: string[] = [`<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">`]
  if (sheet.tabColor || sheet.print) {
    const color = sheet.tabColor ? `<tabColor rgb="FF${sheet.tabColor}"/>` : ''
    parts.push(`<sheetPr>${color}${sheet.print ? '<pageSetUpPr fitToPage="1"/>' : ''}</sheetPr>`)
  }
  parts.push(`<dimension ref="A1:${lastCol}${lastRow}"/>`)
  const view = `${sheet.gridlines === false ? ' showGridLines="0"' : ''}${selected ? ' tabSelected="1"' : ''} workbookViewId="0"`
  const pane = sheet.table
    ? paneXml(sheet.table.headerRow, sheet.table.freezeColumns ?? 0)
    : sheet.header
      ? paneXml(1, 0)
      : ''
  parts.push(
    pane
      ? `<sheetViews><sheetView${view}>${pane}</sheetView></sheetViews>`
      : `<sheetViews><sheetView${view}/></sheetViews>`,
  )
  parts.push('<sheetFormatPr defaultRowHeight="15"/>')
  if (sheet.columns?.length) {
    parts.push('<cols>')
    sheet.columns.forEach((col, i) => {
      const hidden = col.hidden ? ' hidden="1"' : ''
      const style = col.style ? ` style="${STYLE_INDEX[col.style]}"` : ''
      parts.push(
        `<col min="${i + 1}" max="${i + 1}" width="${col.width}"${style}${hidden} customWidth="1"/>`,
      )
    })
    parts.push('</cols>')
  }
  parts.push('<sheetData>')
  sheet.rows.forEach((row, r) => {
    const cells = row
      .map((cell, c) => {
        const styled =
          sheet.header && r === 0 && (cell === null || typeof cell !== 'object')
            ? { value: cell, style: 'header' as const }
            : cell
        return cellXml(styled, `${columnName(c)}${r + 1}`, book)
      })
      .join('')
    const height = sheet.rowHeights?.[r + 1]
    parts.push(
      `<row r="${r + 1}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells}</row>`,
    )
  })
  parts.push('</sheetData>')
  const filter = filterRange(sheet)
  if (filter) parts.push(`<autoFilter ref="${filter}"/>`)
  const validations = sheet.validations ?? []
  if (validations.length > 0) {
    parts.push(`<dataValidations count="${validations.length}">`)
    for (const v of validations) {
      if (v.error && (v.error.title.length > 32 || v.error.text.length > 255)) {
        throw new XlsxWriteError('El cartel de la lista es demasiado largo para Excel')
      }
      checkSheetName(v.source.sheet)
      const error = v.error
        ? ` errorTitle="${xmlText(v.error.title)}" error="${xmlText(v.error.text)}"`
        : ''
      const style = v.strict && v.warnOnly ? 'warning' : 'stop'
      parts.push(
        `<dataValidation type="list" errorStyle="${style}" allowBlank="1" showInputMessage="1" showErrorMessage="${v.strict ? 1 : 0}"${error} sqref="${v.range}"><formula1>${sheetRef(v.source.sheet)}!${absolute(v.source.range)}</formula1></dataValidation>`,
      )
    }
    parts.push('</dataValidations>')
  }
  if (sheet.print) {
    parts.push(
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/>',
      '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>',
      // «&» es un código en el pie de Excel: uno del texto va doble.
      `<headerFooter><oddFooter>${xmlText(`&L&8${sheet.print.footer.replace(/&/g, '&&')}&R&8Página &P de &N`)}</oddFooter></headerFooter>`,
    )
  } else {
    parts.push(
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>',
    )
  }
  parts.push('</worksheet>')
  return XML_HEAD + parts.join('')
}

function workbookXml(sheets: ReadonlyArray<XlsxSheetSpec>): string {
  const list = sheets
    .map((s, i) => {
      const state = s.hidden ? ' state="hidden"' : ''
      return `<sheet name="${xmlText(s.name)}" sheetId="${i + 1}"${state} r:id="rId${i + 1}"/>`
    })
    .join('')
  // Excel guarda el rango del filtro como nombre oculto; sin él igual abre, pero así queda como lo escribe él.
  const names = sheets
    .map((s, i) => {
      const filter = filterRange(s)
      const out = filter
        ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xmlText(`${sheetRef(s.name)}!${absolute(filter)}`)}</definedName>`
        : ''
      // La fila de títulos se repite en cada hoja impresa.
      return s.table && s.print
        ? `${out}<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${xmlText(`${sheetRef(s.name)}!$${s.table.headerRow}:$${s.table.headerRow}`)}</definedName>`
        : out
    })
    .join('')
  // Con fórmulas, Excel las vuelve a calcular al abrir: el resultado que va escrito es para quien no recalcula.
  const calc = sheets.some(hasFormula) ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : ''
  return `${XML_HEAD}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${list}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}${calc}</workbook>`
}

function hasFormula(sheet: XlsxSheetSpec): boolean {
  return sheet.rows.some((row) =>
    row.some((cell) => cell !== null && typeof cell === 'object' && cell.formula !== undefined),
  )
}

/** Los estilos fijos: 0 normal · 1 títulos (negrita, fondo, línea abajo) · 2 título grande · 3 gris · 4 texto («@»). */
const FIXED_STYLES = 5
const DEFAULT_FONT: XlsxFont = { name: 'Calibri', size: 11 }
/** Los formatos de número propios arrancan acá: los de antes son de Excel. */
const FIRST_NUMBER_FORMAT = 164

function fontXml(font: XlsxFont, format: Pick<XlsxFormat, 'bold' | 'size' | 'color'>): string {
  const bold = format.bold ? '<b/>' : ''
  const color = format.color ? `<color rgb="FF${format.color}"/>` : ''
  return `<font>${bold}<sz val="${format.size ?? font.size}"/>${color}<name val="${xmlText(font.name)}"/><family val="2"/></font>`
}

function lineXml(side: 'top' | 'bottom', line: XlsxLine | undefined): string {
  if (!line) return `<${side}/>`
  return `<${side} style="${line.style}"><color ${line.color ? `rgb="FF${line.color}"` : 'auto="1"'}/></${side}>`
}

/** Los estilos fijos y, detrás, los propios de este libro. */
function stylesXml(formats: ReadonlyArray<XlsxFormat>, font: XlsxFont): string {
  const fonts = [
    fontXml(font, {}),
    fontXml(font, { bold: true }),
    fontXml(font, { bold: true, size: 14 }),
    fontXml(font, { color: '6B665E' }),
  ]
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    fillXml('F3EEE4'),
  ]
  const borders = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    borderXml({ bottom: { style: 'thin', color: 'CFC6B6' } }),
  ]
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>',
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
  ]
  const numbers: string[] = []
  const place = (list: string[], xml: string): number => {
    const known = list.indexOf(xml)
    return known >= 0 ? known : list.push(xml) - 1
  }
  for (const format of formats) {
    const fontId = place(fonts, fontXml(font, format))
    const fillId = format.fill ? place(fills, fillXml(format.fill)) : 0
    const borderId = format.top || format.bottom ? place(borders, borderXml(format)) : 0
    const numFmtId = format.number ? FIRST_NUMBER_FORMAT + place(numbers, format.number) : 0
    const alignment =
      format.align || format.middle || format.wrap
        ? `<alignment${format.align ? ` horizontal="${format.align}"` : ''}${format.middle ? ' vertical="center"' : ''}${format.wrap ? ' wrapText="1"' : ''}/>`
        : ''
    const apply = [
      numFmtId > 0 ? ' applyNumberFormat="1"' : '',
      ' applyFont="1"',
      fillId > 0 ? ' applyFill="1"' : '',
      borderId > 0 ? ' applyBorder="1"' : '',
      alignment ? ' applyAlignment="1"' : '',
    ].join('')
    const head = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${apply}`
    xfs.push(alignment ? `${head}>${alignment}</xf>` : `${head}/>`)
  }
  const numFmts = numbers
    .map(
      (code, i) => `<numFmt numFmtId="${FIRST_NUMBER_FORMAT + i}" formatCode="${xmlText(code)}"/>`,
    )
    .join('')
  return [
    `${XML_HEAD}<styleSheet xmlns="${MAIN_NS}">`,
    numFmts ? `<numFmts count="${numbers.length}">${numFmts}</numFmts>` : '',
    `<fonts count="${fonts.length}">${fonts.join('')}</fonts>`,
    `<fills count="${fills.length}">${fills.join('')}</fills>`,
    `<borders count="${borders.length}">${borders.join('')}</borders>`,
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`,
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  ].join('')
}

function fillXml(color: string): string {
  return `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`
}

function borderXml(lines: Pick<XlsxFormat, 'top' | 'bottom'>): string {
  return `<border><left/><right/>${lineXml('top', lines.top)}${lineXml('bottom', lines.bottom)}<diagonal/></border>`
}

function contentTypesXml(count: number): string {
  const sheets = Array.from(
    { length: count },
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('')
  return `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
}

function workbookRelsXml(count: number): string {
  const sheets = Array.from(
    { length: count },
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  ).join('')
  return `${XML_HEAD}<Relationships xmlns="${PKG_REL_NS}">${sheets}<Relationship Id="rId${count + 1}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`
}

const ROOT_RELS_XML = `${XML_HEAD}<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG_REL_NS}/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL_NS}/extended-properties" Target="docProps/app.xml"/></Relationships>`

function coreXml(author: string, at: Date): string {
  const when = at.toISOString().replace(/\.\d{3}Z$/, 'Z')
  return `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${xmlText(author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${when}</dcterms:modified></cp:coreProperties>`
}

const APP_XML = `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>HUB</Application></Properties>`

// ─── ZIP ─────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder()

/** Fecha y hora de MS-DOS (las del ZIP), en la hora local del servidor da igual: nadie las mira. */
function dosDateTime(at: Date): { time: number; date: number } {
  const year = Math.min(Math.max(at.getUTCFullYear(), 1980), 2107)
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  }
}

/** Un ZIP con esos archivos: comprimidos si hay con qué y si achica, guardados si no. */
export function zipFiles(
  files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>,
  options: { readonly deflateRaw?: DeflateRaw; readonly at?: Date } = {},
): Uint8Array {
  const { time, date } = dosDateTime(options.at ?? new Date())
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const name = encoder.encode(file.name)
    const crc = crc32(file.data)
    const packed = options.deflateRaw ? options.deflateRaw(file.data) : null
    const deflated = packed !== null && packed.length < file.data.length
    const body = deflated ? packed : file.data
    const method = deflated ? 8 : 0

    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // nombres en UTF-8
    lv.setUint16(8, method, true)
    lv.setUint16(10, time, true)
    lv.setUint16(12, date, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, body.length, true)
    lv.setUint32(22, file.data.length, true)
    lv.setUint16(26, name.length, true)
    lv.setUint16(28, 0, true)
    local.set(name, 30)
    locals.push(local, body)

    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, time, true)
    cv.setUint16(14, date, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, body.length, true)
    cv.setUint32(24, file.data.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    central.set(name, 46)
    centrals.push(central)

    offset += local.length + body.length
  }
  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const out = new Uint8Array(offset + centralSize + end.length)
  let at = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

// ─── El libro ────────────────────────────────────────────────────────────────

/** El `.xlsx` con esas hojas, en ese orden (la primera es la que se abre y la que lee el importador). */
export function buildXlsx(
  sheets: ReadonlyArray<XlsxSheetSpec>,
  options: {
    readonly deflateRaw?: DeflateRaw
    readonly at?: Date
    readonly author?: string
    /** La letra del libro. Sin ella, la de Excel (Calibri 11). */
    readonly font?: XlsxFont
  } = {},
): Uint8Array {
  if (sheets.length === 0) throw new XlsxWriteError('Un libro necesita al menos una hoja')
  const names = new Set<string>()
  for (const s of sheets) {
    checkSheetName(s.name)
    const key = s.name.toLowerCase()
    if (names.has(key)) throw new XlsxWriteError(`Hoja repetida: ${s.name}`)
    names.add(key)
  }
  if (sheets[0]?.hidden) throw new XlsxWriteError('La primera hoja no puede estar oculta')
  const at = options.at ?? new Date()
  // Las hojas primero: al escribirlas se juntan los formatos que usan.
  const book = new FormatBook()
  const pages = sheets.map((s, i) => sheetXml(s, i === 0, book))
  const files = [
    { name: '[Content_Types].xml', text: contentTypesXml(sheets.length) },
    { name: '_rels/.rels', text: ROOT_RELS_XML },
    { name: 'docProps/core.xml', text: coreXml(options.author ?? 'HUB', at) },
    { name: 'docProps/app.xml', text: APP_XML },
    { name: 'xl/workbook.xml', text: workbookXml(sheets) },
    { name: 'xl/_rels/workbook.xml.rels', text: workbookRelsXml(sheets.length) },
    { name: 'xl/styles.xml', text: stylesXml(book.formats, options.font ?? DEFAULT_FONT) },
    ...pages.map((text, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text })),
  ]
  return zipFiles(
    files.map((f) => ({ name: f.name, data: encoder.encode(f.text) })),
    { deflateRaw: options.deflateRaw, at },
  )
}
