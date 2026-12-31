'use client'

import './board.css'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useHoldReload } from '@/components/shell/hold-reload'
import { useSidebar } from '@/components/shell/sidebar-state'
import { readNotices } from '@/lib/marketing/actions'
import {
  type BoardField,
  type BoardFilter,
  type BoardGroup,
  type BoardTask,
  buildBoard,
  buildKanban,
  columnsOf,
  completedColumns,
  isSearching,
  openCountOf,
  orderedGroups,
  personPaints,
  type TeamMember,
} from '@/lib/marketing/board'
import { GROUP_PAINT, STATUS_LABELS, STATUS_PAINT } from '@/lib/marketing/constants'
import {
  groupNotices,
  type Notice,
  type NoticeContext,
  type NoticeRow,
  noticePlain,
  noticeText,
} from '@/lib/marketing/notices'
import { type BoardOp, type BoardState, reduceBoard } from '@/lib/marketing/patches'
import {
  BOARD_PREFS_COOKIE,
  type BoardPrefs,
  COMPLETED,
  parseWho,
  serializeBoardPrefs,
  serializeWho,
  type WhoFilter,
} from '@/lib/marketing/prefs'
import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'
import { BellPanel } from './bell'
import {
  type BoardContextValue,
  BoardProvider,
  type BoardUi,
  type DialogView,
  isPhone,
  type MenuView,
  type PanelTab,
} from './board-context'
import { BoardDialog } from './board-dialogs'
import { BoardHeader } from './board-header'
import { BoardMenu } from './board-menu'
import { createCommands, type Outcome, type Snapshot } from './commands'
import type { Draft } from './draft'
import { GroupSection } from './group-section'
import { CONNECTION_ERROR } from './guard'
import { Kanban } from './kanban'
import type { Drafts } from './messages'
import { SelectionBar } from './selection-bar'
import { TaskPanel } from './task-panel'
import { type DropTarget, useBoardDrag } from './use-board-drag'
import { useLiveBoard } from './use-live-board'
import { Toast, useToast } from './use-toast'

/** Un aviso más viejo que esto no salta: ya está en la campanita. */
const FRESH_NOTICE_MS = 60_000

const noop = () => () => {}
/** Falso en el servidor y en el primer dibujo: la capa suelta necesita el <body>. */
const useMounted = () =>
  useSyncExternalStore(
    noop,
    () => true,
    () => false,
  )

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

