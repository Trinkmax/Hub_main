/**
 * La lógica del tablero de tareas, pura (sin red ni React): qué tarea va en qué grupo,
 * cuáles están en «Completados», las columnas de cada grupo, el Kanban, los filtros, el
 * vencimiento y dónde queda algo que se arrastra. Lo usan la pantalla, Tex y los tests
 * (`tests/lib/marketing-board.test.ts`).
 *
 * Fechas como `yyyy-MM-dd` en el reloj del bar (ver `week.ts`): se comparan como texto y la
 * aritmética va por UTC para no correr un día según el huso del server.
 */

import type { TenantRole } from '@/lib/tenant/types'
import {
  FIXED_COLUMNS,
  type FixedColumn,
  type GroupColor,
  type GroupVisibility,
  KANBAN_ORDER,
  type Paint,
  PERSON_PAINTS,
  TASK_STATUSES,
  type TaskStatus,
} from './constants'

// ──────────────────────────────────────────────
// Tipos
// ──────────────────────────────────────────────

export type BoardGroup = {
  id: string
  name: string
  color: GroupColor
  position: number
  /** Qué columnas muestra: una fija en `false` se esconde; una propia (su id) en `true` se ve. */
  columns: Readonly<Record<string, boolean>>
  visibility: GroupVisibility
}

export type FieldOption = { id: string; label: string; color: GroupColor }

/** Una columna propia del bar («Sucursal»). Cada tarea guarda el id de la opción, no el texto. */
export type BoardField = {
  id: string
  name: string
  options: FieldOption[]
  position: number
}

export type BoardTask = {
  id: string
  groupId: string
  title: string
  status: TaskStatus
  dueDate: string | null
  notes: string | null
  position: number
  responsibleIds: string[]
  involvedIds: string[]
  /** Las columnas propias: id de la columna → id de la opción. */
  fields: Readonly<Record<string, string>>
  updatesCount: number
  filesCount: number
  createdBy: string | null
  createdAt: string
  completedAt: string | null
  /** Está en «Completados». Conserva su grupo: al reabrirla vuelve ahí. */
  archivedAt: string | null
  updatedAt: string
}

export type TeamMember = {
  id: string
  name: string
  role: TenantRole
}

export type BoardFilter = {
  /** «Mis tareas»: solo las de esta persona. */
  mine?: string | null
  /** El filtro por persona. Con los dos puestos, las que comparten. */
  personId?: string | null
  /** Texto libre: título y notas, sin importar tildes ni mayúsculas. */
  query?: string
  /** «Ocultar listas». */
  hideDone?: boolean
  /** Solo las vencidas (el número del encabezado lleva acá). */
  onlyOverdue?: boolean
}

export type BoardSection = {
  group: BoardGroup
  /** Las del grupo que no están en «Completados», en su orden y sin filtrar. */
  all: BoardTask[]
  /** Las que pasan el filtro. */
  visible: BoardTask[]
}

export type BoardView = {
  sections: BoardSection[]
  /** «Completados»: de todos los grupos, lo más reciente arriba. */
  completed: { all: BoardTask[]; visible: BoardTask[] }
  counts: { open: number; total: number; overdue: number }
}

// ──────────────────────────────────────────────
// Texto
// ──────────────────────────────────────────────

/** Minúsculas y sin tildes: «grabación» encuentra «grabacion» y al revés. */
export function normalizeText(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

export function matchesSearch(task: Pick<BoardTask, 'title' | 'notes'>, query: string): boolean {
  const needle = normalizeText(query.trim())
  if (needle.length === 0) return true
  return normalizeText(`${task.title} ${task.notes ?? ''}`).includes(needle)
}

export function matchesPerson(
  task: Pick<BoardTask, 'responsibleIds' | 'involvedIds'>,
  personId: string,
): boolean {
  return task.responsibleIds.includes(personId) || task.involvedIds.includes(personId)
}

// ──────────────────────────────────────────────
// Fechas
// ──────────────────────────────────────────────

function parseIsoDay(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1))
}

function toIsoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  const d = parseIsoDay(iso)
  return toIsoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days)))
}

/** 0 = domingo … 6 = sábado. */
function weekday(iso: string): number {
  return parseIsoDay(iso).getUTCDay()
}

export type DueState = 'none' | 'done' | 'overdue' | 'today' | 'soon' | 'later'

/** Cómo viene el vencimiento. Lo que está listo nunca está vencido. */
export function dueState(dueDate: string | null, today: string, status: TaskStatus): DueState {
  if (!dueDate) return 'none'
  if (status === 'done') return 'done'
  if (dueDate < today) return 'overdue'
  if (dueDate === today) return 'today'
  if (dueDate <= addDays(today, 2)) return 'soon'
  return 'later'
}

export function isOverdue(task: Pick<BoardTask, 'dueDate' | 'status'>, today: string): boolean {
  return dueState(task.dueDate, today, task.status) === 'overdue'
}

const MONTHS_SHORT = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const

/** Días de `from` a `to` (negativo si ya pasó). */
function daysBetween(from: string, to: string): number {
  return Math.round((parseIsoDay(to).getTime() - parseIsoDay(from).getTime()) / 86_400_000)
}

/**
 * «Hoy», «Mañana», «Ayer» o «15 nov». El año va solo cuando hace falta para entenderla (a más de
 * seis meses): el 31 de diciembre, «4 ene» no necesita aclarar nada. Meses a mano y no `Intl`: el
 * ICU del server y el del navegador escriben distinto y eso rompe la hidratación.
 */
export function formatDue(dueDate: string, today: string): string {
  if (dueDate === today) return 'Hoy'
  if (dueDate === addDays(today, 1)) return 'Mañana'
  if (dueDate === addDays(today, -1)) return 'Ayer'
  const [year, month, day] = dueDate.split('-')
  const name = MONTHS_SHORT[Number(month) - 1]
  if (!name || !day) return dueDate
  const short = `${Number(day)} ${name}`
  return Math.abs(daysBetween(today, dueDate)) <= 180 ? short : `${short} ${year}`
}

const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] as const

/** `2026-11-20` → «vie 20 nov» (al lado de cada atajo del vencimiento). */
export function formatDayWithWeekday(iso: string): string {
  const [, month, day] = iso.split('-')
  const name = MONTHS_SHORT[Number(month) - 1] ?? ''
  const dayName = WEEKDAYS_SHORT[weekday(iso)] ?? ''
  return `${dayName} ${Number(day)} ${name}`.trim()
}

export type DueShortcut = { key: string; label: string; date: string }

/**
 * Los atajos del vencimiento: Hoy, Mañana, el viernes que viene y en dos semanas. Un jueves,
 * «Mañana» ya es el viernes: entra el lunes que viene en su lugar. Siempre cuatro y ninguno
 * repetido.
 */
export function dueShortcuts(today: string): DueShortcut[] {
  const dow = weekday(today)
  const tomorrow = addDays(today, 1)
  const friday = addDays(today, (5 - dow + 7) % 7 || 7)
  const third: DueShortcut =
    friday === tomorrow
      ? { key: 'monday', label: 'El lunes', date: addDays(today, (1 - dow + 7) % 7 || 7) }
      : { key: 'friday', label: 'El viernes', date: friday }
  return [
    { key: 'today', label: 'Hoy', date: today },
    { key: 'tomorrow', label: 'Mañana', date: tomorrow },
    third,
    { key: 'two-weeks', label: 'En dos semanas', date: addDays(today, 14) },
  ]
}

// ──────────────────────────────────────────────
// Columnas de un grupo
// ──────────────────────────────────────────────

export type ColumnDef =
  | { kind: 'fixed'; key: FixedColumn }
  | { kind: 'field'; key: string; field: BoardField }

