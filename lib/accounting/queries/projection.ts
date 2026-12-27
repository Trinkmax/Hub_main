import 'server-only'
import { branchRpcParam } from '@/lib/accounting/branch'
import type { PosCloseDay } from '@/lib/accounting/pos-close'
import {
  POS_METHOD_SYSTEM_KEY,
  type PosCommissionRates,
  type PosPayMethod,
  type PosSalesOfDay,
  type ProjectionSourceDay,
  type TargetOfDay,
  withBranchParts,
  withPosSales,
} from '@/lib/accounting/projection'
import { TREASURY_KINDS, type TreasuryKind } from '@/lib/accounting/types'
import { eventTitle } from '@/lib/salon/events-report'
import {
  asRecord,
  asRecords,
  bool,
  callRpcRows,
  cents,
  centsOrNull,
  dayOrNull,
  int,
  intOrNull,
  isRecord,
  queryError,
  readerClient,
  requireRange,
  str,
  strOrNull,
  type UnknownRecord,
} from './shared'

/**
 * Lecturas de Ventas › Proyección y «Ventas contra caja» (12/10/2026): el
 * reporte por día (`acc_report_sales_projection`), lo que entró en cada caja y
 * los eventos del calendario del bar. Las cuentas se hacen en
 * `lib/accounting/projection.ts`.
 *
 * Por sucursal (entrega 2): cada lectura recibe como último parámetro la sucursal que se mira
 * (`branchId`; `null` = «Todas», lo de siempre). Los informes la reciben como `p_branch_id`
 * (`branchRpcParam`: sin sucursal no se manda) y las tablas se filtran por `branch_id`.
 */

export function parseProjectionRow(row: UnknownRecord): ProjectionSourceDay | null {
  const day = dayOrNull(row.day)
  if (!day) return null
  return {
    day,
    targetCents: centsOrNull(row.target_cents),
    note: strOrNull(row.note),
    closes: int(row.closes),
    // Desde la entrega 2 de sucursales: cuántos cierres se deben ese día (una base de antes no lo trae).
    closesDue: intOrNull(row.closes_due),
    salonCents: cents(row.salon_cents),
    deliveryCents: cents(row.delivery_cents),
    eventsCents: cents(row.events_cents),
    salonCommissionCents: cents(row.salon_commission_cents),
    deliveryCommissionCents: cents(row.delivery_commission_cents),
    eventsCommissionCents: cents(row.events_commission_cents),
    cashCountedCents: centsOrNull(row.cash_counted_cents),
  }
}

export type SalesProjectionOptions = {
  /**
   * El bar tiene el punto de venta prendido y quien mira es dueño: los días sin cierre toman lo que
   * cobró y las señas que descontó cuentan como venta del día (`withPosSales`). Lo decide quien llama, con
   * el acceso que ya resolvió la página; la base lo vuelve a decidir en `pos_sales_days`. Sin esto, la
   * proyección sale solo de los cierres, como siempre.
   */
  pos?: boolean
  /**
   * Mirando «Todas», las sucursales que se suman: cada día trae lo de cada una (`withBranchParts`). Con menos
   * de dos, o mirando una (`branchId`), no cambia nada.
   */
  branchIds?: readonly string[]
}

/** «Todas» y cada una de sus sucursales, con la misma lectura. */
export type SalesProjectionByBranch = {
  all: ProjectionSourceDay[]
  /** Los renglones de cada sucursal pedida, por id. */
  branches: Record<string, ProjectionSourceDay[]>
}

/**
 * Una fila por día del rango (también los días sin nada), del más viejo al más nuevo. Con `branchId`, lo de esa
 * sucursal (sus objetivos, sus cierres, lo que entró en ella y lo que cobró su punto de venta); sin ella, todo el
 * bar: los objetivos y «lo que entró» sumados y los cierres contados entre sucursales.
 *
 * En «Todas» conviene pasar `branchIds`: un día en que una sucursal ya cargó su cierre y otra no suma el cierre de
 * la primera y lo que cobró el punto de venta de la segunda, y «a hoy» cuenta el objetivo solo de la que ya tiene
 * su venta. Sin ellas, ese día vale lo del cierre (`closesDue` dice que falta uno).
 */
