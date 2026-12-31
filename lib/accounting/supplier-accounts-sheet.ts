/**
 * El Excel de la cuenta corriente de los proveedores (Compras y pagos › Cuenta corriente › «Bajar Excel»). Lo pidió el bar
 * el 31/12/2026, para cerrar el año: «exportar todos los movimientos de los proveedores, en donde nos muestre todas sus
 * compras y todos sus pagos», y «los saldos iniciales que le cargamos en su momento con la fecha correspondiente».
 *
 * Hasta cuatro hojas: el saldo de cada uno con la cuenta escrita en columnas, todos los movimientos, los saldos iniciales
 * y, aparte, las compras que se pagaron en el momento. Los saldos son fórmulas que suman «Movimientos»: se ve de dónde
 * sale cada número. Cada fórmula lleva su resultado escrito (`lib/xlsx/write.ts`), así también se ve en el celular.
 *
 * Puro: recibe lo que devuelve la base y arma las hojas.
 */

import { addDays, isoDayToEpochDays } from '@/lib/dates/civil'
import { capitalizeFirst, formatIsoDay } from '@/lib/dates/format'
import { formatCuit } from '@/lib/fiscal/cuit'
import { columnName, type XlsxCell, type XlsxFormat, type XlsxSheetSpec } from '@/lib/xlsx/write'
import {
  accountName,
  groupAccounts,
  hasAccount,
  MOVEMENT_NAMES,
  movementBranchNote,
  movementDetail,
  movementVoucher,
  type SpotPurchase,
  type SupplierAccount,
  type SupplierAccounts,
  type SupplierMovement,
  type SupplierMovementKind,
  spotDetail,
  spotPaidWith,
  suppliersText,
} from './supplier-accounts'

/** La letra de todo el libro: la que abre igual en cualquier Excel. */
export const SUPPLIER_ACCOUNTS_FONT = { name: 'Arial', size: 10 } as const

const INK = '1F1B16'
const GRAY = '6B645B'
/** Los ceros y lo que ya está pagado: están, pero no compiten. */
const FAINT = 'B9B1A5'
const LINE = 'E4DED5'
/** Entre un proveedor y otro. */
const STRONG_LINE = 'A79F93'
const HEAD = '194534'
const SOFT = 'F6F2EB'
const MONEY = '#,##0.00;-#,##0.00;"-"'
const DAY = 'dd/mm/yyyy'

const MOVES = 'Movimientos'
/** Lo que se le debía antes de la fecha «desde», como primer renglón de cada proveedor. */
const CARRIED = 'Saldo anterior'

type SheetColumnSpec = { title: string; width: number; right?: boolean }

export type SupplierAccountsWorkbook = {
  /** Con los movimientos de cada uno. */
  accounts: SupplierAccounts
  barName: string
  /** La sucursal que se mira; `null` = todas. */
  branchName: string | null
  branchNames: ReadonlyMap<string, string>
  /** «31/12/2026 14:43». */
  downloadedAt: string
}

/** «cuenta-corriente-proveedores-hub-2026-12-31.xlsx»; con «desde», las dos fechas. */
export function supplierAccountsFileName(input: {
  slug: string
  to: string
  from?: string | null
  branchSlug?: string | null
}): string {
  const safe = (text: string) =>
    text
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  const who = [input.slug, input.branchSlug ?? ''].map(safe).filter(Boolean).join('-') || 'bar'
  const when = input.from ? `${input.from}_${input.to}` : input.to
  return `cuenta-corriente-proveedores-${who}-${when}.xlsx`
}

// ─── Las hojas ───────────────────────────────────────────────────────────────

