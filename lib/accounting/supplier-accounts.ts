/**
 * La cuenta corriente de todos los proveedores a una fecha (Compras y pagos › Cuenta corriente; pedido del bar del 30 y
 * el 31/12/2026): cuánto se le debía a cada uno ese día y cómo se llega a ese saldo.
 *
 * Los números los da la base (`acc_report_supplier_accounts`). Acá, qué fecha se mira, cómo se agrupan los proveedores,
 * la deuda día por día y con qué palabras se dice cada movimiento. Puro: lo usan la pantalla, su Excel, Tex y las
 * pruebas, así los tres dicen lo mismo.
 */

import {
  addDays,
  addMonthsToYearMonth,
  daysBetween,
  endOfMonth,
  isRealIsoDay,
  maxIsoDay,
  minIsoDay,
  monthOf,
  startOfMonth,
} from '@/lib/dates/civil'
import {
  capitalizeFirst,
  formatDayMonth,
  formatIsoDay,
  MONTH_NAMES_SHORT,
  monthName,
} from '@/lib/dates/format'
import { formatCents } from '@/lib/money'
import { type StatementBranchShare, statementBranchNote } from './statement-branch-note'

// ─── Lo que da la base ───────────────────────────────────────────────────────

/** El día y lo que se debía al terminar ese día (centavos). Solo los días en que cambió. */
export type DebtPoint = readonly [day: string, cents: number]

export type SupplierMovementKind =
  | 'opening'
  | 'purchase'
  | 'debit_note'
  | 'payment'
  | 'credit_note'
  | 'other'

export type SupplierMovement = {
  lineId: string
  documentId: string
  seq: number | null
  kind: SupplierMovementKind
  date: string
  /** El comprobante como lo nombra el sistema: «Factura A 0003-00001234». */
  label: string
  /** ¿Tiene comprobante? `false`: sin factura. */
  hasVoucher: boolean
  dueDate: string | null
  /** Lo que movió la deuda: positivo la sube, negativo la baja. */
  deltaCents: number
  /** Lo que se le debía después de este movimiento. */
  runningCents: number
  /** De una compra, lo que faltaba pagar a esa fecha; de un pago, lo que quedó sin usar. */
  openCents: number
  branchId: string | null
  /** Mirando una sucursal, un pago que se reparte con otra (`statementBranchNote`). */
  share: StatementBranchShare | null
  fullCents: number | null
  otherBranchIds: readonly (string | null)[]
  categories: readonly string[]
  boxes: readonly string[]
  notes: string | null
}

/** Una compra que se pagó en el momento: no deja deuda, así que no pasa por la cuenta. */
export type SpotPurchase = {
  documentId: string
  seq: number | null
  date: string
  label: string
  hasVoucher: boolean
  totalCents: number
  branchId: string | null
  categories: readonly string[]
  boxes: readonly string[]
  notes: string | null
}

export type SupplierAccount = {
  id: string
  name: string
  tradeName: string | null
  taxId: string | null
  active: boolean
  /** Con «desde», lo que se le debía antes de esa fecha. */
  startCents: number
  /** Lo que se cargó como saldo inicial (negativo: arrancó a favor). */
  openingCents: number
  openingOn: string | null
  purchasesCents: number
  paymentsCents: number
  creditNotesCents: number
  /** Ajustes: casi nunca hay. */
  otherCents: number
  balanceCents: number
  movementCount: number
  lastOn: string | null
  spotCount: number
  spotCents: number
  /** Solo si se pidieron. */
  movements: readonly SupplierMovement[]
  spot: readonly SpotPurchase[]
}

export type SupplierAccounts = {
  to: string
  from: string | null
  /** El primer movimiento de lo que se mira. `null`: todavía no hay nada. */
  firstOn: string | null
  days: readonly DebtPoint[]
  suppliers: readonly SupplierAccount[]
}

// ─── Qué fecha y desde cuándo ────────────────────────────────────────────────

/** Desde cuándo se cuentan los movimientos: todo, el mes de esa fecha, su año, o desde un día a mano. */
export type AccountSpan = 'todo' | 'mes' | 'anio' | 'desde'

export type AccountPeriod = {
  /** El día que se mira. */
  to: string
  /** `null`: desde el principio. */
  from: string | null
  span: AccountSpan
}

/**
 * `?hasta=` y `?desde=` → el período. Sin fecha, con una que no existe o con una que todavía no llegó, hoy. `desde`
 * acepta «mes» y «anio» (siguen a la fecha si se la cambia) o un día.
 */
