'use client'

import {
  BadgePercent,
  ChevronLeft,
  HandHeart,
  PiggyBank,
  Printer,
  Send,
  Trash2,
  Undo2,
  UsersRound,
  Utensils,
  WifiOff,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { type ApprovalsApi, liveApprovalsApi } from '@/components/pos/approvals/approvals-api'
import { ApprovalsBell } from '@/components/pos/approvals/approvals-bell'
import type { ApprovalRow } from '@/components/pos/approvals/approvals-sheet'
import { useApprovalActs } from '@/components/pos/approvals/use-approval-acts'
import { NamePill } from '@/components/pos/counter/name-pill'
import { NameSheet } from '@/components/pos/counter/name-sheet'
import { buzz } from '@/components/pos/order/haptics'
import { newId, readStoredOrder } from '@/components/pos/order/order-storage'
import { PosOutboxRunner } from '@/components/pos/order/outbox-runner'
import { useNow } from '@/components/pos/order/use-now'
import { useOnline } from '@/components/pos/order/use-online'
import { printJob } from '@/components/pos/print/print-frame'
import { readPrinter } from '@/components/pos/print/use-printer'
import { PosTopbar } from '@/components/pos/ui/pos-topbar'
import { useHoldReload } from '@/components/shell/hold-reload'
import { joinNames } from '@/lib/menu/prices/batch'
import { sendBillToComandera } from '@/lib/pos/actions'
import {
  type Bill,
  type BillDiscount,
  type BillLine,
  type InboxApproval,
  METHOD_LABEL,
  type PayMethod,
  type Payment,
  type PayResult,
  type PointsAwarded,
  type ReplacedDiscount,
} from '@/lib/pos/cash/types'
import { freshKey, keepFreshest } from '@/lib/pos/freshest'
import {
  FINAL_CONSUMER,
  type InvoiceReceiver,
  invoiceOfPayment,
  isAnonymous,
  NO_INVOICING,
  type PosInvoice,
  receiverPayload,
  type SessionInvoices,
} from '@/lib/pos/invoice/model'
import { clockAt } from '@/lib/pos/order/clock'
import {
  bpLabel,
  type ChargeInput,
  composeCharge,
  payFailureKind,
  type Tender,
  type Tip,
  toChargeInput,
} from '@/lib/pos/pay/charge'
import { type DepositPick, depositState, NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import {
  type ItemDiscountChoice,
  itemScopeLabel,
  type UnitSelection,
} from '@/lib/pos/pay/item-discount'
import { groupLines, type LineGroup, setChosen, tapChosen } from '@/lib/pos/pay/lines'
import { billMode, billName, billPeople, billTitle } from '@/lib/pos/pay/mode'
import {
  initialSplit,
  portionOf,
  reconcileDeposit,
  reconcileSplit,
  type Split,
  shareOf,
} from '@/lib/pos/pay/split'
import { type TableOffPick, tableOffState } from '@/lib/pos/pay/table-discount'
import { isCounterSale, placeNoun } from '@/lib/pos/place'
import { billDoc } from '@/lib/pos/print/bill'
import { paymentDoc } from '@/lib/pos/print/payment'
import { useLiveReload } from '@/lib/pos/use-live-reload'
import { safetyNetMs, usePosPoke } from '@/lib/pos/use-poke'
import { quoteMethod } from '@/lib/promos/methods'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { cn } from '@/lib/utils'
import { BillPaper } from './bill-paper'
import { DepositSheet } from './deposit-sheet'
import { Falta } from './falta'
import { InvoiceCard, InvoiceChip, ReceiverSheet } from './invoice-bits'
import {
  BillLineSheet,
  CompSheet,
  type DiscountChoice,
  DiscountInfoSheet,
  DiscountSheet,
  PaymentSheet,
} from './pay-sheets'
import {
  ClosedState,
  EmptyState,
  GoneState,
  NoShiftState,
  OverpaidState,
  SettledState,
} from './pay-states'
import { PayStub, type Receipt, type StubStep, type Unsent } from './pay-stub'
import { attempt, money, type PayActions } from './pay-types'
import './pay.css'
import './pay-toast.css'

/**
 * La cuenta de una mesa: lo que falta, la cuenta de papel y el talón para cobrarla.
 *
 * Arriba, la mesa en una fila. Lo que falta cobrar, siempre a la vista y grande. En el medio, la
 * cuenta como la escribe el bar. Abajo (al lado, con ancho), el talón: una pregunta por vez.
 *
 * La base manda: cada cobro vuelve con la cuenta nueva, y la pantalla se pone al día sola cuando
 * otro celular cobra, cuando se aprueba un descuento o cuando se abre la caja. Un cobro nunca se
 * encola: si no hay señal se dice, y se reintenta con la misma clave, que no cobra dos veces.
 */

type Props = {
  slug: string
  initial: Bill
  /** Las acciones de verdad, conectadas por la página. */
  actions: PayActions
  timeZone: string
  /** El membrete de la cuenta: el bar y, si tiene más de una, la sucursal. */
  place: string
  /** La sucursal de la mesa: la caja y el salón a los que se vuelve son los de ESTA mesa. */
  branchSlug: string
  /** Si esta persona puede abrir la caja (lo resuelve la página con el mismo criterio que Caja). */
  canOpenShift: boolean
  /** El botón de la cuenta de quien trabaja, armado en la página. */
  account?: React.ReactNode
  /** De dónde salen los pedidos de descuento y de baja. Sin dato, las acciones de verdad. */
  approvals?: ApprovalsApi
  /** La cuenta se abrió adentro del mostrador: volver y seguir con otra venta no cambian de pantalla. */
  counter?: CounterHost
}

/** Lo que el mostrador hace cuando la cuenta vive adentro suyo (`components/pos/counter/counter-screen.tsx`). */
export type CounterHost = {
  /** Es la que se está armando y todavía no salió a preparar: se puede cambiar, dejar a un lado o descartar. */
  editable: boolean
  /** La flecha: a cambiar el pedido, o a lo que se estaba armando. */
  onBack: () => void
  /** «Otra venta», con esta ya cobrada. */
  onAnother: () => void
  /** Cada vez que la cuenta cambia: al salir, el mostrador sabe cómo quedó. No cambia entre un dibujo y otro. */
  onBill: (bill: Bill) => void
  /** Ya no existe, la descartaron acá o en otro lado: se vuelve sin nada cargado. */
  onGone: () => void
  /** Dejarla sin cobrar, a la vista, y atender a otro. */
  onAside: () => void
  /** No la llevan. */
  onDiscard: () => void
  /** Está contestando algo de esto. */
  busy: boolean
}

type OpenSheet =
  /** `pick`: los productos con los que se abre, cuando se llega desde uno de la cuenta. */
  | { kind: 'discount'; pick?: ReadonlyArray<string> }
  | { kind: 'comp' }
  | { kind: 'deposit' }
  | { kind: 'discount-info'; discount: BillDiscount }
  | { kind: 'line'; group: LineGroup }
  | { kind: 'payment'; payment: Payment }
  | null

/** Cuánto se queda a la vista un pedido recién contestado dentro de la cuenta. */
const SETTLED_MS = 6000
/** Los equipos que pueden tener una impresora propia (la compu de la caja); un celular no. */
const HAS_PRINTER = '(min-width: 900px)'

export function PayScreen({
  slug,
  initial,
  actions,
  timeZone,
  place,
  branchSlug,
  canOpenShift,
  account,
  approvals,
  counter,
}: Props) {
  const sessionId = initial.session.id
  const branchId = initial.session.branch_id
  const router = useRouter()

  // La copia guardada del navegador (al volver a la cuenta) puede ser más vieja que lo último que vio esta
  // pestaña: se arranca con la más nueva.
  const freshBill = freshKey.bill(sessionId)
  const [start] = useState(() => keepFreshest(freshBill, initial))
  const [bill, setBill] = useState(start)
  const [split, setSplit] = useState<Split>(() => initialSplit(start))
  // La seña que se le descuenta al cobro que se está armando (05/12/2026). Se vuelve a elegir en cada cobro.
  const [deposit, setDeposit] = useState<DepositPick>(NO_DEPOSIT)
  // El descuento fijo de la mesa, por producto: de fábrica nadie lo lleva y queda para el último cobro.
  const [tableOff, setTableOff] = useState<TableOffPick>('none')
  const [step, setStep] = useState<StubStep>('method')
  const [method, setMethod] = useState<PayMethod | null>(null)
  const [tender, setTender] = useState<Tender>({ kind: 'exact' })
  const [tip, setTip] = useState<Tip>({ kind: 'none' })
  const [invoice, setInvoice] = useState<boolean | null>(null)
  const [reference, setReference] = useState('')
  const [shiftId, setShiftId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  /** La cuenta viajando a la comandera: dos toques no sacan dos papeles. */
  const [printing, setPrinting] = useState(false)
  const [unsent, setUnsent] = useState<(Unsent & { input: ChargeInput }) | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [closedNow, setClosedNow] = useState<{
    points: PointsAwarded | null
    payment: Payment | null
  } | null>(null)
  const [closing, setClosing] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const [sheet, setSheet] = useState<OpenSheet>(null)
  const [approvalsTick, setApprovalsTick] = useState(0)
  const [naming, setNaming] = useState(false)
  const [alive, setAlive] = useState(false)
  const [unsentOrder, setUnsentOrder] = useState({ outbox: 0, draft: 0 })
  // La factura de cada cobro (si la sucursal factura sola con ARCA).
  const [invoices, setInvoices] = useState<SessionInvoices>(NO_INVOICING)
  /** A nombre de quién va la factura del próximo cobro. */
  const [receiver, setReceiver] = useState<InvoiceReceiver>(FINAL_CONSUMER)
  /** La hoja «¿A nombre de quién?»: para el próximo cobro o para uno ya hecho. */
  const [whoFor, setWhoFor] = useState<
    | { kind: 'charge' }
    | { kind: 'payment'; paymentId: string; current: InvoiceReceiver; authorized: boolean }
    | null
  >(null)
  const [invoiceBusy, setInvoiceBusy] = useState<{ id: string; what: string } | null>(null)

  /** La última cuenta que llegó: para comparar con la que sigue sin esperar a que se dibuje. */
  const billRef = useRef(start)
  /** Los cobros que hizo esta pantalla: los de los demás se avisan. */
  const ownPayments = useRef(new Set<string>())
  /** La clave del cobro en curso. Se repite en cada reintento y cambia recién con una respuesta. */
  const payKey = useRef<string | null>(null)
  const sendingRef = useRef(false)

  useEffect(() => setAlive(true), [])
  // La cuenta no se recarga sola por una versión nueva (sí al salir de ella): con un cobro viajando se
  // perdería la clave que evita cobrar dos veces, y con el talón a medio armar, lo elegido. Quien cobra con
  // el posnet sale de la app y vuelve: justo ahí es cuando menos se puede recargar.
  useHoldReload(true)

  // Los avisos suben justo por encima del talón (ver pay-toast.css): hay que saber cuánto mide.
  const dockRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const dock = dockRef.current
    if (!dock || typeof ResizeObserver === 'undefined') return
    const publish = () =>
      document.body.style.setProperty('--pay-dock-h', `${Math.round(dock.offsetHeight)}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(dock)
    return () => {
      observer.disconnect()
      document.body.style.removeProperty('--pay-dock-h')
    }
  }, [])

  // ── La cuenta que llega (de una lectura, de un aviso en vivo o de la respuesta de una acción) ──
  const land = useCallback(
    (incoming: Bill) => {
      // Nunca para atrás: una lectura lenta o la copia guardada no pisan algo más nuevo.
      const next = keepFreshest(freshBill, incoming)
      const previous = billRef.current
      billRef.current = next
      setBill(next)
      const groups = groupLines(next.lines, next.discounts)
      setSplit((current) => reconcileSplit(current, next, groups))
      // Otro cobro usó la seña que quedaba: lo elegido se achica a la que queda.
      setDeposit((current) => reconcileDeposit(current, next))
      if (next.bill.remaining_cents !== previous.bill.remaining_cents) setTender({ kind: 'exact' })

      // Otro celular cobró esta mesa: se dice, con lo que queda. (Con un cobro propio viajando no se
      // anuncia nada: lo nuevo que aparezca puede ser ese mismo cobro, que todavía no contestó.)
      if (sendingRef.current) return
      const known = new Set(previous.payments.map((payment) => payment.id))
      for (const payment of next.payments) {
        if (payment.status !== 'ok' || known.has(payment.id)) continue
        if (ownPayments.current.has(payment.id)) continue
        ownPayments.current.add(payment.id)
        const noun = placeNoun(next.session)
        toast(`${payment.created_by_name} cobró ${money(payment.amount_cents)} de esta ${noun}`, {
          description:
            next.session.status === 'open'
              ? `${METHOD_LABEL[payment.method]}. Ahora faltan ${money(next.bill.remaining_cents)}.`
              : `${METHOD_LABEL[payment.method]}. Con eso la ${noun} quedó cobrada.`,
        })
      }
    },
    [freshBill],
  )

  // Si la página se vuelve a leer entera (al volver a la app), manda lo nuevo.
  useEffect(() => land(initial), [initial, land])

  const read = useCallback(async () => {
    const result = await attempt(() => actions.refresh())
    if (result.ok) land(result.data)
  }, [actions, land])
  // No pierde un aviso que llega durante una lectura y nunca lee de más (ver `lib/pos/live-reload.ts`).
  const { poke, now: reload } = useLiveReload(read)

  const invoiceApi = actions.invoices
  const readInvoices = useCallback(async () => {
    if (!invoiceApi) return
    const result = await attempt(() => invoiceApi.read())
    if (result.ok) setInvoices(result.data)
  }, [invoiceApi])
  const { poke: pokeInvoices, now: reloadInvoices } = useLiveReload(readInvoices)
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar a la cuenta
  useEffect(() => {
    void reloadInvoices()
  }, [freshBill])
  // Al entrar, leer YA: la página puede venir de la copia que guarda el navegador, con un total viejo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar a la cuenta
  useEffect(() => {
    void reload()
  }, [freshBill])

  const live = usePosPoke(branchId, (what, pokedSession) => {
    // Un pedido nuevo o contestado (o la vuelta del canal): la bandeja vuelve a leer.
    if (what === 'approvals' || (what === 'floor' && pokedSession === null)) {
      setApprovalsTick((n) => n + 1)
    }
    if (what === 'menu') return
    if (what === 'invoice') {
      if (pokedSession === sessionId || pokedSession === null) pokeInvoices()
      return
    }
    // De esta mesa (un cobro, una baja, un descuento), o de toda la sucursal (se abrió la caja,
    // volvió el canal): la cuenta se vuelve a leer.
    if (pokedSession === sessionId || pokedSession === null) {
      poke()
      pokeInvoices()
    }
  })
  // Red de seguridad: si un aviso en vivo se pierde, igual se pone al día.
  useVisibleInterval(reload, safetyNetMs(live))
  // Mientras una factura se está haciendo (o todavía no salió por la comandera), se mira cada 3 segundos.
  const invoiceMoving = invoices.items.some(
    (item) =>
      item.status === 'pending' ||
      item.status === 'emitting' ||
      (item.status === 'authorized' &&
        item.print_wanted &&
        !item.printed_at &&
        item.credited_by_id === null),
  )
  useVisibleInterval(reloadInvoices, invoiceMoving ? 3_000 : safetyNetMs(live))

  const online = useOnline()
  const offline = !online || live === 'offline'
  const wasOnline = useRef(true)
  useEffect(() => {
    if (online && !wasOnline.current) poke()
    wasOnline.current = online
  }, [online, poke])

  // ── Lo que esta mesa tiene sin enviar en este celular: todavía no está en la cuenta ──
  // biome-ignore lint/correctness/useExhaustiveDependencies: se vuelve a mirar con cada cuenta nueva
  useEffect(() => {
    const check = () => {
      const stored = readStoredOrder(sessionId)
      setUnsentOrder({
        outbox: stored.outbox.length,
        draft: stored.draft.lines.reduce((sum, line) => sum + line.quantity, 0),
      })
    }
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [sessionId, bill])

  // ── Lo que se ve ──
  const now = useNow(bill.now)
  const groups = useMemo(() => groupLines(bill.lines, bill.discounts), [bill.lines, bill.discounts])
  const mode = useMemo(() => billMode(bill), [bill])
  const portion = useMemo(
    () => portionOf(split, bill, groups, deposit, tableOff),
    [split, bill, groups, deposit, tableOff],
  )
  const deposits = useMemo(() => depositState(bill), [bill])
  const tableOffs = useMemo(() => tableOffState(bill), [bill])
  const people = billPeople(bill)
  const title = billTitle(bill.session)
  const name = billName(bill)
  const open = bill.session.status === 'open'
  const charging = mode.kind === 'charging'
  const charge = useMemo(
    () =>
      method === null
        ? null
        : composeCharge({
            method,
            portion,
            tip,
            tender,
            invoice,
            settings: bill.settings,
            remainingCents: bill.bill.remaining_cents,
            quote: quoteMethod(bill, method, portion.amountCents, shareOf(portion)),
          }),
    [method, portion, tip, tender, invoice, bill],
  )
  // Sin nada elegido para cobrar (por producto, o un monto en blanco) la única pregunta posible es
  // cómo se divide.
  // Una seña nueva que cubre todo lo de esta persona no se cobra, pero el talón se queda donde está para decirlo.
  const shownStep: StubStep = portion.amountCents <= 0 && !portion.blocked ? 'split' : step
  const picking = charging && split.kind === 'items' && shownStep === 'split' && !unsent
  const orderHref = `/${slug}/salon/mesa/${sessionId}`
  // Con la sucursal de la mesa: un dispositivo que estaba en la otra (o que nunca eligió) vuelve al
  // salón de esta mesa y abre la caja de esta mesa, no la de la otra.
  const branchQuery = `?sucursal=${encodeURIComponent(branchSlug)}`
  // Una venta de mostrador vuelve al mostrador.
  const onCounter = isCounterSale(bill.session)
  const mapHref = `/${slug}/salon/${onCounter ? 'mostrador' : 'mapa'}${branchQuery}`
  const cashHref = `/${slug}/salon/caja${branchQuery}`

  // ── Los pedidos de esta mesa: se contestan con las mismas reglas que en la bandeja ──
  const approvalsApi = useMemo(
    () => approvals ?? liveApprovalsApi(slug, branchId),
    [approvals, slug, branchId],
  )
  const acts = useApprovalActs(approvalsApi, () => {
    setApprovalsTick((n) => n + 1)
    poke()
  })
  const approvalRows = useMemo<ApprovalRow[]>(() => {
    const here: InboxApproval[] = bill.pending_approvals.map((approval) => ({
      ...approval,
      status: 'pending',
      session_id: sessionId,
      table_label: bill.session.table_label,
      alias: bill.session.alias,
    }))
    const byId = new Map<string, ApprovalRow>()
    for (const approval of here) {
      byId.set(approval.id, { approval, act: acts.acts[approval.id]?.act ?? null })
    }
    for (const [id, entry] of Object.entries(acts.acts)) {
      if (!byId.has(id)) byId.set(id, { approval: entry.approval, act: entry.act })
    }
    return [...byId.values()].sort((a, b) =>
      a.approval.requested_at.localeCompare(b.approval.requested_at),
    )
  }, [bill.pending_approvals, bill.session.table_label, bill.session.alias, sessionId, acts.acts])
  // Lo recién contestado se queda un momento a la vista (para poder deshacerlo) y después se va.
  const { forgetSettled } = acts
  useEffect(() => {
    const settled = Object.values(acts.acts).some(
      (entry) => entry.act.kind === 'done' || entry.act.kind === 'undone',
    )
    if (!settled) return
    const timer = window.setTimeout(forgetSettled, SETTLED_MS)
    return () => window.clearTimeout(timer)
  }, [acts.acts, forgetSettled])

  // ── El talón ──
  const resetStub = () => {
    setMethod(null)
    setStep('method')
    setTender({ kind: 'exact' })
    setTip({ kind: 'none' })
    setInvoice(null)
    setReference('')
    setReceiver(FINAL_CONSUMER)
  }

  /** Un cobro ya entró: lo que sigue se vuelve a elegir (otros productos, otro monto, otra seña, otro descuento). */
  const nextPerson = () => {
    setDeposit(NO_DEPOSIT)
    setTableOff('none')
    setSplit((current) =>
      current.kind === 'items'
        ? { kind: 'items', chosen: {} }
        : current.kind === 'amount'
          ? { kind: 'all' }
          : current,
    )
  }

  const chooseMethod = (next: PayMethod) => {
    buzz(8)
    setMethod(next)
    setStep('detail')
    setTender({ kind: 'exact' })
    setInvoice(null)
    setReceipt(null)
  }

  const changeSplit = (next: Split) => {
    // Cambiar la manera de dividir es otro cobro: la seña y el descuento se vuelven a elegir.
    if (next.kind !== split.kind) {
      setDeposit(NO_DEPOSIT)
      setTableOff('none')
    }
    setSplit(next)
    setTender({ kind: 'exact' })
  }

  const changeDeposit = (next: DepositPick) => {
    setDeposit(next)
    // Con otra seña cambia lo que paga: los billetes sugeridos también.
    setTender({ kind: 'exact' })
  }

  const changeTableOff = (next: TableOffPick) => {
    buzz(6)
    setTableOff(next)
    setTender({ kind: 'exact' })
  }

  const changeTip = (next: Tip) => {
    setTip(next)
    // Con propina cambia lo que tiene que entregar: los billetes sugeridos también.
    setTender({ kind: 'exact' })
  }

  const paid = (data: PayResult) => {
    ownPayments.current.add(data.payment.id)
    payKey.current = null
    setUnsent(null)
    buzz(data.closed ? [30, 60, 120] : 14)

    const previous = billRef.current
    const known = previous.payments.some((payment) => payment.id === data.payment.id)
    const next: Bill = {
      ...previous,
      bill: data.bill,
      payments: known
        ? previous.payments.map((payment) =>
            payment.id === data.payment.id ? data.payment : payment,
          )
        : [...previous.payments, data.payment],
      session: data.closed
        ? { ...previous.session, status: 'paid', paid_at: data.payment.created_at }
        : previous.session,
    }
    land(next)
    // En la compu que lo tiene prendido, cada cobro saca su tique (un reintento que ya había
    // entrado no lo repite). Si el cobro se factura solo, el papel es la factura (sale por la barra).
    const invoiced = invoices.invoicing.enabled && data.payment.invoice
    if (!data.duplicate && !invoiced && readPrinter(next.session.branch_id).receiptOnCharge) {
      void printReceipt(next, data.payment)
    }
    void reloadInvoices()

    if (data.closed) {
      setClosedNow({ points: data.points, payment: data.payment })
      setReceipt(null)
    } else {
      setReceipt({ payment: data.payment, duplicate: data.duplicate })
    }
    resetStub()
    nextPerson()
    void reload()
  }

  const send = async (input: ChargeInput) => {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    const result = await attempt(() => actions.pay(input))
    sendingRef.current = false
    setSending(false)
    if (result.ok) {
      paid(result.data)
      return
    }
    const failure = payFailureKind(result.code)
    if (failure === 'retry') {
      // No se sabe si llegó: se reintenta con la misma clave. Mientras tanto no se toca nada.
      setUnsent({
        input,
        offline: result.code === 'network',
        message: result.message,
        method: input.method,
        amountCents: input.amountCents,
      })
      return
    }
    // La base dijo que no: no se anotó nada. El próximo intento es otro cobro, con otra clave.
    payKey.current = null
    setUnsent(null)
    toast.error(result.message)
    if (failure === 'refresh') {
      await reload()
      setStep('method')
    }
  }

  const confirm = async () => {
    if (!charge || !charging) return
    payKey.current ??= newId()
    // Factura A (o B con documento): la base la toma al entrar el cobro, con la misma clave.
    if (invoiceApi && invoices.invoicing.enabled && charge.invoice && !isAnonymous(receiver)) {
      const stored = await attempt(() =>
        invoiceApi.remember({
          branchId,
          key: payKey.current as string,
          receiver: receiverPayload(receiver),
        }),
      )
      if (!stored.ok) {
        toast.error('No se pudo guardar a nombre de quién va la factura', {
          description: `${stored.message} No se cobró nada.`,
        })
        return
      }
    }
    void send(
      toChargeInput(sessionId, charge, {
        key: payKey.current,
        portion,
        reference: charge.method === 'other' ? reference : null,
        shiftId: bill.shifts.length > 1 ? shiftId : null,
      }),
    )
  }

  /** «No cobrar» después de un intento sin respuesta: primero hay que saber si entró. */
  const giveUp = async () => {
    if (!unsent || sendingRef.current) return
    const known = new Set(billRef.current.payments.map((payment) => payment.id))
    sendingRef.current = true
    setSending(true)
    const result = await attempt(() => actions.refresh())
    sendingRef.current = false
    setSending(false)
    if (!result.ok) {
      toast.error('Sigue sin señal: todavía no se puede saber si el cobro entró.')
      return
    }
    const landed = result.data.payments.find(
      (payment) =>
        payment.status === 'ok' &&
        !known.has(payment.id) &&
        payment.method === unsent.input.method &&
        payment.amount_cents === unsent.input.amountCents,
    )
    if (landed) ownPayments.current.add(landed.id)
    land(result.data)
    payKey.current = null
    setUnsent(null)
    resetStub()
    if (landed) nextPerson()
    if (landed) toast.success('El cobro sí había entrado: quedó anotado una sola vez.')
    else toast('No se cobró nada.')
  }

  const closeTable = async () => {
    if (closing) return
    setClosing(true)
    const result = await attempt(() => actions.closeTable())
    setClosing(false)
    if (!result.ok) {
      toast.error(result.message)
      void reload()
      return
    }
    buzz([30, 60, 120])
    const previous = billRef.current
    land({
      ...previous,
      bill: result.data.bill,
      session: { ...previous.session, status: 'paid' },
    })
    setClosedNow({ points: result.data.points, payment: null })
    void reload()
  }

  // Una mesa abierta sin consumo se libera desde la cuenta (28/11: «el cajero no podía cerrar la mesa»).
  const releaseEmpty = async () => {
    if (releasing) return
    setReleasing(true)
    const result = await attempt(() => actions.releaseTable())
    setReleasing(false)
    if (!result.ok) {
      toast.error(result.message)
      void reload()
      return
    }
    toast.success(onCounter ? 'Venta descartada' : `${title} quedó libre`)
    if (counter) counter.onGone()
    else router.push(mapHref)
  }

  const onBill = counter?.onBill
  useEffect(() => onBill?.(bill), [bill, onBill])
  // Adentro del mostrador se llega sin cambiar de página: en la compu, derecho a cómo paga.
  const hosted = counter !== undefined
  useEffect(() => {
    if (!hosted || !window.matchMedia('(pointer: fine)').matches) return
    dockRef.current?.querySelector<HTMLElement>('.pay-key')?.focus({ preventScroll: true })
  }, [hosted])

  const rename = async (next: string) => {
    const run = actions.rename
    if (!run) return
    const before = billRef.current
    const named = (alias: string | null): Bill => ({
      ...billRef.current,
      session: { ...billRef.current.session, alias },
    })
    land(named(next || null))
    const result = await attempt(() => run(next))
    if (result.ok) return
    land(named(before.session.alias))
    toast.error(result.message)
  }

  // ── Descuentos, bajas y anulaciones ──
  const undoDiscount = async (discountId: string) => {
    const result = await attempt(() => actions.removeDiscount(discountId))
    if (!result.ok) toast.error(result.message)
    else toast('Descuento quitado')
    void reload()
  }

  // Deshacer un cambio de descuento: vuelve a poner el que estaba (y ese reemplaza al nuevo).
  const restoreDiscount = async (before: ReplacedDiscount) => {
    const result = await attempt(() =>
      actions.addDiscount(
        before.kind === 'percent'
          ? { sessionId, kind: 'percent', percent: before.value / 100, reason: before.reason }
          : { sessionId, kind: 'amount', amountCents: before.value, reason: before.reason },
      ),
    )
    if (!result.ok) toast.error(result.message)
    else toast('Volvió el descuento de antes')
    void reload()
  }

  /**
   * Descuento a productos de la cuenta (01/12/2026; a varios juntos, 02/12): uno, los que se marquen o un grupo
   * entero de la carta. Los de productos distintos se suman; uno nuevo reemplaza al que tenían esos productos, y
   * los que lo compartían conservan el suyo.
   */
  const submitItemDiscount = async (
    selection: UnitSelection,
    choice: ItemDiscountChoice,
  ): Promise<string | null> => {
    // Con unidades sueltas (05/12/2026) viaja el renglón repetido una vez por unidad, y la base parte el renglón.
    const itemIds = selection.partial ? selection.unitIds : selection.itemIds
    const scope = selection.partial
      ? joinNames(
          selection.groups.map((group) => `${group.quantity} ${group.name}`),
          3,
        )
      : itemScopeLabel(itemIds, billRef.current.lines)
    const result = await attempt(() =>
      actions.addItemDiscount({
        sessionId,
        itemIds,
        ...(selection.partial ? { units: true } : {}),
        ...(choice.rule === 'percent'
          ? { rule: 'percent', percent: choice.percent, reason: choice.reason }
          : { rule: '2x1' }),
      }),
    )
    // Por unidades no hay «ya estaba»: sin señal no se sabe si entró, y tocar de nuevo partiría otra unidad. Se cierra la hoja
    // y se mira la cuenta.
    if (!result.ok && result.code === 'network' && selection.partial) {
      void reload()
      toast.error('No hay señal: no se sabe si el descuento quedó', {
        description: 'Mirá la cuenta antes de volver a ponerlo.',
      })
      return null
    }
    if (!result.ok) return result.message
    land({ ...billRef.current, bill: result.data.bill })
    await reload()
    if (result.data.same) {
      toast('Ya tenía ese descuento', { description: scope })
      return null
    }
    if (result.data.applied) {
      const discountId = result.data.discount_id
      // Deshacer solo lo saca: si cambió otro (o lo achicó), no hay cómo volverlo con un toque.
      const changed =
        (result.data.replaced ?? []).length > 0 || (result.data.trimmed ?? []).length > 0
      toast.success(changed ? 'Descuento cambiado' : 'Descuento aplicado', {
        description: scope,
        action:
          discountId && !changed
            ? { label: 'Deshacer', onClick: () => void undoDiscount(discountId) }
            : undefined,
      })
    } else {
      setApprovalsTick((n) => n + 1)
      toast('Pedido enviado', {
        description: 'El encargado lo ve en su celular. Hasta que conteste, el total no cambia.',
      })
    }
    return null
  }

  const submitDiscount = async (choice: DiscountChoice): Promise<string | null> => {
    const result = await attempt(() => actions.addDiscount({ sessionId, ...choice }))
    if (!result.ok) return result.message
    land({ ...billRef.current, bill: result.data.bill })
    await reload()
    const discountId = result.data.discount_id
    if (result.data.same) {
      toast(`La ${placeNoun(billRef.current.session)} ya tenía ese descuento`, {
        description: 'Los descuentos no se suman.',
      })
      return null
    }
    if (result.data.applied) {
      // Un descuento por mesa (28/11/2026): si había otro, este lo reemplazó.
      const replaced = result.data.replaced ?? []
      const before = replaced.length === 1 ? (replaced[0] ?? null) : null
      const label = (item: ReplacedDiscount) =>
        item.kind === 'percent' ? bpLabel(item.value) : money(item.value)
      toast.success(replaced.length > 0 ? 'Descuento cambiado' : 'Descuento aplicado', {
        description:
          replaced.length > 0
            ? `Reemplazó ${replaced.map(label).join(' + ')}: los descuentos no se suman.`
            : undefined,
        action: before
          ? { label: 'Deshacer', onClick: () => void restoreDiscount(before) }
          : discountId && replaced.length === 0
            ? { label: 'Deshacer', onClick: () => void undoDiscount(discountId) }
            : undefined,
      })
    } else {
      setApprovalsTick((n) => n + 1)
      toast('Pedido enviado', {
        description: 'El encargado lo ve en su celular. Hasta que conteste, el total no cambia.',
      })
    }
    return null
  }

  /**
   * «No se cobra» (consumo de socios, una invitación): se bonifica lo que falta con su motivo y la mesa
   * se cierra. Quien no puede dar el OK deja el pedido, como con cualquier descuento.
   */
  const submitComp = async (reason: string): Promise<string | null> => {
    const before = billRef.current
    const amountCents = before.bill.remaining_cents
    if (amountCents <= 0) {
      return `A esta ${placeNoun(before.session)} ya no le falta nada por cobrar.`
    }
    const result = await attempt(() =>
      actions.addDiscount({ sessionId, kind: 'amount', amountCents, reason }),
    )
    if (!result.ok) return result.message
    land({ ...billRef.current, bill: result.data.bill })
    await reload()
    if (!result.data.applied) {
      setApprovalsTick((n) => n + 1)
      toast('Pedido enviado', {
        description: 'El encargado lo ve en su celular. Hasta que conteste, la cuenta no cambia.',
      })
      return null
    }
    // Si mientras tanto alguien sumó algo, la cuenta lo muestra y se cobra o se bonifica lo que falta.
    if (billRef.current.bill.remaining_cents > 0) {
      toast('Se sumó algo a la cuenta mientras tanto: falta bonificar o cobrar eso.')
      return null
    }
    // Una mesa sin ningún cobro la cierra quien puede aprobar.
    if (before.bill.paid_cents === 0 && !before.can.close_without_payment) {
      toast('Quedó en cero', { description: 'La cierra el encargado desde la cuenta.' })
      return null
    }
    await closeTable()
    return null
  }

  const removeDiscount = async (discount: BillDiscount): Promise<string | null> => {
    const result = await attempt(() => actions.removeDiscount(discount.id))
    if (!result.ok) return result.message
    const previous = billRef.current
    land({
      ...previous,
      bill: result.data.bill,
      discounts: previous.discounts.filter((item) => item.id !== discount.id),
    })
    void reload()
    if (discount.promo_rule) {
      toast(`${discount.reason}: esta ${placeNoun(previous.session)} ya no la tiene`, {
        action: { label: 'Deshacer', onClick: () => void restorePromo(discount.id) },
      })
    } else toast('Descuento quitado')
    return null
  }

  /** La seña de una mesa cuya reserva no se anotó. */
  const saveDeposit = async (cents: number, method: PayMethod | null): Promise<string | null> => {
    const result = await attempt(() => actions.setDeposit(cents, method))
    if (!result.ok) return result.message
    const previous = billRef.current
    land({
      ...previous,
      bill: result.data.bill,
      session: {
        ...previous.session,
        manual_deposit_cents: cents,
        manual_deposit_method: method,
      },
    })
    void reload()
    toast.success(cents > 0 ? `Seña de ${money(cents)} descontada` : 'Seña sacada de la cuenta')
    return null
  }

  const restorePromo = async (discountId: string) => {
    const result = await attempt(() => actions.restorePromo(discountId))
    if (!result.ok) toast.error(result.message)
    else toast('Volvió la promo')
    void reload()
  }

  /** Dar de baja una promo con precio propio, entera. */
  const voidPromo = async (name: string, use: string, reason: string): Promise<string | null> => {
    const result = await attempt(() => actions.voidPromo({ sessionId, use, reason }))
    if (!result.ok) return result.message
    await reload()
    if (result.data.applied) {
      toast.success(`${name}: dada de baja`)
    } else {
      setApprovalsTick((n) => n + 1)
      toast('Baja pedida', {
        description: 'El encargado la ve en su celular. Hasta que conteste, sigue en la cuenta.',
      })
    }
    return null
  }

  const requestVoid = async (line: BillLine, reason: string): Promise<string | null> => {
    const result = await attempt(() => actions.requestVoid(line.id, reason))
    if (!result.ok) return result.message
    await reload()
    if (result.data.applied) {
      toast.success(`${line.quantity} × ${line.name}: dado de baja`)
    } else {
      setApprovalsTick((n) => n + 1)
      toast('Baja pedida', {
        description: 'El encargado la ve en su celular. Hasta que conteste, sigue en la cuenta.',
      })
    }
    return null
  }

  const voidPayment = async (payment: Payment, reason: string): Promise<string | null> => {
    const result = await attempt(() => actions.voidPayment(payment.id, reason))
    if (!result.ok) return result.message
    const previous = billRef.current
    land({
      ...previous,
      bill: result.data.bill,
      payments: previous.payments.map((item) =>
        item.id === payment.id ? result.data.payment : item,
      ),
    })
    setReceipt(null)
    void reload()
    toast('Cobro anulado', {
      description: `Vuelven a faltar ${money(result.data.bill.remaining_cents)}.`,
    })
    return null
  }

  const [unrequesting, setUnrequesting] = useState(false)
  const unrequest = async () => {
    if (unrequesting) return
    setUnrequesting(true)
    const result = await attempt(() => actions.unrequestBill())
    if (!result.ok) {
      setUnrequesting(false)
      toast.error(result.message)
      return
    }
    router.push(orderHref)
  }

  const hasLivePayment = bill.payments.some((payment) => payment.status === 'ok')
  const canUnrequest = open && bill.session.bill_requested_at !== null && !hasLivePayment
  // Cobro parcial: alguien pagó lo suyo y los demás siguen. La mesa deja de figurar «pidió la cuenta»
  // (si no, queda en rojo en el mapa toda la noche) y vuelve a la comanda para seguir pidiendo.
  const canKeepGoing =
    open &&
    bill.session.bill_requested_at !== null &&
    hasLivePayment &&
    bill.bill.remaining_cents > 0
  const canDiscount = open && bill.bill.remaining_cents > 0
  const canPrint = bill.lines.length > 0
  // La seña baja lo que se cobra: la carga quien puede aprobar un descuento. Con la mesa cubierta se puede sacar.
  const manualDeposit = bill.session.manual_deposit_cents ?? 0
  const canDeposit =
    open && !onCounter && bill.can.approve && (bill.bill.remaining_cents > 0 || manualDeposit > 0)

  /** El tique de un cobro, para el cliente. */
  const printReceipt = async (of: Bill, payment: Payment) => {
    try {
      await printJob({
        paper: readPrinter(of.session.branch_id).paper,
        docs: [paymentDoc(of, payment, { barName: place, timeZone })],
      })
    } catch {
      toast.error('No se pudo imprimir el tique', {
        description: 'Fijate que la impresora esté prendida y con papel.',
      })
    }
  }

  /**
   * La cuenta en papel: por la comandera de la red (la de la barra, que maneja el programa «HUB Impresoras»;
   * Nacho, 27/11). Viaja por internet, así que la manda cualquiera que atienda y desde cualquier equipo, también el
   * celular (04/12: «habilitá a todos los perfiles para imprimir las cuentas»). Si no se pudo mandar, la compu la
   * imprime en su impresora, como antes; un celular no tiene dónde, y lo dice.
   */
  const printBill = async () => {
    if (printing) return
    setPrinting(true)
    try {
      const doc = billDoc(bill, { barName: place, branch: null, timeZone })
      const sent = await sendBillToComandera(slug, bill.session.id, doc).catch(() => null)
      if (sent?.ok) {
        toast.success('Cuenta mandada a la comandera')
        return
      }
      if (!window.matchMedia(HAS_PRINTER).matches) {
        toast.error('No se pudo mandar la cuenta', {
          description: 'Fijate si tenés señal y probá de nuevo.',
        })
        return
      }
      try {
        await printJob({ paper: readPrinter(bill.session.branch_id).paper, docs: [doc] })
      } catch {
        toast.error('No se pudo imprimir la cuenta', {
          description: sent?.message ?? 'Fijate que la comandera esté prendida y con papel.',
        })
      }
    } finally {
      setPrinting(false)
    }
  }

  // ── La factura de cada cobro ──
  const invoicesOf = (paymentId: string) => invoiceOfPayment(invoices.items, paymentId)

  const printLocally = async (doc: Parameters<typeof printJob>[0]['docs'][number]) => {
    try {
      await printJob({ paper: readPrinter(branchId).paper, docs: [doc] })
    } catch {
      toast.error('No se pudo imprimir la factura', {
        description: 'Fijate que la impresora esté prendida y con papel.',
      })
    }
  }

  /** Reimprimir por la comandera de la barra; si no se pudo mandar, por la impresora de esta compu. */
  const printInvoiceNow = async (invoice: PosInvoice) => {
    if (!invoiceApi || invoiceBusy) return
    setInvoiceBusy({ id: invoice.id, what: 'print' })
    const result = await attempt(() => invoiceApi.print(invoice.id))
    setInvoiceBusy(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    if (result.data.sent) toast.success('Factura mandada a la comandera de la barra')
    else await printLocally(result.data.doc)
    void reloadInvoices()
  }

  const printInvoiceHere = async (invoice: PosInvoice) => {
    if (!invoiceApi) return
    const result = await attempt(() => invoiceApi.doc(invoice.id))
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    await printLocally(result.data.doc)
  }

  const retryInvoice = async (invoice: PosInvoice) => {
    if (!invoiceApi || invoiceBusy) return
    setInvoiceBusy({ id: invoice.id, what: 'retry' })
    const result = await attempt(() => invoiceApi.retry(invoice.id))
    setInvoiceBusy(null)
    if (!result.ok) toast.error(result.message)
    else toast('Se vuelve a pedir a ARCA')
    void reloadInvoices()
  }

  const invoiceCard = (paymentId: string) => {
    const { invoice, credit } = invoicesOf(paymentId)
    if (!invoice) return null
    return (
      <InvoiceCard
        key={invoice.id}
        invoice={invoice}
        credit={credit}
        nowMs={now}
        actions={{
          onPrint: (item) => void printInvoiceNow(item),
          onPrintHere: (item) => void printInvoiceHere(item),
          onRetry: (item) => void retryInvoice(item),
          onReceiver: (item) =>
            setWhoFor({
              kind: 'payment',
              paymentId: item.payment_id,
              current: item.receiver,
              authorized: item.status === 'authorized',
            }),
          busy: invoiceBusy?.id === invoice.id ? invoiceBusy.what : null,
        }}
      />
    )
  }

  const lookupCuit = useCallback(
    async (cuit: string) => {
      if (!invoiceApi) {
        return { ok: false as const, code: 'error', message: 'No se puede buscar acá.' }
      }
      const result = await attempt(() => invoiceApi.lookup(cuit))
      return result.ok
        ? result.data.lookup
        : { ok: false as const, code: result.code, message: result.message }
    },
    [invoiceApi],
  )

  /** «¿A nombre de quién?»: para el próximo cobro se recuerda; para uno hecho, se rehace la factura. */
  const confirmReceiver = async (next: InvoiceReceiver): Promise<string | null> => {
    if (!whoFor) return null
    if (whoFor.kind === 'charge') {
      setReceiver(next)
      // Pedir a nombre de alguien es pedir factura.
      if (charge && !charge.invoice) setInvoice(true)
      setWhoFor(null)
      return null
    }
    if (!invoiceApi) return 'No disponible.'
    const result = await attempt(() =>
      invoiceApi.change({ branchId, paymentId: whoFor.paymentId, receiver: receiverPayload(next) }),
    )
    if (!result.ok) return result.message
    toast.success(
      whoFor.authorized
        ? 'Listo: la anterior se anula sola y sale la nueva'
        : 'Listo: la factura sale con esos datos',
    )
    setWhoFor(null)
    void reloadInvoices()
    return null
  }

  const livePayments = bill.payments.filter((payment) => payment.status === 'ok')
  const closedInvoices = livePayments.some((payment) => invoicesOf(payment.id).invoice !== null) ? (
    <div className="inv-list">{livePayments.map((payment) => invoiceCard(payment.id))}</div>
  ) : null

  return (
    <div
      className="pay"
      data-mode={mode.kind}
      data-live={alive ? '' : undefined}
      data-testid="pay-screen"
    >
      <PosTopbar account={account}>
        {counter ? (
          <button
            type="button"
            className="pay-back"
            aria-label={
              counter.editable && open && !hasLivePayment
                ? 'Cambiar el pedido'
                : 'Volver al mostrador'
            }
            onClick={counter.onBack}
            // Con un cobro sin respuesta no se sale: primero hay que saber si entró.
            disabled={sending || unsent !== null || counter.busy}
            data-testid="pay-back"
          >
            <ChevronLeft aria-hidden strokeWidth={2.4} />
          </button>
        ) : (
          <Link
            href={open ? orderHref : mapHref}
            className="pay-back"
            aria-label={
              open ? 'Volver a la comanda' : onCounter ? 'Volver al mostrador' : 'Volver al salón'
            }
            data-testid="pay-back"
          >
            <ChevronLeft aria-hidden strokeWidth={2.4} />
          </Link>
        )}
        <h1 className={cn('pay-title', onCounter && 'is-counter')}>{title}</h1>
        {bill.session.is_practice ? <span className="pay-practice">Prueba</span> : null}
        {onCounter && open && actions.rename ? (
          <NamePill name={bill.session.alias} onClick={() => setNaming(true)} />
        ) : null}
        {people ? (
          <span className="pay-people">
            ×{people}
            <span className="sr-only"> {people === 1 ? 'persona' : 'personas'}</span>
          </span>
        ) : null}
        <span className="pay-name">
          {name && !(onCounter && open && actions.rename) ? <span>{name}</span> : null}
        </span>
        <span className="pos-top-meta">
          Cuenta · <b>{clockAt(new Date(now).toISOString(), timeZone)}</b>
        </span>
        {/* Arriba también: en una cuenta larga, el botón del final queda a muchos renglones. */}
        {canPrint ? (
          <button
            type="button"
            className="apv-bell"
            onClick={() => void printBill()}
            disabled={printing}
            aria-label="Imprimir la cuenta"
            title="Imprimir la cuenta"
            data-testid="pay-print-top"
          >
            <Printer aria-hidden strokeWidth={2.2} />
          </button>
        ) : null}
        <ApprovalsBell
          slug={slug}
          branchId={branchId}
          timeZone={timeZone}
          signal={approvalsTick}
          api={approvalsApi}
          hereSessionId={sessionId}
        />
      </PosTopbar>

      <div className="pay-body">
        <Falta bill={bill} mode={mode} split={split} people={people} />

        <section className="pay-main" aria-label={`Cuenta de ${title}`}>
          {offline ? (
            <p className="pay-offline" role="status" data-testid="pay-offline">
              <WifiOff aria-hidden />
              Sin conexión. No se puede cobrar hasta que vuelva, y lo que ves puede estar viejo.
            </p>
          ) : null}

          <div className="pay-scroll">
            <div className="pay-flow">
              {open && (unsentOrder.outbox > 0 || unsentOrder.draft > 0) ? (
                <p className="pay-heads-up" role="status" data-testid="pay-unsent-order">
                  <Send aria-hidden strokeWidth={2.4} />
                  <span>
                    {unsentOrder.outbox > 0
                      ? 'Hay una tanda de esta mesa que todavía no llegó a cocina: no está en la cuenta.'
                      : `Quedó un pedido sin enviar en la comanda (${unsentOrder.draft} ${unsentOrder.draft === 1 ? 'producto' : 'productos'}): no está en la cuenta.`}
                  </span>
                  <Link href={orderHref}>Ver la comanda</Link>
                </p>
              ) : null}

              <BillPaper
                bill={bill}
                groups={groups}
                mode={mode}
                place={place}
                timeZone={timeZone}
                nowMs={now}
                picking={picking}
                chosen={charging && split.kind === 'items' ? split.chosen : null}
                approvals={{
                  rows: approvalRows,
                  onApprove: acts.approve,
                  onReject: (approval) => acts.reject(approval, bill.can.approve),
                  onUndo: (approval) => void acts.undo(approval),
                  onBack: acts.back,
                }}
                freshStamp={closedNow !== null}
                onPick={(group) => {
                  if (split.kind !== 'items') return
                  buzz(8)
                  changeSplit({ kind: 'items', chosen: tapChosen(group, split.chosen) })
                }}
                onLess={(group) => {
                  if (split.kind !== 'items') return
                  buzz(6)
                  const current = split.chosen[group.key] ?? 0
                  changeSplit({
                    kind: 'items',
                    chosen: setChosen(group, split.chosen, current - 1),
                  })
                }}
                onLine={(group) => setSheet({ kind: 'line', group })}
                onDiscount={(discount) => setSheet({ kind: 'discount-info', discount })}
                onPayment={(payment) => setSheet({ kind: 'payment', payment })}
                invoiceChip={(paymentId) => {
                  const { invoice, credit } = invoicesOf(paymentId)
                  return invoice ? <InvoiceChip invoice={invoice} credit={credit} /> : null
                }}
              />

              {canPrint || (open && (canDiscount || canUnrequest || canKeepGoing)) ? (
                <div className="pay-acts">
                  {canPrint ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => void printBill()}
                      disabled={printing}
                      data-testid="pay-print"
                    >
                      <Printer aria-hidden strokeWidth={2.2} />
                      Imprimir la cuenta
                    </button>
                  ) : null}
                  {open && counter?.editable && !hasLivePayment ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={counter.onAside}
                      disabled={sending || unsent !== null || counter.busy}
                      data-testid="pay-aside"
                    >
                      <UsersRound aria-hidden strokeWidth={2.2} />
                      Atender a otro
                    </button>
                  ) : null}
                  {canDiscount ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => setSheet({ kind: 'discount' })}
                      data-testid="pay-discount-open"
                    >
                      <BadgePercent aria-hidden strokeWidth={2.2} />
                      {bill.can.discount_direct ? 'Descuento' : 'Pedir un descuento'}
                    </button>
                  ) : null}
                  {canDiscount ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => setSheet({ kind: 'comp' })}
                      data-testid="pay-comp-open"
                    >
                      <HandHeart aria-hidden strokeWidth={2.2} />
                      No se cobra
                    </button>
                  ) : null}
                  {canDeposit ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => setSheet({ kind: 'deposit' })}
                      data-testid="pay-deposit-open"
                    >
                      <PiggyBank aria-hidden strokeWidth={2.2} />
                      {deposits.totalCents > 0
                        ? `Seña de la mesa · quedan ${money(deposits.leftCents)}`
                        : 'Seña de la mesa'}
                    </button>
                  ) : null}
                  {canUnrequest ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => void unrequest()}
                      disabled={unrequesting}
                      data-testid="pay-unrequest"
                    >
                      <Undo2 aria-hidden strokeWidth={2.2} />
                      Todavía no la pidieron
                    </button>
                  ) : null}
                  {canKeepGoing ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={() => void unrequest()}
                      disabled={unrequesting}
                      data-testid="pay-keep-going"
                    >
                      <Utensils aria-hidden strokeWidth={2.2} />
                      La mesa sigue
                    </button>
                  ) : null}
                  {open && counter?.editable && !hasLivePayment ? (
                    <button
                      type="button"
                      className="pay-act"
                      onClick={counter.onDiscard}
                      disabled={sending || unsent !== null || counter.busy}
                      data-testid="pay-discard"
                    >
                      <Trash2 aria-hidden strokeWidth={2.2} />
                      No la llevan
                    </button>
                  ) : null}
                </div>
              ) : null}
              {open && !picking && groups.length > 0 ? (
                <p className="pay-foot-hint">
                  Tocá un producto de la cuenta para hacerle un descuento (2x1, %) o darlo de baja
                  {bill.can.void_direct ? '.' : ': lo aprueba el encargado.'}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <div className="pay-dock-edge" aria-hidden />
        <section className="pay-dock" aria-label="Cobrar" ref={dockRef} data-testid="pay-dock">
          {mode.kind === 'charging' ? (
            <PayStub
              bill={bill}
              groups={groups}
              people={people}
              step={shownStep}
              split={split}
              portion={portion}
              method={method}
              charge={charge}
              tender={tender}
              tip={tip}
              reference={reference}
              shiftId={shiftId}
              sending={sending}
              unsent={unsent}
              receipt={receipt}
              onStep={setStep}
              onSplit={changeSplit}
              onMethod={chooseMethod}
              onTender={setTender}
              onTip={changeTip}
              onInvoice={setInvoice}
              invoicing={invoices.invoicing.enabled}
              receiver={receiver}
              onWho={() => setWhoFor({ kind: 'charge' })}
              renderInvoice={invoiceCard}
              onReference={setReference}
              onShift={setShiftId}
              onConfirm={() => void confirm()}
              onRetry={() => unsent && void send(unsent.input)}
              onGiveUp={() => void giveUp()}
              onReceiptDone={() => setReceipt(null)}
              deposit={deposit}
              depositState={deposits}
              onDeposit={changeDeposit}
              canAddDeposit={bill.can.approve && !onCounter}
              tableOff={tableOff}
              tableOffState={tableOffs}
              onTableOff={changeTableOff}
            />
          ) : mode.kind === 'no_shift' ? (
            <NoShiftState canOpenShift={canOpenShift} cashHref={cashHref} />
          ) : mode.kind === 'settled' ? (
            <SettledState
              mode={mode}
              bill={bill}
              busy={closing}
              onClose={() => void closeTable()}
            />
          ) : mode.kind === 'overpaid' ? (
            <OverpaidState mode={mode} />
          ) : mode.kind === 'empty' ? (
            <EmptyState
              orderHref={orderHref}
              counter={onCounter}
              busy={releasing}
              onRelease={() => void releaseEmpty()}
            />
          ) : mode.kind === 'closed' ? (
            <ClosedState
              bill={bill}
              awarded={
                closedNow?.points ??
                (bill.closed && bill.customer && !bill.session.is_practice
                  ? {
                      customer_id: bill.customer.id,
                      first_name: bill.customer.first_name,
                      awarded: bill.closed.points_awarded,
                      balance: bill.customer.points_balance,
                      failed: bill.closed.points_failed,
                    }
                  : null)
              }
              lastPayment={closedNow?.payment ?? null}
              timeZone={timeZone}
              mapHref={mapHref}
              invoices={closedInvoices}
              onAnother={counter?.onAnother}
            />
          ) : (
            <GoneState mapHref={mapHref} counter={onCounter} onBack={counter?.onGone} />
          )}
        </section>
      </div>

      <NameSheet
        open={naming}
        title={title}
        name={bill.session.alias ?? ''}
        onClose={() => setNaming(false)}
        onSave={(next) => void rename(next)}
      />
      <DiscountSheet
        open={sheet?.kind === 'discount'}
        bill={bill}
        // Una promo con precio propio no lleva otro descuento encima.
        groups={groups.filter((group) => !group.promo)}
        pick={sheet?.kind === 'discount' ? sheet.pick : undefined}
        onClose={() => setSheet(null)}
        onSubmit={submitDiscount}
        onItemSubmit={submitItemDiscount}
      />
      <CompSheet
        open={sheet?.kind === 'comp'}
        bill={bill}
        onClose={() => setSheet(null)}
        onSubmit={submitComp}
      />
      <DepositSheet
        open={sheet?.kind === 'deposit'}
        bill={bill}
        onClose={() => setSheet(null)}
        onSubmit={saveDeposit}
      />
      <DiscountInfoSheet
        discount={sheet?.kind === 'discount-info' ? sheet.discount : null}
        lines={bill.lines}
        onClose={() => setSheet(null)}
        onRemove={removeDiscount}
      />
      <BillLineSheet
        target={sheet?.kind === 'line' ? sheet.group : null}
        bill={bill}
        onClose={() => setSheet(null)}
        onRequest={requestVoid}
        onVoidPromo={voidPromo}
        onItemDiscount={canDiscount ? submitItemDiscount : undefined}
        onWithOthers={(group) => setSheet({ kind: 'discount', pick: [group.key] })}
      />
      <PaymentSheet
        payment={sheet?.kind === 'payment' ? sheet.payment : null}
        bill={bill}
        timeZone={timeZone}
        onClose={() => setSheet(null)}
        onVoid={voidPayment}
        onPrint={(payment) => void printReceipt(bill, payment)}
        invoiceSlot={sheet?.kind === 'payment' ? invoiceCard(sheet.payment.id) : null}
      />
      <ReceiverSheet
        open={whoFor !== null}
        initial={whoFor?.kind === 'payment' ? whoFor.current : receiver}
        title={whoFor?.kind === 'payment' ? '¿A nombre de quién va esta factura?' : undefined}
        note={
          whoFor?.kind === 'payment' && whoFor.authorized
            ? 'La que ya salió se anula sola con una nota de crédito y sale la nueva.'
            : null
        }
        onClose={() => setWhoFor(null)}
        onConfirm={confirmReceiver}
        onLookup={lookupCuit}
      />
      {/* Lo que haya quedado sin enviar (de esta mesa o de otra) sale desde acá también. */}
      <PosOutboxRunner slug={slug} />
    </div>
  )
}