export function supplierAccountsSheets(input: SupplierAccountsWorkbook): XlsxSheetSpec[] {
  const names = sheetNames(input.accounts.suppliers)
  const byName = (a: SupplierAccount, b: SupplierAccount) =>
    collate(names.get(a.id) ?? '', names.get(b.id) ?? '') || a.id.localeCompare(b.id)
  const live = input.accounts.suppliers.filter(hasAccount).sort(byName)
  const lines = live.flatMap((supplier) => accountLines(supplier, input))
  const spot = input.accounts.suppliers
    .filter((supplier) => supplier.spot.length > 0)
    .sort(byName)
    .flatMap((supplier) =>
      supplier.spot.map((purchase, index) => ({ supplier, purchase, first: index === 0 })),
    )
  const context: Context = { ...input, names }
  return [
    balancesSheet(context, live, lines),
    movementsSheet(context, lines),
    ...openingsSheet(context, lines),
    ...spotSheet(context, spot),
  ]
}

type Context = SupplierAccountsWorkbook & { names: ReadonlyMap<string, string> }

/** Un renglón de «Movimientos»: un movimiento, o lo que venía de antes de «desde». */
type AccountLine = {
  supplier: SupplierAccount
  movement: SupplierMovement | null
  kind: string
  date: string
  /** Lo que movió la deuda. */
  deltaCents: number
  runningCents: number
  first: boolean
  last: boolean
}

function accountLines(
  supplier: SupplierAccount,
  { accounts }: Pick<SupplierAccountsWorkbook, 'accounts'>,
): AccountLine[] {
  const out: AccountLine[] = []
  const add = (line: Omit<AccountLine, 'supplier' | 'first' | 'last'>) =>
    out.push({ ...line, supplier, first: out.length === 0, last: false })
  if (accounts.from !== null && supplier.startCents !== 0) {
    add({
      movement: null,
      kind: CARRIED,
      date: addDays(accounts.from, -1),
      deltaCents: supplier.startCents,
      runningCents: supplier.startCents,
    })
  }
  for (const movement of supplier.movements) {
    add({
      movement,
      kind: MOVEMENT_NAMES[movement.kind],
      date: movement.date,
      deltaCents: movement.deltaCents,
      runningCents: movement.runningCents,
    })
  }
  const last = out[out.length - 1]
  if (last) last.last = true
  return out
}

// ── Saldos ───────────────────────────────────────────────────────────────────

type BalanceTerm = {
  title: string
  sign: '+' | '-'
  kinds: readonly string[]
  /** De qué lado suma: lo que aumenta la deuda, o lo que la baja. */
  side: 'up' | 'down'
  cents: (supplier: SupplierAccount) => number
}

function balanceTerms(accounts: SupplierAccounts): BalanceTerm[] {
  const { from, suppliers } = accounts
  const name = (kind: SupplierMovementKind) => MOVEMENT_NAMES[kind]
  return [
    {
      title: from ? `Saldo al ${formatIsoDay(addDays(from, -1))}` : name('opening'),
      sign: '+',
      kinds: from ? [CARRIED, name('opening')] : [name('opening')],
      side: 'up',
      cents: (s) => s.startCents + s.openingCents,
    },
    {
      title: 'Compras',
      sign: '+',
      kinds: [name('purchase'), name('debit_note')],
      side: 'up',
      cents: (s) => s.purchasesCents,
    },
    {
      title: 'Pagos',
      sign: '-',
      kinds: [name('payment')],
      side: 'down',
      cents: (s) => s.paymentsCents,
    },
    {
      title: 'Notas de crédito',
      sign: '-',
      kinds: [name('credit_note')],
      side: 'down',
      cents: (s) => s.creditNotesCents,
    },
    ...(suppliers.some((s) => s.otherCents !== 0)
      ? [
          {
            title: 'Ajustes',
            sign: '+',
            kinds: [name('other')],
            side: 'up',
            cents: (s) => s.otherCents,
          } satisfies BalanceTerm,
        ]
      : []),
  ]
}

const BALANCES_HEADER = 5

