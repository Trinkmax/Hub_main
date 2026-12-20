/**
 * La carga corta de una compra (18/12/2026), lo puro. Es la de un bar que no lleva la contabilidad en el sistema
 * (interruptor `books` apagado): a quién, cuánto, si ya la pagaste y qué papel te dieron. Pedido de los socios de
 * HUB: «todo lo que nos pide para cargar una compra o un pago nos molesta».
 *
 * Lo que sacamos lo decidió el uso real (HUB, 253 compras y 109 gastos): 3 de 173 facturas tenían el número
 * escrito a mano (el resto lo trajo la foto), ninguna usó «renglón por renglón» y 83 de 89 proveedores ya tenían su
 * categoría. Lo que el motor todavía necesita se deduce del papel en vez de preguntarlo: esto es esa deducción.
 *
 * Nada de acá cambia lo que se guarda en un bar con contabilidad. Lo prueba
 * `tests/lib/administracion-compra-corta.test.ts`.
 */

import type { IvaCondition, PostingContext, VoucherType } from '@/lib/accounting/types'
import { VOUCHER_CATALOG, voucherConditionCheck } from '@/lib/accounting/voucher-types'
import { daysBetween, formatDayMonth, weekdayName } from '@/lib/dates'
import { formatVoucherNumber } from '@/lib/fiscal'
import { conditionForVoucher } from './purchase-paper'
import { defaultVoucherFor, type PurchaseFamily } from './vouchers'

// ─── ¿Cuándo vence? ──────────────────────────────────────────────────────────

/** Los plazos que usan: cubren 234 de las 253 compras de HUB. */
export const DUE_PRESETS = [0, 7, 15, 21, 30] as const

export type DueChoice = { value: string; days: number | null; label: string }

/** La opción que abre el calendario. */
export const OTHER_DUE = 'otra'

/**
 * Los plazos para tocar, de menor a mayor, con «Otra fecha» al final. El de siempre con ese proveedor se suma si no
 * es uno de los comunes (uno que cobra a 45 días tiene su botón).
 */
export function dueChoices(usualDays: number): DueChoice[] {
  const days = new Set<number>(DUE_PRESETS)
  if (usualDays > 0) days.add(usualDays)
  return [
    ...[...days]
      .sort((a, b) => a - b)
      .map((n) => ({ value: String(n), days: n, label: n === 0 ? 'En el día' : `${n} días` })),
    { value: OTHER_DUE, days: null, label: 'Otra fecha' },
  ]
}

/** Cuál queda marcada con esas dos fechas. `null`: todavía no hay vencimiento. */
export function dueChoiceOf(
  issueDate: string | null,
  dueDate: string | null,
  choices: readonly DueChoice[],
): string | null {
  if (!issueDate || !dueDate) return null
  const days = daysBetween(issueDate, dueDate)
  return choices.find((choice) => choice.days === days)?.value ?? OTHER_DUE
}

/**
 * El plazo que se propone: el de la ficha del proveedor; si no tiene, el de sus últimas compras (cuando siempre fue el
 * mismo). Sin historia, en el día.
 */
export function usualTermDays(termDays: number, suggestedTermDays: number | null): number {
  if (termDays > 0) return termDays
  return suggestedTermDays !== null && suggestedTermDays > 0 ? suggestedTermDays : 0
}

/** «Vence hoy», «Vence el viernes 08/01», «Venció el lunes 14/12». */
export function dueWords(dueDate: string | null, today: string): string | null {
  if (!dueDate) return null
  const diff = daysBetween(today, dueDate)
  if (diff === 0) return 'Vence hoy'
  if (diff === 1) return 'Vence mañana'
  const when = `${weekdayName(dueDate)} ${formatDayMonth(dueDate)}`
  return diff < 0 ? `Venció el ${when}` : `Vence el ${when}`
}

// ─── ¿Qué te dieron? ─────────────────────────────────────────────────────────

