import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { asTeamSees } from '@/lib/marketing/board'
import { isTaskView, type TaskView } from '@/lib/marketing/constants'
import { BOARD_PREFS_COOKIE, firstBoardPrefs, parseWho } from '@/lib/marketing/prefs'
import {
  listMarketingTeam,
  listRoutinesForWeek,
  loadNotices,
  loadTaskBoard,
} from '@/lib/marketing/queries'
import { currentWeekStart, isIsoDay, todayIso, weekLabel, weekStartOf } from '@/lib/marketing/week'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { Board } from './_components/board'
import { RoutineScreen } from './_components/routine-screen'

export const metadata = { title: 'Tareas' }

// El tablero es colaborativo: si tres socios lo tienen abierto, ninguno puede
// estar mirando una versión cacheada de hace cinco minutos.
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** `?x=a&x=b` llega como lista: vale el primero. */
function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function uuidOrNull(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null
}

/**
 * Tareas: el tablero con el que se organizan los socios, tal cual lo armaron ellos (31/12/2026).
 * Lo trabaja quien tenga el permiso `tasks`; los grupos y las columnas los arma un socio, y hay
 * grupos que ven solo ellos. La dirección lleva lo que vale la pena mandar por WhatsApp:
 *   · `?tarea=<id>` abre esa tarea;
 *   · `?persona=yo`, `<id>` o los dos filtra (lo de cada uno);
 *   · `?grupo=<id>` baja hasta ese grupo; `?nueva=1` abre la ventana de cargar una (⌘K);
 *   · `?vista=rutina&semana=yyyy-MM-dd` es la rutina de la semana.
 * Los `?seccion=organico|mias` del tablero de septiembre siguen andando.
 */
export default async function TareasPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'tasks')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const tenantId = access.tenant.id
  const me = access.user.id
  // Los grupos, las columnas y las rutinas los arma un socio.
  const canManage = access.role === 'owner'

  const semana = first(sp.semana)
  const weekStart = isIsoDay(semana) ? weekStartOf(semana) : currentWeekStart()
  const vista = first(sp.vista)
  const seccion = first(sp.seccion)
  const view: TaskView = isTaskView(vista) ? vista : seccion === 'organico' ? 'rutina' : 'tablero'

  if (view === 'rutina') {
    return (
      <RoutineScreen
        slug={tenantSlug}
        routines={await listRoutinesForWeek(tenantId, weekStart)}
        weekStart={weekStart}
        weekTitle={weekLabel(weekStart)}
        isCurrentWeek={weekStart === currentWeekStart()}
        canManage={canManage}
      />
    )
  }

  const [everything, team, everyNotice, routines, cookieStore] = await Promise.all([
    loadTaskBoard(tenantId),
    listMarketingTeam(tenantId),
    loadNotices(tenantId, me),
    listRoutinesForWeek(tenantId, currentWeekStart()),
    cookies(),
  ])
  // «Ver como»: la sesión es la del dueño y la base le trae todo. Lo de los socios no se muestra.
  const asTeam = access.viewAs !== null && !canManage
  const board = asTeam ? asTeamSees(everything) : everything
  const shown = new Set(board.tasks.map((task) => task.id))
  const notices = asTeam ? everyNotice.filter((notice) => shown.has(notice.taskId)) : everyNotice
  const who = parseWho(first(sp.persona))
  const slots = routines.reduce((sum, routine) => sum + routine.slots, 0)
  const doneSlots = routines.reduce(
    (sum, routine) => sum + routine.doneSlots.filter((slot) => slot < routine.slots).length,
    0,
  )

  return (
    <Board
      slug={tenantSlug}
      tenantId={tenantId}
      me={me}
      canManage={canManage}
      today={todayIso()}
      groups={board.groups}
      fields={board.fields}
      tasks={board.tasks}
      archivedTotal={board.archivedTotal}
      team={team}
      notices={notices}
      prefs={firstBoardPrefs(cookieStore.get(BOARD_PREFS_COOKIE)?.value, board.archivedTotal)}
      loadedAt={Date.now()}
      initial={{
        mine: who.mine || seccion === 'mias',
        personId: who.personId,
        taskId: uuidOrNull(first(sp.tarea)),
      }}
      routine={{ done: doneSlots, total: slots }}
    />
  )
}