function balancesSheet(
  context: Context,
  live: readonly SupplierAccount[],
  lines: readonly AccountLine[],
): XlsxSheetSpec {
  const { accounts, names } = context
  const day = formatIsoDay(accounts.to)
  const terms = balanceTerms(accounts)
  const columns: SheetColumnSpec[] = [
    { title: 'Proveedor', width: 46 },
    { title: 'CUIT', width: 16 },
    ...terms.map((term) => ({ title: term.title, width: 18, right: true })),
    { title: `Saldo al ${day}`, width: 20, right: true },
  ]
  const range = movesRange(lines.length)
  // Qué tipos aparecen de cada lado: una fórmula no suma lo que no hay.
  const present = new Set(
    lines.map((line) => `${line.kind}|${line.deltaCents < 0 ? 'down' : 'up'}`),
  )
  const first = BALANCES_HEADER + 1

  const body = live.map((supplier, index): XlsxCell[] => {
    const row = first + index
    const settled = supplier.balanceCents === 0
    return [
      text(names.get(supplier.id) ?? '', {
        ...ROW,
        ...(settled ? { color: GRAY } : { bold: true }),
      }),
      text(formatCuit(supplier.taxId), { ...ROW, color: GRAY }),
      ...terms.map((term) => {
        const cents = term.cents(supplier)
        return amount(cents, ROW, termFormula(term, row, range, present))
      }),
      amount(
        supplier.balanceCents,
        { ...ROW, bold: true, fill: SOFT },
        terms.map((term, i) => `${i === 0 ? '' : term.sign}${columnName(2 + i)}${row}`).join(''),
      ),
    ]
  })
  const lastRow = first + live.length - 1
  const sums = [
    ...terms.map((term) => live.reduce((sum, supplier) => sum + term.cents(supplier), 0)),
    live.reduce((sum, supplier) => sum + supplier.balanceCents, 0),
  ]
  const groups = groupAccounts(live)
  const counts = [
    `${suppliersText(groups.owed.length)} con saldo`,
    ...(groups.credit.length > 0 ? [`${groups.credit.length} a favor del bar (con «−»)`] : []),
    `${groups.settled.length} en cero`,
  ]
  const equation = [
    terms[0]?.title ?? '',
    ...terms.slice(1).map((term) => `${term.sign === '-' ? '−' : '+'} ${term.title.toLowerCase()}`),
  ].join(' ')

  return sheet(context, {
    name: `Saldos al ${accounts.to.slice(8, 10)}-${accounts.to.slice(5, 7)}-${accounts.to.slice(0, 4)}`,
    title: `Cómo se llega al saldo de cada proveedor al ${day}`,
    notes: [
      `${equation} = saldo${accounts.from ? ` al ${day}` : ''}. Cada número suma los movimientos de la hoja «${MOVES}».`,
      `${listWithY(counts)}. No incluye impuestos ni sueldos. Bajado el ${context.downloadedAt}.`,
    ],
    columns,
    headerRow: BALANCES_HEADER,
    body,
    total: sums.map((cents, i) => ({
      column: 2 + i,
      cents,
      formula: sumOf(columnName(2 + i), first, lastRow),
    })),
    tabColor: '3F7A5A',
  })
}

function termFormula(
  term: BalanceTerm,
  row: number,
  range: (column: string) => string,
  present: ReadonlySet<string>,
): string {
  const other = term.side === 'up' ? 'down' : 'up'
  const sumifs = (kind: string, side: 'up' | 'down') =>
    `SUMIFS(${range(side === 'up' ? UP : DOWN)},${range('A')},$A${row},${range('C')},"${kind}")`
  const parts: string[] = []
  term.kinds.forEach((kind, index) => {
    if (index === 0 || present.has(`${kind}|${term.side}`)) {
      parts.push(`${parts.length > 0 ? '+' : ''}${sumifs(kind, term.side)}`)
    }
    if (present.has(`${kind}|${other}`)) parts.push(`-${sumifs(kind, other)}`)
  })
  return parts.join('')
}

// ── Movimientos ──────────────────────────────────────────────────────────────

/** El total de lo que se ve va arriba de los títulos: abajo de 400 renglones no lo encuentra nadie. */
const MOVES_TOTAL = 5
const MOVES_HEADER = 6
const UP = 'H'
const DOWN = 'I'