export async function getSalesProjection(
  tenantId: string,
  range: { from: string; to: string },
  options: SalesProjectionOptions = {},
  branchId: string | null = null,
): Promise<ProjectionSourceDay[]> {
  const branchIds = branchId === null ? (options.branchIds ?? []) : []
  if (branchIds.length > 1) {
    return (await getSalesProjectionByBranch(tenantId, range, options, branchIds)).all
  }
  const [rows] = await readProjections(tenantId, range, options.pos === true, [branchId])
  return rows ?? []
}

/**
 * «Todas» y cada sucursal en la misma lectura, para quien muestra las dos cosas (el Resumen, que parte lo vendido
 * por sucursal): pedirlas por separado sería leer lo mismo dos veces.
 */
export async function getSalesProjectionByBranch(
  tenantId: string,
  range: { from: string; to: string },
  options: Pick<SalesProjectionOptions, 'pos'>,
  branchIds: readonly string[],
): Promise<SalesProjectionByBranch> {
  const [total = [], ...rows] = await readProjections(tenantId, range, options.pos === true, [
    null,
    ...branchIds,
  ])
  const branches = branchIds.map((id, index) => ({ id, rows: rows[index] ?? [] }))
  return {
    all: withBranchParts(total, branches),
    branches: Object.fromEntries(branches.map(({ id, rows: own }) => [id, own])),
  }
}

/** Los renglones de cada alcance (`null` = todo el bar), en el orden pedido y todos juntos. */
async function readProjections(
  tenantId: string,
  range: { from: string; to: string },
  pos: boolean,
  scopes: ReadonlyArray<string | null>,
): Promise<ProjectionSourceDay[][]> {
  const { from, to } = requireRange(range.from, range.to)
  const [books, sales] = await Promise.all([
    Promise.all(
      scopes.map((branchId) =>
        callRpcRows('acc_report_sales_projection', {
          p_tenant_id: tenantId,
          p_from: from,
          p_to: to,
          ...branchRpcParam(branchId),
        }),
      ),
    ),
    pos ? getPosSales(tenantId, { from, to }, scopes) : null,
  ])
  return books.map((raw, index) => {
    const rows = raw
      .map(parseProjectionRow)
      .filter((row): row is ProjectionSourceDay => row !== null)
    if (!sales) return rows
    const branchId = scopes[index] ?? null
    return withPosSales(
      withCloseDeposits(rows, sales.closeDeposits, branchId),
      sales.days[index] ?? [],
      sales.rates,
    )
  })
}

// ─── Las ventas del punto de venta ───────────────────────────────────────────

const POS_METHODS = Object.keys(POS_METHOD_SYSTEM_KEY) as PosPayMethod[]

/** Un día de `pos_sales_days` → lo que necesita la proyección. `null` si no trae el día. */
export function parsePosSalesDay(row: UnknownRecord): PosSalesOfDay | null {
  const day = dayOrNull(row.day)
  if (!day) return null
  const raw = asRecord(row.by_method)
  const byMethod: PosSalesOfDay['byMethod'] = {}
  for (const method of POS_METHODS) {
    const value = centsOrNull(raw[method])
    if (value !== null && value > 0) byMethod[method] = value
  }
  return { day, byMethod, depositCents: Math.max(0, cents(row.deposit_cents)) }
}

/**
 * La comisión de cada medio del punto de venta: la del partícipe del medio de Administración que le
 * corresponde (`POS_METHOD_SYSTEM_KEY`). Un medio sin par, o sin porcentaje cargado, no figura.
 */
export function posCommissionRates(
  methods: readonly UnknownRecord[],
  parties: readonly UnknownRecord[],
): PosCommissionRates {
  const bpOfParty = new Map<string, number>()
  for (const party of parties) {
    const id = strOrNull(party.id)
    const bp = intOrNull(party.commission_bp)
    if (id && bp !== null && bp > 0) bpOfParty.set(id, bp)
  }
  const partyOfKey = new Map<string, string>()
  for (const method of methods) {
    const key = strOrNull(method.system_key)
    const partyId = strOrNull(method.party_id)
    if (key && partyId) partyOfKey.set(key, partyId)
  }
  const rates: PosCommissionRates = {}
  for (const method of POS_METHODS) {
    const key = POS_METHOD_SYSTEM_KEY[method]
    const partyId = key ? partyOfKey.get(key) : undefined
    const bp = partyId ? bpOfParty.get(partyId) : undefined
    if (bp !== undefined) rates[method] = bp
  }
  return rates
}

