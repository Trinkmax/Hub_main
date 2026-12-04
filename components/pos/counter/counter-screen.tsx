'use client'

import {
  ChevronLeft,
  ChevronRight,
  HandCoins,
  LoaderCircle,
  Plus,
  Send,
  Trash2,
  UserRound,
  WifiOff,
} from 'lucide-react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { ApprovalsBell } from '@/components/pos/approvals/approvals-bell'
import { type CounterHost, PayScreen } from '@/components/pos/pay/pay-screen'
import { attempt, type Failure } from '@/components/pos/pay/pay-types'
import { PosTopbar } from '@/components/pos/ui/pos-topbar'
import { useHoldReload } from '@/components/shell/hold-reload'
import { formatCentsShort } from '@/lib/money/format'
import type { Bill } from '@/lib/pos/cash/types'
import { counterPicks, counterState } from '@/lib/pos/counter/board'
import { type CounterSale, saleKey } from '@/lib/pos/counter/draft'
import {
  comboDiscounts,
  counterPromos,
  draftDiscounts,
  hasFood,
  saleFromDetail,
} from '@/lib/pos/counter/sale'
import type { CounterBoard, CounterOrder } from '@/lib/pos/counter/types'
import { freshKey, keepFreshest } from '@/lib/pos/freshest'
import { priceDraft, quantityByItem, toOrderLines } from '@/lib/pos/order/cart'
import { clockAt } from '@/lib/pos/order/clock'
import { buildMenuIndex, offHoursItems } from '@/lib/pos/order/menu-index'
import { placeTitle } from '@/lib/pos/place'
import type { MenuItem, PosMenu } from '@/lib/pos/types'
import { useLiveReload } from '@/lib/pos/use-live-reload'
import { safetyNetMs, usePosPoke } from '@/lib/pos/use-poke'
import { runningPromos } from '@/lib/promos/running'
import { tableTotals } from '@/lib/promos/session'
import { methodsWords } from '@/lib/promos/words'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { BlockedNote } from '../order/action-bar'
import { buzz } from '../order/haptics'
import { newId } from '../order/order-storage'
import { PosOutboxRunner } from '../order/outbox-runner'
import { ProductPicker } from '../order/product-picker'
import { StockSheet } from '../order/stock-sheet'
import { DraftTicket } from '../order/ticket-card'
import { useNow } from '../order/use-now'
import { useOnline } from '../order/use-online'
import { useOrderBuilder } from '../order/use-order-builder'
import { type CounterApi, liveCounterApi } from './counter-api'
import { CounterOrderSheet } from './counter-order-sheet'
import { CounterRecents, CounterShelf } from './counter-shelf'
import { NamePill } from './name-pill'
import { NameSheet } from './name-sheet'
import { useCounterSale } from './use-counter-sale'
import '../order/order.css'
import '../ui/pos-toast.css'
import './counter.css'

/**
 * Vender en el mostrador, sin mesa (pedido de Nacho, 28/11 y 04/12/2026; docs/features/pos.md).
 *
 * La noche de la inauguración fueron 111 ventas usando dos mesas como mostrador: casi todas de la caja, un solo trago, un
 * solo pago, y un minuto cada una entre abrir la mesa, decir cuántos son, enviar, pedir la cuenta y volver al mapa. Acá es
 * un ciclo que no cambia de pantalla: tocar lo que lleva, «Cobrar», cómo paga, «Otra venta».
 *
 *   · La venta existe en la base recién al cobrarla (o al mandarla sin cobrar): entrar y volver no deja nada.
 *   · Primero se cobra; al cobrar, el pedido sale solo a la barra y a la cocina con su número.
 *   · «Cobrar después» lo manda ya y queda a la vista, sin cobrar. «Atender a otro» la deja armada sin mandar nada.
 *   · La cuenta es la de siempre (`PayScreen`), adentro de esta pantalla: descuentos, promos, factura y vuelto son los mismos.
 */

