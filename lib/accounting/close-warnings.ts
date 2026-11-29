import { formatDayMonth } from '@/lib/dates/format'
import { formatCents } from '@/lib/money/format'
import { branchWithArticle } from './branch-words'
import { CLOSE_WARNING_COPY } from './errors'
import { CLOSE_WARNING_KEYS, type CloseWarningKey } from './types'

/**
 * Los avisos del cierre de mes (C.5.1 paso 4) en palabras, con sus números.
 * Puro: lo usan el checklist (`acc_report_close_checklist` → `warnings`) y el
 * error `close_warnings` de `acc_close_period` (`detail.warnings`), que traen
 * las mismas claves y los mismos datos (#10, parte 2):
 *
 * - `missing_daily_closes` `{count, dates: ['yyyy-MM-dd'…]}`
 * - `receivables_overdue` `{count, amount_cents}`
 * - `treasury_negative` `{count, treasuries: [{treasury_id, name, balance_cents}]}` (Debe − Haber)
 * - `treasuries_not_reconciled` `{count, treasuries: [{treasury_id, name, last_checked_on}]}`
 * - `vat_pending_documentation` `{count, amount_cents}`
 * - `recurring_not_loaded` `{count, items: [{recurring_id, name, due_date, amount_cents}]}`
 * - `tickets_without_vendor` `{count, amount_cents}`
 * - `sas_cuit_missing` (sin datos)
 *
 * Sin datos (o con datos que no se entienden), el texto general de
 * `CLOSE_WARNING_COPY`. Nunca un signo menos pelado: una caja en negativo
 * «quedó en descubierto por $ X».
 *
 * Por sucursal (entrega 2): el cierre de mes sigue siendo de la empresa, pero
 * `missing_daily_closes` trae además `branches: [{branch_id, name, count,
 * dates}]` y cada caja y cada gasto fijo de las listas, su `branch_id`. En un
 * bar con más de una sucursal (`opts.branches`), los cierres que faltan se dicen
 * por sucursal («En el Cerro faltan…») y cada caja y gasto fijo dice la suya.
 */

/** Una sucursal del bar, para nombrar la de cada cosa de la lista. `BranchRef` lo cumple. */
export type CloseWarningBranch = { id: string; name: string }

export type CloseWarningOptions = {
  /**
   * Las sucursales del bar (las que ve quien mira). Con más de una, lo de cada sucursal se dice con su nombre.
   * Sin el dato, como siempre (los cierres igual van por sucursal si la base manda más de una).
   */
  branches?: readonly CloseWarningBranch[] | null
}

type Rec = Readonly<Record<string, unknown>>

export function isCloseWarningKey(value: unknown): value is CloseWarningKey {
  return typeof value === 'string' && (CLOSE_WARNING_KEYS as readonly string[]).includes(value)
}

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

function records(value: unknown): Rec[] {
  return Array.isArray(value)
    ? value.filter((v): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v))
    : []
}

/** Sin tildes ni mayúsculas, para ver si un nombre ya dice la sucursal («Caja Cerro»). */
function plainKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** El nombre de la sucursal de una fila (`branch_id`), si el bar tiene más de una y se la conoce. */
function branchNameOf(row: Rec, opts: CloseWarningOptions): string | null {
  const branches = opts.branches ?? []
  if (branches.length <= 1 || typeof row.branch_id !== 'string') return null
  return branches.find((branch) => branch.id === row.branch_id)?.name.trim() || null
}

/**
 * «Caja (Alta Córdoba)»: el nombre de una caja o un gasto fijo con su sucursal. Si el nombre ya la dice («Caja
 * Cerro») o no tiene sucursal (de todo el bar, como Mercado Pago), va tal cual.
 */
export function nameWithBranch(name: string, branchName: string | null | undefined): string {
  const branch = branchName?.trim()
  return branch && !plainKey(name).includes(plainKey(branch)) ? `${name} (${branch})` : name
}

/** Los nombres de una lista de cajas o gastos fijos y, con más de una sucursal, la de cada uno. */
function labeledNamesOf(value: unknown, opts: CloseWarningOptions): string[] {
  return records(value).flatMap((row) => {
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    return name ? [nameWithBranch(name, branchNameOf(row, opts))] : []
  })
}

/** Cuántos de la lista son de cada sucursal («4 en el Cerro y 2 en Alta Córdoba»); `null` si no se sabe. */
function perBranchCount(value: unknown, opts: CloseWarningOptions): string | null {
  const counts = new Map<string, number>()
  for (const row of records(value)) {
    const branch = branchNameOf(row, opts)
    if (!branch) return null
    counts.set(branch, (counts.get(branch) ?? 0) + 1)
  }
  if (counts.size < 2) return null
  return joinList([...counts].map(([branch, n]) => `${n} en ${branchWithArticle(branch)}`))
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** Los días de una lista de la base (`yyyy-MM-dd`), en orden y sin los que no se entienden. */
function isoDaysOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .map((d) => (typeof d === 'string' ? d.slice(0, 10) : ''))
    .filter((d) => ISO_DAY.test(d))
    .sort()
}

/** Los días de una lista de la base, ya escritos («03/10»). */
function daysOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .map((d) => (typeof d === 'string' ? formatDayMonth(d.slice(0, 10)) : ''))
    .filter((d) => d !== '')
}

/** Los cierres del día que le faltan a una sucursal en el mes. */
export type MissingClosesBranch = {
  branchId: string | null
  name: string
  count: number
  /** Los días que faltan (`yyyy-MM-dd`), el más viejo primero. */
  dates: string[]
}

/**
 * Los cierres que faltan de cada sucursal (`missing_daily_closes.branches`), con su nombre (el de la base o, si no
 * lo manda, el de las sucursales del bar). Vacío si la base todavía no lo manda.
 */