function movesRange(count: number): (column: string) => string {
  const first = MOVES_HEADER + 1
  const last = MOVES_HEADER + Math.max(count, 1)
  return (column) => `${MOVES}!$${column}$${first}:$${column}$${last}`
}

function movementsSheet(context: Context, lines: readonly AccountLine[]): XlsxSheetSpec {
  const { accounts, names } = context
  const columns: SheetColumnSpec[] = [
    { title: 'Proveedor', width: 40 },
    { title: 'Fecha', width: 12 },
    { title: 'Movimiento', width: 16 },
    { title: 'Comprobante', width: 27 },
    { title: 'N.º en el sistema', width: 11 },
    { title: 'Detalle', width: 40 },
    { title: 'Sucursal', width: 14 },
    { title: 'Aumenta la deuda', width: 17, right: true },
    { title: 'Baja la deuda', width: 17, right: true },
    { title: 'Saldo', width: 18, right: true },
    { title: 'Falta pagar', width: 17, right: true },
  ]
  const body = lines.map((line): XlsxCell[] => {
    const { movement, supplier } = line
    const top = rowOf(line.first)
    return [
      text(names.get(supplier.id) ?? '', {
        ...top,
        ...(line.first ? { bold: true } : { color: GRAY }),
      }),
      dayCell(line.date, top),
      text(line.kind, top),
      text(movement ? movementVoucher(movement) : '', top),
      text(movement ? sequence(movement.seq) : '', { ...top, color: GRAY }),
      text(movement ? lineDetail(movement, context) : 'Lo que venía de antes', top),
      text(movement ? branchText(movement.branchId, context) : '', top),
      line.deltaCents > 0 ? amount(line.deltaCents, top) : blank(top),
      line.deltaCents < 0 ? amount(-line.deltaCents, top) : blank(top),
      amount(line.runningCents, { ...top, ...(line.last ? { bold: true } : {}) }),
      pendingCell(movement, top),
    ]
  })

  const sum = (pick: (line: AccountLine) => number) =>
    lines.reduce((total, line) => total + pick(line), 0)
  const up = sum((line) => Math.max(line.deltaCents, 0))
  const down = sum((line) => Math.max(-line.deltaCents, 0))
  const firstDay = lines.reduce<string | null>(
    (min, line) => (min === null || line.date < min ? line.date : min),
    null,
  )
  const since = accounts.from ?? firstDay ?? accounts.to
  const visible = (column: string) =>
    `SUBTOTAL(109,${column}${MOVES_HEADER + 1}:${column}${MOVES_HEADER + Math.max(lines.length, 1)})`
  const spare = lines.some((line) => pendingCents(line.movement) < 0)

  return sheet(context, {
    name: MOVES,
    title: `Todos los movimientos, del ${formatIsoDay(since)} al ${formatIsoDay(accounts.to)}`,
    notes: [
      `${accounts.from ? 'Lo que venía de antes' : 'El saldo inicial'}, cada compra, cada pago y cada nota de crédito, proveedor por proveedor. «Saldo» es lo que se le debía después de ese movimiento.${
        spare ? ' En «Falta pagar», con «−»: lo que quedó a favor del bar.' : ''
      }`,
      'Filtrá por un proveedor con la flechita del título: la fila de totales de acá abajo suma solo lo que queda a la vista.',
    ],
    columns,
    headerRow: MOVES_HEADER,
    body,
    totalAbove: {
      label: 'Total de lo que se ve',
      cells: [
        { column: 7, cents: up, formula: visible(UP) },
        { column: 8, cents: down, formula: visible(DOWN) },
        { column: 9, cents: up - down, formula: `${UP}${MOVES_TOTAL}-${DOWN}${MOVES_TOTAL}` },
        {
          column: 10,
          cents: sum((line) => pendingCents(line.movement)),
          formula: visible('K'),
        },
      ],
    },
    tabColor: 'C08A3E',
  })
}

