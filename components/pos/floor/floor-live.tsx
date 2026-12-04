'use client'

import {
  AlarmClock,
  ChevronDown,
  GraduationCap,
  LayoutList,
  Map as MapIcon,
  Palette,
  PencilRuler,
  SquareDashed,
  Store,
  UserRound,
  WifiOff,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  assignWaiter,
  fireTicket,
  markServed,
  mergeTables,
  moveTable,
  refreshFloor,
  refreshSession,
  releaseTable,
  requestBill,
  setActiveBranch,
} from '@/lib/pos/actions'
import { settingsHref } from '@/lib/pos/branches/links'
import { counterAttention } from '@/lib/pos/counter/board'
import { prepChips } from '@/lib/pos/floor/prep'
import {
  detailKey,
  isEchoTap,
  isReleasable,
  nextHeld,
  type PickOrigin,
  type QuickPending,
  quickCard,
  withPending,
} from '@/lib/pos/floor/quick'
import { type TableOwner, tableOwner, waiterMoves } from '@/lib/pos/floor/waiter'
import { posFont } from '@/lib/pos/font'
import { freshKey, keepFreshest } from '@/lib/pos/freshest'
import { clockAt } from '@/lib/pos/order/clock'
import { placeTitle } from '@/lib/pos/place'
import {
  attentionRank,
  deriveFreeState,
  deriveSessionState,
  formatMinutes,
  needsAttention,
  reservationForTable,
  STATE_LABEL,
  serviceMinutesAt,
  summarize,
  type TableState,
} from '@/lib/pos/table-state'
import type { FloorSession, FloorSnapshot, PosBranch, SessionDetail } from '@/lib/pos/types'
import { useLiveReload } from '@/lib/pos/use-live-reload'
import { safetyNetMs, usePosPoke } from '@/lib/pos/use-poke'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import type { TenantRole } from '@/lib/tenant/types'
import { cn } from '@/lib/utils'
import { ApprovalsBell } from '../approvals/approvals-bell'
import { buzz } from '../order/haptics'
import { PosOutboxRunner } from '../order/outbox-runner'
import { PrinterButton } from '../print/printer-button'
import { PosBrand, type PosBrandInfo } from '../ui/pos-brand'
import { PosTopbar } from '../ui/pos-topbar'
import { StationIcon } from '../ui/station-icon'
import { FloorLegend } from './floor-legend'
import { FloorModel, type FloorTable, STATE_ICON } from './floor-model'
import { OpenTableSheet } from './open-table-sheet'
import { PassTableSheet } from './pass-table-sheet'
import { TableQuick } from './table-quick'
import '../ui/pos-toast.css'
import '../ui/pos-practice.css'
import './floor-counter.css'
import './plan-edit.css'

/**
 * El salón en vivo de una sucursal: la pantalla de inicio del mozo.
 *
 * Arriba, dónde estás y el salón en una línea. Después un sector por vez, con
 * cuántas mesas tienen algo pendiente en cada pestaña. Tocar una mesa libre la
 * abre (dos toques). Tocar una ocupada la ELIGE: abajo aparece su ficha con lo
 * que se puede hacer ya, sin cambiar de pantalla (servido, marchar la tanda,
 * agregar, la cuenta); tocarla otra vez entra a su pedido (`table-quick.tsx`).
 *
 * Arriba de cada mesa van los dibujos de lo que espera de cada estación (la barra, la cocina, los
 * pizzeros): apagados mientras lo preparan, prendidos cuando está para retirar (`lib/pos/floor/prep.ts`).
 * Cada mesa tiene quién la atiende: a un mozo, la de otro se le muestra tomada y no la opera
 * (`lib/pos/floor/waiter.ts`).
 */

type View = 'model' | 'plan' | 'list'
const VIEW_KEY = 'hub:pos:view'

type TableEntry = {
  tableId: string
  label: string
  capacity: number | null
  areaId: string | null
  session: FloorSession | null
  state: TableState
  /** De quién es la mesa abierta, vista por quien mira (para el aviso y «Mis mesas»: no bloquea nada). */
  owner: TableOwner
}

type Props = {
  slug: string
  initial: FloorSnapshot
  branches: PosBranch[]
  timeZone: string
  canEditPlan: boolean
  /** Puede abrir y mover mesas (el salón); la cocina solo mira. */
  canOperate: boolean
  /** El rol de quien mira: decide si puede tomar, pasar o dejar sin nadie una mesa. */
  role: TenantRole
  /** Mesa (sesión) que llega pidiendo cambiar de lugar: «Cambiar de mesa» desde la comanda. */
  initialMove?: string | null
  /** El botón de la cuenta, armado en la página. */
  account?: React.ReactNode
  /** El bar: su logo va sobre el paño, abajo a la derecha. */
  brand?: PosBrandInfo
}

/** Una mesa levantada, esperando a dónde va. `fromTableId: null` = una venta del mostrador: al final se sientan. */
type Moving = { sessionId: string; fromTableId: string | null; label: string; what: string }
/** Dos mesas que alguien quiere juntar: se pregunta antes, porque no tiene vuelta. */
type Merging = { from: Moving; into: { sessionId: string; label: string } }

type Failure = { ok: false; message: string; code: string }
const NO_SIGNAL: Failure = {
  ok: false,
  message: 'No hay señal: no se guardó. Probá de nuevo cuando vuelva.',
  code: 'network',
}

/** Lo que se puede aislar tocando una ficha del resumen. */
type FocusKey = 'ready' | 'bill' | 'kitchen' | 'late' | 'mine'

function matchesFocus(entry: Pick<TableEntry, 'state' | 'owner'>, key: FocusKey): boolean {
  if (key === 'mine') return entry.owner === 'mine'
  return key === 'late' ? entry.state.urgency === 'late' : entry.state.key === key
}

function useNow(serverNow: string): number {
  // El reloj del celular puede estar corrido: se usa la hora de la base y se la hace avanzar acá.
  const offset = useRef(Date.parse(serverNow) - Date.now())
  const [now, setNow] = useState(() => Date.parse(serverNow))
  useEffect(() => {
    offset.current = Date.parse(serverNow) - Date.now()
    setNow(Date.now() + offset.current)
  }, [serverNow])
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now() + offset.current), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

