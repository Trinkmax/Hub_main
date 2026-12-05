import type { PayActions } from '@/components/pos/pay/pay-types'
import {
  type ActionResult,
  type CounterOrderInput,
  counterOrder,
  discardCounter,
  fireCounter,
  markServed,
  refreshCounter,
  refreshMenu,
  refreshSession,
  releaseTable,
  renameSale,
  requestBill,
  setStockout,
} from '@/lib/pos/actions'
import {
  addDiscount,
  addItemDiscount,
  closeTable,
  pay,
  refreshBill,
  removeDiscount,
  requestVoid,
  restorePromo,
  setSessionDeposit,
  voidPayment,
  voidPromo,
} from '@/lib/pos/cash/actions'
import type { Bill } from '@/lib/pos/cash/types'
import type { CounterBoard } from '@/lib/pos/counter/types'
import {
  changeInvoiceReceiver,
  invoiceDoc,
  lookupInvoiceCuit,
  printInvoice,
  readSessionInvoices,
  rememberInvoiceReceiver,
  retryInvoice,
} from '@/lib/pos/invoice/actions'
import type { PosMenu, SessionDetail } from '@/lib/pos/types'

/**
 * Lo que el mostrador puede hacer. La pantalla no sabe de dónde sale: acá se conecta con las acciones de verdad (que
 * chequean quién sos y llaman a la base).
 */
export type CounterApi = {
  board: () => Promise<ActionResult<CounterBoard>>
  menu: () => Promise<ActionResult<PosMenu>>
  /** Armar la venta, o rehacerla mientras nadie pagó y nada salió. */
  order: (
    input: Omit<CounterOrderInput, 'branchId'>,
  ) => Promise<ActionResult<{ sessionId: string; number: number | null; bill: Bill }>>
  /** Mandar a preparar una que ya está guardada, tal como está. */
  fire: (saleId: string) => Promise<ActionResult<{ number: number | null }>>
  discard: (saleId: string) => Promise<ActionResult>
  rename: (saleId: string, name: string) => Promise<ActionResult>
  detail: (saleId: string) => Promise<ActionResult<SessionDetail>>
  bill: (saleId: string) => Promise<ActionResult<Bill>>
  /** Se lo llevaron: todo lo que salió queda entregado. */
  deliver: (saleId: string) => Promise<ActionResult<{ served: number }>>
  stock: (itemId: string, soldOut: boolean) => Promise<ActionResult>
  /** Lo que se puede hacer en la cuenta de una venta. */
  pay: (saleId: string) => PayActions
}

export function liveCounterApi(slug: string, branchId: string): CounterApi {
  return {
    board: () => refreshCounter(slug, branchId),
    menu: () => refreshMenu(slug, branchId),
    order: (input) => counterOrder(slug, { ...input, branchId }),
    fire: (saleId) => fireCounter(slug, saleId),
    discard: (saleId) => discardCounter(slug, saleId),
    rename: (saleId, name) => renameSale(slug, saleId, name),
    detail: (saleId) => refreshSession(slug, saleId),
    bill: (saleId) => refreshBill(slug, saleId),
    deliver: (saleId) => markServed(slug, { sessionId: saleId, onlyReady: false }),
    stock: (itemId, soldOut) => setStockout(slug, branchId, itemId, soldOut),
    pay: (saleId) => payActions(slug, saleId),
  }
}

/** Las mismas acciones que conecta la página de la cuenta (`salon/mesa/[sessionId]/cuenta`). */
function payActions(slug: string, sessionId: string): PayActions {
  return {
    refresh: () => refreshBill(slug, sessionId),
    pay: (input) => pay(slug, input),
    closeTable: () => closeTable(slug, sessionId),
    voidPayment: (paymentId, why) => voidPayment(slug, paymentId, why),
    addDiscount: (input) => addDiscount(slug, input),
    addItemDiscount: (input) => addItemDiscount(slug, input),
    removeDiscount: (discountId) => removeDiscount(slug, discountId),
    setDeposit: (cents, method) => setSessionDeposit(slug, sessionId, cents, method),
    restorePromo: (discountId) => restorePromo(slug, discountId),
    voidPromo: (input) => voidPromo(slug, input),
    requestVoid: (itemId, why) => requestVoid(slug, itemId, why),
    unrequestBill: () => requestBill(slug, sessionId, false),
    rename: (name) => renameSale(slug, sessionId, name),
    releaseTable: () => releaseTable(slug, sessionId),
    invoices: {
      read: () => readSessionInvoices(slug, sessionId),
      remember: (input) => rememberInvoiceReceiver(slug, input),
      change: (input) => changeInvoiceReceiver(slug, input),
      retry: (invoiceId) => retryInvoice(slug, invoiceId),
      print: (invoiceId) => printInvoice(slug, invoiceId),
      doc: (invoiceId) => invoiceDoc(slug, invoiceId),
      lookup: (cuit) => lookupInvoiceCuit(slug, cuit),
    },
  }
}