export function resolveAccountPeriod(
  raw: { hasta?: string | null; desde?: string | null },
  today: string,
): AccountPeriod {
  const to = isRealIsoDay(raw.hasta) && raw.hasta <= today ? raw.hasta : today
  if (raw.desde === 'mes') return { to, from: startOfMonth(to), span: 'mes' }
  if (raw.desde === 'anio') return { to, from: `${to.slice(0, 4)}-01-01`, span: 'anio' }
  if (isRealIsoDay(raw.desde) && raw.desde <= to) {
    return { to, from: raw.desde, span: 'desde' }
  }
  return { to, from: null, span: 'todo' }
}

export type AccountSpanOption = { span: AccountSpan; label: string; param: string | null }

/**
 * Qué movimientos se pueden ver: «Todo», y el mes o el año de la fecha si hay algo de antes (si no, serían lo mismo que
 * «Todo»). En enero el mes y el año empiezan juntos: va uno solo. Con una sola opción no hay nada que elegir.
 */
export function accountSpanOptions(
  period: AccountPeriod,
  firstOn: string | null,
): AccountSpanOption[] {
  const { to, span } = period
  const monthStart = startOfMonth(to)
  const yearStart = `${to.slice(0, 4)}-01-01`
  const before = (from: string) => firstOn !== null && firstOn < from
  const sameStart = monthStart === yearStart

  const out: AccountSpanOption[] = [{ span: 'todo', label: 'Todo', param: null }]
  if (span === 'mes' || (before(monthStart) && !(sameStart && span === 'anio'))) {
    out.push({
      span: 'mes',
      label: capitalizeFirst(monthName(Number(to.slice(5, 7)))),
      param: 'mes',
    })
  }
  if (span === 'anio' || (before(yearStart) && !sameStart)) {
    out.push({ span: 'anio', label: to.slice(0, 4), param: 'anio' })
  }
  if (span === 'desde' && period.from) {
    out.push({
      span: 'desde',
      label: `Desde el ${shortDay(period.from, to)}`,
      param: period.from,
    })
  }
  return out
}

/** «31/12», o «31/12/2025» si no es del año de `reference`. */
export function shortDay(iso: string, reference: string): string {
  return iso.slice(0, 4) === reference.slice(0, 4) ? formatDayMonth(iso) : formatIsoDay(iso)
}

/** «31 de diciembre», con el año si no es el de `reference`. */
export function longDay(iso: string, reference: string): string {
  const day = `${Number(iso.slice(8, 10))} de ${monthName(Number(iso.slice(5, 7)))}`
  return iso.slice(0, 4) === reference.slice(0, 4) ? day : `${day} de ${iso.slice(0, 4)}`
}

// ─── La deuda día por día ────────────────────────────────────────────────────

/** Lo que se debía al terminar ese día. Antes del primer movimiento, cero. */
export function debtOn(days: readonly DebtPoint[], iso: string): number {
  let cents = 0
  for (const [day, value] of days) {
    if (day > iso) break
    cents = value
  }
  return cents
}

export type TimelineMonth = {
  /** «2026-11». */
  key: string
  /** «nov». */
  label: string
  /** El primer casillero del mes y el que sigue al último. */
  from: number
  to: number
  /** El día que se elige al tocar el mes: el último, o hoy. */
  pick: string
}

export type DebtTimeline = {
  start: string
  end: string
  /** Lo que se debía al terminar cada día, de `start` a `end`. */
  values: readonly number[]
  months: readonly TimelineMonth[]
}

/** Un año para atrás: con más, cada día mide menos que un píxel y no se le puede acertar. */
const TIMELINE_DAYS = 365

/**
 * La línea de tiempo: un casillero por día, desde el primer movimiento hasta hoy. Con más de un año de historia
 * arranca un año atrás (o en el mes de la fecha elegida, si es de antes). Con un solo día no hay línea.
 */
export function debtTimeline(input: {
  days: readonly DebtPoint[]
  firstOn: string | null
  today: string
  to: string
}): DebtTimeline | null {
  const { days, firstOn, today, to } = input
  if (!firstOn || firstOn >= today) return null
  const yearAgo = startOfMonth(addDays(today, -TIMELINE_DAYS))
  const start = maxIsoDay(firstOn, minIsoDay(yearAgo, startOfMonth(to)))
  const count = daysBetween(start, today) + 1

  const values: number[] = []
  let next = 0
  let cents = 0
  for (let i = 0; i < count; i++) {
    const day = addDays(start, i)
    while (next < days.length && (days[next]?.[0] ?? '') <= day) {
      cents = days[next]?.[1] ?? cents
      next += 1
    }
    values.push(cents)
  }

  const months: TimelineMonth[] = []
  for (let ym = monthOf(start); ym <= monthOf(today); ym = addMonthsToYearMonth(ym, 1)) {
    const last = minIsoDay(endOfMonth(ym), today)
    months.push({
      key: ym,
      label: MONTH_NAMES_SHORT[Number(ym.slice(5, 7)) - 1] ?? '',
      from: daysBetween(start, maxIsoDay(startOfMonth(ym), start)),
      to: daysBetween(start, last) + 1,
      pick: last,
    })
  }
  return { start, end: today, values, months }
}