export type PaperChoice = { value: VoucherType; label: string; ariaLabel: string }

const PAPERS: readonly PaperChoice[] = [
  { value: 'factura_a', label: 'Factura A', ariaLabel: 'Factura A' },
  { value: 'factura_b', label: 'B', ariaLabel: 'Factura B' },
  { value: 'factura_c', label: 'C', ariaLabel: 'Factura C' },
  { value: 'tique', label: 'Tique', ariaLabel: 'Tique' },
  { value: 'sin_comprobante', label: 'Sin factura', ariaLabel: 'Sin factura' },
]

/** Lo que da un organismo: no tiene letra. */
const AGENCY_PAPERS: readonly PaperChoice[] = [
  { value: 'ddjj_impuesto', label: 'Boleta de impuesto', ariaLabel: 'Boleta de impuesto' },
  { value: 'tique', label: 'Tique', ariaLabel: 'Tique' },
  { value: 'sin_comprobante', label: 'Otro papel', ariaLabel: 'Otro papel' },
]

/**
 * Los papeles para tocar. Sin proveedor no hay factura posible (el motor pide de quién es): tique o sin factura. Si la
 * foto trajo otro (un recibo, un tique factura), va primero, para que se vea lo que se leyó.
 */
export function paperChoices(input: {
  hasParty: boolean
  current: VoucherType | null
  isTaxAgency?: boolean
}): PaperChoice[] {
  const base = input.isTaxAgency
    ? AGENCY_PAPERS
    : input.hasParty
      ? PAPERS
      : PAPERS.filter((paper) => paper.value === 'tique' || paper.value === 'sin_comprobante')
  if (input.current === null || base.some((paper) => paper.value === input.current))
    return [...base]
  const label = VOUCHER_CATALOG[input.current].label
  return [{ value: input.current, label, ariaLabel: label }, ...base]
}

/**
 * El papel que viene marcado: el de siempre con ese proveedor. Sin historia, el que corresponde a cómo factura; y si
 * tampoco se sabe, «Sin factura»: es lo único que no afirma algo del proveedor que nadie dijo.
 *
 * Una propuesta nunca contradice la ficha. El papel de una compra la completa (`supplierFix`), así que proponer la Factura
 * A de la última vez a quien después se corrigió como monotributista la volvía a cambiar sin que nadie tocara nada. Y una
 * nota de crédito de quien no se sabe cómo factura no se supone (`null`): la letra se elige.
 */
export function proposedPaper(input: {
  family: PurchaseFamily
  options: readonly VoucherType[]
  remembered: string | null
  /** `null` (o `sin_datos`): todavía no hay proveedor, o no se sabe cómo factura. */
  condition: IvaCondition | null
  isTaxAgency: boolean
}): VoucherType | null {
  const { family, remembered, condition } = input
  const known = condition === null || condition === 'sin_datos' ? null : condition
  const options = input.options.filter(
    (type) => known === null || voucherConditionCheck(type, known).status !== 'rejected',
  )
  const usual = options.find((type) => type === remembered)
  if (usual) return usual
  if (input.isTaxAgency && options.includes('ddjj_impuesto')) return 'ddjj_impuesto'
  const invoices =
    known === 'responsable_inscripto' || known === 'monotributo' || known === 'exento'
  if (invoices) return defaultVoucherFor({ family, options, remembered: null, condition: known })
  if (family !== 'factura') return null
  return options.includes('sin_comprobante') ? 'sin_comprobante' : (options[0] ?? null)
}

// ─── Lo que el papel dice del proveedor ──────────────────────────────────────

export type SupplierFix = { ivaCondition?: IvaCondition; taxId?: string }

/**
 * Lo que hay que completar en la ficha del proveedor para poder cargarle ese papel, deducido del papel y sin
 * preguntar: quien da una Factura A es responsable inscripto, quien da una C es monotributista (`conditionForVoucher`).
 * Y si la foto trajo el CUIT de quien la emite y la ficha no tiene, se le guarda: la próxima foto lo reconoce sola.
 *
 * `null` = la ficha ya alcanza. Un CUIT que ya está cargado no se toca nunca.
 */