/** En qué fue o con qué se pagó y, mirando una sucursal, cómo se repartió con otra. */
function lineDetail(movement: SupplierMovement, { branchNames }: Context): string {
  return [movementDetail(movement), movementBranchNote(movement, (id) => branchNames.get(id)) ?? '']
    .filter((part) => part !== '')
    .join(' · ')
}

/** Lo que falta de una compra; de un pago que no se usó del todo, lo que quedó a favor, restando. */
function pendingCents(movement: SupplierMovement | null): number {
  if (!movement || movement.openCents <= 0) return 0
  return movement.deltaCents < 0 ? -movement.openCents : movement.openCents
}

function pendingCell(movement: SupplierMovement | null, format: XlsxFormat): XlsxCell {
  const cents = pendingCents(movement)
  if (cents !== 0) return amount(cents, format)
  return movement && movement.deltaCents > 0
    ? text('Pagado', { ...format, color: FAINT, align: 'right' })
    : blank(format)
}

// ── Saldos iniciales ─────────────────────────────────────────────────────────

function openingsSheet(context: Context, lines: readonly AccountLine[]): XlsxSheetSpec[] {
  const openings = lines.flatMap((line) =>
    line.movement?.kind === 'opening' ? [{ supplier: line.supplier, movement: line.movement }] : [],
  )
  if (openings.length === 0) return []
  const dates = [...new Set(openings.map(({ movement }) => movement.date))].sort()
  const [only] = dates
  const branches = new Map<string, number>()
  for (const { movement } of openings) {
    const name = branchText(movement.branchId, context)
    if (name) branches.set(name, (branches.get(name) ?? 0) + 1)
  }
  const where = [...branches].map(([name, count]) => `${count} en ${name}`)
  const first = BALANCES_HEADER + 1
  const lastRow = first + openings.length - 1
  const notes = [
    dates.length === 1 && only
      ? `Lo que se le debía a cada uno el ${formatIsoDay(only)}, la fecha con la que arrancó la cuenta en el sistema.`
      : 'Lo que se le debía a cada uno el día en que arrancó su cuenta en el sistema.',
    [
      where.length > 0 ? `${listWithY(where)}.` : '',
      openings.some(({ movement }) => movement.deltaCents < 0)
        ? 'Con «−», lo que el bar tenía a favor.'
        : '',
      `Bajado el ${context.downloadedAt}.`,
    ]
      .filter(Boolean)
      .join(' '),
  ]
  return [
    sheet(context, {
      name: 'Saldos iniciales',
      title: 'Saldos iniciales de proveedores',
      notes,
      columns: [
        { title: 'Proveedor', width: 46 },
        { title: 'CUIT', width: 16 },
        { title: 'Fecha', width: 12 },
        { title: 'Sucursal', width: 16 },
        { title: 'N.º en el sistema', width: 11 },
        { title: 'Saldo inicial', width: 18, right: true },
      ],
      headerRow: BALANCES_HEADER,
      body: openings.map(({ supplier, movement }) => [
        text(context.names.get(supplier.id) ?? '', ROW),
        text(formatCuit(supplier.taxId), { ...ROW, color: GRAY }),
        dayCell(movement.date, ROW),
        text(branchText(movement.branchId, context), ROW),
        text(sequence(movement.seq), { ...ROW, color: GRAY }),
        amount(movement.deltaCents, ROW),
      ]),
      total: [
        {
          column: 5,
          cents: openings.reduce((sum, { movement }) => sum + movement.deltaCents, 0),
          formula: sumOf('F', first, lastRow),
        },
      ],
      tabColor: '8C6A3F',
    }),
  ]
}

// ── Pagadas en el momento ────────────────────────────────────────────────────