export function FloorLive({
  slug,
  initial,
  branches,
  timeZone,
  canEditPlan,
  canOperate,
  role,
  initialMove = null,
  account,
  brand,
}: Props) {
  const router = useRouter()
  // Nunca más viejo que lo último que vio esta pestaña (al volver de una mesa, la copia guardada sí lo es).
  const freshFloor = freshKey.floor(initial.branch.id)
  const [snapshot, setSnapshot] = useState(() => keepFreshest(freshFloor, initial))
  const [view, setView] = useState<View>('model')
  const [areaId, setAreaId] = useState<string | null>(initial.areas[0]?.id ?? null)
  const [opening, setOpening] = useState<TableEntry | null>(null)
  const [switching, startSwitch] = useTransition()
  const [branchMenu, setBranchMenu] = useState(false)
  const [focus, setFocus] = useState<FocusKey | null>(null)
  /** La última mesa a la que llevó la ficha del resumen: el próximo toque va a la siguiente. */
  const [tourAt, setTourAt] = useState<string | null>(null)
  const [moving, setMoving] = useState<Moving | null>(null)
  const [merging, setMerging] = useState<Merging | null>(null)
  const [mergeBusy, setMergeBusy] = useState(false)
  const [legend, setLegend] = useState(false)
  // La mesa elegida (su ficha de acciones está abierta), el detalle que la completa y lo que se acaba de
  // tocar en una ficha y la base todavía no confirmó (por mesa abierta).
  const [picked, setPicked] = useState<string | null>(null)
  const [pickOrigin, setPickOrigin] = useState<PickOrigin | null>(null)
  // El mismo dato, para leerlo dentro de un toque sin esperar al próximo dibujo.
  const pickOriginRef = useRef<PickOrigin | null>(null)
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [pending, setPending] = useState<Readonly<Record<string, QuickPending>>>({})
  const [billBusy, setBillBusy] = useState(false)
  const [quickHeight, setQuickHeight] = useState(0)
  // La mesa a la que se le está cambiando quién la atiende («Pasar la mesa»).
  const [passing, setPassing] = useState<{
    sessionId: string
    label: string
    waiterId: string | null
  } | null>(null)
  const [passBusy, setPassBusy] = useState(false)
  const now = useNow(snapshot.now)

  useEffect(() => setSnapshot(keepFreshest(freshFloor, initial)), [freshFloor, initial])
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VIEW_KEY)
      if (saved === 'model' || saved === 'plan' || saved === 'list') setView(saved)
    } catch {
      // sin almacenamiento (modo privado): arranca en maqueta
    }
  }, [])
  const chooseView = (next: View) => {
    setView(next)
    try {
      window.localStorage.setItem(VIEW_KEY, next)
    } catch {
      // idem
    }
  }

  // Se lee la sucursal de la página. Cambiar de sucursal no vuelve a montar esta pantalla (cambia solo
  // `?sucursal=`): justo en ese instante `snapshot` todavía es la anterior, y leer con la de `snapshot`
  // traía la sucursal vieja y la mostraba en lugar de la nueva.
  const branchId = initial.branch.id
  const read = useCallback(async () => {
    const result = await refreshFloor(slug, branchId)
    if (!result.ok) return
    // Se guarda con la sucursal que trae adentro: nunca queda una sucursal guardada como si fuera otra.
    const fresh = keepFreshest(freshKey.floor(result.data.branch.id), result.data)
    // Si mientras se leía se cambió de sucursal, lo leído ya no es de esta pantalla.
    setSnapshot((current) => (current.branch.id === fresh.branch.id ? fresh : current))
  }, [slug, branchId])
  // No pierde un aviso que llega durante una lectura y nunca lee de más (ver `lib/pos/live-reload.ts`).
  const { poke, now: reload } = useLiveReload(read)
  // Al entrar, leer YA: volviendo de una mesa, la página viene de la copia que guarda el navegador.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una vez, al entrar al salón
  useEffect(() => {
    void reload()
  }, [freshFloor])
  // La campanita de pedidos no abre su propio canal: se entera por acá de que hay novedades.
  const [approvalsTick, setApprovalsTick] = useState(0)
  const live = usePosPoke(snapshot.branch.id, (what, pokedSession) => {
    // La factura de un cobro no cambia nada del mapa.
    if (what === 'invoice') return
    if (what === 'approvals' || (what === 'floor' && pokedSession === null)) {
      setApprovalsTick((n) => n + 1)
    }
    poke()
  })
  // Red de seguridad: si un aviso en vivo se pierde, igual se pone al día. Con el canal caído no hay
  // avisos, así que se lee seguido: el salón no puede quedar viejo esperando que alguien recargue.
  useVisibleInterval(reload, safetyNetMs(live))

  const nowService = useMemo(() => serviceMinutesAt(new Date(now), timeZone), [now, timeZone])

  const entries = useMemo<TableEntry[]>(() => {
    const byTable = new Map<string, FloorSession>()
    const nowIso = new Date(now).toISOString()
    for (const session of snapshot.sessions) {
      // Lo que se tocó recién en una ficha se ve al instante, sin esperar a la base.
      if (session.table_id) {
        byTable.set(session.table_id, withPending(session, pending[session.id], nowIso))
      }
    }
    const build = (
      tableId: string,
      label: string,
      capacity: number | null,
      area: string | null,
    ): TableEntry => {
      const session = byTable.get(tableId) ?? null
      const state = session
        ? deriveSessionState(session, now, snapshot.settings)
        : deriveFreeState(reservationForTable(label, snapshot.reservations, nowService))
      const owner = session ? tableOwner(session.waiter_id, snapshot.me) : 'none'
      return {
        tableId,
        label,
        capacity,
        areaId: area,
        session,
        state,
        owner,
      }
    }
    const placed = snapshot.elements
      .filter((el) => el.kind === 'table' && el.table_id)
      .map((el) => build(el.table_id as string, el.table_label ?? '', el.capacity, el.area_id))
    const loose = snapshot.loose_tables.map((t) => build(t.id, t.label, t.capacity, null))
    return [...placed, ...loose]
  }, [snapshot, now, nowService, pending])

  // Cualquier mozo atiende cualquier mesa (28/11): el resumen y lo pendiente cuentan todas.
  const summary = useMemo(
    () =>
      summarize(entries.map((e) => ({ state: e.state, partySize: e.session?.party_size ?? null }))),
    [entries],
  )
  const mineCount = useMemo(() => entries.filter((e) => e.owner === 'mine').length, [entries])
  const othersCount = useMemo(
    () => entries.filter((e) => e.session && e.owner !== 'mine').length,
    [entries],
  )

  const pendingByArea = useMemo(() => {
    const out: Record<string, number> = {}
    for (const entry of entries) {
      if (entry.areaId && needsAttention(entry.state))
        out[entry.areaId] = (out[entry.areaId] ?? 0) + 1
    }
    return out
  }, [entries])

  const activeArea = snapshot.areas.find((a) => a.id === areaId) ?? snapshot.areas[0] ?? null
  // La mesa elegida siempre se ve: si se la eligió en la lista y es de otro sector, al volver a la maqueta
  // se muestra su sector (y no una ficha suelta de una mesa que no está a la vista).
  const pickedAreaId = picked ? (entries.find((e) => e.tableId === picked)?.areaId ?? null) : null
  useEffect(() => {
    if (view !== 'list' && pickedAreaId && pickedAreaId !== activeArea?.id) setAreaId(pickedAreaId)
  }, [view, pickedAreaId, activeArea?.id])
  const areaElements = useMemo(
    () => (activeArea ? snapshot.elements.filter((el) => el.area_id === activeArea.id) : []),
    [snapshot.elements, activeArea],
  )
  const tables = useMemo(() => {
    const out: Record<string, FloorTable> = {}
    for (const entry of entries) {
      out[entry.tableId] = {
        state: entry.state,
        partySize: entry.session?.party_size ?? null,
        alias: entry.session?.alias ?? null,
        practice: entry.session?.is_practice === true,
        chips: entry.session ? prepChips(entry.session.prep, snapshot.stations) : undefined,
      }
    }
    return out
  }, [entries, snapshot.stations])

  const areaName = useMemo(
    () => Object.fromEntries(snapshot.areas.map((a) => [a.id, a.name])) as Record<string, string>,
    [snapshot.areas],
  )
  const byId = useMemo(() => new Map(entries.map((e) => [e.tableId, e])), [entries])

  // ── La mesa elegida y su ficha de acciones rápidas ──
  const pickedEntry = picked ? (byId.get(picked) ?? null) : null
  const pickedSession = pickedEntry?.session ?? null
  // Si la mesa elegida se cerró, se liberó o la movió otro, la ficha se va sola.
  useEffect(() => {
    if (picked !== null && !pickedSession) setPicked(null)
  }, [picked, pickedSession])
  // El detalle completa la ficha (cuántas unidades, qué productos, qué tanda). Se lee al elegir la mesa y
  // cada vez que el mapa dice que algo de esa mesa cambió. Mientras llega, la ficha ya anda con lo del mapa.
  const pickedId = pickedSession?.id ?? null
  const pickedKey = pickedSession ? detailKey(pickedSession) : null
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pickedKey` dice cuándo conviene volver a leer
  useEffect(() => {
    if (!pickedId) {
      setDetail(null)
      return
    }
    // De otra mesa no sirve; de esta misma se deja a la vista hasta que llegue el nuevo (sin parpadeo).
    setDetail((current) => (current?.session.id === pickedId ? current : null))
    let stale = false
    void (async () => {
      try {
        const result = await refreshSession(slug, pickedId)
        if (stale || !result.ok) return
        // Queda como lo más nuevo de esa mesa: si después se entra a la comanda, arranca con esto.
        setDetail(keepFreshest(freshKey.session(result.data.session.id), result.data))
      } catch {
        // Sin señal: la ficha sigue con lo que sabe el mapa.
      }
    })()
    return () => {
      stale = true
    }
  }, [slug, pickedId, pickedKey])
  useEffect(() => {
    if (picked === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPicked(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picked])
  const closeQuick = useCallback(() => setPicked(null), [])
  // El «eco» de un doble toque: el segundo toque llega en el mismo lugar de la pantalla, pero el mapa ya
  // se corrió para dejar ver la mesa elegida y debajo del dedo hay otra cosa (otra mesa, el paño, la ficha).
  // La regla es una sola: un toque, acciones rápidas; doble toque, entrar a la mesa.
  const isEcho = useCallback(
    (at?: { x: number; y: number }) =>
      at !== undefined &&
      (at.x !== 0 || at.y !== 0) &&
      isEchoTap(pickOriginRef.current, { ...at, t: performance.now() }),
    [],
  )

  // ── Cambiar una mesa de lugar ──
  // Se levanta manteniéndola apretada (o con «Cambiar de mesa» desde la comanda) y va a una libre.
  const holdable = useMemo(
    () => (canOperate ? new Set(entries.filter((e) => e.session).map((e) => e.tableId)) : null),
    [entries, canOperate],
  )
  const moveTargets = useMemo(
    () =>
      moving
        ? new Set(entries.filter((e) => !e.session && e.state.key === 'free').map((e) => e.tableId))
        : null,
    [entries, moving],
  )
  // Sobre una ocupada también se puede soltar: es juntarlas (se pregunta antes).
  const joinTargets = useMemo(
    () =>
      moving
        ? new Set(
            entries
              .filter((e) => e.session && e.tableId !== moving.fromTableId)
              .map((e) => e.tableId),
          )
        : null,
    [entries, moving],
  )
  const startMove = useCallback(
    (tableId: string) => {
      const entry = byId.get(tableId)
      if (!entry?.session) return
      setFocus(null)
      setPicked(null)
      setMoving({
        sessionId: entry.session.id,
        fromTableId: tableId,
        label: entry.label,
        what: `Mesa ${entry.label}`,
      })
    },
    [byId],
  )
  const sendTo = useCallback(
    async (sessionId: string, toTableId: string) => {
      // Se ve al instante; si la base dice que no, vuelve a como estaba.
      setSnapshot((current) => ({
        ...current,
        sessions: current.sessions.map((session) =>
          session.id === sessionId ? { ...session, table_id: toTableId } : session,
        ),
      }))
      const result = await moveTable(slug, sessionId, toTableId)
      if (!result.ok) {
        toast.error(result.message)
        void reload()
      }
      return result.ok
    },
    [slug, reload],
  )
  const finishMove = useCallback(
    async (toTableId: string) => {
      if (!moving) return
      const target = byId.get(toTableId)
      if (!target || target.session || target.state.key !== 'free') return
      const { sessionId, fromTableId, label, what } = moving
      setMoving(null)
      const moved = await sendTo(sessionId, toTableId)
      if (!moved) return
      if (fromTableId === null) {
        // Del mostrador a una mesa no se vuelve: perdió su número. Falta decir cuántos son.
        toast.success(`${what} pasó a la mesa ${target.label}`, {
          description: 'Entrá a la mesa para decir cuántos son.',
        })
        return
      }
      toast(`La mesa ${label} pasó a la ${target.label}`, {
        action: { label: 'Deshacer', onClick: () => void sendTo(sessionId, fromTableId) },
      })
    },
    [moving, byId, sendTo],
  )
  // La lista no tiene mesas para elegir con el dedo, y con Escape se sale.
  useEffect(() => {
    if (moving && view === 'list') setMoving(null)
  }, [moving, view])
  useEffect(() => {
    if (!moving) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoving(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moving])
  // Si la mesa que se estaba moviendo se cerró o la movió otro, se suelta.
  useEffect(() => {
    if (!moving) return
    const still =
      moving.fromTableId === null
        ? snapshot.sessions.some((s) => s.id === moving.sessionId && s.table_id === null)
        : byId.get(moving.fromTableId)?.session?.id === moving.sessionId
    if (!still) setMoving(null)
  }, [moving, byId, snapshot.sessions])
  // «Cambiar de mesa» desde la comanda: llega con la mesa ya levantada, en su sector.
  const askedMove = useRef(initialMove)
  useEffect(() => {
    const sessionId = askedMove.current
    if (!sessionId || !canOperate) return
    askedMove.current = null
    const entry = entries.find((e) => e.session?.id === sessionId)
    const sale = entry ? null : snapshot.counter?.find((order) => order.id === sessionId)
    if (!entry && !sale) return
    if (entry?.areaId) setAreaId(entry.areaId)
    setView((current) => (current === 'list' ? 'model' : current))
    setMoving(
      entry
        ? {
            sessionId,
            fromTableId: entry.tableId,
            label: entry.label,
            what: `Mesa ${entry.label}`,
          }
        : {
            sessionId,
            fromTableId: null,
            label: String(sale?.number ?? ''),
            what: placeTitle({ kind: 'quick', counter_number: sale?.number }),
          },
    )
    // Que al recargar no vuelva a levantarla (sin cambiar de sucursal).
    router.replace(`/${slug}/salon/mapa?sucursal=${encodeURIComponent(snapshot.branch.slug)}`, {
      scroll: false,
    })
  }, [entries, canOperate, router, slug, snapshot.branch.slug, snapshot.counter])

  const onTable = useCallback(
    (tableId: string, at?: { x: number; y: number }) => {
      const entry = byId.get(tableId)
      if (!entry) return
      if (moving) {
        if (tableId === moving.fromTableId) setMoving(null)
        else if (moveTargets?.has(tableId)) void finishMove(tableId)
        else if (entry.session) {
          setMerging({ from: moving, into: { sessionId: entry.session.id, label: entry.label } })
        } else toast('Esa mesa no está libre. Elegí una de las marcadas.')
        return
      }
      // Doble toque = entrar a la mesa. Si el segundo toque cayó sobre OTRA mesa (el mapa se corrió debajo
      // del dedo), sigue siendo para la elegida, no para esa.
      if (picked !== null && picked !== tableId && isEcho(at)) {
        const chosen = byId.get(picked)
        if (chosen?.session) router.push(`/${slug}/salon/mesa/${chosen.session.id}`)
        return
      }
      if (!entry.session) {
        setPicked(null)
        if (canOperate) setOpening(entry)
        return
      }
      // Quien solo mira (la cocina) entra a ver el pedido, como siempre. Para el salón, el primer toque
      // elige la mesa y muestra lo que se puede hacer ya; el segundo, sobre la misma, entra.
      if (!canOperate || picked === tableId) {
        router.push(`/${slug}/salon/mesa/${entry.session.id}`)
        return
      }
      buzz(8)
      // Un «clic» de teclado o de un lector de pantalla llega sin lugar (0, 0): ahí no hay eco que cuidar.
      const origin = at && (at.x !== 0 || at.y !== 0) ? { ...at, t: performance.now() } : null
      pickOriginRef.current = origin
      setPickOrigin(origin)
      setPicked(tableId)
    },
    [byId, router, slug, moving, moveTargets, finishMove, canOperate, picked, isEcho],
  )

  // ── Las acciones de la ficha ──
  // Se ve al instante; la base confirma después. Primero la lectura nueva y recién ahí se saca lo
  // provisorio (así no parpadea). Si la base dice que no, se avisa y la mesa vuelve a como estaba.
  const quickAct = useCallback(
    async (
      sessionId: string,
      what: QuickPending,
      call: () => Promise<{ ok: true } | Failure>,
      done: string,
    ) => {
      setPending((current) => ({ ...current, [sessionId]: what }))
      let result: { ok: true } | Failure
      try {
        result = await call()
      } catch {
        result = NO_SIGNAL
      }
      if (result.ok) {
        toast.success(done, { duration: 1800 })
        // Una lectura que arranca DESPUÉS de la acción: seguro que ya la trae.
        await read().catch(() => {})
      }
      setPending((current) => {
        const { [sessionId]: _done, ...rest } = current
        return rest
      })
      if (!result.ok) {
        toast.error(result.message)
        void reload()
      }
    },
    [read, reload],
  )
  const quickServe = () => {
    if (!pickedEntry?.session) return
    const { session, label } = pickedEntry
    buzz(12)
    setPicked(null)
    void quickAct(
      session.id,
      'serve',
      () => markServed(slug, { sessionId: session.id, onlyReady: true }),
      `Mesa ${label}: servido`,
    )
  }
  const quickFire = () => {
    if (!pickedEntry?.session) return
    const { session, label } = pickedEntry
    // La tanda sale del detalle; si todavía no llegó, se lee antes de marchar.
    const known = detail?.session.id === session.id ? nextHeld(detail) : null
    buzz(12)
    setPicked(null)
    void quickAct(
      session.id,
      'fire',
      async () => {
        let ticketId = known?.ticketId ?? null
        if (!ticketId) {
          const fresh = await refreshSession(slug, session.id)
          if (!fresh.ok) return fresh
          ticketId = nextHeld(fresh.data)?.ticketId ?? null
        }
        if (!ticketId) {
          return { ok: false, message: 'Esa mesa ya no tiene una tanda esperando.', code: 'gone' }
        }
        return fireTicket(slug, ticketId)
      },
      known?.number
        ? `Mesa ${label}: marchó la tanda ${known.number}`
        : `Mesa ${label}: tanda marchada`,
    )
  }
  const quickAdd = () => {
    if (!pickedSession) return
    // Entra derecho a cargar (lo mismo que al abrir una mesa nueva).
    router.push(`/${slug}/salon/mesa/${pickedSession.id}?nueva=1`)
  }
  // Una mesa abierta sin nada cargado se libera desde la ficha (28/11: el cajero no encontraba cómo).
  const quickRelease = async () => {
    if (!pickedEntry?.session) return
    const { session, label } = pickedEntry
    let result: Awaited<ReturnType<typeof releaseTable>>
    try {
      result = await releaseTable(slug, session.id)
    } catch {
      result = NO_SIGNAL
    }
    if (!result.ok) {
      toast.error(result.message)
      void reload()
      return
    }
    buzz(12)
    setPicked(null)
    toast.success(`Mesa ${label}: quedó libre`, { duration: 2200 })
    await read().catch(() => {})
  }
  const quickOpen = () => {
    if (pickedSession) router.push(`/${slug}/salon/mesa/${pickedSession.id}`)
  }

  // ── Quién atiende la mesa ──
  const changeWaiter = async (
    target: { sessionId: string; label: string },
    userId: string | null,
    name: string | null,
  ) => {
    if (passBusy) return
    setPassBusy(true)
    let result: Awaited<ReturnType<typeof assignWaiter>>
    try {
      result = await assignWaiter(slug, target.sessionId, userId)
    } catch {
      result = NO_SIGNAL
    }
    setPassBusy(false)
    setPassing(null)
    if (!result.ok) {
      toast.error(result.message)
    } else if (userId === null) {
      toast.success(`Mesa ${target.label}: quedó sin mozo`)
    } else if (userId === snapshot.me) {
      toast.success(`Mesa ${target.label}: la atendés vos`)
    } else {
      toast.success(
        `Mesa ${target.label}: la atiende ${name ?? result.data.waiter ?? 'otra persona'}`,
      )
    }
    void reload()
  }
  const pickedMoves = pickedEntry ? waiterMoves(role, pickedEntry.owner) : null
  const quickWaiter = () => {
    if (!pickedEntry?.session || !pickedMoves) return
    const target = {
      sessionId: pickedEntry.session.id,
      label: pickedEntry.label,
      waiterId: pickedEntry.session.waiter_id ?? null,
    }
    // Un mozo frente a una mesa que no atiende nadie: la toma, sin lista.
    if (!pickedMoves.pass && pickedMoves.take && snapshot.me) {
      buzz(10)
      void changeWaiter(target, snapshot.me, null)
      return
    }
    if (pickedMoves.pass) setPassing(target)
  }
  // Lo mismo que «Cuenta» en la comanda: un toque la pide (la mesa cambia de estado) y la abre para cobrar.
  const quickBill = async () => {
    if (!pickedSession || billBusy) return
    const session = pickedSession
    if (session.bill_requested_at === null) {
      buzz(10)
      setBillBusy(true)
      let result: { ok: true } | Failure
      try {
        result = await requestBill(slug, session.id, true)
      } catch {
        result = NO_SIGNAL
      }
      setBillBusy(false)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
    }
    router.push(`/${slug}/salon/mesa/${session.id}/cuenta`)
  }

  const confirmMerge = async () => {
    if (!merging || mergeBusy) return
    const { from, into } = merging
    setMergeBusy(true)
    let result: Awaited<ReturnType<typeof mergeTables>>
    try {
      result = await mergeTables(slug, from.sessionId, into.sessionId)
    } catch {
      result = { ok: false, message: 'No hay señal: las mesas no se juntaron.', code: 'network' }
    }
    setMergeBusy(false)
    setMerging(null)
    if (!result.ok) {
      toast.error(result.message)
    } else {
      setMoving(null)
      toast.success(
        from.fromTableId === null
          ? `${from.what} se sumó a la mesa ${into.label}`
          : `La mesa ${from.label} se juntó con la ${into.label}`,
      )
    }
    void reload()
  }

  const switchBranch = (branch: PosBranch) => {
    setBranchMenu(false)
    setPicked(null)
    if (branch.id === snapshot.branch.id) return
    startSwitch(async () => {
      const result = await setActiveBranch(slug, branch.id)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      // Con `?sucursal=` en la dirección, la dirección le gana a lo guardado: se va a la elegida.
      router.replace(`/${slug}/salon/mapa?sucursal=${encodeURIComponent(branch.slug)}`)
    })
  }

  const planEditHref = `/${slug}/salon/plano?sucursal=${encodeURIComponent(snapshot.branch.slug)}`

  const listed = useMemo(() => {
    const scope = view === 'list' ? entries : []
    return [...scope].sort(
      (a, b) =>
        attentionRank(a.state) - attentionRank(b.state) ||
        a.label.localeCompare(b.label, 'es', { numeric: true }),
    )
  }, [entries, view])

  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat('es-AR', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(now)),
    [now, timeZone],
  )
  const empty = entries.length === 0
  // Lo que hay en el mostrador y pide algo: entregarlo o cobrarlo.
  const counter = useMemo(() => counterAttention(snapshot.counter, now), [snapshot.counter, now])
  const counterHref = `/${slug}/salon/mostrador?sucursal=${encodeURIComponent(snapshot.branch.slug)}`

  const chips = (
    [
      { key: 'ready', count: summary.ready, label: 'para retirar', icon: STATE_ICON.ready },
      {
        key: 'bill',
        count: summary.bill,
        label: summary.bill === 1 ? 'pidió la cuenta' : 'pidieron la cuenta',
        icon: STATE_ICON.bill,
      },
      {
        key: 'kitchen',
        count: summary.waitingFood,
        label: 'en preparación',
        icon: STATE_ICON.kitchen,
      },
      { key: 'late', count: summary.late, label: 'con demora', icon: AlarmClock },
      // «Mis mesas»: todos ven todas las mesas; esto deja a la vista solo las que atiende quien mira.
      {
        key: 'mine',
        count: othersCount > 0 ? mineCount : 0,
        label: mineCount === 1 ? 'mesa mía' : 'mesas mías',
        icon: UserRound,
      },
    ] as const
  ).filter((chip) => chip.count > 0)

  // Si lo que estaba filtrando ya se resolvió, el filtro se va solo.
  const focusAlive = focus !== null && chips.some((chip) => chip.key === focus)
  useEffect(() => {
    if (focus !== null && !focusAlive) {
      setFocus(null)
      setTourAt(null)
    }
  }, [focus, focusAlive])

  /**
   * Las mesas de una ficha del resumen, en el orden en que se recorren: la que más espera primero; a igual
   * espera, por sector. Pedido de Nacho (27/11): «a medida que voy apretando, que vaya desplazándose entre
   * las que hay que servir, no que solo me muestre una».
   */
  const areaOrder = useMemo(
    () => new Map(snapshot.areas.map((area, at) => [area.id, at])),
    [snapshot.areas],
  )
  const focusTour = (key: FocusKey): TableEntry[] =>
    entries
      .filter((entry) => entry.areaId !== null && matchesFocus(entry, key))
      .sort(
        (a, b) =>
          (b.state.minutes ?? -1) - (a.state.minutes ?? -1) ||
          (areaOrder.get(a.areaId ?? '') ?? 0) - (areaOrder.get(b.areaId ?? '') ?? 0),
      )

  /**
   * Llevar a una mesa del recorrido: su sector, con esa mesa sola encendida. No abre su ficha (taparía el
   * resumen y no se podría seguir recorriendo): para operarla, se la toca.
   */
  const tourTo = (entry: TableEntry) => {
    setTourAt(entry.tableId)
    setPicked(null)
    if (entry.areaId) setAreaId(entry.areaId)
  }

  /** Tocar una ficha: filtra y lleva a la primera mesa; cada toque más, a la siguiente; después de la última, todo. */
  const toggleFocus = (key: FocusKey) => {
    const tour = view === 'list' ? [] : focusTour(key)
    if (focus !== key) {
      setFocus(key)
      setTourAt(null)
      const first = tour[0]
      if (first) tourTo(first)
      return
    }
    const at = tour.findIndex((entry) => entry.tableId === tourAt)
    const next = tour[at + 1]
    if (!next) {
      setFocus(null)
      setTourAt(null)
      setPicked(null)
      return
    }
    tourTo(next)
  }

  const dimmed = useMemo(() => {
    // Moviendo una mesa, todo lo que no es la mesa ni un destino se apaga.
    if (moving && moveTargets) {
      return new Set(
        entries
          .filter(
            (e) => e.tableId !== moving.fromTableId && !moveTargets.has(e.tableId) && !e.session,
          )
          .map((e) => e.tableId),
      )
    }
    if (!focusAlive || focus === null) return null
    // Recorriendo una ficha: solo la mesa a la que llevó queda encendida.
    if (tourAt && entries.some((e) => e.tableId === tourAt && matchesFocus(e, focus))) {
      return new Set(entries.filter((e) => e.tableId !== tourAt).map((e) => e.tableId))
    }
    return new Set(entries.filter((e) => !matchesFocus(e, focus)).map((e) => e.tableId))
  }, [entries, focus, focusAlive, moving, moveTargets, tourAt])

  const focusChip = focusAlive ? (chips.find((chip) => chip.key === focus) ?? null) : null
  const tour = focusChip && view !== 'list' ? focusTour(focusChip.key) : []
  const tourIndex = tourAt ? tour.findIndex((entry) => entry.tableId === tourAt) : -1
  const tourStop = tourIndex >= 0 ? tour[tourIndex] : undefined
  const visibleList =
    focusAlive && focus !== null ? listed.filter((e) => matchesFocus(e, focus)) : listed
  const occupancy = `${summary.people} ${summary.people === 1 ? 'persona' : 'personas'} · ${summary.open} de ${summary.tables} mesas`

  return (
    <div className="pos-floor-screen" style={{ ['--branch' as string]: snapshot.branch.color }}>
      <PosTopbar account={account}>
        <div className="pos-top-branch-wrap">
          <button
            type="button"
            className="pos-top-branch"
            onClick={() => branches.length > 1 && setBranchMenu((v) => !v)}
            aria-haspopup={branches.length > 1 ? 'true' : undefined}
            aria-expanded={branches.length > 1 ? branchMenu : undefined}
            disabled={switching}
          >
            <span
              className={cn(
                'pos-top-dot',
                live === 'live' && 'is-live',
                live === 'offline' && 'is-off',
              )}
              aria-hidden
            />
            <span className="truncate">{snapshot.branch.short_name ?? snapshot.branch.name}</span>
            {branches.length > 1 ? (
              <ChevronDown className="size-4 shrink-0 opacity-80" aria-hidden />
            ) : null}
            <span className="sr-only">
              {live === 'live'
                ? ', en vivo'
                : live === 'offline'
                  ? ', sin conexión'
                  : ', conectando'}
            </span>
          </button>
          {branchMenu ? (
            <ul className="pos-branch-menu" aria-label="Sucursal">
              {branches.map((branch) => (
                <li key={branch.id}>
                  <button
                    type="button"
                    aria-current={branch.id === snapshot.branch.id ? 'true' : undefined}
                    onClick={() => switchBranch(branch)}
                    style={{ ['--branch' as string]: branch.color }}
                  >
                    <span className="pos-band-swatch" aria-hidden />
                    {branch.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {empty ? (
          <span className="pos-top-meta is-always">Sin mesas todavía</span>
        ) : (
          <div className="pos-top-tabs" role="tablist" aria-label="Sectores">
            {snapshot.areas.map((area) => {
              const selected = view !== 'list' && area.id === activeArea?.id
              const pending = pendingByArea[area.id] ?? 0
              return (
                <button
                  key={area.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={cn('pos-top-tab', selected && 'is-active')}
                  onClick={() => {
                    setAreaId(area.id)
                    setPicked(null)
                    if (view === 'list') chooseView('model')
                  }}
                >
                  {area.name}
                  {pending > 0 ? (
                    <span className="pos-tab-count">
                      {pending}
                      <span className="sr-only"> con algo pendiente</span>
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        )}

        {empty ? null : (
          <span className="pos-top-meta">
            {occupancy} · <b>{clock}</b>
          </span>
        )}
        {/* Editar el plano (dueño y caja, 28/11/2026): entra al editor y se vuelve con la flecha. */}
        {canEditPlan && !empty ? (
          <Link
            href={planEditHref}
            // La caja lo ve también en el celular (los encargados acomodan mesas recorriendo el salón).
            className={cn('pos-plan-edit', role === 'cashier' && 'is-always')}
            title="Editar el plano"
            data-testid="plan-edit"
          >
            <PencilRuler aria-hidden strokeWidth={2.2} />
            <span>Editar plano</span>
          </Link>
        ) : null}
        {/* Descuentos y bajas que esperan el OK: solo se dibuja si hay algo para esta persona. */}
        {canOperate ? (
          <ApprovalsBell
            slug={slug}
            branchId={snapshot.branch.id}
            timeZone={timeZone}
            signal={approvalsTick}
          />
        ) : null}
        {/* La comandera de esta compu (en un celular no se dibuja). */}
        {canOperate ? (
          <PrinterButton
            slug={slug}
            branchId={snapshot.branch.id}
            branchName={snapshot.branch.name}
            timeZone={timeZone}
          />
        ) : null}
      </PosTopbar>

      {snapshot.practice_until ? (
        <p className="pos-practice-strip" role="status" data-testid="practice-strip">
          <GraduationCap aria-hidden />
          <span>
            <b>Modo práctica</b> hasta las {clockAt(snapshot.practice_until, timeZone)}: lo que se
            abra ahora es de prueba y no entra en la caja.
          </span>
        </p>
      ) : null}

      {empty ? (
        <div className="pos-empty">
          <SquareDashed className="size-10 opacity-60" aria-hidden />
          <h2>Armá el salón de {snapshot.branch.name}</h2>
          <p>
            El mapa se dibuja una vez: los sectores, las mesas y cuántos entran en cada una.
            Después, acá vas a ver en vivo qué le pasa a cada mesa.
          </p>
          {canEditPlan ? (
            <Link href={planEditHref} className="pos-btn pos-btn-primary">
              Dibujar el plano
            </Link>
          ) : (
            <p className="text-sm opacity-80">Pedile al dueño que lo arme desde el panel.</p>
          )}
          {/* Sin plano también se vende: el mostrador no necesita mesas. */}
          {canOperate ? (
            <Link href={counterHref} className="pos-btn pos-btn-quiet">
              Vender en el mostrador
            </Link>
          ) : null}
        </div>
      ) : (
        <div
          className="pos-stage"
          data-view={view}
          data-picked={pickedEntry ? '' : undefined}
          style={pickedEntry ? { ['--quick-h' as string]: `${quickHeight}px` } : undefined}
        >
          {view === 'list' ? (
            <ul className="pos-list">
              {visibleList.map((entry) => {
                const Icon = STATE_ICON[entry.state.key]
                const who =
                  entry.session?.alias ??
                  (entry.state.key === 'reserved' && entry.state.reservation
                    ? `${entry.state.reservation.time} · ${entry.state.reservation.name}`
                    : null)
                const people = entry.session?.party_size ?? entry.state.reservation?.guests ?? null
                return (
                  <li key={entry.tableId}>
                    <button
                      type="button"
                      className={cn(
                        'pos-row',
                        `pos-st-${entry.state.key}`,
                        entry.state.urgency === 'late' && 'pos-urg-late',
                        entry.state.urgency === 'warn' && 'pos-urg-warn',
                        picked === entry.tableId && 'is-picked',
                      )}
                      aria-pressed={picked === entry.tableId ? true : undefined}
                      onClick={(event) =>
                        onTable(entry.tableId, { x: event.clientX, y: event.clientY })
                      }
                    >
                      <span className="pos-row-num">{entry.label}</span>
                      <span className="min-w-0 flex-1">
                        <span className="pos-row-who">
                          {who ??
                            (entry.state.key === 'free'
                              ? 'Libre'
                              : (areaName[entry.areaId ?? ''] ?? 'Sin nombre'))}
                          {people ? <em> ×{people}</em> : null}
                        </span>
                        {entry.state.nextCourseDue ? (
                          <span className="pos-row-note">Hay una tanda para marchar</span>
                        ) : null}
                      </span>
                      {(tables[entry.tableId]?.chips?.length ?? 0) > 0 ? (
                        <span className="pos-eats" aria-hidden>
                          {tables[entry.tableId]?.chips?.map((chip) => (
                            <span key={chip.key} className="pos-eat" data-state={chip.state}>
                              <StationIcon icon={chip.icon} strokeWidth={2.4} />
                            </span>
                          ))}
                        </span>
                      ) : null}
                      {entry.state.key !== 'free' ? (
                        <span className="pos-chip">
                          <Icon aria-hidden strokeWidth={2.4} />
                          {STATE_LABEL[entry.state.key]}
                          {entry.state.minutes !== null && entry.state.key !== 'reserved' ? (
                            <b>{formatMinutes(entry.state.minutes)}</b>
                          ) : null}
                        </span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <FloorModel
              className="pos-floor-stage"
              elements={areaElements}
              tables={tables}
              view={view}
              onTable={onTable}
              insetBottom={68}
              dimmed={dimmed}
              holdable={holdable}
              onHold={startMove}
              move={
                moving && moveTargets
                  ? { from: moving.fromTableId, targets: moveTargets, joins: joinTargets }
                  : null
              }
              // Soltar sobre una mesa es lo mismo que tocarla: a una libre pasa, con una ocupada se junta.
              onDrop={onTable}
              picked={pickedEntry ? picked : null}
              coverBottom={pickedEntry ? quickHeight + 22 : 0}
              onBackground={(at) => {
                // El segundo toque de un doble toque, caído en el paño: es entrar a la mesa elegida.
                if (isEcho(at)) quickOpen()
                else setPicked(null)
              }}
              label={`${activeArea?.name ?? 'Salón'}: ${areaElements.filter((e) => e.kind === 'table').length} mesas`}
            />
          )}

          {live === 'offline' ? (
            <p className="pos-offline" role="status">
              <WifiOff className="size-4" aria-hidden />
              Sin conexión: lo que ves puede estar viejo. Se pone al día sola cuando vuelva.
            </p>
          ) : null}

          {/* El resumen del salón, sobre el mapa: cada ficha cuenta y además filtra. */}
          {moving ? (
            <div className="pos-move" role="status">
              <p className="pos-move-text">
                <b>{moving.what}:</b>{' '}
                {moveTargets && moveTargets.size > 0
                  ? 'arrastrala (o tocá) a una mesa libre para pasarla, o a una ocupada para juntarlas.'
                  : 'no hay ninguna libre acá. Arrastrala (o tocá) a una ocupada para juntarlas, o probá en otro sector.'}
              </p>
              <button type="button" className="pos-move-cancel" onClick={() => setMoving(null)}>
                Cancelar
              </button>
            </div>
          ) : (
            <p className={cn('pos-caption', focusChip && 'is-focus')}>
              {focusChip
                ? tourStop
                  ? `Mesa ${tourStop.label} · ${tourIndex + 1} de ${tour.length}. ${
                      tourIndex + 1 < tour.length
                        ? 'Tocá la ficha de nuevo para ir a la siguiente.'
                        : 'Era la última: tocá la ficha de nuevo para ver todo.'
                    }`
                  : focusChip.key === 'mine'
                    ? `Solo tus ${focusChip.count === 1 ? 'mesa' : `${focusChip.count} mesas`}. Tocá la ficha de nuevo para ver todo.`
                    : `Solo ${focusChip.count} ${focusChip.label}. Tocá la ficha de nuevo para ver todo.`
                : occupancy}
            </p>
          )}
          <div className="pos-hud">
            <div className="pos-hud-chips">
              {/* Vender sin mesa: un toque abre la carta, sin elegir mesa ni cuántos son (Nacho, 04/12/2026). */}
              {canOperate ? (
                <Link
                  href={counterHref}
                  className={cn('pos-hud-chip is-counter', counter.ready > 0 && 'is-calling')}
                  aria-label={
                    counter.total === 0
                      ? 'Mostrador: vender sin mesa'
                      : `Mostrador: ${[
                          counter.ready > 0 ? `${counter.ready} para entregar` : null,
                          counter.owing > 0 ? `${counter.owing} sin cobrar` : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}`
                  }
                  data-testid="counter-open"
                >
                  <Store aria-hidden strokeWidth={2.2} />
                  <span>Mostrador</span>
                  {counter.total > 0 ? <b>{counter.total}</b> : null}
                </Link>
              ) : null}
              {/* Qué dice cada color y a los cuántos minutos cambia: siempre a mano, sin ocupar una franja. */}
              <button
                type="button"
                className="pos-hud-chip is-legend"
                onClick={() => setLegend(true)}
                aria-haspopup="dialog"
                aria-label="Colores: qué dice cada color y cuándo avisa una mesa"
                data-testid="leyenda-abrir"
              >
                <Palette aria-hidden strokeWidth={2.2} />
                <span>Colores</span>
              </button>
              {chips.map((chip) => {
                const Icon = chip.icon
                return (
                  <button
                    key={chip.key}
                    type="button"
                    className={cn('pos-hud-chip', `is-${chip.key}`, focus === chip.key && 'is-on')}
                    aria-pressed={focus === chip.key}
                    onClick={() => toggleFocus(chip.key)}
                  >
                    <Icon aria-hidden strokeWidth={2.4} />
                    <b>{chip.count}</b>
                    <span>{chip.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {pickedEntry?.session && !moving ? (
            <TableQuick
              key={pickedEntry.tableId}
              label={pickedEntry.label}
              alias={pickedEntry.session.alias}
              partySize={pickedEntry.session.party_size}
              totalCents={pickedEntry.session.total_cents}
              practice={pickedEntry.session.is_practice}
              state={pickedEntry.state}
              card={quickCard(pickedEntry.session, pickedEntry.state, detail)}
              waiter={
                // Con la función anterior de la base no viene quién atiende: no se dibuja nada.
                'waiter_id' in pickedEntry.session
                  ? {
                      owner: pickedEntry.owner,
                      name: pickedEntry.session.waiter ?? null,
                      canChange: canOperate && (pickedMoves?.pass || pickedMoves?.take) === true,
                    }
                  : null
              }
              onWaiter={quickWaiter}
              billBusy={billBusy}
              onServe={quickServe}
              onFire={quickFire}
              onAdd={quickAdd}
              onBill={() => void quickBill()}
              onRelease={canOperate && isReleasable(pickedEntry.session) ? quickRelease : undefined}
              onOpen={quickOpen}
              onClose={closeQuick}
              onHeight={setQuickHeight}
              origin={pickOrigin}
            />
          ) : null}

          {brand ? <PosBrand brand={brand} /> : null}

          <fieldset className="pos-view">
            <legend className="sr-only">Cómo ver el salón</legend>
            <button
              type="button"
              className={cn(view === 'model' && 'is-active')}
              aria-pressed={view === 'model'}
              onClick={() => chooseView('model')}
              title="Maqueta"
            >
              <CubeIcon />
              <span className="sr-only">Maqueta</span>
            </button>
            <button
              type="button"
              className={cn(view === 'plan' && 'is-active')}
              aria-pressed={view === 'plan'}
              onClick={() => chooseView('plan')}
              title="Plano"
            >
              <MapIcon className="size-4" aria-hidden />
              <span className="sr-only">Plano</span>
            </button>
            <button
              type="button"
              className={cn(view === 'list' && 'is-active')}
              aria-pressed={view === 'list'}
              onClick={() => chooseView('list')}
              title="Lista"
            >
              <LayoutList className="size-4" aria-hidden />
              <span className="sr-only">Lista</span>
            </button>
          </fieldset>
        </div>
      )}

      {/* Las tandas que quedaron sin enviar (sin señal) se siguen mandando desde el mapa. */}
      <PosOutboxRunner slug={slug} />

      <Sheet
        open={merging !== null}
        onOpenChange={(open) => {
          if (!open && !mergeBusy) setMerging(null)
        }}
      >
        <SheetContent
          side="bottom"
          showClose={false}
          className={cn('pos pos-sheet', posFont.variable)}
          data-testid="merge-sheet"
        >
          <SheetGrabber />
          <div className="pos-sheet-body">
            <SheetTitle className="pos-sheet-title">
              {merging?.from.fromTableId === null
                ? `¿Sumar ${merging.from.what} a la mesa ${merging.into.label}?`
                : `¿Juntar la mesa ${merging?.from.label} con la ${merging?.into.label}?`}
            </SheetTitle>
            <SheetDescription className="pos-merge-text">
              {merging?.from.fromTableId === null
                ? `Todo lo de esa venta (lo pedido, lo cobrado y los descuentos) pasa a la cuenta de la mesa ${merging.into.label}. No se puede deshacer.`
                : `Todo lo de la ${merging?.from.label} (lo pedido, lo cobrado y los descuentos) pasa a la cuenta de la ${merging?.into.label}, y la ${merging?.from.label} queda libre. No se puede deshacer.`}
            </SheetDescription>
            <div className="pos-merge-actions">
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={() => setMerging(null)}
                disabled={mergeBusy}
              >
                No
              </button>
              <button
                type="button"
                className="pos-btn pos-btn-primary"
                onClick={() => void confirmMerge()}
                disabled={mergeBusy}
                data-testid="merge-confirm"
              >
                Sí, juntarlas
              </button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <PassTableSheet
        slug={slug}
        branchId={snapshot.branch.id}
        table={passing}
        me={snapshot.me ?? null}
        onlyTake={false}
        canClear={pickedMoves?.clear === true}
        busy={passBusy}
        onPick={(userId, name) => {
          if (passing) void changeWaiter(passing, userId, name)
        }}
        onClose={() => setPassing(null)}
      />

      <FloorLegend
        open={legend}
        onClose={() => setLegend(false)}
        thresholds={snapshot.settings}
        settingsHref={role === 'owner' ? settingsHref(slug, 'avisos') : null}
      />

      <OpenTableSheet
        slug={slug}
        table={opening}
        reservations={snapshot.reservations}
        areaNames={areaName}
        nowService={nowService}
        onClose={() => setOpening(null)}
        onOpened={(sessionId) => {
          setOpening(null)
          router.push(`/${slug}/salon/mesa/${sessionId}?nueva=1`)
        }}
      />
    </div>
  )
}

function CubeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      aria-hidden
    >
      <title>Maqueta</title>
      <path d="M12 3 3.5 7.5v9L12 21l8.5-4.5v-9L12 3Z" />
      <path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" />
    </svg>
  )
}