export function supplierFix(input: {
  voucherType: VoucherType | null
  condition: IvaCondition
  taxId: string | null
  /** El CUIT que se leyó en la foto, si es de este mismo proveedor. */
  readCuit: string | null
}): SupplierFix | null {
  const fix: SupplierFix = {}
  if (
    input.voucherType !== null &&
    voucherConditionCheck(input.voucherType, input.condition).status === 'rejected'
  ) {
    const condition = conditionForVoucher(input.voucherType)
    if (condition !== null) fix.ivaCondition = condition
  }
  if (!input.taxId && input.readCuit) fix.taxId = input.readCuit
  return fix.ivaCondition !== undefined || fix.taxId !== undefined ? fix : null
}

/**
 * El CUIT que trajo la foto, atado a UN proveedor: el que se reconoció por su nombre, o el que la persona eligió
 * después de que la pantalla le dijo que ese CUIT no estaba en la lista. Nunca el que estaba elegido de antes: con
 * «Cargar otra» quedaba el de la compra anterior, y el CUIT de uno terminaba en la ficha de otro.
 */
export type ReadCuit = {
  cuit: string
  /** `null`: todavía no se sabe de quién es. */
  partyId: string | null
  /** No estaba en la lista: es del proveedor que se elija con esa foto puesta. */
  stray: boolean
}

/** El CUIT de la foto para completar esta ficha; `null` si no es de este proveedor. */
export function cuitForParty(read: ReadCuit | null, partyId: string): string | null {
  return read !== null && read.partyId === partyId ? read.cuit : null
}

/** La persona eligió un proveedor (o ninguno): si el CUIT de la foto no estaba en la lista, es el de ese. */
export function pickedForCuit<T extends ReadCuit>(
  read: T | null,
  partyId: string | null,
): T | null {
  return read?.stray ? { ...read, partyId } : read
}

/** Lo que una compra puede completar en la ficha de su proveedor, con la versión de la ficha. */
export type SupplierCard = {
  ivaCondition: IvaCondition
  taxIdType: 'cuit' | 'cuil' | 'dni' | 'none'
  taxId: string | null
  defaultAccountId: string | null
  updatedAt: string | null
}

/** La ficha después de completarla con lo que dijo el papel. */
export function cardAfter(
  card: SupplierCard,
  saved: { fix: SupplierFix; accountId: string | null },
  updatedAt: string | null,
): SupplierCard {
  const { fix, accountId } = saved
  return {
    ivaCondition: fix.ivaCondition ?? card.ivaCondition,
    taxIdType: fix.taxId ? 'cuit' : card.taxIdType,
    taxId: fix.taxId ?? card.taxId,
    defaultAccountId: accountId ?? card.defaultAccountId,
    updatedAt,
  }
}

/**
 * La ficha como quedó, hasta que lleguen los datos nuevos: con la de antes, la compra siguiente del mismo proveedor la
 * volvía a completar con una versión vieja y la base contestaba «alguien la cambió recién» en cada intento. Si los datos
 * son más nuevos que lo guardado acá (la cambió otra persona), mandan los datos.
 */
export function currentCard<T extends SupplierCard>(party: T, saved: SupplierCard | undefined): T {
  if (!saved?.updatedAt) return party
  if (party.updatedAt && Date.parse(party.updatedAt) >= Date.parse(saved.updatedAt)) return party
  return { ...party, ...saved }
}

/** Esa ficha, como la tiene que leer el motor (`withSupplierFix`). */
export function fixOfCard(card: SupplierCard): SupplierFix {
  return {
    ivaCondition: card.ivaCondition,
    ...(card.taxIdType === 'cuit' && card.taxId ? { taxId: card.taxId } : null),
  }
}

// ─── ¿De dónde salió la plata? ───────────────────────────────────────────────

