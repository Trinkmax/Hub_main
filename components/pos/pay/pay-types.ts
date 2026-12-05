import {
  ArrowLeftRight,
  Banknote,
  CircleEllipsis,
  CreditCard,
  type LucideIcon,
  QrCode,
} from 'lucide-react'
import { formatCentsShort } from '@/lib/money'
import type { ActionResult } from '@/lib/pos/actions'
import type { AddDiscountInput, AddItemDiscountInput } from '@/lib/pos/cash/actions'
import type {
  Bill,
  CloseTableResult,
  DiscountResult,
  PayMethod,
  PayResult,
  RemoveDiscountResult,
  RequestVoidResult,
  SessionResult,
  VoidPaymentResult,
} from '@/lib/pos/cash/types'
import type { SessionInvoices } from '@/lib/pos/invoice/model'
import type { ChargeInput } from '@/lib/pos/pay/charge'
import type { PrintDoc } from '@/lib/pos/print/doc'

/**
 * Lo que la pantalla de la cuenta puede hacer. La pantalla no sabe de dónde salen: la página las
 * conecta con las acciones de `lib/pos/cash/actions.ts` (que chequean quién sos y llaman a la base).
 * Todas devuelven lo mismo: salió bien con datos, o un mensaje que se puede resolver.
 */
export type PayActions = {
  /** Volver a leer la cuenta entera. */
  refresh: () => Promise<ActionResult<Bill>>
  pay: (input: ChargeInput) => Promise<ActionResult<PayResult>>
  /** Cerrar la mesa cuando ya no falta cobrar nada (la seña o un descuento cubrían todo). */
  closeTable: () => Promise<ActionResult<CloseTableResult>>
  voidPayment: (paymentId: string, why: string) => Promise<ActionResult<VoidPaymentResult>>
  addDiscount: (input: AddDiscountInput) => Promise<ActionResult<DiscountResult>>
  addItemDiscount: (input: AddItemDiscountInput) => Promise<ActionResult<DiscountResult>>
  removeDiscount: (discountId: string) => Promise<ActionResult<RemoveDiscountResult>>
  /** La seña de una mesa cuya reserva no se anotó. Con 0 se saca. */
  setDeposit: (cents: number, method: PayMethod | null) => Promise<ActionResult<SessionResult>>
  /** Deshacer que le hayan quitado una promo a la mesa (docs/features/promos.md). */
  restorePromo: (discountId: string) => Promise<ActionResult<SessionResult>>
  /** Dar de baja una promo con precio propio, entera, o pedir la baja. */
  voidPromo: (input: {
    sessionId: string
    use: string
    reason: string | null
  }) => Promise<ActionResult<RequestVoidResult>>
  /** Dar de baja un renglón, o pedir la baja si hace falta el OK. */
  requestVoid: (itemId: string, why: string | null) => Promise<ActionResult<RequestVoidResult>>
  /** «Todavía no la pidieron»: le saca a la mesa el aviso de cuenta. */
  unrequestBill: () => Promise<ActionResult>
  /** A nombre de quién va una venta de mostrador. Sin dato, no se puede cambiar. */
  rename?: (name: string) => Promise<ActionResult>
  /** Liberar la mesa abierta sin consumo (se abrió por error, o se fueron sin pedir). */
  releaseTable: () => Promise<ActionResult<{ duplicate: boolean }>>
  /** La factura de cada cobro (facturación del salón con ARCA). Sin dato, la cuenta no la muestra. */
  invoices?: InvoiceApi
}

/** Lo que la cuenta hace con las facturas (`lib/pos/invoice/actions.ts`). */
export type InvoiceApi = {
  read: () => Promise<ActionResult<SessionInvoices>>
  /** Antes de cobrar: a nombre de quién va la factura del cobro con esta clave. */
  remember: (input: { branchId: string; key: string; receiver: unknown }) => Promise<ActionResult>
  /** Con el cobro hecho: cambiar a nombre de quién (rehace la factura). */
  change: (input: {
    branchId: string
    paymentId: string
    receiver: unknown
  }) => Promise<ActionResult<{ created: number }>>
  retry: (invoiceId: string) => Promise<ActionResult>
  /** Por la comandera de la barra. */
  print: (invoiceId: string) => Promise<ActionResult<{ doc: PrintDoc; sent: boolean }>>
  /** El tique, para imprimir en esta compu. */
  doc: (invoiceId: string) => Promise<ActionResult<{ doc: PrintDoc }>>
  lookup: (cuit: string) => Promise<
    ActionResult<{
      lookup:
        | {
            ok: true
            cuit: string
            name: string
            condicion: number | null
            address: string | null
            active: boolean
            testData: boolean
          }
        | { ok: false; code: string; message: string }
    }>
  >
}

export type Failure = { ok: false; message: string; code: string }

export const NO_SIGNAL: Failure = {
  ok: false,
  message: 'No hay señal: no se guardó. Probá de nuevo cuando vuelva.',
  code: 'network',
}

/** Llama a una acción y, si la llamada ni siquiera vuelve (sin señal), lo dice con un mensaje. */
export async function attempt<R extends { ok: boolean }>(
  call: () => Promise<R>,
): Promise<R | Failure> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return NO_SIGNAL
  try {
    return await call()
  } catch {
    return NO_SIGNAL
  }
}

export const METHOD_ICON: Readonly<Record<PayMethod, LucideIcon>> = {
  cash: Banknote,
  transfer: ArrowLeftRight,
  qr: QrCode,
  debit: CreditCard,
  credit: CreditCard,
  other: CircleEllipsis,
}

/** «$ 85.000»: la plata siempre en pesos, sin centavos. */
export const money = (cents: number): string => formatCentsShort(cents)

/** «−$ 16.500»: lo que baja de la cuenta. */
export const minus = (cents: number): string => formatCentsShort(-Math.abs(cents))
