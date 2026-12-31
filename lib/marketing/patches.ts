/**
 * Lo que se le hace a una tarea (o a varias) y cómo se deshace. Puro: la pantalla lo pinta al
 * instante con `applyEdits`, la acción manda lo mismo a la base (`toRpcItems` →
 * `marketing_apply_tasks`) y «Deshacer» es la edición inversa (`undoOf`). Al pasar todo por acá,
 * lo que se ve y lo que se guarda no pueden decir cosas distintas.
 */

import type { BoardField, BoardGroup, BoardTask } from './board'
import type { TaskStatus } from './constants'

/** Solo lo que cambia. */
export type TaskChange = {
  title?: string
  status?: TaskStatus
  dueDate?: string | null
  notes?: string | null
  groupId?: string
  position?: number
  /** En «Completados» (o de vuelta en su grupo). */
  archived?: boolean
  deleted?: boolean
  /** Columnas propias: se mezclan con las que tenía; `null` la deja sin definir. */
  fields?: Readonly<Record<string, string | null>>
  /** Van enteras. */
  responsibleIds?: readonly string[]
  involvedIds?: readonly string[]
}

export type TaskEdit = { id: string; create?: true } & TaskChange

type EditContext = { userId: string; now: string }

// ──────────────────────────────────────────────
// Aplicar
// ──────────────────────────────────────────────

function mergeFields(
  current: Readonly<Record<string, string>>,
  change: Readonly<Record<string, string | null>>,
): Record<string, string> {
  const next: Record<string, string> = { ...current }
  for (const [fieldId, optionId] of Object.entries(change)) {
    if (optionId === null) delete next[fieldId]
    else next[fieldId] = optionId
  }
  return next
}

export function applyChange(task: BoardTask, change: TaskChange, context: EditContext): BoardTask {
  const status = change.status ?? task.status
  const archived = change.archived ?? task.archivedAt !== null
  return {
    ...task,
    title: change.title ?? task.title,
    status,
    dueDate: change.dueDate !== undefined ? change.dueDate : task.dueDate,
    notes: change.notes !== undefined ? change.notes : task.notes,
    groupId: change.groupId ?? task.groupId,
    position: change.position ?? task.position,
    fields: change.fields ? mergeFields(task.fields, change.fields) : task.fields,
    responsibleIds: change.responsibleIds ? [...change.responsibleIds] : task.responsibleIds,
    involvedIds: change.involvedIds ? [...change.involvedIds] : task.involvedIds,
    completedAt: status === 'done' ? (task.completedAt ?? context.now) : null,
    // Lo mismo que hace la base: al reabrirla sale de Completados.
    archivedAt: archived && status === 'done' ? (task.archivedAt ?? context.now) : null,
    updatedAt: context.now,
  }
}

/** Una tarea nueva, como la va a dejar la base. */
export function newTaskFrom(edit: TaskEdit, context: EditContext): BoardTask {
  const blank: BoardTask = {
    id: edit.id,
    groupId: edit.groupId ?? '',
    title: edit.title ?? '',
    status: 'todo',
    dueDate: null,
    notes: null,
    position: 0,
    responsibleIds: [],
    involvedIds: [],
    fields: {},
    updatesCount: 0,
    filesCount: 0,
    createdBy: context.userId,
    createdAt: context.now,
    completedAt: null,
    archivedAt: null,
    updatedAt: context.now,
  }
  return applyChange(blank, edit, context)
}

/**
 * El tablero después de esas ediciones. Es repetible: si la base ya las guardó y la lista llega
 * con ellas puestas, aplicarlas otra vez no cambia nada. `restore` son las tareas que vuelven de
 * un borrado (la lista ya no las tiene).
 */
export function applyEdits(
  tasks: readonly BoardTask[],
  edits: readonly TaskEdit[],
  context: EditContext,
  restore: readonly BoardTask[] = [],
): BoardTask[] {
  const byId = new Map(edits.map((edit) => [edit.id, edit]))
  const present = new Set(tasks.map((task) => task.id))
  const incoming = [
    ...restore.filter((task) => !present.has(task.id)),
    ...edits
      .filter((edit) => edit.create && !present.has(edit.id))
      .map((edit) => newTaskFrom(edit, context)),
  ]
  return [...tasks, ...incoming].flatMap((task) => {
    const edit = byId.get(task.id)
    if (!edit) return [task]
    if (edit.deleted) return []
    return [applyChange(task, edit, context)]
  })
}