export function showsColumn(group: Pick<BoardGroup, 'columns'>, key: FixedColumn): boolean {
  return key === 'status' || group.columns[key] !== false
}

export function showsField(group: Pick<BoardGroup, 'columns'>, fieldId: string): boolean {
  return group.columns[fieldId] === true
}

/** Las columnas de un grupo, de izquierda a derecha: las propias van pegadas al estado. */
export function columnsOf(
  group: Pick<BoardGroup, 'columns'>,
  fields: ReadonlyArray<BoardField>,
): ColumnDef[] {
  return FIXED_COLUMNS.filter((key) => showsColumn(group, key)).flatMap((key): ColumnDef[] =>
    key === 'status'
      ? [
          { kind: 'fixed', key },
          ...fields
            .filter((field) => showsField(group, field.id))
            .map((field): ColumnDef => ({ kind: 'field', key: field.id, field })),
        ]
      : [{ kind: 'fixed', key }],
  )
}

/** «Completados» junta tareas de todos los grupos: muestra las columnas propias que use alguno. */
export function completedColumns(
  groups: ReadonlyArray<Pick<BoardGroup, 'columns'>>,
  fields: ReadonlyArray<BoardField>,
): ColumnDef[] {
  const columns: Record<string, boolean> = {}
  for (const field of fields) {
    if (groups.some((group) => showsField(group, field.id))) columns[field.id] = true
  }
  return columnsOf({ columns }, fields)
}

export function optionOf(field: BoardField, task: Pick<BoardTask, 'fields'>): FieldOption | null {
  const value = task.fields[field.id]
  return value ? (field.options.find((option) => option.id === value) ?? null) : null
}

/** Las prioridades de siempre salen con los colores de siempre. */
const LEVEL_COLORS: Readonly<Record<string, GroupColor>> = {
  alta: 'coral',
  media: 'amber',
  baja: 'forest',
}
const OPTION_COLORS: readonly GroupColor[] = [
  'violet',
  'sky',
  'forest',
  'amber',
  'rose',
  'teal',
  'aqua',
  'coral',
  'slate',
]

/**
 * Las opciones de una columna, escritas separadas por coma. Al editar, la que sigue llamándose
 * igual conserva su id (y las tareas, su valor); y si una cambió de nombre en el mismo lugar, es la
 * misma con otro nombre.
 */
export function optionsFromText(
  text: string,
  previous: readonly FieldOption[],
  newId: () => string,
): FieldOption[] {
  const labels = [...new Set(text.split(',').map((label) => label.trim()))].filter(Boolean)
  const same = (a: string, b: string) => normalizeText(a) === normalizeText(b)
  const kept = labels.map((label) => previous.find((option) => same(option.label, label)) ?? null)
  const used = new Set(kept.flatMap((option) => (option ? [option.id] : [])))
  const colors = new Set(kept.flatMap((option) => (option ? [option.color] : [])))

  return labels.map((label, index) => {
    const old = kept[index]
    if (old) return { ...old, label }
    const renamed = previous[index]
    if (renamed && !used.has(renamed.id)) {
      used.add(renamed.id)
      return { ...renamed, label }
    }
    const color =
      LEVEL_COLORS[normalizeText(label)] ??
      OPTION_COLORS.find((option) => !colors.has(option)) ??
      'slate'
    colors.add(color)
    return { id: newId(), label, color }
  })
}

// ──────────────────────────────────────────────
// Reparto de estados
// ──────────────────────────────────────────────

/** Cuántas hay de cada estado, en el orden del menú; solo los que tienen alguna. */
export function statusBreakdown(
  tasks: ReadonlyArray<Pick<BoardTask, 'status'>>,
): Array<{ status: TaskStatus; count: number }> {
  const counts = new Map<TaskStatus, number>()
  for (const task of tasks) counts.set(task.status, (counts.get(task.status) ?? 0) + 1)
  return TASK_STATUSES.filter((status) => counts.has(status)).map((status) => ({
    status,
    count: counts.get(status) ?? 0,
  }))
}

