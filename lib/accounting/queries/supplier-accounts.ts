import 'server-only'
import { parseBranchShare } from '@/lib/accounting/statement-branch-note'
import {
  type DebtPoint,
  movementKindOf,
  type SpotPurchase,
  type SupplierAccount,
  type SupplierAccounts,
  type SupplierMovement,
} from '@/lib/accounting/supplier-accounts'
import {
  AccQueryError,
  asRecord,
  asRecords,
  bool,
  callRpc,
  cents,
  centsOrNull,
  dayOrNull,
  int,
  intOrNull,
  isUuid,
  optionalDay,
  str,
  strings,
  strOrNull,
  type UnknownRecord,
} from './shared'

/**
 * La cuenta corriente de los proveedores a una fecha (`acc_report_supplier_accounts`): una sola lectura para la
 * pantalla, los movimientos de una fila, el Excel y Tex. Del acceso completo: lo vuelve a decidir la base.
 */

export type SupplierAccountsParams = {
  /** El día que se mira. */
  to: string
  /** `null`: desde el principio. */
  from?: string | null
  /** La sucursal que se mira; `null` = todas. */
  branchId?: string | null
  /** Uno solo. */
  partyId?: string | null
  /** Con los movimientos de cada uno y lo que se pagó en el momento. */
  movements?: boolean
}

export async function getSupplierAccounts(
  tenantId: string,
  params: SupplierAccountsParams,
): Promise<SupplierAccounts> {
  const to = optionalDay(params.to)
  if (!to) throw new AccQueryError('params', 'invalid', 'Elegí una fecha.')
  const from = optionalDay(params.from)
  if (params.partyId && !isUuid(params.partyId)) {
    throw new AccQueryError('params', 'invalid', 'Ese proveedor no existe.')
  }
  const data = await callRpc('acc_report_supplier_accounts', {
    p_tenant_id: tenantId,
    p_to: to,
    ...(from ? { p_from: from } : {}),
    ...(params.branchId ? { p_branch_id: params.branchId } : {}),
    ...(params.partyId ? { p_party_id: params.partyId } : {}),
    ...(params.movements ? { p_movements: true } : {}),
  })
  return parseSupplierAccounts(data, { to, from })
}

/** El `jsonb` de la base → la forma de la pantalla. Lo que falta es nulo: la base no manda claves vacías. */
export function parseSupplierAccounts(
  raw: unknown,
  asked: { to: string; from: string | null },
): SupplierAccounts {
  const data = asRecord(raw)
  return {
    to: dayOrNull(data.to) ?? asked.to,
    from: dayOrNull(data.from) ?? asked.from,
    firstOn: dayOrNull(data.first_on),
    days: Array.isArray(data.days) ? data.days.flatMap(toPoint) : [],
    suppliers: asRecords(data.suppliers).map(toSupplier),
  }
}

function toPoint(value: unknown): DebtPoint[] {
  if (!Array.isArray(value)) return []
  const day = dayOrNull(value[0])
  const amount = centsOrNull(value[1])
  return day !== null && amount !== null ? [[day, amount]] : []
}

function toSupplier(row: UnknownRecord): SupplierAccount {
  return {
    id: str(row.id),
    name: str(row.name),
    tradeName: strOrNull(row.trade_name),
    taxId: strOrNull(row.tax_id),
    active: bool(row.active),
    startCents: cents(row.start_cents),
    openingCents: cents(row.opening_cents),
    openingOn: dayOrNull(row.opening_on),
    purchasesCents: cents(row.purchases_cents),
    paymentsCents: cents(row.payments_cents),
    creditNotesCents: cents(row.credit_notes_cents),
    otherCents: cents(row.other_cents),
    balanceCents: cents(row.balance_cents),
    movementCount: int(row.movement_count),
    lastOn: dayOrNull(row.last_on),
    spotCount: int(row.spot_count),
    spotCents: cents(row.spot_cents),
    movements: asRecords(row.movements).map(toMovement),
    spot: asRecords(row.spot).map(toSpot),
  }
}

function toMovement(row: UnknownRecord): SupplierMovement {
  return {
    lineId: str(row.line_id),
    documentId: str(row.document_id),
    seq: intOrNull(row.seq),
    kind: movementKindOf(str(row.kind)),
    date: dayOrNull(row.date) ?? '',
    label: str(row.label),
    hasVoucher: bool(row.voucher),
    dueDate: dayOrNull(row.due_date),
    deltaCents: cents(row.delta_cents),
    runningCents: cents(row.running_cents),
    openCents: cents(row.open_cents),
    branchId: strOrNull(row.branch_id),
    share: parseBranchShare(row.share),
    fullCents: centsOrNull(row.full_cents),
    // Un comprobante de todo el bar no tiene sucursal: llega `null` adentro de la lista.
    otherBranchIds: Array.isArray(row.other_branch_ids) ? row.other_branch_ids.map(strOrNull) : [],
    categories: strings(row.categories),
    boxes: strings(row.boxes),
    notes: strOrNull(row.notes),
  }
}

function toSpot(row: UnknownRecord): SpotPurchase {
  return {
    documentId: str(row.document_id),
    seq: intOrNull(row.seq),
    date: dayOrNull(row.date) ?? '',
    label: str(row.label),
    hasVoucher: bool(row.voucher),
    totalCents: cents(row.total_cents),
    branchId: strOrNull(row.branch_id),
    categories: strings(row.categories),
    boxes: strings(row.boxes),
    notes: strOrNull(row.notes),
  }
}