type Props = {
  slug: string
  initial: CounterBoard
  initialMenu: PosMenu
  /** La venta que se estaba cobrando, si la página se abrió con `?cobrar=`. */
  initialBill?: Bill | null
  /** La venta que hay que mostrar al entrar (a donde lleva el aviso de «para retirar»). */
  initialOpenId?: string | null
  timeZone: string
  /** El membrete de la cuenta: el bar y, si tiene más de una, la sucursal. */
  place: string
  /** Puede cargar las promos que son solo de quien tiene la caja. */
  canCash: boolean
  /** Puede abrir la caja, si está cerrada. */
  canOpenShift: boolean
  account?: React.ReactNode
  /** De dónde sale todo. Sin dato, las acciones de verdad. */
  api?: CounterApi
}

type How = 'charge' | 'later'
const NO_POURS: never[] = []
/** Cuántos productos se ofrecen de entrada: con doce entra casi todo lo que se vendió en el mostrador. */
const QUICK_COUNT = 12

export function CounterScreen({
  slug,
  initial,
  initialMenu,
  initialBill = null,
  initialOpenId = null,
  timeZone,
  place,
  canCash,
  canOpenShift,
  account,
  api: injected,
}: Props) {
  const branchId = initial.branch.id
  const branchQuery = `?sucursal=${encodeURIComponent(initial.branch.slug)}`
  const mapHref = `/${slug}/salon/mapa${branchQuery}`
  const api = useMemo(() => injected ?? liveCounterApi(slug, branchId), [injected, slug, branchId])

  const freshBoard = freshKey.counter(branchId)
  const [board, setBoard] = useState(() => keepFreshest(freshBoard, initial))
  const [menu, setMenu] = useState(initialMenu)
  const [pickerOpen, setPickerOpen] = useState(true)
  const [busy, setBusy] = useState<How | 'open' | 'deliver' | null>(null)
  const [naming, setNaming] = useState(false)
  const [openedId, setOpenedId] = useState<string | null>(initialOpenId)
  const [stockItem, setStockItem] = useState<MenuItem | null>(null)
  const [approvalsTick, setApprovalsTick] = useState(0)

  const searchRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)

  useEffect(() => setBoard(keepFreshest(freshBoard, initial)), [freshBoard, initial])
  useEffect(() => setMenu(initialMenu), [initialMenu])

  // ── Lecturas ──
  const read = useCallback(async () => {
    const result = await attempt(() => api.board())
    if (result.ok) setBoard(keepFreshest(freshBoard, result.data))
  }, [api, freshBoard])
  const { poke, now: reload } = useLiveReload(read)
  const readMenu = useCallback(async () => {
    const result = await attempt(() => api.menu())
    if (result.ok) setMenu(result.data)
  }, [api])
  const { poke: pokeMenu } = useLiveReload(readMenu)
  const live = usePosPoke(branchId, (what, session) => {
    if (what === 'invoice') return
    if (what === 'menu') {
      pokeMenu()
      return
    }
    // Un pedido de descuento nuevo o contestado, o la vuelta del canal: la campanita vuelve a leer.
    if (what === 'approvals' || (what === 'floor' && session === null)) {
      setApprovalsTick((n) => n + 1)
    }
    poke()
  })
  // Red de seguridad: si un aviso en vivo se pierde, igual se pone al día.
  useVisibleInterval(reload, safetyNetMs(live))
  // Al entrar, leer YA: la página puede venir de la copia que guarda el navegador.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar al mostrador
  useEffect(() => {
    void reload()
  }, [freshBoard])

  const online = useOnline()
  const offline = !online || live === 'offline'
  const now = useNow(board.now)

  // ── La venta que se está armando ──
  const { sale, dispatch, setName, markSaved, replace, reset } = useCounterSale(slug, branchId)
  const saleRef = useRef(sale)
  useEffect(() => {
    saleRef.current = sale
  })
  const draft = sale.draft

  // Lo que más sale por acá va primero; con eso, la primera pantalla casi siempre alcanza.
  const popular = counterPicks(board.popular, menu.popular_now).join(',')
  const shelfMenu = useMemo(
    () => ({ ...menu, popular_now: popular ? popular.split(',') : [] }),
    [menu, popular],
  )
  const index = useMemo(() => buildMenuIndex(shelfMenu), [shelfMenu])
  const minute = Math.floor(now / 60_000)
  const offHours = useMemo(
    () => offHoursItems(index, minute * 60_000, timeZone),
    [index, minute, timeZone],
  )
  const running = useMemo(
    () =>
      counterPromos(runningPromos(index.promos.values(), menu, minute * 60_000, timeZone, canCash)),
    [index.promos, menu, minute, timeZone, canCash],
  )
  const totals = useMemo(() => priceDraft(draft, index), [draft, index])
  const quantities = useMemo(() => quantityByItem(draft), [draft])
  // Lo que se va a pagar, con las promos que se aplican solas: el mismo número que muestra la cuenta.
  const due = useMemo(() => {
    const combos = comboDiscounts(totals)
    return tableTotals(totals.total_cents + combos.extraCents, [
      ...draftDiscounts(totals.lines, running.autos, menu),
      ...combos.discounts,
    ])
  }, [totals, running.autos, menu])
  const food = useMemo(() => hasFood(draft.lines, index, menu), [draft.lines, index, menu])
  const empty = totals.units === 0

  const builder = useOrderBuilder<How>({
    draft,
    dispatch,
    menu: shelfMenu,
    index,
    running,
    pours: NO_POURS,
    closed: false,
    onResume: (how, alone) => void submit(how, alone),
  })

  // ── Cobrar, sin cambiar de pantalla ──
  // La dirección dice cuál se está cobrando: «atrás» vuelve a lo que se estaba armando y recargar no la pierde.
  const pathname = usePathname()
  const chargingId = useSearchParams().get('cobrar')
  // Se vino a ver una venta: la dirección vuelve a ser la del mostrador, así recargar no la abre otra vez.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar
  useEffect(() => {
    if (initialOpenId) window.history.replaceState(null, '', `${pathname}${branchQuery}`)
  }, [])
  const [bill, setBill] = useState<Bill | null>(initialBill)
  const charging = chargingId !== null && bill?.session.id === chargingId ? bill : null
  const pushed = useRef(false)
  useEffect(() => {
    if (chargingId === null) pushed.current = false
  }, [chargingId])
  const enter = (next: Bill) => {
    setBill(next)
    pushed.current = true
    window.history.pushState(null, '', `${pathname}${branchQuery}&cobrar=${next.session.id}`)
  }
  const leave = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      window.history.back()
    } else {
      window.history.replaceState(null, '', `${pathname}${branchQuery}`)
    }
    setPickerOpen(true)
    // En la compu se sigue escribiendo; en un celular abriría el teclado encima de los productos.
    if (window.matchMedia('(pointer: fine)').matches) {
      window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 60)
    }
  }, [pathname, branchQuery])
  // Se llegó con la dirección de una venta que todavía no se leyó (adelante y atrás del navegador).
  useEffect(() => {
    if (chargingId === null || bill?.session.id === chargingId) return
    let stale = false
    void attempt(() => api.bill(chargingId)).then((result) => {
      if (stale) return
      if (result.ok) setBill(result.data)
      else {
        toast.error(result.message)
        leave()
      }
    })
    return () => {
      stale = true
    }
  }, [api, chargingId, bill?.session.id, leave])

  // Con algo cargado o a medio cobrar, la pantalla no se recarga sola por una versión nueva.
  useHoldReload(!empty || chargingId !== null)

  const send = (of: CounterSale, fire: boolean) =>
    attempt(() =>
      api.order({
        saleId: of.id,
        items: toOrderLines(of.draft),
        name: of.name || null,
        fire,
        idempotencyKey: saleKey(of, fire),
      }),
    )

  /** Manda la venta. Si la que tenía ese id se había descartado sola, sale con uno nuevo. */
  const placeSale = async (of: CounterSale, fire: boolean) => {
    const result = await send(of, fire)
    if (result.ok || result.code !== 'counter_gone') return { sale: of, result }
    const again = { ...of, id: newId() }
    replace(again)
    return { sale: again, result: await send(again, fire) }
  }

  const failed = (error: Failure) => {
    if (error.code === 'session_not_open') {
      // La cobraron desde otro lado: acá no queda nada por hacer con ella.
      reset()
      toast('Esa venta ya se cobró', { description: 'Está en «Últimas cobradas».' })
      void reload()
      return
    }
    toast.error(error.message)
    if (error.code === 'counter_already_sent' || error.code === 'counter_has_payments') {
      reset()
      void reload()
    }
    if (error.code.startsWith('item_') || error.code.startsWith('promo_')) pokeMenu()
  }

  const submit = async (how: How, alone?: ReadonlySet<string>) => {
    if (busy || empty || totals.blocked) return
    // Un 2x1 al que le falta algo: se pregunta y se sigue al contestar.
    if (!builder.settled(how, alone)) return
    setBusy(how)
    const { sale: sent, result } = await placeSale(sale, how === 'later')
    setBusy(null)
    if (!result.ok) {
      failed(result)
      return
    }
    if (how === 'charge') {
      buzz(10)
      markSaved(saleKey(sent, false))
      enter(result.data.bill)
      return
    }
    buzz([12, 30, 12])
    reset()
    toast.success(
      `${placeTitle({ kind: 'quick', counter_number: result.data.number })}: salió a preparar`,
      { description: 'Queda en el mostrador, sin cobrar.' },
    )
    void reload()
  }

  /** Lo que hay a medio armar no se pierde al atender otra: queda en el mostrador, sin cobrar. */
  const park = async (): Promise<boolean> => {
    if (empty || sale.saved === saleKey(sale, false)) return true
    if (totals.blocked) {
      toast.error('Primero terminá (o vaciá) la venta que estás armando.')
      return false
    }
    const { result } = await placeSale(sale, false)
    if (!result.ok) failed(result)
    return result.ok
  }

  const openOrder = async (order: CounterOrder) => {
    // La que ya salió a preparar: qué lleva y qué se puede hacer.
    if (counterState(order, now).stage !== 'unpaid') {
      setOpenedId(order.id)
      return
    }
    if (busy) return
    setBusy('open')
    if (!(await park())) {
      setBusy(null)
      return
    }
    const [detail, next] = await Promise.all([
      attempt(() => api.detail(order.id)),
      attempt(() => api.bill(order.id)),
    ])
    setBusy(null)
    if (!detail.ok || !next.ok) {
      toast.error(!detail.ok ? detail.message : !next.ok ? next.message : '')
      void reload()
      return
    }
    const resumed = saleFromDetail(detail.data, newId)
    replace(resumed, saleKey(resumed, false))
    enter(next.data)
  }

  const chargeSent = async (order: CounterOrder) => {
    if (busy) return
    setBusy('open')
    const next = await attempt(() => api.bill(order.id))
    setBusy(null)
    if (!next.ok) {
      toast.error(next.message)
      return
    }
    setOpenedId(null)
    enter(next.data)
  }

  const deliver = async (order: CounterOrder) => {
    if (busy) return
    setBusy('deliver')
    const result = await attempt(() => api.deliver(order.id))
    setBusy(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    buzz(12)
    setOpenedId(null)
    toast.success(`${placeTitle({ kind: 'quick', counter_number: order.number })}: entregado`, {
      duration: 1800,
    })
    void reload()
  }

  /** Vuelve a poner una venta que se descartó, si no se está armando otra. */
  const bringBack = (kept: CounterSale) => {
    if (saleRef.current.draft.lines.length > 0) {
      toast('Ya estás armando otra venta: terminala primero.')
      return
    }
    replace({ ...kept, id: newId() })
  }
  const dropped = (kept: CounterSale, words: string) =>
    toast(words, { duration: 7000, action: { label: 'Deshacer', onClick: () => bringBack(kept) } })

  /** «Vaciar»: lo que se está armando. Si ya estaba en la base sin cobrar, también se descarta ahí. */
  const clear = () => {
    const kept = sale
    reset()
    dropped(kept, 'Se vació la venta')
    if (kept.saved === null && !board.orders.some((order) => order.id === kept.id)) return
    void attempt(() => api.discard(kept.id)).then(() => reload())
  }

  const discard = async () => {
    const kept = sale
    const result = await attempt(() => api.discard(kept.id))
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    reset()
    leave()
    dropped(kept, 'Venta descartada')
    void reload()
  }

  const aside = () => {
    const title = charging ? placeTitle(charging.session) : 'La venta'
    reset()
    leave()
    toast(`${title}: queda en el mostrador`, { description: 'Sin cobrar y sin preparar.' })
    void reload()
  }

  const toggleStock = (item: MenuItem, soldOut: boolean) => {
    const set = (value: boolean) =>
      setMenu((m) => ({
        ...m,
        items: m.items.map((i) => (i.id === item.id ? { ...i, sold_out: value } : i)),
      }))
    set(soldOut)
    void attempt(() => api.stock(item.id, soldOut)).then((result) => {
      if (result.ok) {
        toast.success(soldOut ? `${item.name}: agotado por hoy` : `${item.name}: volvió a haber`)
        return
      }
      set(!soldOut)
      toast.error(result.message)
    })
  }

  const openPicker = () => {
    // Dentro del mismo toque: si no, el iPhone no abre el teclado.
    flushSync(() => setPickerOpen(true))
  }
  const closePicker = () => {
    setPickerOpen(false)
    addRef.current?.focus({ preventScroll: true })
  }
  // En la compu, derecho al buscador.
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al abrir la pantalla
  useEffect(() => {
    if (chargingId === null && window.matchMedia('(pointer: fine)').matches) {
      searchRef.current?.focus({ preventScroll: true })
    }
  }, [])

  // ── La cuenta, adentro ──
  const payActions = useMemo(
    () => (chargingId === null ? null : api.pay(chargingId)),
    [api, chargingId],
  )
  if (chargingId !== null) {
    const mine = chargingId === sale.id
    const host: CounterHost = {
      backLabel: mine ? 'Cambiar el pedido' : 'Volver al mostrador',
      onBack: leave,
      onAnother: leave,
      onClosed: () => {
        if (mine) reset()
        void reload()
      },
      // Solo la que todavía no salió a preparar se puede dejar a un lado o descartar.
      ...(mine ? { onAside: aside, onDiscard: () => void discard() } : {}),
    }
    if (!charging || !payActions) return <CounterLoading />
    return (
      <PayScreen
        key={chargingId}
        slug={slug}
        initial={charging}
        actions={payActions}
        timeZone={timeZone}
        place={place}
        branchSlug={board.branch.slug}
        canOpenShift={canOpenShift}
        account={account}
        counter={host}
      />
    )
  }

  const opened = board.orders.find((order) => order.id === openedId) ?? null
  const shelf = {
    orders: board.orders,
    nowMs: now,
    activeId: empty ? null : sale.id,
    onOpen: (order: CounterOrder) => void openOrder(order),
  }
  const askName =
    food && !sale.name ? (
      <button
        type="button"
        className="ctr-ask"
        onClick={() => setNaming(true)}
        data-testid="counter-ask-name"
      >
        <UserRound aria-hidden strokeWidth={2.4} />
        <span>
          <b>¿A nombre de quién?</b> Lleva comida: así lo llamás cuando esté.
        </span>
      </button>
    ) : null
  const twoPrices = due.regularCents > due.cents
  const chargeRow = (
    <div className="cmd-bar-row">
      <button
        type="button"
        className="cmd-go is-quiet"
        onClick={() => void submit('later')}
        disabled={empty || totals.blocked || busy !== null}
        data-testid="counter-later"
      >
        {busy === 'later' ? (
          <LoaderCircle className="ctr-spin" aria-hidden strokeWidth={2.6} />
        ) : (
          <Send aria-hidden strokeWidth={2.4} />
        )}
        Cobrar después
      </button>
      <button
        type="button"
        className="cmd-go"
        onClick={() => void submit('charge')}
        disabled={empty || totals.blocked || busy !== null}
        data-testid="counter-charge"
      >
        {busy === 'charge' ? (
          <LoaderCircle className="ctr-spin" aria-hidden strokeWidth={2.6} />
        ) : (
          <HandCoins aria-hidden strokeWidth={2.4} />
        )}
        Cobrar{empty ? '' : ` ${formatCentsShort(due.cents)}`}
      </button>
    </div>
  )

  return (
    <div
      className="cmd ctr"
      data-picker={pickerOpen ? 'open' : 'closed'}
      data-empty={empty ? '' : undefined}
      data-testid="counter-screen"
    >
      <PosTopbar account={account}>
        <Link href={mapHref} className="cmd-back" aria-label="Volver al salón">
          <ChevronLeft aria-hidden strokeWidth={2.4} />
        </Link>
        <h1 className="cmd-title">Mostrador</h1>
        {board.is_practice ? <span className="cmd-practice">Prueba</span> : null}
        <NamePill name={sale.name || null} onClick={() => setNaming(true)} />
        <span className="cmd-name" />
        <span className="pos-top-meta">
          {board.branch.short_name ?? board.branch.name} ·{' '}
          <b>{clockAt(new Date(now).toISOString(), timeZone)}</b>
        </span>
        <ApprovalsBell slug={slug} branchId={branchId} timeZone={timeZone} signal={approvalsTick} />
      </PosTopbar>

      <section className="cmd-main" aria-label="La venta">
        {offline ? (
          <p className="cmd-offline" role="status" data-testid="counter-offline">
            <WifiOff aria-hidden />
            Sin conexión. Podés ir cargando; para cobrar o mandar hace falta señal.
          </p>
        ) : null}

        <CounterShelf {...shelf} className="is-strip" />

        <div className="cmd-scroll">
          <div className="cmd-flow">
            {empty ? (
              <div className="cmd-empty ctr-empty" data-testid="counter-empty">
                <h2>Venta nueva</h2>
                <p>
                  Tocá lo que lleva y <b>Cobrar</b>. Al cobrar, el pedido sale solo a la barra y a
                  la cocina con su número.
                </p>
              </div>
            ) : (
              <DraftTicket
                totals={totals}
                number={1}
                title="Venta"
                head={
                  <button
                    type="button"
                    className="ctr-clear"
                    onClick={clear}
                    disabled={busy !== null}
                    data-testid="counter-clear"
                  >
                    <Trash2 aria-hidden strokeWidth={2.3} />
                    Vaciar
                  </button>
                }
                onEdit={builder.editLine}
                onPart={builder.editPart}
                onInc={(lineKey) => {
                  dispatch({ type: 'inc', lineKey })
                  buzz(8)
                }}
                onDec={(lineKey) => {
                  dispatch({ type: 'dec', lineKey })
                  buzz(6)
                }}
              >
                <div className="ctr-total" data-testid="counter-total">
                  {due.applied.map((promo) => (
                    <p key={promo.id} className="cmd-total is-promo">
                      <span>{promo.name}</span>
                      <i className="cmd-dots" aria-hidden />
                      <b>{formatCentsShort(-promo.cents)}</b>
                    </p>
                  ))}
                  <p className="cmd-total is-due">
                    <span>Total{twoPrices ? `, ${methodsWords(due.methods)}` : ''}</span>
                    <i className="cmd-dots" aria-hidden />
                    <b>{formatCentsShort(due.cents)}</b>
                  </p>
                  {twoPrices ? (
                    <p className="cmd-total is-other">
                      <span>Con otro medio</span>
                      <i className="cmd-dots" aria-hidden />
                      <b>{formatCentsShort(due.regularCents)}</b>
                    </p>
                  ) : null}
                  {askName}
                </div>
              </DraftTicket>
            )}

            {empty ? (
              <CounterRecents recent={board.recent} slug={slug} timeZone={timeZone} />
            ) : null}
          </div>
        </div>

        <div className="cmd-bar ctr-bar" data-primary={empty ? 'add' : 'send'}>
          {totals.blocked ? <BlockedNote by={totals.blocked_by} /> : null}
          {/* En el celular la carta tapa la venta: este botón la vuelve a abrir. Con ancho está al lado. */}
          <div className="cmd-bar-row ctr-add">
            <button
              ref={addRef}
              type="button"
              className={empty ? 'cmd-go' : 'cmd-util'}
              onClick={openPicker}
              data-testid="counter-add"
            >
              <Plus aria-hidden strokeWidth={2.6} />
              Agregar
            </button>
          </div>
          {chargeRow}
        </div>
      </section>

      <ProductPicker
        index={index}
        offHours={offHours}
        quantities={quantities}
        round={null}
        running={running}
        pours={NO_POURS}
        onCombo={builder.openCombo}
        onPour={builder.addPour}
        tableTitle="Venta"
        offline={offline}
        searchRef={searchRef}
        onAdd={builder.addItem}
        onDec={builder.decItem}
        onMenu={setStockItem}
        onRepeat={() => {}}
        onClose={closePicker}
        quickCount={QUICK_COUNT}
        quickTitle={board.popular.length > 0 ? 'Lo que más sale acá' : 'Lo que más sale ahora'}
        top={<CounterShelf {...shelf} className="is-picker" />}
        tray={
          empty ? null : (
            <div className="cmd-tray" data-testid="picker-tray">
              <button
                type="button"
                className="cmd-tray-sum"
                onClick={closePicker}
                aria-label={`Ver la venta: ${totals.units} ${totals.units === 1 ? 'producto' : 'productos'}, ${formatCentsShort(due.cents)}`}
                data-testid="picker-review"
              >
                <span className="cmd-badge cmd-bump" key={totals.units}>
                  {totals.units}
                </span>
                <span className="cmd-tray-text">
                  {[...totals.lines]
                    .reverse()
                    .map((l) => `${l.line.quantity} ${l.name}`)
                    .join(' · ')}
                </span>
                <b>{formatCentsShort(due.cents)}</b>
                <ChevronRight aria-hidden />
              </button>
              {totals.blocked ? <BlockedNote by={totals.blocked_by} /> : null}
              {askName}
              {chargeRow}
            </div>
          )
        }
      />

      {builder.sheets(null)}
      <NameSheet
        open={naming}
        title="Venta nueva"
        name={sale.name}
        onClose={() => setNaming(false)}
        onSave={setName}
      />
      <CounterOrderSheet
        order={opened}
        slug={slug}
        branchSlug={board.branch.slug}
        nowMs={now}
        busy={busy !== null}
        onClose={() => setOpenedId(null)}
        onCharge={(order) => void chargeSent(order)}
        onDeliver={(order) => void deliver(order)}
      />
      <StockSheet item={stockItem} onClose={() => setStockItem(null)} onToggle={toggleStock} />
      {/* Lo que haya quedado sin enviar de alguna mesa sale desde acá también. */}
      <PosOutboxRunner slug={slug} />
    </div>
  )
}

/** Un instante, al volver a una venta que hay que leer: la misma pantalla, en silueta. */
function CounterLoading() {
  return (
    <div className="pay pay-skeleton" data-slot="skeleton" aria-busy="true">
      <PosTopbar>
        <span className="pay-back" aria-hidden>
          <ChevronLeft strokeWidth={2.4} />
        </span>
        <span className="pay-title">Mostrador</span>
        <span className="sr-only">Abriendo la cuenta…</span>
      </PosTopbar>
    </div>
  )
}