export type AccountDatePick = { iso: string; label: string; cents: number }

/** Cuántos fines de mes se ofrecen. */
const MONTH_PICKS = 5

/**
 * Las fechas que se piden siempre, cada una con lo que se debía ese día: hoy, los últimos fines de mes y el fin del año
 * pasado. Las de antes del primer movimiento no van.
 */
export function accountDatePicks(input: {
  days: readonly DebtPoint[]
  firstOn: string | null
  today: string
}): AccountDatePick[] {
  const { days, firstOn, today } = input
  const out: AccountDatePick[] = [{ iso: today, label: 'Hoy', cents: debtOn(days, today) }]
  if (!firstOn) return out
  const add = (iso: string) => {
    if (iso < firstOn || iso >= today || out.some((pick) => pick.iso === iso)) return
    const month = Number(iso.slice(5, 7))
    // El 31/12 es el fin del año: así lo pide quien cierra el ejercicio.
    const label = month === 12 ? `Fin de ${iso.slice(0, 4)}` : `Fin de ${monthName(month)}`
    out.push({ iso, label, cents: debtOn(days, iso) })
  }
  for (let back = 1; back <= MONTH_PICKS; back++) {
    add(endOfMonth(addMonthsToYearMonth(monthOf(today), -back)))
  }
  add(`${Number(today.slice(0, 4)) - 1}-12-31`)
  return out
}

// ─── Los proveedores ─────────────────────────────────────────────────────────

export type AccountTotals = Pick<
  SupplierAccount,
  | 'startCents'
  | 'openingCents'
  | 'purchasesCents'
  | 'paymentsCents'
  | 'creditNotesCents'
  | 'otherCents'
  | 'balanceCents'
  | 'spotCount'
  | 'spotCents'
>

export function sumAccounts(rows: readonly SupplierAccount[]): AccountTotals {
  const total = {
    startCents: 0,
    openingCents: 0,
    purchasesCents: 0,
    paymentsCents: 0,
    creditNotesCents: 0,
    otherCents: 0,
    balanceCents: 0,
    spotCount: 0,
    spotCents: 0,
  }
  for (const row of rows) {
    total.startCents += row.startCents
    total.openingCents += row.openingCents
    total.purchasesCents += row.purchasesCents
    total.paymentsCents += row.paymentsCents
    total.creditNotesCents += row.creditNotesCents
    total.otherCents += row.otherCents
    total.balanceCents += row.balanceCents
    total.spotCount += row.spotCount
    total.spotCents += row.spotCents
  }
  return total
}

/** ¿Tiene algo en su cuenta? Quien solo tiene compras pagadas en el momento, no. */
export function hasAccount(row: SupplierAccount): boolean {
  return row.movementCount > 0 || row.startCents !== 0 || row.balanceCents !== 0
}

export type AccountGroups = {
  /** A quienes se les debe, de mayor a menor. */
  owed: SupplierAccount[]
  /** Los que quedaron a favor del bar, de mayor a menor. */
  credit: SupplierAccount[]
  /** En cero, por nombre. */
  settled: SupplierAccount[]
  /** Los que solo tienen compras pagadas en el momento: no tienen cuenta, pero se los puede buscar. */
  spotOnly: SupplierAccount[]
}

export function groupAccounts(rows: readonly SupplierAccount[]): AccountGroups {
  const byName = (a: SupplierAccount, b: SupplierAccount) =>
    accountName(a).localeCompare(accountName(b), 'es')
  const live = rows.filter(hasAccount)
  return {
    owed: live
      .filter((row) => row.balanceCents > 0)
      .sort((a, b) => b.balanceCents - a.balanceCents || byName(a, b)),
    credit: live
      .filter((row) => row.balanceCents < 0)
      .sort((a, b) => a.balanceCents - b.balanceCents || byName(a, b)),
    settled: live.filter((row) => row.balanceCents === 0).sort(byName),
    spotOnly: rows.filter((row) => !hasAccount(row)).sort(byName),
  }
}