function spotSheet(
  context: Context,
  rows: ReadonlyArray<{ supplier: SupplierAccount; purchase: SpotPurchase; first: boolean }>,
): XlsxSheetSpec[] {
  if (rows.length === 0) return []
  const first = BALANCES_HEADER + 1
  const lastRow = first + rows.length - 1
  const count = rows.length === 1 ? '1 compra' : `${rows.length} compras`
  return [
    sheet(context, {
      name: 'Pagadas en el momento',
      title: 'Compras que se pagaron en el momento',
      notes: [
        `No dejaron deuda: por eso no suman ni restan en la cuenta corriente y no están en «${MOVES}». Van acá para que estén todas las compras.`,
        `${count}${context.accounts.from ? ` desde el ${formatIsoDay(context.accounts.from)}` : ''} hasta el ${formatIsoDay(context.accounts.to)}. Bajado el ${context.downloadedAt}.`,
      ],
      columns: [
        { title: 'Proveedor', width: 40 },
        { title: 'Fecha', width: 12 },
        { title: 'Comprobante', width: 27 },
        { title: 'N.º en el sistema', width: 11 },
        { title: 'Detalle', width: 40 },
        { title: 'Sucursal', width: 14 },
        { title: 'Pagada con', width: 24 },
        { title: 'Importe', width: 18, right: true },
      ],
      headerRow: BALANCES_HEADER,
      body: rows.map(({ supplier, purchase, first: opens }) => {
        const top = rowOf(opens)
        return [
          text(context.names.get(supplier.id) ?? '', {
            ...top,
            ...(opens ? { bold: true } : { color: GRAY }),
          }),
          dayCell(purchase.date, top),
          text(purchase.hasVoucher ? purchase.label : 'Sin factura', top),
          text(sequence(purchase.seq), { ...top, color: GRAY }),
          text(spotDetail(purchase), top),
          text(branchText(purchase.branchId, context), top),
          text(spotPaidWith(purchase), top),
          amount(purchase.totalCents, top),
        ]
      }),
      total: [
        {
          column: 7,
          cents: rows.reduce((sum, { purchase }) => sum + purchase.totalCents, 0),
          formula: sumOf('H', first, lastRow),
        },
      ],
      tabColor: '8A8278',
    }),
  ]
}

// ─── Una hoja ────────────────────────────────────────────────────────────────

type TotalCell = { column: number; cents: number; formula: string }

/** El nombre arriba, dos renglones que explican, los títulos y los datos: las cuatro son así. */
function sheet(
  context: Context,
  spec: {
    name: string
    title: string
    notes: readonly string[]
    columns: readonly SheetColumnSpec[]
    /** La fila de los títulos, desde 1. */
    headerRow: number
    body: ReadonlyArray<ReadonlyArray<XlsxCell>>
    /** Abajo de todo. */
    total?: readonly TotalCell[]
    /** Arriba de los títulos. */
    totalAbove?: { label: string; cells: readonly TotalCell[] }
    tabColor: string
  },
): XlsxSheetSpec {
  const { columns, headerRow } = spec
  const title = context.branchName ? `${spec.title} · ${context.branchName}` : spec.title
  const rows: XlsxCell[][] = [
    [text(title, { bold: true, size: 14 })],
    ...spec.notes.map((note) => [text(note, { size: 9, color: GRAY })]),
  ]
  while (rows.length < headerRow - 1) rows.push([])
  if (spec.totalAbove)
    rows[headerRow - 2] = totalRow(columns, spec.totalAbove.label, spec.totalAbove.cells)
  rows.push(
    columns.map((column) =>
      text(column.title, {
        bold: true,
        color: 'FFFFFF',
        fill: HEAD,
        wrap: true,
        ...(column.right ? { align: 'right' } : {}),
      }),
    ),
    ...spec.body.map((row) => [...row]),
  )
  if (spec.total && spec.body.length > 0) rows.push(totalRow(columns, 'Total', spec.total))
  return {
    name: spec.name,
    rows,
    columns: columns.map((column) => ({ width: column.width })),
    table: { headerRow, lastRow: headerRow + Math.max(spec.body.length, 1), freezeColumns: 1 },
    rowHeights: {
      1: 24,
      [headerRow]: 30,
      // El renglón en blanco de arriba de la tabla: con su alto escrito, hay programas que si no lo esconden.
      ...(spec.totalAbove ? { [headerRow - 2]: 8, [headerRow - 1]: 20 } : { [headerRow - 1]: 8 }),
    },
    gridlines: false,
    tabColor: spec.tabColor,
    print: {
      footer: `Cuenta corriente de proveedores · ${context.barName} · ${context.downloadedAt}`,
    },
  }
}