type PosSalesRead = {
  /** Lo de cada alcance pedido, en el mismo orden. */
  days: PosSalesOfDay[][]
  rates: PosCommissionRates
  closeDeposits: CloseDeposit[]
}

/**
 * Lo que cobró el punto de venta en el rango (en cada alcance pedido), las comisiones de Ajustes para estimar su
 * neto y las señas que ya están en los cierres.
 *
 * `null` si no se pudo leer: la proyección sale de los cierres, como siempre, y queda anotado (sin
 * datos de nadie: la función y el código). Es un agregado a una pantalla que ya funciona; que falle
 * no puede tirarla. Si lo que falla son las comisiones, las ventas se muestran igual, enteras.
 */
async function getPosSales(
  tenantId: string,
  range: { from: string; to: string },
  scopes: ReadonlyArray<string | null>,
): Promise<PosSalesRead | null> {
  const supabase = await readerClient()
  const keys = POS_METHODS.map((m) => POS_METHOD_SYSTEM_KEY[m]).filter(
    (k): k is string => k !== null,
  )
  const [sales, methods, closeDeposits] = await Promise.all([
    Promise.all(
      scopes.map((branchId) =>
        supabase.rpc('pos_sales_days', {
          p_tenant_id: tenantId,
          p_from: range.from,
          p_to: range.to,
          ...branchRpcParam(branchId),
        }),
      ),
    ),
    supabase
      .from('acc_sales_methods')
      .select('system_key, party_id')
      .eq('tenant_id', tenantId)
      .in('system_key', keys)
      .limit(20),
    listCloseDeposits(tenantId, range),
  ])
  const failed = sales.find((result) => result.error)
  if (failed?.error) {
    console.error('[acc.projection.pos] pos_sales_days', failed.error.code ?? 'sin-codigo')
    return null
  }
  const days = sales.map((result) =>
    asRecords(asRecord(result.data).days)
      .map(parsePosSalesDay)
      .filter((day): day is PosSalesOfDay => day !== null),
  )
  if (days.every((list) => list.length === 0)) return { days, rates: {}, closeDeposits }

  if (methods.error) {
    console.error('[acc.projection.pos] acc_sales_methods', methods.error.code ?? 'sin-codigo')
    return { days, rates: {}, closeDeposits }
  }
  const methodRows = ((methods.data ?? []) as unknown[]).filter(isRecord)
  const partyIds = [
    ...new Set(methodRows.map((m) => strOrNull(m.party_id)).filter((id): id is string => !!id)),
  ]
  if (partyIds.length === 0) return { days, rates: {}, closeDeposits }
  const parties = await supabase
    .from('acc_parties')
    .select('id, commission_bp')
    .eq('tenant_id', tenantId)
    .in('id', partyIds)
    .limit(20)
  if (parties.error) {
    console.error('[acc.projection.pos] acc_parties', parties.error.code ?? 'sin-codigo')
    return { days, rates: {}, closeDeposits }
  }
  const partyRows = ((parties.data ?? []) as unknown[]).filter(isRecord)
  return { days, rates: posCommissionRates(methodRows, partyRows), closeDeposits }
}

/** Una seña cargada a mano en un cierre (el medio «Seña aplicada»). */
export type CloseDeposit = {
  documentId: string
  day: string
  branchId: string | null
  cents: number
}

/** Una línea `advance` de un cierre → su seña. `null` si no dice de qué cierre es. */
export function parseCloseDeposit(row: UnknownRecord): CloseDeposit | null {
  const doc = asRecord(Array.isArray(row.document) ? row.document[0] : row.document)
  const documentId = strOrNull(row.document_id)
  const day = dayOrNull(doc.accounting_date)
  if (!documentId || !day) return null
  return {
    documentId,
    day,
    branchId: strOrNull(doc.branch_id),
    cents: Math.max(0, cents(row.amount_cents)),
  }
}