/** Con fantasía: «Fantasía (Razón social)», como en «Proveedores». */
export function accountName(row: Pick<SupplierAccount, 'name' | 'tradeName'>): string {
  const trade = row.tradeName?.trim()
  return trade && trade.toLowerCase() !== row.name.trim().toLowerCase()
    ? `${trade} (${row.name.trim()})`
    : row.name.trim()
}

/** Como se lo nombra en una fila: el de fantasía, si tiene. */
export function accountShortName(row: Pick<SupplierAccount, 'name' | 'tradeName'>): string {
  return row.tradeName?.trim() || row.name.trim()
}

/** La razón social, solo si no es lo mismo que ya dice la fila. */
export function accountLegalName(row: Pick<SupplierAccount, 'name' | 'tradeName'>): string | null {
  return accountName(row) === accountShortName(row) ? null : row.name.trim()
}

/** Sin tildes ni mayúsculas: «lopez» encuentra «López». */
function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
}

/** Por el nombre, la fantasía o el CUIT (desde tres números). */
export function matchesAccount(row: SupplierAccount, query: string): boolean {
  const key = searchKey(query)
  if (!key) return true
  if (searchKey(accountName(row)).includes(key)) return true
  const digits = query.replace(/\D/g, '')
  return digits.length >= 3 && (row.taxId ?? '').includes(digits)
}

// ─── La cuenta, en columnas ──────────────────────────────────────────────────

/**
 * Los términos de la cuenta, en orden: con lo que se arrancó, más las compras, menos los pagos, menos las notas de
 * crédito. El resumen de un proveedor y sus movimientos van en las mismas columnas.
 */
export type AccountColumn = 'start' | 'purchases' | 'payments' | 'credit_notes' | 'other'

/** Lo que suma cada término. Los pagos y las notas de crédito, en positivo: el «−» lo dice la columna. */
export function columnCents(totals: AccountTotals, column: AccountColumn): number {
  switch (column) {
    case 'start':
      return totals.startCents + totals.openingCents
    case 'purchases':
      return totals.purchasesCents
    case 'payments':
      return totals.paymentsCents
    case 'credit_notes':
      return totals.creditNotesCents
    case 'other':
      return totals.otherCents
  }
}

/** En qué columna va un movimiento. */
export function movementColumn(kind: SupplierMovementKind): AccountColumn {
  switch (kind) {
    case 'opening':
      return 'start'
    case 'purchase':
    case 'debit_note':
      return 'purchases'
    case 'payment':
      return 'payments'
    case 'credit_note':
      return 'credit_notes'
    case 'other':
      return 'other'
  }
}

/** El importe como va en su columna. */
export function movementAmount(movement: Pick<SupplierMovement, 'kind' | 'deltaCents'>): number {
  const column = movementColumn(movement.kind)
  const cents =
    column === 'payments' || column === 'credit_notes' ? -movement.deltaCents : movement.deltaCents
  // `-0` se escribiría «−0,00».
  return cents === 0 ? 0 : cents
}

/**
 * La fecha de los saldos iniciales, si es una sola para todos (lo normal: el bar arrancó un día). Con varias, `null`:
 * cada una se ve en su movimiento.
 */
export function commonOpeningDate(rows: readonly SupplierAccount[]): string | null {
  const dates = new Set(rows.flatMap((row) => (row.openingOn ? [row.openingOn] : [])))
  const [only] = dates
  return dates.size === 1 && only ? only : null
}

// ─── Con qué palabras ────────────────────────────────────────────────────────

/** «Al 30 de noviembre les debías» / «Hoy, 31 de diciembre, les debés»: el día va aparte porque se toca. */
export function accountSentence(input: { to: string; today: string; balanceCents: number }): {
  lead: string
  day: string
  tail: string
} {
  const now = input.to === input.today
  const credit = input.balanceCents < 0
  return {
    lead: now ? 'Hoy,' : 'Al',
    day: longDay(input.to, input.today),
    tail: credit ? (now ? 'tenés a favor' : 'tenías a favor') : now ? 'les debés' : 'les debías',
  }
}

/** «1 proveedor», «27 proveedores». */
export function suppliersText(count: number): string {
  return count === 1 ? '1 proveedor' : `${count} proveedores`
}

/**
 * Debajo del número: «a 27 proveedores · 52 en cero». Con saldos a favor, cuántos y por cuánto (el número ya los
 * restó).
 */
export function accountCountText(groups: AccountGroups): string {
  const parts: string[] = []
  if (groups.owed.length > 0) parts.push(`a ${suppliersText(groups.owed.length)}`)
  if (groups.credit.length > 0) {
    const cents = groups.credit.reduce((sum, row) => sum - row.balanceCents, 0)
    parts.push(`${groups.credit.length} con ${formatCents(cents, { decimals: 0 })} a tu favor`)
  }
  if (groups.settled.length > 0) {
    parts.push(
      parts.length > 0
        ? `${groups.settled.length} en cero`
        : `${suppliersText(groups.settled.length)} en cero`,
    )
  }
  return parts.join(' · ')
}