/** Cambia la dirección sin navegar: es lo que se copia para mandar por WhatsApp. */
function replaceParams(update: Record<string, string | null>) {
  const url = new URL(window.location.href)
  for (const [key, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(key)
    else url.searchParams.set(key, value)
  }
  if (url.href === window.location.href) return
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

/** De quién, según la dirección (con el `?seccion=mias` de antes). */
function askedWho(asked: URLSearchParams): WhoFilter {
  const who = parseWho(asked.get('persona'))
  return { ...who, mine: who.mine || asked.get('seccion') === 'mias' }
}

export type BoardProps = {
  slug: string
  tenantId: string
  me: string
  /** Un socio. */
  canManage: boolean
  today: string
  groups: BoardGroup[]
  fields: BoardField[]
  tasks: BoardTask[]
  /** Cuántas hay en Completados en total (se traen las últimas). */
  archivedTotal: number
  team: TeamMember[]
  notices: NoticeRow[]
  prefs: BoardPrefs
  loadedAt: number
  /** Lo que pide la dirección. */
  initial: WhoFilter & { taskId: string | null }
  /** Cómo va la rutina de la semana. */
  routine: { done: number; total: number }
}

type Panel = {
  taskId: string
  tab: PanelTab
  highlight: { updateId: string; turn: number } | null
}

/** El tablero de Tareas: grupos con sus filas o Kanban, el panel de cada tarea y los avisos. */
export function Board(props: BoardProps) {
  const { slug, tenantId, me, canManage, today, team, archivedTotal, initial } = props

  // ── El estado: lo del servidor más lo que se acaba de tocar ──
  const server = useMemo<BoardState>(
    () => ({ groups: props.groups, fields: props.fields, tasks: props.tasks }),
    [props.groups, props.fields, props.tasks],
  )
  const [state, applyOp] = useOptimistic<BoardState, BoardOp>(server, reduceBoard)
  const { tasks, fields } = state
  const groups = useMemo(() => orderedGroups(state.groups), [state.groups])

  // Lo del momento, para las órdenes: dos toques seguidos no esperan al próximo dibujo.
  const current = useRef<Snapshot>({ ...state, me, canManage, team })
  useLayoutEffect(() => {
    current.current = { ...state, me, canManage, team }
  })

  // ── Qué se mira ──
  const [prefs, setPrefs] = useState(props.prefs)
  const [mine, setMine] = useState(initial.mine)
  const [personId, setPersonId] = useState(initial.personId)
  const [query, setQuery] = useState('')
  const [onlyOverdue, setOnlyOverdue] = useState(false)
  const { kanban, hideDone } = prefs
  const shut = useMemo(() => new Set(prefs.shut), [prefs.shut])

  const typed = useDeferredValue(query)
  const filter = useMemo<BoardFilter>(
    () => ({ mine: mine ? me : null, personId, query: typed, hideDone, onlyOverdue }),
    [mine, me, personId, typed, hideDone, onlyOverdue],
  )
  const searching = isSearching(filter)

  // ── Qué está abierto ──
  const [panel, setPanel] = useState<Panel | null>(
    initial.taskId ? { taskId: initial.taskId, tab: 'updates', highlight: null } : null,
  )
  const [menu, setMenu] = useState<{ anchor: HTMLElement; view: MenuView } | null>(null)
  const [dialog, setDialog] = useState<DialogView | null>(null)
  const [bell, setBell] = useState<HTMLElement | null>(null)
  const [editing, setEditing] = useState<{ taskId: string; key: 'title' | 'notes' } | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(() => new Set())
  const { say, hush, toast } = useToast()
  const { collapsed: menuFolded } = useSidebar()

  const root = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const mounted = useMounted()

  // ── Lo que se ve ──
  const view = useMemo(
    () => buildBoard(groups, tasks, filter, today),
    [groups, tasks, filter, today],
  )
  const kanbanColumns = useMemo(
    () => (kanban ? buildKanban(tasks, filter, today) : []),
    [kanban, tasks, filter, today],
  )
  const columns = useMemo(
    () => new Map(groups.map((group) => [group.id, columnsOf(group, fields)])),
    [groups, fields],
  )
  const completedDefs = useMemo(() => completedColumns(groups, fields), [groups, fields])

  /** Las que se ven, en el orden en que se ven. */
  const visibleIds = useMemo(
    () =>
      kanban
        ? kanbanColumns.flatMap((column) => column.tasks.map((task) => task.id))
        : [...view.sections.flatMap((section) => section.visible), ...view.completed.visible].map(
            (task) => task.id,
          ),
    [kanban, kanbanColumns, view],
  )
  // Las que dejan de verse (un filtro, las borró otro) se sueltan solas.
  const pickedIds = useMemo(
    () => (picked.size === 0 ? [] : visibleIds.filter((id) => picked.has(id))),
    [visibleIds, picked],
  )
  const pickedSet = useMemo<ReadonlySet<string>>(() => new Set(pickedIds), [pickedIds])
  useEffect(() => {
    if (pickedIds.length !== picked.size) setPicked(new Set(pickedIds))
  }, [pickedIds, picked])

  // Más allá de las que se traen, el servidor dice cuántas hay.
  const unseen = Math.max(
    0,
    archivedTotal - props.tasks.filter((task) => task.archivedAt !== null).length,
  )
  const counts = { ...view.counts, total: view.counts.total + unseen }

  // ── Las órdenes ──
  const commit = useCallback(
    (op: BoardOp, call: () => Promise<Outcome>): Promise<boolean> => {
      current.current = { ...current.current, ...reduceBoard(current.current, op) }
      return new Promise((resolve) => {
        startTransition(async () => {
          applyOp(op)
          let outcome: Outcome
          try {
            outcome = await call()
          } catch {
            outcome = { ok: false, message: CONNECTION_ERROR }
          }
          if (!outcome.ok) say(outcome.message)
          resolve(outcome.ok)
        })
      })
    },
    [applyOp, say],
  )
  const commands = useMemo(
    () =>
      createCommands({
        slug,
        get: () => current.current,
        commit,
        say,
        setPicked: (ids) => setPicked(new Set(ids)),
      }),
    [slug, commit, say],
  )

  const pickedNow = useRef(pickedIds)
  useLayoutEffect(() => {
    pickedNow.current = pickedIds
  })
  const turns = useRef(0)
  const openTaskId = useRef<string | null>(initial.taskId)

  const openTask = useCallback((taskId: string, tab: PanelTab = 'updates', updateId?: string) => {
    openTaskId.current = taskId
    turns.current += 1
    setPanel({
      taskId,
      tab,
      highlight: updateId ? { updateId, turn: turns.current } : null,
    })
    replaceParams({ tarea: taskId })
  }, [])
  const closePanel = useCallback(() => {
    openTaskId.current = null
    setPanel(null)
    replaceParams({ tarea: null })
  }, [])
  const closeMenu = useCallback(() => setMenu(null), [])
  const closeBell = useCallback(() => setBell(null), [])

  const ui = useMemo<BoardUi>(() => {
    const scope = (taskId: string) =>
      pickedNow.current.includes(taskId) ? pickedNow.current : [taskId]
    return {
      scope,
      menu: (anchor, next) => {
        const [only] = 'ids' in next && next.ids.length === 1 ? next.ids : []
        const opened = only ? ({ ...next, ids: scope(only) } as MenuView) : next
        // Tocar otra vez el mismo botón lo cierra.
        setMenu((open) => (open?.anchor === anchor ? null : { anchor, view: opened }))
      },
      dialog: setDialog,
      openTask,
      edit: setEditing,
      toggleGroup: (groupId) =>
        setPrefs((before) => ({
          ...before,
          shut: before.shut.includes(groupId)
            ? before.shut.filter((id) => id !== groupId)
            : [...before.shut, groupId],
        })),
      goToGroup: (groupId, write) => {
        flushSync(() =>
          setPrefs((before) => ({
            ...before,
            kanban: false,
            shut: before.shut.filter((id) => id !== groupId),
          })),
        )
        const section = root.current?.querySelector(`[data-g="${groupId}"]`)
        section?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
        if (write) {
          section?.querySelector<HTMLInputElement>('.add input')?.focus({ preventScroll: true })
        }
      },
      pick: (ids, on) =>
        setPicked((before) => {
          const next = new Set(before)
          const add = on ?? !ids.every((id) => before.has(id))
          for (const id of ids) {
            if (add) next.add(id)
            else next.delete(id)
          }
          return next
        }),
    }
  }, [openTask])

  const nameOf = useCallback(
    (userId: string) =>
      team.find((member) => member.id === userId)?.name ?? 'Alguien que ya no está',
    [team],
  )
  const paints = useMemo(() => personPaints(team), [team])
  const context = useMemo<BoardContextValue>(
    () => ({
      slug,
      tenantId,
      me,
      today,
      canManage,
      team,
      groups,
      fields,
      paints,
      nameOf,
      commands,
      ui,
    }),
    [slug, tenantId, me, today, canManage, team, groups, fields, paints, nameOf, commands, ui],
  )

  // ── Arrastrar ──
  const drag = useBoardDrag({
    root,
    ghost,
    kanban,
    canMoveGroups: canManage,
    blocked: menu !== null || dialog !== null,
    describe: ({ kind, id }) => {
      if (kind === 'group') {
        const group = groups.find((item) => item.id === id)
        return group ? { ids: [id], label: group.name, dock: false } : null
      }
      const ids = ui.scope(id)
      const moving = tasks.filter((task) => ids.includes(task.id))
      const [first] = moving
      if (!first) return null
      return {
        ids,
        label: moving.length > 1 ? `${moving.length} tareas` : first.title,
        dock: moving.some((task) => task.archivedAt === null),
      }
    },
    onStart: () => {
      hush()
      setBell(null)
      setEditing(null)
    },
    onDrop: (_, ids, target: DropTarget) => {
      if (target.kind === 'before') commands.placeGroup(ids[0] ?? '', target.groupId)
      else if (target.kind === 'status') commands.dropOnStatus(ids, target.status)
      else if (target.kind === 'dock' || target.groupId === COMPLETED) commands.complete(ids)
      else commands.place(ids, target.groupId, target.beforeId)
    },
  })
  const movingGroups = drag?.kind === 'group'

  // ── En vivo ──
  const shownUpdates = useRef<ReadonlySet<string>>(new Set())
  const setShownUpdates = useCallback((ids: ReadonlySet<string>) => {
    shownUpdates.current = ids
  }, [])
  const detailVersion = useLiveBoard({
    tenantId,
    me,
    openTask: openTaskId,
    knownUpdates: shownUpdates,
    loadedAt: props.loadedAt,
  })

  // ── La campanita ──
  const notices = useMemo(
    () =>
      groupNotices(
        props.notices.map((row) => (readIds.has(row.id) ? { ...row, read: true } : row)),
      ),
    [props.notices, readIds],
  )
  const unread = notices.filter((notice) => notice.unread).length
  const noticeContext = useMemo<NoticeContext>(
    () => ({
      me,
      today,
      nameOf,
      taskTitle: (id) => tasks.find((task) => task.id === id)?.title ?? null,
      groupName: (id) => groups.find((group) => group.id === id)?.name ?? null,
      fieldName: (id) => fields.find((field) => field.id === id)?.name ?? null,
      optionLabel: (fieldId, optionId) =>
        fields
          .find((field) => field.id === fieldId)
          ?.options.find((option) => option.id === optionId)?.label ?? null,
    }),
    [me, today, nameOf, tasks, groups, fields],
  )

  function markRead(ids: string[] | null) {
    setReadIds(
      (before) => new Set([...before, ...(ids ?? props.notices.map((notice) => notice.id))]),
    )
    void readNotices(slug, ids).catch(() => {})
  }

  function openNotice(notice: Notice) {
    if (notice.unread) markRead(notice.ids)
    setBell(null)
    const { kind, taskId, updateId } = notice.first
    if (notice.count > 1) {
      closePanel()
      if (kind !== 'deleted') setMine(true)
      return
    }
    if (!current.current.tasks.some((task) => task.id === taskId)) {
      say('Esa tarea ya no está en el tablero.')
      return
    }
    openTask(taskId, 'updates', updateId ?? undefined)
  }

  // Uno que acaba de llegar salta abajo, con «Ver».
  const known = useRef<ReadonlySet<string> | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo cuando llegan avisos
  useEffect(() => {
    const before = known.current
    known.current = new Set(props.notices.map((row) => row.id))
    if (!before || bell) return
    const fresh = notices.find(
      (notice) =>
        notice.unread &&
        !notice.ids.some((id) => before.has(id)) &&
        Date.now() - new Date(notice.first.createdAt).getTime() < FRESH_NOTICE_MS,
    )
    if (fresh) {
      // Una borrada no tiene nada para abrir.
      const gone = fresh.count === 1 && fresh.first.kind === 'deleted'
      say(
        noticePlain(noticeText(fresh, noticeContext)),
        gone ? undefined : { label: 'Ver', run: () => openNotice(fresh) },
      )
    }
  }, [props.notices])

  // ── Lo que se recuerda ──
  const firstPrefs = useRef(true)
  useEffect(() => {
    if (firstPrefs.current) {
      firstPrefs.current = false
      return
    }
    // biome-ignore lint/suspicious/noDocumentCookie: la lee el servidor en el primer dibujo (mismo patrón que hub_sidebar); Cookie Store API aún no es universal
    document.cookie = `${BOARD_PREFS_COOKIE}=${serializeBoardPrefs(prefs)}; path=/${slug}/tareas; max-age=31536000; samesite=lax`
  }, [prefs, slug])

  useEffect(() => {
    replaceParams({ persona: serializeWho({ mine, personId }), seccion: null })
  }, [personId, mine])

  // Lo escrito y no publicado, por tarea: cerrar el panel no lo pierde.
  const draftStore = useRef(new Map<string, Draft>())
  const [hasDrafts, setHasDrafts] = useState(false)
  const drafts = useMemo<Drafts>(
    () => ({
      get: (key) => draftStore.current.get(key) ?? null,
      set: (key, draft) => {
        if (draft) draftStore.current.set(key, draft)
        else draftStore.current.delete(key)
        setHasDrafts(draftStore.current.size > 0)
      },
    }),
    [],
  )
  useHoldReload(hasDrafts || dialog !== null || editing !== null || pickedIds.length > 0)

  // ── Lo que pide la dirección: al entrar, y si estando acá un link (⌘K, Tex) trae otra cosa ──
  const params = useSearchParams()
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo cuando cambia la dirección
  useEffect(() => {
    // La de verdad, y no la del dibujo: puede haber cambiado de nuevo mientras tanto.
    const asked = new URLSearchParams(window.location.search)
    const taskId = asked.get('tarea')
    if (taskId && !current.current.tasks.some((task) => task.id === taskId)) {
      say('Esa tarea ya no está en el tablero.')
      closePanel()
    } else if (taskId && taskId !== openTaskId.current) openTask(taskId)
    const who = askedWho(asked)
    setMine(who.mine)
    setPersonId(team.some((member) => member.id === who.personId) ? who.personId : null)
    const group = groups.find((item) => item.id === asked.get('grupo'))
    // Afuera del efecto: hay que dibujar el grupo desplegado antes de bajar hasta él.
    if (group) window.setTimeout(() => ui.goToGroup(group.id))
    if (asked.has('nueva') && groups.length > 0) setDialog({ kind: 'task', status: 'todo' })
    replaceParams({ grupo: null, nueva: null })
  }, [params])

  // Escape cierra de a una cosa. Lo de más adentro (un menú, el editor) ya lo frenó antes.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('dialog[open]')) return
      if (panel) closePanel()
      else if (pickedNow.current.length > 0) setPicked(new Set())
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [panel, closePanel])

  const visibleIn = (groupId: string | null) =>
    (groupId === null
      ? view.completed.visible
      : (view.sections.find((section) => section.group.id === groupId)?.visible ?? [])
    ).map((task) => task.id)

  const openedTask = panel ? tasks.find((task) => task.id === panel.taskId) : undefined
  const sections = view.sections.filter(({ visible }) => visible.length > 0 || !searching)
  // Con «Ocultar listas», ahí no queda nada que mirar.
  const showCompleted = (!searching && !hideDone) || view.completed.visible.length > 0
  const target = drag?.target ?? null
  const dropOn = (groupId: string) =>
    target?.kind === 'group' && target.groupId === groupId ? target.beforeId : undefined
  const movingAs = (groupId: string | null) => {
    if (!movingGroups) return undefined
    if (drag.ids[0] === groupId) return 'lifted' as const
    return target?.kind === 'before' && target.groupId === groupId ? 'target' : 'folded'
  }
  const editingIn = (list: readonly BoardTask[]) =>
    editing && list.some((task) => task.id === editing.taskId) ? editing : null

  const flags = cn(
    posFont.variable,
    'tablero',
    pickedIds.length > 0 && 'picking',
    kanban && 'kan',
    movingGroups && 'gdrag',
    !menuFolded && 'con-menu',
  )
  const newTask = () => setDialog({ kind: 'task', status: 'todo' })
  const newGroup = () => setDialog({ kind: 'group', group: null })

  return (
    <BoardProvider value={context}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: agranda el toque de las tarjetas; con el teclado está el botón de cada una */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: ídem */}
      <div
        ref={root}
        className={cn(flags, 'pantalla')}
        onClick={(event) => {
          const element = event.target as HTMLElement
          if (element.closest('button, a, input, select, label')) return
          const card = element.closest<HTMLElement>(isPhone() ? '.kc, .row[data-t]' : '.kc')
          const id = card?.dataset.t
          if (!id) return
          if (pickedIds.length > 0) ui.pick([id])
          else openTask(id)
        }}
      >
        <BoardHeader
          counts={counts}
          unread={unread}
          mine={mine}
          mineCount={openCountOf(tasks, me)}
          person={personId}
          team={team}
          hideDone={hideDone}
          kanban={kanban}
          query={query}
          onlyOverdue={onlyOverdue}
          onBell={(anchor) => setBell((open) => (open ? null : anchor))}
          onMine={() => setMine((on) => !on)}
          onPerson={setPersonId}
          onHideDone={() => setPrefs((before) => ({ ...before, hideDone: !before.hideDone }))}
          onKanban={() => setPrefs((before) => ({ ...before, kanban: !before.kanban }))}
          onQuery={setQuery}
          onOverdue={() => setOnlyOverdue((on) => !on)}
          onNew={groups.length > 0 ? newTask : null}
        />

        {groups.length > 0 ? (
          <nav className="jump" aria-label={kanban ? 'Ir a un estado' : 'Ir a un grupo'}>
            {kanban
              ? kanbanColumns.map(({ status, tasks: list }) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() =>
                      root.current?.querySelector(`[data-s="${status}"]`)?.scrollIntoView({
                        behavior: scrollBehavior(),
                        inline: 'center',
                        block: 'nearest',
                      })
                    }
                  >
                    <i className="sq" style={{ background: STATUS_PAINT[status].bg }} />
                    {STATUS_LABELS[status]}
                    <span>{list.length}</span>
                  </button>
                ))
              : [
                  ...sections.map(({ group, visible }) => ({
                    id: group.id,
                    name: group.name,
                    color: GROUP_PAINT[group.color].bg,
                    count: visible.length,
                  })),
                  ...(showCompleted
                    ? [
                        {
                          id: COMPLETED,
                          name: 'Completados',
                          color: GROUP_PAINT.forest.bg,
                          count: view.completed.visible.length,
                        },
                      ]
                    : []),
                ].map((item) => (
                  <button key={item.id} type="button" onClick={() => ui.goToGroup(item.id)}>
                    <i className="sq" style={{ background: item.color }} />
                    {item.name}
                    <span>{item.count}</span>
                  </button>
                ))}
          </nav>
        ) : null}

        <div className="cuerpo">
          {groups.length === 0 ? (
            <div className="vacio">
              <h2>El tablero está vacío</h2>
              {canManage ? (
                <>
                  <p>Creá el primer grupo para empezar a cargar tareas.</p>
                  <button type="button" className="btn k" onClick={newGroup}>
                    Crear grupo
                  </button>
                </>
              ) : (
                <p>Cuando un socio arme el primer grupo, las tareas aparecen acá.</p>
              )}
            </div>
          ) : kanban ? (
            <Kanban
              columns={kanbanColumns}
              picked={pickedSet}
              over={target?.kind === 'status' ? target.status : null}
              completed={view.completed.visible.length + (searching ? 0 : unseen)}
              onSeeCompleted={() => ui.goToGroup(COMPLETED)}
            />
          ) : (
            <>
              {sections.map(({ group, all, visible }) => (
                <GroupSection
                  key={group.id}
                  group={group}
                  all={all}
                  visible={visible}
                  columns={columns.get(group.id) ?? []}
                  shut={shut.has(group.id)}
                  picked={pickedSet}
                  editing={editingIn(visible)}
                  drop={dropOn(group.id)}
                  moving={movingAs(group.id)}
                />
              ))}
              {showCompleted ? (
                <GroupSection
                  group={null}
                  all={view.completed.all}
                  visible={view.completed.visible}
                  total={view.completed.all.length + unseen}
                  columns={completedDefs}
                  shut={shut.has(COMPLETED)}
                  picked={pickedSet}
                  editing={editingIn(view.completed.visible)}
                  drop={dropOn(COMPLETED)}
                  moving={movingAs(null)}
                />
              ) : null}
              {sections.length === 0 && !showCompleted ? (
                <div className="vacio">
                  <h2>No hay tareas con esos filtros</h2>
                  <p>Probá con otra persona u otra búsqueda.</p>
                </div>
              ) : null}
            </>
          )}
          <div className="pie">
            {canManage && groups.length > 0 && !kanban && !movingGroups ? (
              <button type="button" className="btn newg" onClick={newGroup}>
                Agregar grupo
              </button>
            ) : null}
            <Link href={`/${slug}/tareas?vista=rutina`} className="btn aparte">
              Rutina de la semana
              {props.routine.total > 0 ? ` · ${props.routine.done} de ${props.routine.total}` : ''}
            </Link>
          </div>
        </div>
      </div>

      {mounted
        ? createPortal(
            <div className={flags}>
              {panel && openedTask ? (
                <>
                  <button
                    type="button"
                    className="velo lado"
                    aria-label="Cerrar la tarea"
                    tabIndex={-1}
                    onClick={closePanel}
                  />
                  <TaskPanel
                    key={openedTask.id}
                    task={openedTask}
                    tab={panel.tab}
                    highlight={panel.highlight}
                    version={detailVersion}
                    drafts={drafts}
                    say={say}
                    onTab={(tab) => setPanel((open) => open && { ...open, tab })}
                    onMessages={setShownUpdates}
                    onClose={closePanel}
                  />
                </>
              ) : groups.length > 0 ? (
                <button type="button" className="btn k fab" onClick={newTask}>
                  + Nueva tarea
                </button>
              ) : null}
              {bell ? (
                <BellPanel
                  anchor={bell}
                  notices={notices}
                  context={noticeContext}
                  onOpen={openNotice}
                  onReadAll={() => markRead(null)}
                  onClose={closeBell}
                />
              ) : null}
              {pickedIds.length > 0 ? (
                <SelectionBar
                  ids={pickedIds}
                  canDelete={
                    canManage ||
                    tasks.some((task) => pickedSet.has(task.id) && task.createdBy === me)
                  }
                  onClear={() => setPicked(new Set())}
                />
              ) : null}
              {menu ? (
                <BoardMenu
                  anchor={menu.anchor}
                  view={menu.view}
                  tasks={tasks}
                  picked={pickedSet}
                  visibleIn={visibleIn}
                  onView={(next) => setMenu((open) => open && { ...open, view: next })}
                  onClose={closeMenu}
                />
              ) : null}
              {dialog ? (
                <BoardDialog view={dialog} tasks={tasks} onClose={() => setDialog(null)} />
              ) : null}
              <div ref={ghost} className="ghost" hidden={!drag}>
                {drag?.label}
              </div>
              {drag?.dock ? (
                <div className={cn('muelle', target?.kind === 'dock' && 'over')}>
                  Soltá acá para mover a completados
                </div>
              ) : null}
              <Toast toast={toast} onDone={hush} />
            </div>,
            document.body,
          )
        : null}
    </BoardProvider>
  )
}