function totalRow(
  columns: readonly SheetColumnSpec[],
  label: string,
  cells: readonly TotalCell[],
): XlsxCell[] {
  const format: XlsxFormat = {
    bold: true,
    fill: SOFT,
    top: { style: 'thin' },
    bottom: { style: 'double' },
  }
  return columns.map((_, index) => {
    const cell = cells.find((candidate) => candidate.column === index)
    if (!cell) return text(index === 0 ? label : '', format)
    return {
      value: cell.cents / 100,
      formula: cell.formula,
      style: { ...BASE, ...format, number: MONEY },
    }
  })
}

// ─── Celdas ──────────────────────────────────────────────────────────────────

const BASE: XlsxFormat = { color: INK, middle: true }
/** La línea fina entre renglones. */
const ROW: XlsxFormat = { top: { style: 'thin', color: LINE } }

/** El primer renglón de cada proveedor se separa del anterior con una línea más marcada. */
function rowOf(first: boolean): XlsxFormat {
  return first ? { top: { style: 'thin', color: STRONG_LINE } } : ROW
}

function text(value: string, format: XlsxFormat): XlsxCell {
  return { value, style: { ...BASE, ...format } }
}

function blank(format: XlsxFormat): XlsxCell {
  return { value: null, style: { ...BASE, ...format } }
}

/** Pesos con centavos. Un cero va como una raya y apagado: en una columna de números, se lee lo que hay. */
function amount(cents: number, format: XlsxFormat, formula?: string): XlsxCell {
  const { bold: _bold, ...plain } = format
  return {
    value: cents / 100,
    style: {
      ...BASE,
      ...(cents === 0 ? { ...plain, color: FAINT } : format),
      number: MONEY,
    },
    ...(formula ? { formula } : {}),
  }
}

/** Una fecha de verdad (se puede ordenar y filtrar por mes), escrita como acá. */
function dayCell(iso: string, format: XlsxFormat): XlsxCell {
  return {
    value: isoDayToEpochDays(iso) - isoDayToEpochDays('1899-12-30'),
    style: { ...BASE, ...format, number: DAY, align: 'left' },
  }
}

// ─── Palabras ────────────────────────────────────────────────────────────────

/**
 * Un nombre por ficha. Los saldos se suman por nombre, así que si dos se llaman igual la segunda lleva «(2)»; y los
 * signos que Excel lee como comodín en una suma por nombre no van.
 */
function sheetNames(suppliers: readonly SupplierAccount[]): Map<string, string> {
  const clean = (supplier: SupplierAccount) =>
    capitalizeFirst(
      accountName(supplier)
        .replace(/[*?~]/g, '')
        .replace(/^[=<>\s]+/, '')
        .replace(/\s+/g, ' ')
        .trim(),
    ) || 'Sin nombre'
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  const sorted = [...suppliers].sort(
    (a, b) => collate(clean(a), clean(b)) || a.id.localeCompare(b.id),
  )
  for (const supplier of sorted) {
    const name = clean(supplier)
    const key = name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
    const times = (seen.get(key) ?? 0) + 1
    seen.set(key, times)
    out.set(supplier.id, times === 1 ? name : `${name} (${times})`)
  }
  return out
}

function collate(a: string, b: string): number {
  return a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true })
}

function branchText(branchId: string | null, { branchNames }: Context): string {
  return branchId ? (branchNames.get(branchId) ?? '') : ''
}

function sequence(seq: number | null): string {
  return seq === null ? '' : `#${seq}`
}

function sumOf(column: string, first: number, last: number): string {
  return `SUM(${column}${first}:${column}${Math.max(last, first)})`
}

function listWithY(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`
}