export const MOVEMENT_NAMES: Readonly<Record<SupplierMovementKind, string>> = {
  opening: 'Saldo inicial',
  purchase: 'Compra',
  debit_note: 'Nota de débito',
  payment: 'Pago',
  credit_note: 'Nota de crédito',
  other: 'Ajuste',
}

/** El tipo de la base → el del movimiento. */
export function movementKindOf(kind: string): SupplierMovementKind {
  switch (kind) {
    case 'opening':
    case 'purchase':
    case 'payment':
      return kind
    case 'purchase_debit_note':
      return 'debit_note'
    case 'purchase_credit_note':
      return 'credit_note'
    default:
      return 'other'
  }
}

/** El comprobante: «Factura A 0003-00001234», «Sin factura», o nada (un saldo inicial y un pago no llevan). */
export function movementVoucher(
  movement: Pick<SupplierMovement, 'kind' | 'hasVoucher' | 'label'>,
): string {
  if (movement.kind === 'opening' || movement.kind === 'payment' || movement.kind === 'other') {
    return ''
  }
  return movement.hasVoucher ? movement.label : 'Sin factura'
}

/**
 * Cómo se llama el movimiento en su renglón: el comprobante si lo tiene, y si no qué fue («Compra sin factura»,
 * «Pago», «Saldo inicial»).
 */
export function movementTitle(
  movement: Pick<SupplierMovement, 'kind' | 'hasVoucher' | 'label'>,
): string {
  const withVoucher =
    movement.hasVoucher && ['purchase', 'debit_note', 'credit_note'].includes(movement.kind)
  if (withVoucher) return movement.label
  return movement.kind === 'purchase' ? 'Compra sin factura' : MOVEMENT_NAMES[movement.kind]
}

/** «Compras: Verdulería» → «Verdulería»: en una lista de compras, la primera palabra sobra. */
export function categoryName(name: string): string {
  return capitalizeFirst(name.replace(/^compras:\s*/i, '').trim())
}

function joinWithY(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`
}

/** En qué fue la compra o con qué se pagó, y la nota de quien lo cargó. */
export function movementDetail(
  movement: Pick<SupplierMovement, 'kind' | 'deltaCents' | 'categories' | 'boxes' | 'notes'>,
): string {
  if (movement.kind === 'opening') {
    return movement.deltaCents < 0
      ? 'Lo que tenías a favor al arrancar'
      : 'Lo que se le debía al arrancar'
  }
  const what =
    movement.kind === 'payment'
      ? movement.boxes.length > 0
        ? `Con ${joinWithY(movement.boxes)}`
        : ''
      : joinWithY(movement.categories.map(categoryName))
  return [what, movement.notes ?? ''].filter((part) => part !== '').join(' · ')
}

/**
 * Mirando una sucursal, la aclaración de un pago que se reparte con otra: «De $ 971.063: $ 609.778 fueron a facturas en
 * Cerro.» Los nombres los pone la app: quien lleva la contabilidad no puede leer las sucursales en la base.
 */
export function movementBranchNote(
  movement: Pick<
    SupplierMovement,
    'share' | 'deltaCents' | 'fullCents' | 'branchId' | 'otherBranchIds'
  >,
  nameOf: (branchId: string) => string | null | undefined,
): string | null {
  if (movement.share === null) return null
  const ids = movement.share === 'other_branch' ? [movement.branchId] : movement.otherBranchIds
  const names = ids.flatMap((id) => {
    const name = id ? nameOf(id) : null
    return name ? [name] : []
  })
  return statementBranchNote({
    share: movement.share,
    shownCents: Math.abs(movement.deltaCents),
    fullCents: movement.fullCents,
    otherBranchNames: names.length > 0 ? joinWithY(names) : null,
    group: 'payables',
  })
}

/** Lo mismo para una compra pagada en el momento: en qué fue y la nota (con qué se pagó va aparte). */
export function spotDetail(purchase: Pick<SpotPurchase, 'categories' | 'notes'>): string {
  return [joinWithY(purchase.categories.map(categoryName)), purchase.notes ?? '']
    .filter((part) => part !== '')
    .join(' · ')
}

/** «Efectivo Cerro y Mercado Pago». */
export function spotPaidWith(purchase: Pick<SpotPurchase, 'boxes'>): string {
  return joinWithY(purchase.boxes)
}