/**
 * Qué día salió la plata de una compra ya pagada: el mismo día del papel, que es lo que se ve en la pantalla, salvo que
 * la persona diga otro en «Más datos» o que sea un retiro de la caja del salón, que ya tiene el suyo (`own`). Nunca un
 * día que todavía no llegó, ni uno de un mes cerrado: ese va el primer día abierto, igual que la compra.
 */
export function payDay(input: {
  issueDate: string | null
  own: string | null
  today: string
  firstOpenDate: string | null
}): string {
  const { today, firstOpenDate } = input
  const day = input.own ?? input.issueDate ?? today
  const open = firstOpenDate !== null && day < firstOpenDate ? firstOpenDate : day
  return open > today ? today : open
}

/** El contexto del motor con la ficha como va a quedar: es la que lee el servidor cuando guarda la compra. */
export function withSupplierFix(
  ctx: PostingContext,
  partyId: string,
  fix: SupplierFix,
): PostingContext {
  const party = ctx.parties.get(partyId)
  if (!party) return ctx
  return {
    ...ctx,
    parties: new Map(ctx.parties).set(partyId, {
      ...party,
      ...(fix.ivaCondition ? { ivaCondition: fix.ivaCondition } : null),
      ...(fix.taxId ? { taxIdType: 'cuit' as const, taxId: fix.taxId } : null),
    }),
  }
}

/** Cómo factura un proveedor nuevo, según el papel que dio. Sin factura no se sabe, y está bien. */
export function newSupplierCondition(voucherType: VoucherType | null): IvaCondition {
  return conditionForVoucher(voucherType) ?? 'sin_datos'
}

// ─── El número ───────────────────────────────────────────────────────────────

export type SettledNumber = {
  pointOfSale: number | null
  number: number | null
  /** Lo que se anota en la nota cuando el número no puede ir en su lugar. */
  note: string | null
}

/**
 * El número del papel nunca frena una carga. Va en su lugar si está entero y se sabe el CUIT de quien lo dio (la base
 * lo pide para registrarlo); si no, queda escrito en la nota («Factura A 0004-00660872») y se guarda igual.
 */
export function settleNumber(input: {
  voucherType: VoucherType | null
  pointOfSale: number | null
  number: number | null
  /** La ficha tiene CUIT. Un DNI o un CUIL no alcanzan para registrarlo. */
  hasCuit: boolean
}): SettledNumber {
  const { voucherType, pointOfSale, number } = input
  if (voucherType === null || (pointOfSale === null && number === null)) {
    return { pointOfSale: null, number: null, note: null }
  }
  const info = VOUCHER_CATALOG[voucherType]
  // Un punto de venta suelto (el que propone el sistema) no dice nada.
  if (number === null) return { pointOfSale: null, number: null, note: null }
  if (info.numbered && pointOfSale !== null && (input.hasCuit || !info.ivaBook)) {
    return { pointOfSale, number, note: null }
  }
  const text = pointOfSale !== null ? formatVoucherNumber(pointOfSale, number) : String(number)
  return {
    pointOfSale: null,
    number: null,
    note: info.numbered ? `${info.label} ${text}` : `N.º ${text}`,
  }
}

/** La nota con el número adelante, si hizo falta anotarlo ahí. */
export function withNumberNote(note: string | null, text: string): string {
  const rest = text.trim()
  if (note === null) return rest
  return rest === '' ? note : `${note} · ${rest}`
}

// ─── ¿En qué? ────────────────────────────────────────────────────────────────

/** Adónde va lo que nadie clasificó: «Gastos varios». Nunca frena una carga por no elegir categoría. */
export function fallbackAccountId(
  accounts: ReadonlyArray<{ id: string; systemKey: string | null }>,
  imputable: ReadonlySet<string>,
): string | null {
  const misc = accounts.find((account) => account.systemKey === 'misc_expenses')
  return misc && imputable.has(misc.id) ? misc.id : null
}
