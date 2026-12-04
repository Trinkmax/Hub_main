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
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { ApprovalsBell } from '@/components/pos/approvals/approvals-bell'
import { type CounterHost, PayScreen } from '@/components/pos/pay/pay-screen'
import { attempt, type Failure } from '@/components/pos/pay/pay-types'
import { PosTopbar } from '@/components/pos/ui/pos-topbar'
import { useHoldReload } from '@/components/shell/hold-reload'
import { formatCentsShort } from '@/lib/money/format'
import type { ActionResult } from '@/lib/pos/actions'
import type { Bill } from '@/lib/pos/cash/types'
import { counterPicks } from '@/lib/pos/counter/board'
import {
  type CounterSale,
  cleanCounterName,
  type DeviceSale,
  saleKey,
  sameOrder,
  savedAs,
} from '@/lib/pos/counter/draft'
import {
  comboDiscounts,
  counterPromos,
  draftDiscounts,
  hasFood,
  isEditable,
  remoteFromBill,
  remoteFromDetail,
  type SaleSync,
  syncSale,
} from '@/lib/pos/counter/sale'
import type { CounterBoard, CounterOrder } from '@/lib/pos/counter/types'
import { freshKey, keepFreshest } from '@/lib/pos/freshest'
import {
  type CartAction,
  cartReducer,
  priceDraft,
  quantityByItem,
  toOrderLines,
} from '@/lib/pos/order/cart'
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
import { useCharging } from './use-charging'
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
 *   · Desde que existe manda lo que hay allá: al volver de la cuenta, o al abrir con una a medio armar, se la pone como
 *     quedó (`syncSale`). Lo de un cliente nunca se le suma al que sigue.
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
/** Algo está viajando. Mientras tanto no se toca lo que se está armando: lo que se agregue no iría en lo que ya salió. */
type Busy = How | 'open' | 'deliver' | 'discard' | 'sync'
type Placed = { ok: true; sale: CounterSale; bill: Bill } | Failure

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
  const [busy, setBusy] = useState<Busy | null>(null)
  const [naming, setNaming] = useState(false)
  const [openedId, setOpenedId] = useState<string | null>(initialOpenId)
  const [stockItem, setStockItem] = useState<MenuItem | null>(null)
  const [approvalsTick, setApprovalsTick] = useState(0)
  const locked = busy !== null
  // El candado vale desde el toque, no desde que se vuelve a dibujar: dos toques seguidos mandan una vez.
  const flying = useRef(false)
  const begin = (what: Busy): boolean => {
    if (flying.current) return false
    flying.current = true
    setBusy(what)
    return true
  }
  const end = () => {
    flying.current = false
    setBusy(null)
  }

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
  // Con la cuenta abierta no se lee lo del mostrador: no se ve, y las acciones van de a una (un cobro esperaría atrás).
  const chargingNow = useRef(false)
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
    if (!chargingNow.current) poke()
  })
  // Red de seguridad: si un aviso en vivo se pierde, igual se pone al día.
  useVisibleInterval(() => {
    if (!chargingNow.current) reload()
  }, safetyNetMs(live))
  // Al entrar, leer YA: la página puede venir de la copia que guarda el navegador.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar al mostrador
  useEffect(() => {
    void reload()
  }, [freshBoard])

  const online = useOnline()
  const offline = !online || live === 'offline'
  const now = useNow(board.now)

  // ── La venta que se está armando ──
  const {
    sale,
    restored,
    dispatch: edit,
    setName,
    load,
    reset,
    forget,
  } = useCounterSale(slug, branchId)
  const saleRef = useRef(sale)
  useEffect(() => {
    saleRef.current = sale
  })
  const draft = sale.draft
  const apply = (sync: SaleSync, at: number) => {
    if (sync.kind === 'drop') reset()
    else load(sync.sale, sync.saved, at)
  }

  // ── Cobrar, sin cambiar de pantalla ──
  const charging = useCharging(branchQuery, initialBill, (left, last, next) => {
    void reload()
    // En la cuenta se le pudo dar de baja algo, ponerle un nombre o cobrarla: acá queda igual que allá.
    const local = saleRef.current
    if (last && local.id === left) apply(syncSale(local, remoteFromBill(last, newId)), local.at)
    if (next !== null) return
    setPickerOpen(true)
    // En la compu se sigue escribiendo; en un celular abriría el teclado encima de los productos.
    if (window.matchMedia('(pointer: fine)').matches) {
      window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 60)
    }
  })
  const chargingId = charging.id
  useEffect(() => {
    chargingNow.current = chargingId !== null
  }, [chargingId])
  const { open: openBill, close: closeBill, track } = charging
  const onBill = useCallback(
    (bill: Bill) => {
      track(bill)
      // Se cobró (acá o en otro lado) o la descartaron: la que sigue arranca de cero, pase lo que pase con esta pantalla.
      if (bill.session.status !== 'open' && saleRef.current.id === bill.session.id) reset()
    },
    [track, reset],
  )
  // Se llegó con la dirección de una venta que todavía no se leyó (adelante y atrás del navegador).
  const unread = chargingId !== null && charging.bill === null ? chargingId : null
  useEffect(() => {
    if (unread === null) return
    let stale = false
    void attempt(() => api.bill(unread)).then((result) => {
      if (stale) return
      if (result.ok) openBill(result.data)
      else {
        toast.error(result.message)
        closeBill()
      }
    })
    return () => {
      stale = true
    }
  }, [api, unread, openBill, closeBill])

  // Se vino a ver una venta: la dirección vuelve a ser la del mostrador, así recargar no la abre otra vez.
  const pathname = usePathname()
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar
  useEffect(() => {
    if (initialOpenId) window.history.replaceState(null, '', `${pathname}${branchQuery}`)
  }, [])

  // Lo que volvió del dispositivo pudo cobrarse, mandarse o cambiar desde otro lado: se mira antes de seguir.
  const doubt = useRef<string | null>(null)
  const reconcile = async (): Promise<DeviceSale | 'changed' | 'failed'> => {
    const local = saleRef.current
    if (!begin('sync')) return 'failed'
    const detail = await attempt(() => api.detail(local.id))
    end()
    if (saleRef.current.id !== local.id) return 'changed'
    if (!detail.ok && detail.code !== 'session_not_found') {
      doubt.current = local.id
      return 'failed'
    }
    doubt.current = null
    const paid = (board.orders.find((order) => order.id === local.id)?.bill?.paid_cents ?? 0) > 0
    const sync = syncSale(local, detail.ok ? remoteFromDetail(detail.data, paid, newId) : null)
    apply(sync, local.at)
    if (sync.kind === 'drop') return 'changed'
    if (!sync.changed) return { ...sync.sale, saved: sync.saved, at: local.at }
    toast('La venta cambió desde otro lado', { description: 'Acá está como quedó.' })
    return 'changed'
  }
  const checked = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al recuperar lo que había quedado
  useEffect(() => {
    if (!restored || checked.current) return
    checked.current = true
    if (saleRef.current.draft.lines.length > 0) void reconcile()
  }, [restored])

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

  const dispatch = (action: CartAction) => {
    if (flying.current) return
    // Sacar lo último es vaciarla: lo que siga es otra venta, sin el nombre ni los descuentos de esta.
    if (draft.lines.length > 0 && cartReducer(draft, action).lines.length === 0) void drop(true)
    else edit(action)
  }
  const builder = useOrderBuilder<How>({
    draft,
    dispatch,
    menu: shelfMenu,
    index,
    running,
    pours: NO_POURS,
    closed: locked,
    onResume: (how, alone) => void submit(how, alone),
  })

  // Con algo cargado, a medio cobrar o viajando, la pantalla no se recarga sola por una versión nueva.
  useHoldReload(!empty || chargingId !== null || locked)

  // ── Mandar ──
  /** Manda la venta (o la rehace). Si la que tenía ese id ya no existe, sale con uno nuevo. */
  const send = async (of: CounterSale, fire: boolean): Promise<Placed> => {
    const go = (one: CounterSale) =>
      attempt(() =>
        api.order({
          saleId: one.id,
          items: toOrderLines(one.draft),
          name: one.name || null,
          fire,
          idempotencyKey: saleKey(one, fire),
        }),
      )
    let one = of
    let result = await go(one)
    if (!result.ok && result.code === 'counter_gone') {
      one = { ...of, id: newId() }
      // Antes de mandarla: si la respuesta se pierde, el que reintenta es este id y no otro más.
      load(one)
      result = await go(one)
    }
    return result.ok ? { ok: true, sale: one, bill: result.data.bill } : result
  }
  const syncName = async (of: DeviceSale): Promise<ActionResult> => {
    const name = cleanCounterName(of.name)
    return of.saved === null || of.saved.name === name
      ? { ok: true }
      : attempt(() => api.rename(of.id, name))
  }
  /** Que la base tenga la venta tal como se ve. Si ya la tiene no se manda de nuevo: rehacerla le saca los descuentos. */
  const ensure = async (of: DeviceSale): Promise<Placed> => {
    if (!sameOrder(of)) return send(of, false)
    const named = await syncName(of)
    if (!named.ok && named.code !== 'session_not_open') return named
    const bill = await attempt(() => api.bill(of.id))
    if (!bill.ok) return bill
    // La descartaron, o la descartó el tiempo: nace otra con lo mismo. Si ya está cobrada (la respuesta se perdió, o la
    // cobraron desde otro lado) se abre así: con su número y el vuelto.
    return bill.data.session.status === 'abandoned'
      ? send(of, false)
      : { ok: true, sale: of, bill: bill.data }
  }
  /** «Cobrar después»: sale a preparar, sin rehacerla si ya está guardada. */
  const sendNow = async (
    of: DeviceSale,
  ): Promise<{ ok: true; id: string; number: number | null } | Failure> => {
    if (sameOrder(of)) {
      const named = await syncName(of)
      if (!named.ok && named.code !== 'session_not_open') return named
      const fired = await attempt(() => api.fire(of.id))
      if (fired.ok) return { ok: true, id: of.id, number: fired.data.number }
      if (fired.code !== 'counter_gone') return fired
    }
    const placed = await send(of, true)
    return placed.ok
      ? { ok: true, id: placed.sale.id, number: placed.bill.session.counter_number ?? null }
      : placed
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
    if (flying.current || empty || totals.blocked) return
    // Un 2x1 al que le falta algo: se pregunta y se sigue al contestar.
    if (!builder.settled(how, alone)) return
    // Quedó sin saberse cómo está en la base: primero eso. Si cambió, que se vea antes de cobrarla.
    let of: DeviceSale = sale
    if (doubt.current === sale.id) {
      const known = await reconcile()
      if (known === 'failed') toast.error('No hay señal: no se pudo mirar cómo quedó la venta.')
      if (typeof known === 'string') return
      of = known
    }
    if (!begin(how)) return
    if (how === 'charge') {
      const placed = await ensure(of)
      end()
      if (!placed.ok) {
        failed(placed)
        return
      }
      buzz(10)
      load(placed.sale, savedAs(placed.sale), of.at)
      openBill(placed.bill)
      return
    }
    const sent = await sendNow(of)
    end()
    if (!sent.ok) {
      failed(sent)
      return
    }
    forget(sent.id)
    if (!charging.isMounted()) return
    buzz([12, 30, 12])
    reset()
    toast.success(
      `${placeTitle({ kind: 'quick', counter_number: sent.number })}: salió a preparar`,
      { description: 'Queda en el mostrador, sin cobrar.' },
    )
    void reload()
  }

  // ── Las que hay en el mostrador ──
  /** Lo que hay a medio armar no se pierde al atender otra: queda en el mostrador, sin cobrar. */
  const park = async (): Promise<boolean> => {
    const of = saleRef.current
    if (of.draft.lines.length === 0) return true
    if (sameOrder(of) && of.saved?.name === cleanCounterName(of.name)) return true
    if (totals.blocked) {
      toast.error('Primero terminá (o vaciá) la venta que estás armando.')
      return false
    }
    const placed = await ensure(of)
    if (!placed.ok) failed(placed)
    return placed.ok
  }

  const openOrder = async (order: CounterOrder) => {
    // La que ya salió a preparar: qué lleva y qué se puede hacer.
    if (order.sent) {
      setOpenedId(order.id)
      return
    }
    if (!begin('open')) return
    const [detail, bill] = await Promise.all([
      attempt(() => api.detail(order.id)),
      attempt(() => api.bill(order.id)),
    ])
    if (!detail.ok || !bill.ok) {
      end()
      toast.error(!detail.ok ? detail.message : !bill.ok ? bill.message : '')
      void reload()
      return
    }
    const paid = bill.data.payments.some((payment) => payment.status === 'ok')
    const remote = remoteFromDetail(detail.data, paid, newId)
    // Con algo cobrado ya no se cambia: se la termina de cobrar, y lo que se estaba armando sigue acá.
    if (isEditable(remote)) {
      if (!(await park())) {
        end()
        return
      }
      load(remote.sale, savedAs(remote.sale))
    }
    end()
    openBill(bill.data)
  }

  const chargeSent = async (order: CounterOrder) => {
    if (!begin('open')) return
    const next = await attempt(() => api.bill(order.id))
    end()
    if (!next.ok) {
      toast.error(next.message)
      return
    }
    setOpenedId(null)
    openBill(next.data)
  }

  const deliver = async (order: CounterOrder) => {
    if (!begin('deliver')) return
    const result = await attempt(() => api.deliver(order.id))
    end()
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

  // ── Dejarla ──
  /** Se sacó: se puede traer de vuelta, si no se está armando otra. La que existía en la base no vuelve: nace otra igual. */
  const dropped = (kept: CounterSale, existed: boolean) =>
    toast(existed ? 'Venta descartada' : 'Se vació la venta', {
      duration: 7000,
      action: {
        label: 'Deshacer',
        onClick: () => {
          if (saleRef.current.draft.lines.length > 0) {
            toast('Ya estás armando otra venta: terminala primero.')
            return
          }
          load({ ...kept, id: existed ? newId() : kept.id })
        },
      },
    })

  /** Sacar la que se está armando. Si existe en la base, también allá; si allá no se puede, queda como está. */
  const drop = async (quiet = false) => {
    if (flying.current) return
    const kept = sale
    const existed = kept.saved !== null || board.orders.some((order) => order.id === kept.id)
    if (existed) {
      begin('discard')
      const result = await attempt(() => api.discard(kept.id))
      end()
      if (!result.ok && result.code !== 'session_not_found') {
        failed(result)
        return
      }
      void reload()
    }
    reset()
    if (existed || !quiet) dropped(kept, existed)
  }

  /** «No la llevan», desde la cuenta. */
  const discardCharging = async () => {
    const last = charging.last()
    const local = saleRef.current
    if (!begin('discard')) return
    const result = await attempt(() => api.discard(local.id))
    end()
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    // Para «Deshacer», como había quedado en la cuenta.
    const kept = last?.session.id === local.id ? remoteFromBill(last, newId).sale : local
    if (saleRef.current.id === local.id) reset()
    closeBill()
    dropped(kept, true)
  }

  const aside = () => {
    const title = charging.bill ? placeTitle(charging.bill.session) : 'La venta'
    reset()
    closeBill()
    toast(`${title}: queda en el mostrador`, { description: 'Sin cobrar y sin preparar.' })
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
    const host: CounterHost = {
      editable: chargingId === sale.id,
      onBack: closeBill,
      onAnother: closeBill,
      onBill,
      onGone: () => {
        if (saleRef.current.id === chargingId) reset()
        closeBill()
      },
      onAside: aside,
      onDiscard: () => void discardCharging(),
      busy: locked,
    }
    if (!charging.bill || !payActions) return <CounterLoading />
    return (
      <PayScreen
        key={chargingId}
        slug={slug}
        initial={charging.bill}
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
        disabled={locked}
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
        disabled={empty || totals.blocked || locked}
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
        disabled={empty || totals.blocked || locked}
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
      data-busy={locked ? '' : undefined}
      data-testid="counter-screen"
    >
      <PosTopbar account={account}>
        <Link href={mapHref} className="cmd-back" aria-label="Volver al salón">
          <ChevronLeft aria-hidden strokeWidth={2.4} />
        </Link>
        <h1 className="cmd-title is-counter">Mostrador</h1>
        {board.is_practice ? <span className="cmd-practice">Prueba</span> : null}
        <NamePill name={sale.name || null} onClick={() => setNaming(true)} disabled={locked} />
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
                    onClick={() => void drop()}
                    disabled={locked}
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
        offlineWords="Podés ir cargando; para cobrar o mandar hace falta señal."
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
        busy={locked}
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