/**
 * Las señas que los cierres del rango ya traen por su medio «Seña aplicada», que viene apagado de fábrica: casi
 * siempre, ninguna. Son las que no hay que volver a sumar desde el punto de venta. Si no se pueden leer queda
 * anotado y sigue sin ellas: es un control, no puede dejar a la planilla sin lo que cobró el salón.
 */
async function listCloseDeposits(
  tenantId: string,
  range: { from: string; to: string },
): Promise<CloseDeposit[]> {
  const supabase = await readerClient()
  const { data, error } = await supabase
    .from('acc_document_lines')
    .select(
      'document_id, amount_cents, document:acc_documents!adl_doc_same_tenant!inner(accounting_date, branch_id)',
    )
    .eq('tenant_id', tenantId)
    .eq('role', 'advance')
    .eq('document.tenant_id', tenantId)
    .eq('document.kind', 'sales_close')
    .eq('document.status', 'posted')
    .gte('document.accounting_date', range.from)
    .lte('document.accounting_date', range.to)
    .limit(1000)
  if (error) {
    console.error('[acc.projection.pos] acc_document_lines', error.code ?? 'sin-codigo')
    return []
  }
  const deposits = ((data ?? []) as unknown[])
    .filter(isRecord)
    .map(parseCloseDeposit)
    .filter((deposit): deposit is CloseDeposit => deposit !== null)
  if (deposits.length === 0) return []

  // Un cierre anulado con su contraasiento sigue «posted», y el reporte no lo cuenta: su seña tampoco.
  const reversals = await supabase
    .from('acc_documents')
    .select('reverses_document_id')
    .eq('tenant_id', tenantId)
    .eq('status', 'posted')
    .in('reverses_document_id', [...new Set(deposits.map((deposit) => deposit.documentId))])
    .limit(1000)
  if (reversals.error) {
    console.error('[acc.projection.pos] acc_documents', reversals.error.code ?? 'sin-codigo')
    return deposits
  }
  const reversed = new Set(
    ((reversals.data ?? []) as unknown[])
      .filter(isRecord)
      .map((row) => strOrNull(row.reverses_document_id)),
  )
  return deposits.filter((deposit) => !reversed.has(deposit.documentId))
}

/** Le anota a cada día la seña que ya trae su cierre: con `branchId`, el de esa sucursal; sin ella, los de todas. */
export function withCloseDeposits(
  rows: readonly ProjectionSourceDay[],
  deposits: readonly CloseDeposit[],
  branchId: string | null,
): ProjectionSourceDay[] {
  const byDay = new Map<string, number>()
  for (const deposit of deposits) {
    if (branchId !== null && deposit.branchId !== branchId) continue
    byDay.set(deposit.day, (byDay.get(deposit.day) ?? 0) + deposit.cents)
  }
  return rows.map((row) => {
    const closeDepositCents = byDay.get(row.day) ?? 0
    return closeDepositCents > 0 ? { ...row, closeDepositCents } : row
  })
}

/**
 * Solo los objetivos de un rango, sin el reporte: lo que necesita «Copiar el mes pasado». Vienen los días que
 * tienen objetivo (una fila puede guardar solo la nota: esa no). Con `branchId`, los de esa sucursal; sin ella, los
 * de todas sumados por día (como los suma la proyección en «Todas»).
 */
export async function listSalesTargets(
  tenantId: string,
  range: { from: string; to: string },
  branchId: string | null = null,
): Promise<TargetOfDay[]> {
  const { from, to } = requireRange(range.from, range.to)
  const supabase = await readerClient()
  let query = supabase
    .from('acc_sales_targets')
    .select('day, target_cents')
    .eq('tenant_id', tenantId)
    .gte('day', from)
    .lte('day', to)
    .not('target_cents', 'is', null)
  if (branchId) query = query.eq('branch_id', branchId)
  const { data, error } = await query.order('day', { ascending: true }).limit(500)
  if (error) throw queryError('acc_sales_targets', error)
  return sumTargetsByDay(((data ?? []) as unknown[]).filter(isRecord))
}

