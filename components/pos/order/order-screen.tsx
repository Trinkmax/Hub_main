'use client'

import { ChevronLeft, ChevronRight, DoorOpen, WifiOff } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { printJob } from '@/components/pos/print/print-frame'
import { readPrinter } from '@/components/pos/print/use-printer'
import { PosTopbar } from '@/components/pos/ui/pos-topbar'
import { useHoldReload } from '@/components/shell/hold-reload'
import { formatCentsShort } from '@/lib/money/format'
import {
  fireTicket,
  markServed,
  refreshMenu,
  refreshSession,
  releaseTable,
  requestBill,
  setStockout,
  updateTable,
} from '@/lib/pos/actions'
import { freshKey, keepFreshest } from '@/lib/pos/freshest'
import {
  cartReducer,
  type DraftLine,
  MAX_LINES,
  priceDraft,
  quantityByItem,
} from '@/lib/pos/order/cart'
import { clockAt, minutesSince } from '@/lib/pos/order/clock'
import { buildMenuIndex, needsChoice, offHoursItems } from '@/lib/pos/order/menu-index'
import { entryStatus, entryTotalCents, makeEntry, type OutboxEntry } from '@/lib/pos/order/outbox'
import { pickRepeatRound } from '@/lib/pos/order/repeat-round'
import {
  applyOverlay,
  barPrimary,
  NO_OVERLAY,
  newlyReady,
  nextCourse,
  type Overlay,
  summarizeSession,
  tandaNumbers,
  ticketDisplay,
} from '@/lib/pos/order/tickets'
import { comandaDoc } from '@/lib/pos/print/comanda'
import { reprintCard } from '@/lib/pos/print/station'
import type { MenuItem, PosMenu, SessionDetail, SessionItem } from '@/lib/pos/types'
import { safetyNetMs, usePosPoke } from '@/lib/pos/use-poke'
import type { ComboPick } from '@/lib/promos/combo'
import { openPairs, type PairGap } from '@/lib/promos/pairs'
import { type ComboOffer, runningPromos } from '@/lib/promos/running'
import { type FreePour, freePours, pourFor, tableTotals, ticketRows } from '@/lib/promos/session'
import { parsePromos } from '@/lib/promos/types'
import { useDebouncedRefresh } from '@/lib/realtime/use-debounced-refresh'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { ActionBar, BlockedNote, SendRow } from './action-bar'
import { buzz } from './haptics'
import { InfoStrip, ServiceAlerts } from './info-strip'
import { LineSheet, type LineTarget, REASON_SOLD_OUT } from './line-sheet'
import { type OptionsChoice, OptionsSheet, type OptionsTarget } from './options-sheet'
import { newId } from './order-storage'
import { PosOutboxRunner } from './outbox-runner'
import { PairSheet } from './pair-sheet'
import { PartySheet } from './party-sheet'
import { ProductPicker } from './product-picker'
import { PourButton, TableTotal } from './promo-bits'
import { PourAskSheet, PromoSheet } from './promo-sheet'
import { StockSheet } from './stock-sheet'
import { DraftTicket, PendingTicket, SentTicket } from './ticket-card'
import { useLocalOrder } from './use-local-order'
import { useNow } from './use-now'
import { useOnline } from './use-online'
import './order.css'
import '../ui/pos-toast.css'

/**
 * La comanda de una mesa: la pantalla del mozo parado al lado, con el celular en una mano.
 *
 * Arriba, la mesa en una fila. En el medio, las tandas como comandas de papel, en el orden en que
 * se pidieron, y al final la que se está armando. Abajo, un solo botón que manda. La carta se abre
 * encima (en el celular) o vive al lado (con ancho).
 *
 * Todo responde al toque: lo que el mozo hace se ve ya y el servidor lo confirma después. Un pedido
 * no se pierde nunca: se guarda en el celular y se manda solo cuando vuelve la señal.
 */

type Props = {
  slug: string
  initial: SessionDetail
  initialMenu: PosMenu
  timeZone: string
  /** Mesa recién abierta o sin pedido: derecho a cargar. */
  startAdding: boolean
  /** Puede cargar las promos que son solo de quien tiene la caja (docs/features/promos.md). */
  canCash?: boolean
  /** La sucursal de la mesa, para volver al mapa parado en ella («Cambiar de mesa»). */
  branchSlug?: string | null
  /** El botón de la cuenta de quien trabaja, armado en la página. */
  account?: React.ReactNode
}

type Echo = { entry: OutboxEntry; ticketId: string }
type Failure = { ok: false; message: string; code: string }
const NO_MARKS: ReadonlySet<string> = new Set()
const NO_SIGNAL: Failure = {
  ok: false,
  message: 'No hay señal: no se guardó. Probá de nuevo cuando vuelva.',
  code: 'network',
}