// ──────────────────────────────────────────────
// El tablero
// ──────────────────────────────────────────────

export function compareByPosition(a: BoardTask, b: BoardTask): number {
  if (a.position !== b.position) return a.position - b.position
  return a.createdAt.localeCompare(b.createdAt)
}

/** Lo que se completó último, arriba (si no hay fecha de cierre, la última edición). */
export function compareByCompletion(a: BoardTask, b: BoardTask): number {
  const at = (task: BoardTask) => task.archivedAt ?? task.completedAt ?? task.updatedAt
  return at(b).localeCompare(at(a))
}

export function orderedGroups(groups: ReadonlyArray<BoardGroup>): BoardGroup[] {
  return [...groups].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
}

export function passesFilter(task: BoardTask, filter: BoardFilter, today: string): boolean {
  if (filter.hideDone && task.status === 'done') return false
  if (filter.mine && !matchesPerson(task, filter.mine)) return false
  if (filter.personId && !matchesPerson(task, filter.personId)) return false
  if (filter.onlyOverdue && !isOverdue(task, today)) return false
  return !filter.query || matchesSearch(task, filter.query)
}

/** ¿El filtro busca algo puntual? («Ocultar listas» solo no cuenta: no esconde grupos). */
export function isSearching(filter: BoardFilter): boolean {
  return Boolean(
    filter.mine || filter.personId || filter.onlyOverdue || (filter.query ?? '').trim(),
  )
}

/**
 * Arma lo que se ve: cada grupo con sus tareas en orden (lo listo se queda ahí hasta que se
 * manda a Completados) y, aparte, Completados. Una tarea cuyo grupo no llegó (borrado en otra
 * pestaña) cae en el primero.
 */
export function buildBoard(
  groups: ReadonlyArray<BoardGroup>,
  tasks: ReadonlyArray<BoardTask>,
  filter: BoardFilter,
  today: string,
): BoardView {
  const ordered = orderedGroups(groups)
  const byGroup = new Map<string, BoardTask[]>(ordered.map((group) => [group.id, []]))
  const fallback = ordered[0]?.id
  const completed: BoardTask[] = []
  const counts = { open: 0, total: 0, overdue: 0 }

  for (const task of tasks) {
    const list = byGroup.get(task.groupId) ?? (fallback ? byGroup.get(fallback) : undefined)
    if (!list) continue
    counts.total += 1
    if (task.status !== 'done') counts.open += 1
    if (isOverdue(task, today)) counts.overdue += 1
    if (task.archivedAt) completed.push(task)
    else list.push(task)
  }

  const visible = (list: BoardTask[]) => list.filter((task) => passesFilter(task, filter, today))
  completed.sort(compareByCompletion)
  return {
    sections: ordered.map((group) => {
      const all = (byGroup.get(group.id) ?? []).sort(compareByPosition)
      return { group, all, visible: visible(all) }
    }),
    completed: { all: completed, visible: visible(completed) },
    counts,
  }
}

/** Una columna por estado con las mismas tareas (sin Completados): primero lo que vence antes. */
export function buildKanban(
  tasks: ReadonlyArray<BoardTask>,
  filter: BoardFilter,
  today: string,
): Array<{ status: TaskStatus; tasks: BoardTask[] }> {
  const NO_DATE_LAST = '9999-12-31'
  return KANBAN_ORDER.filter((status) => !(filter.hideDone && status === 'done')).map((status) => ({
    status,
    tasks: tasks
      .filter(
        (task) => task.status === status && !task.archivedAt && passesFilter(task, filter, today),
      )
      .sort(
        (a, b) =>
          (a.dueDate ?? NO_DATE_LAST).localeCompare(b.dueDate ?? NO_DATE_LAST) ||
          compareByPosition(a, b),
      ),
  }))
}