/** Un objetivo por día: en «Todas» vienen los de cada sucursal y se suman. Del más viejo al más nuevo. */
export function sumTargetsByDay(rows: readonly UnknownRecord[]): TargetOfDay[] {
  const byDay = new Map<string, number | null>()
  for (const row of rows) {
    const day = dayOrNull(row.day)
    if (!day) continue
    const cents = centsOrNull(row.target_cents)
    const prev = byDay.get(day)
    byDay.set(day, cents === null ? (prev ?? null) : (prev ?? 0) + cents)
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, targetCents]) => ({ day, targetCents }))
}

/** Un día de `pos_sales_days` → lo que necesita el cierre precargado. `null` si no trae el día. */
export function parsePosCloseDay(row: UnknownRecord): PosCloseDay | null {
  const sales = parsePosSalesDay(row)
  if (!sales) return null
  return {
    day: sales.day,
    byMethod: sales.byMethod,
    depositCents: sales.depositCents,
    tipCents: Math.max(0, cents(row.tip_cents)),
    tables: Math.max(0, int(row.tables)),
    counterSales: Math.max(0, int(row.counter)),
  }
}

/**
 * Lo que cobró el punto de venta UN día de servicio, para precargar su cierre (`posCloseFill`). Con
 * `branchId`, lo de esa sucursal (el cierre es de una sucursal).
 *
 * `null` si ese día no cobró nada o si no se pudo leer: el cierre arranca en blanco, como siempre, y
 * queda anotado (la función y el código, sin datos de nadie). Quién puede pedirlo lo decide quien
 * llama (`projectionUsesPos`); la base lo vuelve a decidir en `pos_sales_days`.
 */
export async function getPosCloseDay(
  tenantId: string,
  day: string,
  branchId: string | null = null,
): Promise<PosCloseDay | null> {
  const { from, to } = requireRange(day, day)
  const supabase = await readerClient()
  const { data, error } = await supabase.rpc('pos_sales_days', {
    p_tenant_id: tenantId,
    p_from: from,
    p_to: to,
    ...branchRpcParam(branchId),
  })
  if (error) {
    console.error('[acc.close.pos] pos_sales_days', error.code ?? 'sin-codigo')
    return null
  }
  for (const row of asRecords(asRecord(data).days)) {
    const parsed = parsePosCloseDay(row)
    if (parsed && parsed.day === from) return parsed
  }
  return null
}

// ─── Lo que entró en cada caja ───────────────────────────────────────────────

export type CashCountTreasury = {
  id: string
  name: string
  kind: TreasuryKind
  active: boolean
  /** La sucursal de la caja; `null` = de todo el bar (cada sucursal carga ahí su parte). */
  branchId: string | null
}

/** Por día, lo cargado en cada caja: `{ '2026-10-05': { '<caja>': 6000000 } }`. */
export type DailyCashCounts = Record<string, Record<string, number>>

/**
 * Lo cargado por sucursal (cada sucursal carga «lo que entró» en sus filas, también en las cajas de todo el bar):
 * `{ '<sucursal>': { '2026-10-05': { '<caja>': 6000000 } } }`.
 */
export type BranchCashCounts = Record<string, DailyCashCounts>

function treasuryKind(value: unknown): TreasuryKind {
  return typeof value === 'string' && (TREASURY_KINDS as readonly string[]).includes(value)
    ? (value as TreasuryKind)
    : 'other'
}

/**
 * Las cajas donde puede entrar plata (todas menos la tarjeta de la empresa),
 * en el orden de Ajustes. Vienen también las desactivadas: un día viejo puede
 * tener algo cargado en una que ya no se usa. Vienen las de todas las sucursales,
 * cada una con la suya: el diálogo ofrece las de la sucursal y las de todo el bar
 * (`treasuriesForBranch`).
 */