// ──────────────────────────────────────────────
// ¿Cambia algo? / Deshacer
// ──────────────────────────────────────────────

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id))

/** La edición sin lo que ya estaba así, o `null` si no queda nada. */
export function effectiveEdit(task: BoardTask, change: TaskChange): TaskEdit | null {
  const next: TaskChange = {}
  if (change.title !== undefined && change.title !== task.title) next.title = change.title
  if (change.status !== undefined && change.status !== task.status) next.status = change.status
  if (change.dueDate !== undefined && change.dueDate !== task.dueDate) next.dueDate = change.dueDate
  if (change.notes !== undefined && change.notes !== task.notes) next.notes = change.notes
  if (change.groupId !== undefined && change.groupId !== task.groupId) next.groupId = change.groupId
  if (change.position !== undefined && change.position !== task.position) {
    next.position = change.position
  }
  if (change.archived !== undefined && change.archived !== (task.archivedAt !== null)) {
    next.archived = change.archived
  }
  if (change.deleted) next.deleted = true
  if (change.fields) {
    const fields = Object.entries(change.fields).filter(
      ([fieldId, optionId]) => (task.fields[fieldId] ?? null) !== optionId,
    )
    if (fields.length > 0) next.fields = Object.fromEntries(fields)
  }
  if (change.responsibleIds && !sameIds(change.responsibleIds, task.responsibleIds)) {
    next.responsibleIds = change.responsibleIds
  }
  if (change.involvedIds && !sameIds(change.involvedIds, task.involvedIds)) {
    next.involvedIds = change.involvedIds
  }
  return Object.keys(next).length > 0 ? { id: task.id, ...next } : null
}

/** La edición que deja la tarea como estaba antes de `change`. */
export function undoOf(task: BoardTask, change: TaskChange): TaskEdit {
  const undo: TaskEdit = { id: task.id }
  if (change.title !== undefined) undo.title = task.title
  if (change.status !== undefined) undo.status = task.status
  // Cambiar el estado puede sacarla de Completados: se guarda dónde estaba.
  if (change.archived !== undefined || change.status !== undefined) {
    undo.archived = task.archivedAt !== null
  }
  if (change.dueDate !== undefined) undo.dueDate = task.dueDate
  if (change.notes !== undefined) undo.notes = task.notes
  if (change.groupId !== undefined) undo.groupId = task.groupId
  if (change.position !== undefined) undo.position = task.position
  if (change.deleted) undo.deleted = false
  if (change.fields) {
    undo.fields = Object.fromEntries(
      Object.keys(change.fields).map((fieldId) => [fieldId, task.fields[fieldId] ?? null]),
    )
  }
  if (change.responsibleIds) undo.responsibleIds = task.responsibleIds
  if (change.involvedIds) undo.involvedIds = task.involvedIds
  return undo
}

// ──────────────────────────────────────────────
// Duplicar
// ──────────────────────────────────────────────

const COPY = ' (copia)'
const TITLE_MAX = 160

/** Un lugar justo abajo de la tarea, antes de la que sigue en su grupo. */
function positionAfter(task: BoardTask, all: readonly BoardTask[]): number {
  const next = all
    .filter((other) => other.groupId === task.groupId && other.position > task.position)
    .reduce<number | null>(
      (min, other) => (min === null ? other.position : Math.min(min, other.position)),
      null,
    )
  return next === null ? task.position + 1 : (task.position + next) / 2
}

/**
 * Las copias de esas tareas, cada una justo abajo de la suya: con todo menos la conversación y
 * los adjuntos. `sees` deja afuera a quien no ve el grupo (la base no lo aceptaría).
 */