/** Cuántas tareas abiertas tiene una persona (responsable o involucrada). */
export function openCountOf(tasks: ReadonlyArray<BoardTask>, personId: string): number {
  return tasks.filter((task) => task.status !== 'done' && matchesPerson(task, personId)).length
}

// ──────────────────────────────────────────────
// Orden
// ──────────────────────────────────────────────

/** La posición para una tarea nueva: al fondo del grupo o arriba de todo. */
export function newTaskPosition(
  groupTasks: ReadonlyArray<Pick<BoardTask, 'position'>>,
  where: 'top' | 'bottom',
): number {
  if (groupTasks.length === 0) return 1
  const positions = groupTasks.map((task) => task.position)
  return where === 'top' ? Math.min(...positions) - 1 : Math.max(...positions) + 1
}

/**
 * Meter `ids` en una lista ordenada, antes de `beforeId` (`null`: al final). Devuelve la
 * posición nueva de cada uno y, solo si entre las dos vecinas ya no entra un número, la de toda
 * la lista: así un arrastre toca una fila y no cuarenta.
 */
export function placeBefore(
  list: ReadonlyArray<{ id: string; position: number }>,
  ids: readonly string[],
  beforeId: string | null,
): Map<string, number> {
  const moving = new Set(ids)
  const rest = list.filter((item) => !moving.has(item.id))
  const found = beforeId ? rest.findIndex((item) => item.id === beforeId) : -1
  const index = found < 0 ? rest.length : found
  const before = rest[index - 1]?.position
  const after = rest[index]?.position

  const between = ids.map((_, i) => {
    if (before === undefined && after === undefined) return i + 1
    if (before === undefined) return (after as number) - ids.length + i
    if (after === undefined) return before + i + 1
    return before + ((after - before) * (i + 1)) / (ids.length + 1)
  })
  const chain = [before ?? Number.NEGATIVE_INFINITY, ...between, after ?? Number.POSITIVE_INFINITY]
  const fits = chain.every((value, i) => i === 0 || value > (chain[i - 1] as number))
  if (fits) return new Map(ids.map((id, i) => [id, between[i] as number]))

  const next = [
    ...rest.slice(0, index).map((item) => item.id),
    ...ids,
    ...rest.slice(index).map((item) => item.id),
  ]
  return new Map(next.map((id, i) => [id, i + 1]))
}

// ──────────────────────────────────────────────
// Personas
// ──────────────────────────────────────────────

/** Iniciales para el avatar: «Nacho Badra» → «NB», «luz» → «LU», «Socios (demo)» → «SD». */
export function initials(name: string): string {
  // Solo letras y números: «Socios (demo)» → «SD», no «S(».
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word.length > 0)
  const first = words[0] ?? ''
  const second = words[1] ?? ''
  const letters = second ? `${first.charAt(0)}${second.charAt(0)}` : first.slice(0, 2)
  return letters.toUpperCase() || '?'
}