export async function listCashCountTreasuries(tenantId: string): Promise<CashCountTreasury[]> {
  const supabase = await readerClient()
  const { data, error } = await supabase
    .from('acc_treasury_accounts')
    .select('id, name, kind, active, sort, branch_id')
    .eq('tenant_id', tenantId)
    .neq('kind', 'credit_card')
    .order('sort', { ascending: true })
    .order('name', { ascending: true })
    .limit(200)
  if (error) throw queryError('acc_treasury_accounts', error)
  return ((data ?? []) as unknown[]).filter(isRecord).map((row) => ({
    id: str(row.id),
    name: str(row.name),
    kind: treasuryKind(row.kind),
    active: bool(row.active),
    branchId: strOrNull(row.branch_id),
  }))
}

/**
 * Lo que entró cada día del rango, por sucursal y caja por caja (para abrir el diálogo con lo ya cargado). Con
 * `branchId`, solo lo de esa sucursal.
 */
export async function listDailyCashCounts(
  tenantId: string,
  range: { from: string; to: string },
  branchId: string | null = null,
): Promise<BranchCashCounts> {
  const { from, to } = requireRange(range.from, range.to)
  const supabase = await readerClient()
  let query = supabase
    .from('acc_daily_cash_counts')
    .select('day, branch_id, treasury_account_id, amount_cents')
    .eq('tenant_id', tenantId)
    .gte('day', from)
    .lte('day', to)
  if (branchId) query = query.eq('branch_id', branchId)
  const { data, error } = await query.limit(5000)
  if (error) throw queryError('acc_daily_cash_counts', error)
  return groupCashCounts(((data ?? []) as unknown[]).filter(isRecord))
}

/** Las filas de `acc_daily_cash_counts` → sucursal → día → caja. Una fila sin sucursal no se muestra. */
export function groupCashCounts(rows: readonly UnknownRecord[]): BranchCashCounts {
  const out: BranchCashCounts = {}
  for (const row of rows) {
    const branchId = strOrNull(row.branch_id)
    const day = dayOrNull(row.day)
    const treasuryId = strOrNull(row.treasury_account_id)
    const amount = centsOrNull(row.amount_cents)
    if (!branchId || !day || !treasuryId || amount === null) continue
    const byDay = out[branchId] ?? {}
    const byTreasury = byDay[day] ?? {}
    byTreasury[treasuryId] = amount
    byDay[day] = byTreasury
    out[branchId] = byDay
  }
  return out
}

// ─── Eventos del calendario del bar ──────────────────────────────────────────

/** Los nombres de los eventos de cada día: `{ '2026-10-17': ['Noche de tacos'] }`. */
export type DayEvents = Record<string, string[]>

/**
 * Los eventos programados en el calendario del bar, por día (la columna
 * «Evento» de la planilla). Solo lectura y solo el nombre: un grupo privado no
 * es un evento para mostrar. La contadora no lee el calendario (está aislada de
 * todo lo que no es Administración): para ella vuelve vacío. Con `branchId`, los
 * de esa sucursal (cada fecha del calendario es de una sucursal).
 */
export async function listDayEvents(
  tenantId: string,
  range: { from: string; to: string },
  branchId: string | null = null,
): Promise<DayEvents> {
  const { from, to } = requireRange(range.from, range.to)
  const supabase = await readerClient()
  let query = supabase
    .from('scheduled_events')
    .select('event_date, name_override, private_group, template:scheduled_event_templates(name)')
    .eq('tenant_id', tenantId)
    .gte('event_date', from)
    .lte('event_date', to)
  if (branchId) query = query.eq('branch_id', branchId)
  const { data, error } = await query
    .order('event_date', { ascending: true })
    .order('starts_at_local', { ascending: true })
    .limit(1000)
  if (error) throw queryError('scheduled_events', error)
  const out: DayEvents = {}
  for (const row of ((data ?? []) as unknown[]).filter(isRecord)) {
    const day = dayOrNull(row.event_date)
    if (!day || row.private_group === true) continue
    const tpl = Array.isArray(row.template) ? row.template[0] : row.template
    const title = eventTitle({
      name_override: strOrNull(row.name_override),
      template: isRecord(tpl) ? { name: strOrNull(tpl.name) } : null,
    })
    const names = out[day] ?? []
    if (!names.includes(title)) names.push(title)
    out[day] = names
  }
  return out
}