export function missingClosesByBranch(
  detail: Rec,
  opts: CloseWarningOptions = {},
): MissingClosesBranch[] {
  return records(detail.branches).flatMap((row) => {
    const branchId = typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : null
    const own = typeof row.name === 'string' ? row.name.trim() : ''
    const name =
      own || (opts.branches ?? []).find((branch) => branch.id === branchId)?.name.trim() || ''
    const dates = isoDaysOf(row.dates)
    const count = num(row.count) ?? dates.length
    return name && count > 0 ? [{ branchId, name, count, dates }] : []
  })
}

type BranchCloses = { name: string; count: number; days: string[] }

function branchClosesOf(detail: Rec, opts: CloseWarningOptions): BranchCloses[] {
  return missingClosesByBranch(detail, opts).map(({ name, count, dates }) => ({
    name,
    count,
    days: dates.map(formatDayMonth),
  }))
}

/** «En el Cerro faltan los cierres del día del 03/11 y 04/11.» */
function oneBranchClosesText(closes: BranchCloses): string {
  const where = `En ${branchWithArticle(closes.name)}`
  const { count, days } = closes
  if (count === 1 && days[0]) return `${where} falta el cierre del día del ${days[0]}.`
  if (days.length === count && count <= 4) {
    return `${where} faltan los cierres del día del ${joinList(days)}.`
  }
  return days[0]
    ? `${where} faltan ${count} cierres del día (el primero, del ${days[0]}).`
    : `${where} faltan ${count} cierres del día.`
}

/** «Faltan 4 cierres del día: 3 en el Cerro (el primero, del 03/11) y 1 en Alta Córdoba (el del 05/11).» */
function branchesClosesText(list: readonly BranchCloses[]): string {
  const total = list.reduce((sum, closes) => sum + closes.count, 0)
  const parts = list.map(({ name, count, days }) => {
    const first = days[0] ? ` (${count === 1 ? 'el' : 'el primero,'} del ${days[0]})` : ''
    return `${count} en ${branchWithArticle(name)}${first}`
  })
  return `Faltan ${total} cierres del día: ${joinList(parts)}.`
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** `['03/10', '04/10', '11/10']` → «03/10, 04/10 y 11/10». */
function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} y ${items.at(-1)}`
}

/** El texto de un aviso del cierre con sus números; sin datos, el general. */
export function closeWarningText(
  key: CloseWarningKey,
  detail: Rec = {},
  opts: CloseWarningOptions = {},
): string {
  const count = num(detail.count)
  const amount = num(detail.amount_cents)
  switch (key) {
    case 'missing_daily_closes': {
      // Por sucursal: con más de una en el bar (o si la base manda más de una), cada una con lo suyo.
      const perBranch = branchClosesOf(detail, opts)
      const multi = perBranch.length > 1 || (opts.branches?.length ?? 0) > 1
      const [only] = perBranch
      if (multi && perBranch.length > 1) return branchesClosesText(perBranch)
      if (multi && only) return oneBranchClosesText(only)
      const days = daysOf(detail.dates)
      const n = count ?? days.length
      if (n <= 0) break
      if (n === 1 && days[0]) return `Falta el cierre del día del ${days[0]}.`
      if (days.length === n && n <= 4) return `Faltan los cierres del día del ${joinList(days)}.`
      return days[0]
        ? `Faltan ${n} cierres del día (el primero, del ${days[0]}).`
        : `Faltan ${n} cierres del día.`
    }
    case 'receivables_overdue':
      if (count !== null && count > 0 && amount !== null) {
        return `Hay ${formatCents(Math.abs(amount))} en camino que ya ${count === 1 ? 'tendría' : 'tendrían'} que haber llegado: ${plural(count, 'cobro', 'cobros')} de tarjetas, billeteras o apps.`
      }
      break
    case 'treasury_negative': {
      const list = records(detail.treasuries)
      const names = labeledNamesOf(detail.treasuries, opts)
      const balance = list.length === 1 ? num(list[0]?.balance_cents) : null
      if (names.length === 1 && balance !== null && balance !== 0) {
        return `${names[0]} quedó en descubierto por ${formatCents(Math.abs(balance))} al último día del mes.`
      }
      if (names.length === 1) return `${names[0]} quedó en descubierto al último día del mes.`
      if (names.length > 1) {
        return `${joinList(names)} quedaron en descubierto al último día del mes.`
      }
      break
    }
    case 'treasuries_not_reconciled': {
      const names = labeledNamesOf(detail.treasuries, opts)
      if (names.length > 0) return `Sin contar en el mes: ${joinList(names)}.`
      break
    }
    case 'vat_pending_documentation':
      if (amount !== null && amount !== 0) {
        return `Hay ${formatCents(Math.abs(amount))} de IVA de comisiones a documentar con más de 45 días: falta la factura.`
      }
      break
    case 'recurring_not_loaded': {
      const names = labeledNamesOf(detail.items, opts)
      if (names.length > 0 && names.length <= 4) {
        return `Gastos fijos del mes sin cargar: ${joinList(names)}.`
      }
      if (names.length > 4) {
        const split = perBranchCount(detail.items, opts)
        return split
          ? `Hay ${names.length} gastos fijos del mes sin cargar: ${split}.`
          : `Hay ${names.length} gastos fijos del mes sin cargar.`
      }
      break
    }
    case 'tickets_without_vendor':
      if (count !== null && count > 0) {
        const money = amount !== null && amount !== 0 ? ` (${formatCents(Math.abs(amount))})` : ''
        return `Hay ${plural(count, 'tique', 'tiques')} sin comercio${money}: no entran al Libro IVA.`
      }
      break
    case 'sas_cuit_missing':
      break
  }
  return CLOSE_WARNING_COPY[key]
}