/** «Mesa 12». Lo que no es una mesa del salón se llama por lo que es. */
function tableTitle(detail: SessionDetail): string {
  if (detail.table) return `Mesa ${detail.table.label}`
  return detail.session.kind === 'delivery' ? 'Delivery' : 'Venta rápida'
}

/**
 * Una lectura por vez. Si piden otra mientras una viaja, se hace una más al terminar (una sola): así
 * lo que se muestra nunca es más viejo que el último pedido de leer.
 */
function useCoalesced(task: () => Promise<boolean>): () => Promise<boolean> {
  const latest = useRef(task)
  useEffect(() => {
    latest.current = task
  })
  const running = useRef<Promise<boolean> | null>(null)
  const queued = useRef<Promise<boolean> | null>(null)
  return useCallback(() => {
    const start = (): Promise<boolean> => {
      const run = latest.current().finally(() => {
        if (running.current === run) running.current = null
      })
      running.current = run
      return run
    }
    if (!running.current) return start()
    if (!queued.current) {
      const after = () => {
        queued.current = null
        return start()
      }
      queued.current = running.current.then(after, after)
    }
    return queued.current
  }, [])
}

export function OrderScreen({
  slug,
  initial,
  initialMenu,
  timeZone,
  startAdding,
  canCash = false,
  branchSlug = null,
  account,
}: Props) {
  const router = useRouter()
  const sessionId = initial.session.id
  const branchId = initial.session.branch_id
  // Al salón de ESTA mesa: un dispositivo que estaba mirando la otra sucursal no cae en la otra.
  const mapHref = `/${slug}/salon/mapa${branchSlug ? `?sucursal=${encodeURIComponent(branchSlug)}` : ''}`

  // Nunca más viejo que lo último que vio esta pestaña (la copia guardada del navegador, al volver, sí lo es).
  const freshSession = freshKey.session(initial.session.id)
  const [server, setServer] = useState(() => keepFreshest(freshSession, initial))
  const [menu, setMenu] = useState(initialMenu)
  const [overlay, setOverlay] = useState<Overlay>(NO_OVERLAY)
  const [pickerOpen, setPickerOpen] = useState(startAdding)
  const [echoes, setEchoes] = useState<Echo[]>([])
  const [options, setOptions] = useState<OptionsTarget | null>(null)
  const [combo, setCombo] = useState<ComboOffer | null>(null)
  const [pourAsk, setPourAsk] = useState<{ pour: FreePour; item: MenuItem } | null>(null)
  // Un 2x1 al que le falta algo: con qué se completa. `sending` = se preguntó al enviar (docs/features/promos.md).
  const [pairAsk, setPairAsk] = useState<{ gap: PairGap; sending: 'fire' | 'hold' | null } | null>(
    null,
  )
  const [pairsAlone, setPairsAlone] = useState<{ key: string | null; marks: ReadonlySet<string> }>({
    key: null,
    marks: NO_MARKS,
  })
  const [lineTarget, setLineTarget] = useState<LineTarget | null>(null)
  const [partyOpen, setPartyOpen] = useState(false)
  const [stockItem, setStockItem] = useState<MenuItem | null>(null)
  const [billBusy, setBillBusy] = useState(false)
  const [firing, setFiring] = useState<string[]>([])
  const [alive, setAlive] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const [endTick, setEndTick] = useState(0)

  // Si la página se vuelve a leer entera (al volver a la app), manda lo nuevo.
  useEffect(() => setServer(keepFreshest(freshSession, initial)), [freshSession, initial])
  useEffect(() => setMenu(initialMenu), [initialMenu])
  useEffect(() => setAlive(true), [])

  // ── Lecturas ──
  const reloadSession = useCoalesced(async () => {
    try {
      const result = await refreshSession(slug, sessionId)
      if (!result.ok) return false
      setServer(keepFreshest(freshSession, result.data))
      return true
    } catch {
      return false
    }
  })
  const reloadMenu = useCoalesced(async () => {
    try {
      const result = await refreshMenu(slug, branchId)
      if (!result.ok) return false
      setMenu(result.data)
      return true
    } catch {
      return false
    }
  })
  const reloadSessionSoon = useDebouncedRefresh(() => void reloadSession(), 250)
  const reloadMenuSoon = useDebouncedRefresh(() => void reloadMenu(), 250)

  const live = usePosPoke(branchId, (what, pokedSession) => {
    if (what === 'invoice') return
    if (what === 'menu') {
      reloadMenuSoon()
      return
    }
    if (pokedSession === sessionId) reloadSessionSoon()
    else if (pokedSession === null) {
      // Volvió el canal: lo que pasó mientras estuvo caído no se reenvía, así que se lee todo.
      reloadSessionSoon()
      reloadMenuSoon()
    }
  })
  // Red de seguridad: si un aviso en vivo se pierde, igual se pone al día.
  useVisibleInterval(() => void reloadSession(), safetyNetMs(live))
  // Al entrar, leer YA: la página puede venir de la copia que guarda el navegador (al volver del mapa o con
  // «atrás»), con lo de hace un rato. Sin esto, lo recién servido volvía a aparecer durante 20 s.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar a la mesa
  useEffect(() => {
    void reloadSession()
  }, [freshSession])

  const online = useOnline()
  const offline = !online || live === 'offline'

  // ── Lo que no llegó al servidor ──
  const local = useLocalOrder({
    slug,
    sessionId,
    label: tableTitle(initial),
    online,
    onSent: (entry, sent) => {
      // La tanda ya está en el servidor: queda a la vista hasta que la lectura nueva la traiga.
      setEchoes((list) => [
        ...list.filter((e) => e.entry.key !== entry.key),
        { entry, ticketId: sent.ticketId },
      ])
      void reloadSession().then((ok) => {
        if (ok) setEchoes((list) => list.filter((e) => e.entry.key !== entry.key))
      })
    },
    onRejected: (_entry, message) => {
      toast.error(message, {
        description: 'La tanda volvió al borrador: corregila y mandala de nuevo.',
        duration: 9000,
      })
      void reloadMenu()
      void reloadSession()
    },
  })
  const { draft, dispatch, outbox } = local
  // Con cosas cargadas sin enviar (o una tanda viajando) la pantalla no se recarga sola por una versión
  // nueva: lo cargado está guardado en el celular y no se perdería, pero a nadie le gusta que la pantalla
  // parpadee con el cliente dictando. Se pone al día al volver al salón.
  useHoldReload(draft.lines.length > 0 || local.flying !== null)

  // ── Lo que se ve ──
  const now = useNow(server.now)
  const view = useMemo(
    () => applyOverlay(server, overlay, new Date(now).toISOString()),
    [server, overlay, now],
  )
  const index = useMemo(() => buildMenuIndex(menu), [menu])
  // Lo que la carta no muestra a esta hora (un rubro con horario fuera de su franja). Se mira de a
  // minutos, con la hora del bar: el reloj de la pantalla avanza cada 15 s y no hace falta más.
  const minute = Math.floor(now / 60_000)
  const offHours = useMemo(
    () => offHoursItems(index, minute * 60_000, timeZone),
    [index, minute, timeZone],
  )
  const totals = useMemo(() => priceDraft(draft, index), [draft, index])
  const quantities = useMemo(() => quantityByItem(draft), [draft])
  const summary = useMemo(() => summarizeSession(view.tickets), [view.tickets])
  // ── Promos (docs/features/promos.md) ──
  // Las que corren ahora: se miran de a minutos, como los horarios de la carta.
  const running = useMemo(
    () => runningPromos(index.promos.values(), menu, minute * 60_000, timeZone, canCash),
    [index.promos, menu, minute, timeZone, canCash],
  )
  // Las que ya tiene la mesa, aunque no corran más: valen hasta que se va.
  const tablePromos = useMemo(
    () => new Map(parsePromos(view.promos).map((promo) => [promo.id, promo])),
    [view.promos],
  )
  const promoOffs = useMemo(() => view.promo_discounts ?? [], [view.promo_discounts])
  // Con lo que está sin enviar y lo que está viajando: las vueltas se cuentan apenas se tocan.
  const pours = useMemo(
    () =>
      freePours(view.tickets, tablePromos, menu, [
        ...draft.lines,
        ...outbox.flatMap((entry) => entry.lines),
      ]),
    [view.tickets, tablePromos, menu, draft.lines, outbox],
  )
  const shownPours = pours.map((pour) => ({
    pour,
    itemName: index.items.get(pour.lastItemId)?.name ?? pour.label,
    unsent: draft.lines.reduce(
      (sum, line) =>
        line.refill?.promo_id === pour.promoId && pour.itemIds.includes(line.menu_item_id)
          ? sum + line.quantity
          : sum,
      0,
    ),
  }))
  const round = useMemo(
    () => pickRepeatRound(view.tickets, index, pours),
    [view.tickets, index, pours],
  )

  const { session, table } = view
  const closed = session.status !== 'open'
  const title = tableTitle(view)
  const customerName = view.customer
    ? `${view.customer.first_name} ${view.customer.last_name}`.trim()
    : null
  const name = session.alias || view.reservation?.name || customerName || null

  // Las confirmadas que la lectura todavía no trajo, y después las que están viajando.
  const confirmed = echoes.filter((e) => !view.tickets.some((t) => t.id === e.ticketId))
  const pending = [...confirmed.map((e) => e.entry), ...outbox]
  const pendingCourses = pending.map((e) => e.course)
  const numbers = tandaNumbers([...view.tickets.map((t) => t.course), ...pendingCourses])
  const draftNumber = (numbers[numbers.length - 1] ?? 0) + 1
  const course = nextCourse(view.tickets, pendingCourses)
  const primary = closed ? ({ kind: 'add' } as const) : barPrimary(totals.units, summary)
  const fireNumber =
    primary.kind === 'fire'
      ? (numbers[view.tickets.findIndex((t) => t.id === primary.ticketId)] ?? null)
      : null
  const empty = !summary.hasOrders && pending.length === 0 && totals.units === 0
  // Lo que ya se mandó (aunque el servidor todavía no lo haya sumado). Lo sin enviar va aparte.
  const pendingCents = pending.reduce((sum, e) => sum + entryTotalCents(e), 0)

  // ── Comida lista: vibra y avisa (solo lo que pasó a listo con la pantalla abierta) ──
  const readySeen = useRef<Set<string> | null>(null)
  useEffect(() => {
    const ready = summarizeSession(server.tickets).readyItemIds
    if (readySeen.current !== null && newlyReady(readySeen.current, server.tickets).length > 0) {
      buzz([60, 40, 60])
      toast.success(`${title}: para retirar`)
    }
    readySeen.current = new Set(ready)
  }, [server, title])

  // ── Ir al final de la comanda (donde está lo último) ──
  useLayoutEffect(() => {
    if (endTick === 0) return
    const scroller = scrollRef.current
    scroller?.scrollTo({ top: scroller.scrollHeight })
  }, [endTick])
  const toEnd = () => setEndTick((n) => n + 1)
  /** Lo listo puede haber quedado arriba, fuera de la vista: ir a esa tanda. */
  const showReady = () => {
    const ticket = scrollRef.current?.querySelector(
      '[data-stage="ready"], [data-stage="partly_ready"]',
    )
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ticket?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
  }

  // ── Acciones que se ven ya y el servidor confirma después ──
  const optimistic = async (
    apply: (o: Overlay) => Overlay,
    undo: (o: Overlay) => Overlay,
    call: () => Promise<{ ok: true } | Failure>,
  ): Promise<boolean> => {
    setOverlay(apply)
    let result: { ok: true } | Failure
    try {
      result = await call()
    } catch {
      result = NO_SIGNAL
    }
    // Primero la lectura nueva, después se saca lo provisorio: así no parpadea.
    if (result.ok) await reloadSession()
    setOverlay(undo)
    if (!result.ok) toast.error(result.message)
    return result.ok
  }

  const serve = (itemIds: string[], call: () => Promise<{ ok: true } | Failure>) => {
    if (itemIds.length === 0) return
    buzz(12)
    void optimistic(
      (o) => ({ ...o, served: [...o.served, ...itemIds] }),
      (o) => ({ ...o, served: o.served.filter((id) => !itemIds.includes(id)) }),
      call,
    )
  }
  const serveReady = () =>
    serve(summary.readyItemIds, () => markServed(slug, { sessionId, onlyReady: true }))
  const serveLine = (item: SessionItem) =>
    serve([item.id], () => markServed(slug, { sessionId, itemIds: [item.id], onlyReady: false }))

  /** Otra copia de la comanda de una tanda, por la comandera de esta compu. */
  const reprint = async (ticketId: string) => {
    const card = reprintCard(view, ticketId)
    if (!card) {
      toast('Esa tanda no tiene nada para imprimir')
      return
    }
    try {
      await printJob({
        paper: readPrinter(branchId).paper,
        docs: [comandaDoc(card, { branch: '', timeZone, stationLabel: null, reprint: true })],
      })
    } catch {
      toast.error('No se pudo mandar a la impresora', {
        description: 'Fijate que esté prendida y con papel.',
      })
    }
  }

  const fire = (ticketId: string) => {
    if (firing.includes(ticketId)) return
    buzz([12, 30, 12])
    setFiring((list) => [...list, ticketId])
    void optimistic(
      (o) => ({ ...o, fired: [...o.fired, ticketId] }),
      (o) => ({ ...o, fired: o.fired.filter((id) => id !== ticketId) }),
      () => fireTicket(slug, ticketId),
    ).finally(() => setFiring((list) => list.filter((id) => id !== ticketId)))
  }

  /**
   * «Cuenta» es un toque: la mesa pasa a «pidió la cuenta» (se ve en el mapa) y se abre la cuenta
   * para cobrar. Si ya la habían pedido, solo se abre. Deshacerlo («todavía no la pidieron») está
   * del otro lado, en la cuenta.
   */
  const openBill = async () => {
    if (billBusy) return
    const billHref = `/${slug}/salon/mesa/${sessionId}/cuenta`
    if (session.bill_requested_at === null) {
      buzz(10)
      setBillBusy(true)
      setOverlay((o) => ({ ...o, bill: true }))
      let result: { ok: true } | Failure
      try {
        result = await requestBill(slug, sessionId, true)
      } catch {
        result = NO_SIGNAL
      }
      setBillBusy(false)
      if (!result.ok) {
        setOverlay((o) => ({ ...o, bill: null }))
        toast.error(result.message)
        return
      }
    }
    router.push(billHref)
  }

  const saveParty = (change: { partySize?: number; alias?: string }) => {
    void optimistic(
      (o) => ({
        ...o,
        partySize: change.partySize ?? o.partySize,
        ...(change.alias === undefined ? {} : { alias: change.alias || null }),
      }),
      (o) => ({ served: o.served, fired: o.fired, bill: o.bill, partySize: null }),
      () => updateTable(slug, { sessionId, ...change }),
    )
  }

  // Una mesa que se abrió por error: si no tiene nada vivo cargado se puede liberar. Que no tenga
  // cobros lo mira la base.
  const nothingLoaded = server.tickets.every((ticket) =>
    ticket.items.every((item) => item.cancelled_at !== null),
  )
  const release = () => {
    void (async () => {
      let result: Awaited<ReturnType<typeof releaseTable>> | Failure
      try {
        result = await releaseTable(slug, sessionId)
      } catch {
        result = { ok: false, message: 'No hay señal: la mesa no se liberó.', code: 'network' }
      }
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(`${title} quedó libre`)
      router.push(mapHref)
    })()
  }
  // Volver al salón dejando la mesa abierta y vacía: casi siempre es una mesa abierta sin querer (28/11).
  // No se libera sola (puede que se sentaron y todavía no pidieron): el aviso ofrece liberarla de un toque.
  const leftEmpty =
    session.status === 'open' && nothingLoaded && pending.length === 0 && totals.lines.length === 0
  const onLeave = () => {
    if (!leftEmpty) return
    toast(`${title} quedó abierta sin pedido`, {
      description: '¿Se abrió sin querer?',
      duration: 8000,
      action: {
        label: 'Liberarla',
        onClick: () => {
          void (async () => {
            let result: Awaited<ReturnType<typeof releaseTable>> | Failure
            try {
              result = await releaseTable(slug, sessionId)
            } catch {
              result = {
                ok: false,
                message: 'No hay señal: la mesa no se liberó.',
                code: 'network',
              }
            }
            if (result.ok) toast.success(`${title} quedó libre`)
            else toast.error(result.message)
          })()
        },
      },
    })
  }

  const toggleStock = (item: MenuItem, soldOut: boolean) => {
    const set = (value: boolean) =>
      setMenu((m) => ({
        ...m,
        items: m.items.map((i) => (i.id === item.id ? { ...i, sold_out: value } : i)),
      }))
    set(soldOut)
    void (async () => {
      let result: { ok: true } | Failure
      try {
        result = await setStockout(slug, branchId, item.id, soldOut)
      } catch {
        result = NO_SIGNAL
      }
      if (result.ok) {
        toast.success(soldOut ? `${item.name}: agotado por hoy` : `${item.name}: volvió a haber`)
        return
      }
      set(!soldOut)
      toast.error(result.message)
    })()
  }

  // ── Armar la tanda ──
  const addItem = (item: MenuItem) => {
    if (closed || item.sold_out) return
    // La mesa tiene esto libre y lo tocaron en la carta: se pregunta si es de la promo o aparte.
    const pour = pourFor(pours, item.id)
    if (pour) {
      setPourAsk({ pour, item })
      return
    }
    chargeItem(item)
  }
  const chargeItem = (item: MenuItem) => {
    if (needsChoice(index, item.id)) {
      setOptions({ mode: 'add', item })
      return
    }
    const hasPlainLine = draft.lines.some(
      (l) => l.menu_item_id === item.id && l.option_ids.length === 0 && !l.notes,
    )
    if (draft.lines.length >= MAX_LINES && !hasPlainLine) {
      toast.error('El pedido es demasiado largo: mandalo en dos partes.')
      return
    }
    addAndPair(item, {})
  }
  const addChosen = (item: MenuItem, choice: OptionsChoice) => addAndPair(item, choice)
  /** Carga el producto y, si es de un 2x1 al que le falta algo, pregunta con qué se completa. */
  const addAndPair = (item: MenuItem, choice: Partial<OptionsChoice>) => {
    const action = {
      type: 'add' as const,
      menu_item_id: item.id,
      ...choice,
      lineKey: newId(),
      draftKey: newId(),
    }
    dispatch(action)
    buzz(10)
    const next = cartReducer(draft, action)
    // Solo por la promo de lo que se tocó: la de otra cosa ya se contestó.
    const gap = openPairs(next.lines, running.autos, menu, item.id).find(
      (each) => each.item.id === item.id,
    )
    setPairAsk(gap ? { gap, sending: null } : null)
  }
  /** Otra vez lo mismo, con las mismas opciones: dos iguales. */
  const pairSame = (gap: PairGap) => {
    const twin = [...draft.lines]
      .reverse()
      .find((line) => line.menu_item_id === gap.item.id && !line.promo && !line.refill)
    dispatch({
      type: 'add',
      menu_item_id: gap.item.id,
      quantity: gap.missing,
      option_ids: twin?.option_ids ?? [],
      notes: null,
      lineKey: newId(),
      draftKey: newId(),
    })
    buzz([10, 30, 10])
    setPairAsk(null)
  }
  const pairOther = (_gap: PairGap, item: MenuItem) => {
    setPairAsk(null)
    chargeItem(item)
  }
  /** «Solo una»: vale mientras no cambie cuántas hay de esa promo en el pedido. */
  const pairMark = (gap: PairGap) => `${gap.key}:${gap.units}`
  const pairAlone = (gap: PairGap) => {
    const sending = pairAsk?.sending ?? null
    const marks = new Set(pairsAlone.key === draft.key ? pairsAlone.marks : []).add(pairMark(gap))
    setPairsAlone({ key: draft.key, marks })
    setPairAsk(null)
    if (sending) send(sending === 'fire', marks)
  }
  /** Una promo con precio propio, con lo que se eligió para cada una. */
  const addCombo = (offer: ComboOffer, lines: { quantity: number; picks: ComboPick[] }[]) => {
    dispatch({
      type: 'add_many',
      draftKey: newId(),
      lines: lines.map((line) => ({
        menu_item_id: offer.promo.id,
        quantity: line.quantity,
        promo: { id: offer.promo.id, picks: line.picks },
        lineKey: newId(),
      })),
    })
    buzz([10, 30, 10])
  }
  /** Otra vuelta de lo libre: sin cargo, a nombre de la promo que menos lleva. */
  const addPour = (pour: FreePour, itemId: string = pour.lastItemId) => {
    if (closed) return
    const item = index.items.get(itemId)
    if (!item || item.sold_out) {
      toast.error(`${item?.name ?? pour.label}: hoy no hay.`)
      return
    }
    dispatch({
      type: 'add',
      menu_item_id: itemId,
      refill: { use: pour.nextUse, promo_id: pour.promoId, name: pour.promoName },
      lineKey: newId(),
      draftKey: newId(),
    })
    buzz(10)
  }
  const savePick = (line: DraftLine, pick: number, choice: OptionsChoice) => {
    if (!line.promo) return
    const picks = line.promo.picks.map((each, at) =>
      at === pick ? { ...each, option_ids: choice.option_ids, notes: choice.notes } : each,
    )
    dispatch({ type: 'edit', lineKey: line.key, promo: { ...line.promo, picks } })
  }
  const decItem = (item: MenuItem) => {
    dispatch({ type: 'dec_item', menu_item_id: item.id })
    buzz(6)
  }
  const repeatRound = () => {
    if (!round || closed) return
    dispatch({
      type: 'add_many',
      draftKey: newId(),
      lines: round.lines.map((line) => ({
        menu_item_id: line.menu_item_id,
        quantity: line.quantity,
        option_ids: line.option_ids,
        notes: line.notes,
        lineKey: newId(),
      })),
    })
    buzz([10, 30, 10])
    if (round.skipped.length > 0) {
      toast(`No se repitió ${round.skipped.join(', ')}: hoy no hay.`)
    }
  }
  const editLine = (lineKey: string) => {
    const line = draft.lines.find((l) => l.key === lineKey)
    if (!line) return
    const item = index.items.get(line.menu_item_id)
    setOptions({ mode: 'edit', line, name: item?.name ?? 'Producto que ya no está en la carta' })
  }

  const send = (
    fireNow: boolean,
    alone: ReadonlySet<string> = pairsAlone.key === draft.key ? pairsAlone.marks : NO_MARKS,
  ) => {
    if (closed || !draft.key || totals.lines.length === 0 || totals.blocked) return
    // Un 2x1 al que le falta algo y nadie dijo que es así: cocina haría una sola.
    const gap = openPairs(draft.lines, running.autos, menu).find(
      (each) => !alone.has(pairMark(each)),
    )
    if (gap) {
      setPairAsk({ gap, sending: fireNow ? 'fire' : 'hold' })
      return
    }
    local.enqueue(
      makeEntry({ key: draft.key, lines: totals.lines, fire: fireNow, course, now: Date.now() }),
    )
    buzz(fireNow ? [12, 30, 12] : 12)
    setPickerOpen(false)
    toEnd()
  }

  // ── La carta ──
  const openPicker = () => {
    // Dentro del mismo toque: si no, el iPhone no abre el teclado.
    flushSync(() => setPickerOpen(true))
    searchRef.current?.focus({ preventScroll: true })
  }
  const closePicker = () => {
    setPickerOpen(false)
    toEnd()
    addRef.current?.focus({ preventScroll: true })
  }
  // Mesa recién abierta: derecho al buscador.
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al abrir la pantalla
  useEffect(() => {
    if (startAdding && !closed) searchRef.current?.focus({ preventScroll: true })
  }, [])

  const elapsed = minutesSince(session.opened_at, now)
  const billMinutes = minutesSince(session.bill_requested_at, now)

  return (
    <div
      className="cmd"
      data-picker={pickerOpen && !closed ? 'open' : 'closed'}
      data-closed={closed ? '' : undefined}
      data-live={alive ? '' : undefined}
      data-testid="order-screen"
    >
      <PosTopbar account={account}>
        <Link href={mapHref} className="cmd-back" aria-label="Volver al salón" onClick={onLeave}>
          <ChevronLeft aria-hidden strokeWidth={2.4} />
        </Link>
        <h1 className="cmd-title">{title}</h1>
        {session.is_practice ? <span className="cmd-practice">Prueba</span> : null}
        <button
          type="button"
          className="cmd-people"
          onClick={() => setPartyOpen(true)}
          disabled={closed}
          aria-label={`${session.party_size ?? 'Sin'} ${session.party_size === 1 ? 'persona' : 'personas'}. Cambiar cuántos son`}
          data-testid="order-people"
        >
          <span>×{session.party_size ?? '?'}</span>
        </button>
        <span className="cmd-name">{name ? <span>{name}</span> : null}</span>
        <span className="pos-top-meta">
          {table?.area ? `${table.area} · ` : ''}
          <b>{clockAt(new Date(now).toISOString(), timeZone)}</b>
        </span>
      </PosTopbar>

      <section className="cmd-main" aria-label={`Comanda de ${title}`}>
        {offline ? (
          <p className="cmd-offline" role="status" data-testid="order-offline">
            <WifiOff aria-hidden />
            Sin conexión. Podés seguir cargando: lo que mandes sale solo cuando vuelva.
          </p>
        ) : null}

        <div className="cmd-scroll" ref={scrollRef}>
          <div className="cmd-flow">
            <InfoStrip detail={view} live={live} elapsed={elapsed} billMinutes={billMinutes} />
            <ServiceAlerts detail={view} />

            {empty ? (
              <div className="cmd-empty" data-testid="order-empty">
                <h2>{closed ? 'Esta mesa no tuvo pedidos' : 'Todavía no pidieron nada'}</h2>
                {closed ? null : (
                  <p>
                    Tocá <b>Agregar</b> y cargá la primera tanda. Lo que elijas queda acá, sin
                    enviar, hasta que lo mandes a cocina.
                  </p>
                )}
                {leftEmpty ? (
                  <button
                    type="button"
                    className="pos-btn pos-btn-quiet cmd-release"
                    onClick={release}
                    data-testid="order-release"
                  >
                    <DoorOpen className="size-5" aria-hidden />
                    ¿Se abrió sin querer? Liberar la mesa
                  </button>
                ) : null}
              </div>
            ) : null}

            {view.tickets.map((ticket, i) => (
              <SentTicket
                key={ticket.id}
                ticket={ticket}
                rows={ticketRows(ticket, tablePromos, promoOffs)}
                number={numbers[i] ?? i + 1}
                display={ticketDisplay(ticket, now)}
                clock={clockAt(ticket.fired_at ?? ticket.submitted_at, timeZone)}
                firing={firing.includes(ticket.id)}
                fireInBar={primary.kind === 'fire' && primary.ticketId === ticket.id}
                readOnly={closed}
                onLine={(item) =>
                  setLineTarget({
                    item,
                    tanda: numbers[i] ?? i + 1,
                    fired: ticket.fired_at !== null,
                    promo:
                      item.promo_use && !item.promo_refill
                        ? (tablePromos.get(item.promo_id ?? '')?.name ?? 'la promo')
                        : null,
                  })
                }
                onFire={() => fire(ticket.id)}
                onPrint={() => void reprint(ticket.id)}
              />
            ))}

            {pending.map((entry, i) => {
              const isConfirmed = i < confirmed.length
              return (
                <PendingTicket
                  key={entry.key}
                  entry={entry}
                  number={numbers[view.tickets.length + i] ?? view.tickets.length + i + 1}
                  status={isConfirmed ? 'confirmed' : entryStatus(entry, online)}
                  canRetry={online && local.flying !== entry.key}
                  onRetry={local.retry}
                />
              )
            })}

            <TableTotal
              totals={tableTotals(session.total_cents, promoOffs)}
              pendingCents={pendingCents}
            />
            {closed
              ? null
              : shownPours.map(({ pour, itemName, unsent }) => (
                  <PourButton
                    key={`${pour.promoId}:${pour.part}`}
                    pour={pour}
                    itemName={itemName}
                    unsent={unsent}
                    onPour={addPour}
                    onBoard
                  />
                ))}

            {totals.lines.length > 0 ? (
              <DraftTicket
                totals={totals}
                number={draftNumber}
                onEdit={editLine}
                onPart={(lineKey, pick, name) => {
                  const line = draft.lines.find((each) => each.key === lineKey)
                  if (line) setOptions({ mode: 'pick', line, pick, name })
                }}
                onInc={(lineKey) => {
                  dispatch({ type: 'inc', lineKey })
                  buzz(8)
                }}
                onDec={(lineKey) => {
                  dispatch({ type: 'dec', lineKey })
                  buzz(6)
                }}
              />
            ) : null}
          </div>
        </div>

        {closed ? (
          <div className="cmd-closed">
            <span>Esta mesa ya se cerró.</span>
            <Link href={mapHref} className="cmd-go">
              Volver al salón
            </Link>
          </div>
        ) : (
          <ActionBar
            primary={primary}
            fireNumber={fireNumber}
            readyLabel={summary.readyLabel}
            blocked={totals.blocked}
            blockedBy={totals.blocked_by}
            billOn={session.bill_requested_at !== null}
            billBusy={billBusy}
            addRef={addRef}
            onAdd={openPicker}
            onBill={() => void openBill()}
            onSend={() => send(true)}
            onHold={() => send(false)}
            onServe={serveReady}
            onShowReady={showReady}
            onFire={() => primary.kind === 'fire' && fire(primary.ticketId)}
          />
        )}
      </section>

      {closed ? null : (
        <ProductPicker
          index={index}
          offHours={offHours}
          quantities={quantities}
          round={round}
          running={running}
          pours={shownPours}
          // Siempre un objeto nuevo: abrir el mismo vale otra vez arranca de cero, sin lo que se marcó antes.
          onCombo={(offer) => setCombo({ ...offer })}
          onPour={addPour}
          tableTitle={title}
          offline={offline}
          searchRef={searchRef}
          onAdd={addItem}
          onDec={decItem}
          onMenu={setStockItem}
          onRepeat={repeatRound}
          onClose={closePicker}
          tray={
            totals.units > 0 ? (
              <div className="cmd-tray" data-testid="picker-tray">
                <button
                  type="button"
                  className="cmd-tray-sum"
                  onClick={closePicker}
                  aria-label={`Ver el pedido: ${totals.units} ${totals.units === 1 ? 'producto' : 'productos'}, ${formatCentsShort(totals.total_cents)}`}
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
                  <b>{formatCentsShort(totals.total_cents)}</b>
                  <ChevronRight aria-hidden />
                </button>
                {totals.blocked ? <BlockedNote by={totals.blocked_by} /> : null}
                <SendRow
                  units={totals.units}
                  blocked={totals.blocked}
                  onSend={() => send(true)}
                  onHold={() => send(false)}
                />
              </div>
            ) : null
          }
        />
      )}

      <OptionsSheet
        target={options}
        index={index}
        onClose={() => setOptions(null)}
        onAdd={addChosen}
        onSave={(lineKey, choice) => dispatch({ type: 'edit', lineKey, ...choice })}
        onSavePick={savePick}
      />
      <PromoSheet
        offer={combo}
        people={session.party_size}
        onClose={() => setCombo(null)}
        onAdd={addCombo}
      />
      <PairSheet
        gap={pairAsk?.gap ?? null}
        sending={pairAsk?.sending != null}
        onClose={() => setPairAsk(null)}
        onSame={pairSame}
        onOther={pairOther}
        onAlone={pairAlone}
      />
      <PourAskSheet
        ask={pourAsk}
        onClose={() => setPourAsk(null)}
        onFree={addPour}
        onCharge={(itemId) => {
          const item = index.items.get(itemId)
          if (item) chargeItem(item)
        }}
      />
      <LineSheet
        target={lineTarget}
        slug={slug}
        sessionId={sessionId}
        onClose={() => setLineTarget(null)}
        onServe={serveLine}
        onCancelled={(item, reason) => {
          void reloadSession()
          if (reason !== REASON_SOLD_OUT) return
          const product = index.items.get(item.menu_item_id)
          if (!product || product.sold_out) return
          toast(`¿${product.name} se terminó?`, {
            description: 'Marcalo agotado y nadie más lo va a poder pedir hoy.',
            duration: 9000,
            action: { label: 'Marcar agotado', onClick: () => toggleStock(product, true) },
          })
        }}
        onRequested={(item) => {
          void reloadSession()
          toast(`Baja pedida: ${item.quantity} × ${item.name}`, {
            description:
              'El encargado la ve en su celular. Hasta que conteste, sigue en la comanda.',
            duration: 7000,
          })
        }}
      />
      <PartySheet
        open={partyOpen}
        title={title}
        capacity={table?.capacity ?? null}
        partySize={session.party_size}
        alias={session.alias}
        onClose={() => setPartyOpen(false)}
        onSave={saveParty}
        onMove={
          session.status === 'open'
            ? () =>
                router.push(
                  `/${slug}/salon/mapa?${branchSlug ? `sucursal=${encodeURIComponent(branchSlug)}&` : ''}mover=${session.id}`,
                )
            : undefined
        }
        onRelease={session.status === 'open' && nothingLoaded ? release : undefined}
      />
      <StockSheet item={stockItem} onClose={() => setStockItem(null)} onToggle={toggleStock} />
      {/* Lo que haya quedado sin enviar de OTRAS mesas sale desde acá también. */}
      <PosOutboxRunner slug={slug} />
    </div>
  )
}