export function duplicateEdits(
  tasks: readonly BoardTask[],
  all: readonly BoardTask[],
  newId: () => string,
  sees: (task: BoardTask, personId: string) => boolean,
): TaskEdit[] {
  return tasks.map((task) => ({
    id: newId(),
    create: true,
    groupId: task.groupId,
    title: `${task.title.slice(0, TITLE_MAX - COPY.length)}${COPY}`,
    status: task.status,
    dueDate: task.dueDate,
    notes: task.notes,
    position: positionAfter(task, all),
    archived: task.archivedAt !== null,
    fields: { ...task.fields },
    responsibleIds: task.responsibleIds.filter((id) => sees(task, id)),
    involvedIds: task.involvedIds.filter((id) => sees(task, id)),
  }))
}

// ──────────────────────────────────────────────
// Grupos y columnas propias
// ──────────────────────────────────────────────

export type BoardState = {
  groups: readonly BoardGroup[]
  fields: readonly BoardField[]
  tasks: readonly BoardTask[]
}

/** Lo que se pinta antes de que conteste la base. */
export type BoardOp =
  | {
      kind: 'tasks'
      edits: readonly TaskEdit[]
      context: EditContext
      restore?: readonly BoardTask[]
    }
  | { kind: 'group'; group: BoardGroup }
  | { kind: 'groupRemoved'; id: string }
  | { kind: 'groupRestored'; group: BoardGroup; tasks: readonly BoardTask[] }
  | { kind: 'groupsOrder'; positions: ReadonlyMap<string, number> }
  | { kind: 'field'; field: BoardField }
  | { kind: 'fieldRemoved'; id: string }

function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  return list.some((current) => current.id === item.id)
    ? list.map((current) => (current.id === item.id ? item : current))
    : [...list, item]
}

export function reduceBoard(state: BoardState, op: BoardOp): BoardState {
  switch (op.kind) {
    case 'tasks':
      return { ...state, tasks: applyEdits(state.tasks, op.edits, op.context, op.restore) }
    case 'group':
      return { ...state, groups: upsert(state.groups, op.group) }
    case 'groupRemoved':
      return {
        ...state,
        groups: state.groups.filter((group) => group.id !== op.id),
        tasks: state.tasks.filter((task) => task.groupId !== op.id),
      }
    case 'groupRestored': {
      const present = new Set(state.tasks.map((task) => task.id))
      return {
        ...state,
        groups: upsert(state.groups, op.group),
        tasks: [...state.tasks, ...op.tasks.filter((task) => !present.has(task.id))],
      }
    }
    case 'groupsOrder':
      return {
        ...state,
        groups: state.groups.map((group) => ({
          ...group,
          position: op.positions.get(group.id) ?? group.position,
        })),
      }
    case 'field':
      return { ...state, fields: upsert(state.fields, op.field) }
    case 'fieldRemoved':
      return { ...state, fields: state.fields.filter((field) => field.id !== op.id) }
  }
}

// ──────────────────────────────────────────────
// Hacia la base
// ──────────────────────────────────────────────

/** Un elemento de `marketing_apply_tasks(p_items)`: solo las claves de lo que cambia. */
export type TaskRpcItem = {
  id: string
  new?: true
  title?: string
  status?: TaskStatus
  due?: string | null
  notes?: string | null
  group?: string
  position?: number
  archived?: boolean
  deleted?: boolean
  fields?: Record<string, string | null>
  owners?: string[]
  involved?: string[]
}

export function toRpcItems(edits: readonly TaskEdit[]): TaskRpcItem[] {
  return edits.map((edit) => {
    const item: TaskRpcItem = { id: edit.id }
    if (edit.create) item.new = true
    if (edit.title !== undefined) item.title = edit.title
    if (edit.status !== undefined) item.status = edit.status
    if (edit.dueDate !== undefined) item.due = edit.dueDate
    if (edit.notes !== undefined) item.notes = edit.notes
    if (edit.groupId !== undefined) item.group = edit.groupId
    if (edit.position !== undefined) item.position = edit.position
    if (edit.archived !== undefined) item.archived = edit.archived
    if (edit.deleted !== undefined) item.deleted = edit.deleted
    if (edit.fields !== undefined) item.fields = { ...edit.fields }
    if (edit.responsibleIds !== undefined) item.owners = [...edit.responsibleIds]
    if (edit.involvedIds !== undefined) item.involved = [...edit.involvedIds]
    return item
  })
}