/** Quien nunca cargó su nombre viene con el usuario de su mail: «ana.paz» → «Ana Paz». */
export function memberName(raw: string): string {
  const name = raw.trim()
  if (!/^[\p{Ll}\p{N}]+(?:[._-][\p{Ll}\p{N}]+)+$/u.test(name)) return name || 'Sin nombre'
  return name
    .split(/[._-]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** El primer nombre («Ana Paz» → «Ana»). */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name
}

/**
 * El color de cada persona. Sale de su id (no cambia de un día para el otro) y, si otra ya lo
 * tiene, se corre al siguiente libre: con un hash solo, dos socios caían en el mismo.
 */
export function personPaints(team: ReadonlyArray<Pick<TeamMember, 'id'>>): Map<string, Paint> {
  const size = PERSON_PAINTS.length
  const uses = new Array<number>(size).fill(0)
  const paints = new Map<string, Paint>()
  for (const { id } of [...team].sort((a, b) => a.id.localeCompare(b.id))) {
    let hash = 0
    for (let index = 0; index < id.length; index += 1) {
      hash = (hash * 31 + id.charCodeAt(index)) >>> 0
    }
    // El primero desde su lugar que esté entre los menos usados.
    const least = Math.min(...uses)
    let slot = hash % size
    while ((uses[slot] ?? 0) > least) slot = (slot + 1) % size
    uses[slot] = (uses[slot] ?? 0) + 1
    const paint = PERSON_PAINTS[slot]
    if (paint) paints.set(id, paint)
  }
  return paints
}

/** Quiénes del equipo ven un grupo (y, entonces, a quiénes se le puede dar una tarea suya). */
export function teamOf(
  group: Pick<BoardGroup, 'visibility'> | null | undefined,
  team: ReadonlyArray<TeamMember>,
): TeamMember[] {
  return team.filter((member) => group?.visibility !== 'owners' || member.role === 'owner')
}

/** Quiénes están en esas tareas y dejarían de verlas si pasan a un grupo que ve menos gente. */
export function losingSight(
  tasks: ReadonlyArray<Pick<BoardTask, 'groupId' | 'responsibleIds' | 'involvedIds'>>,
  target: BoardGroup | null | undefined,
  groups: ReadonlyArray<BoardGroup>,
  team: ReadonlyArray<TeamMember>,
): TeamMember[] {
  if (target?.visibility !== 'owners') return []
  const open = new Set(
    groups.filter((group) => group.visibility !== 'owners').map((group) => group.id),
  )
  return team.filter(
    (member) =>
      member.role !== 'owner' &&
      tasks.some(
        (task) =>
          open.has(task.groupId) &&
          (task.responsibleIds.includes(member.id) || task.involvedIds.includes(member.id)),
      ),
  )
}

/** ¿Algo que era solo de los socios pasa a la vista del resto del equipo? */
export function opensToTeam(
  tasks: ReadonlyArray<Pick<BoardTask, 'groupId'>>,
  target: BoardGroup | null | undefined,
  groups: ReadonlyArray<BoardGroup>,
  team: ReadonlyArray<TeamMember>,
): boolean {
  if (target?.visibility !== 'team' || team.every((member) => member.role === 'owner')) return false
  const closed = new Set(
    groups.filter((group) => group.visibility === 'owners').map((group) => group.id),
  )
  return tasks.some((task) => closed.has(task.groupId))
}

/**
 * El tablero como lo ve quien no es socio: sin los grupos de ellos ni las columnas que muestran solo
 * esos. A cada uno se lo recorta la base; esto es para «Ver como», donde los datos llegan con la
 * sesión del dueño que está mirando.
 */
export function asTeamSees<
  T extends {
    groups: BoardGroup[]
    fields: BoardField[]
    tasks: BoardTask[]
    doneTotal: number
    archivedTotal: number
  },
>(board: T): T {
  const groups = board.groups.filter((group) => group.visibility !== 'owners')
  const shown = new Set(groups.map((group) => group.id))
  const tasks = board.tasks.filter((task) => shown.has(task.groupId))
  return {
    ...board,
    groups,
    tasks,
    fields: board.fields.filter((field) => groups.some((group) => group.columns[field.id])),
    doneTotal: tasks.filter((task) => task.status === 'done').length,
    archivedTotal: tasks.filter((task) => task.archivedAt).length,
  }
}

/** «Luz», «Luz y Carla», «Luz, Carla y Juana». */
export function listNames(people: ReadonlyArray<Pick<TeamMember, 'name'>>): string {
  const names = people.map((member) => firstName(member.name))
  const last = names.pop()
  return names.length > 0 ? `${names.join(', ')} y ${last}` : (last ?? '')
}

// ──────────────────────────────────────────────
// Pegar una lista
// ──────────────────────────────────────────────

const LIST_MAX = 30
const TITLE_MAX = 160

/** Una lista pegada (de WhatsApp, de una nota): una tarea por renglón, sin viñetas ni números. */
export function splitTaskList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, LIST_MAX)
    .map((line) => line.slice(0, TITLE_MAX))
}
