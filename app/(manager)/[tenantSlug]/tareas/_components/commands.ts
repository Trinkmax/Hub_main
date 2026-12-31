'use client'

import {
  applyTaskEdits,
  createGroup,
  moveGroups,
  saveField,
  setFieldDeleted,
  setGroupDeleted,
  updateGroup,
} from '@/lib/marketing/actions'
import {
  type BoardField,
  type BoardGroup,
  type BoardTask,
  compareByPosition,
  listNames,
  losingSight,
  newTaskPosition,
  opensToTeam,
  orderedGroups,
  placeBefore,
  type TeamMember,
  teamOf,
} from '@/lib/marketing/board'
import { STATUS_LABELS, type TaskStatus } from '@/lib/marketing/constants'
import {
  type BoardOp,
  type BoardState,
  duplicateEdits,
  effectiveEdit,
  type TaskChange,
  type TaskEdit,
  undoOf,
} from '@/lib/marketing/patches'

/**
 * Lo que se puede hacer en el tablero. Cada orden pinta el cambio al instante, lo guarda y, si
 * mueve o borra algo, lo avisa con su «Deshacer». Lee siempre el estado del momento (`get`), así
 * las funciones son las mismas toda la vida y las filas no se redibujan por ellas.
 */

export type Snapshot = BoardState & {
  me: string
  canManage: boolean
  team: readonly TeamMember[]
}

export type Outcome = { ok: true } | { ok: false; message: string }
export type Say = (text: string | null, action?: { label: string; run: () => void }) => void

export type CommandDeps = {
  slug: string
  get: () => Snapshot
  /** Pinta `op`, guarda con `call` y avisa si no salió. */
  commit: (op: BoardOp, call: () => Promise<Outcome>) => Promise<boolean>
  say: Say
  /** Las elegidas pasan a ser estas. */
  setPicked: (ids: readonly string[]) => void
}

type Change = TaskChange | ((task: BoardTask, index: number) => TaskChange | null)
type Message = (count: number) => string

export type Commands = ReturnType<typeof createCommands>

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many.replace('N', String(count))

export function createCommands({ slug, get, commit, say, setPicked }: CommandDeps) {
  const context = () => ({ userId: get().me, now: new Date().toISOString() })
  const groupName = (id: string) =>
    get().groups.find((group) => group.id === id)?.name ?? 'otro grupo'

  function tasksOf(ids: readonly string[]): BoardTask[] {
    const byId = new Map(get().tasks.map((task) => [task.id, task]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  function send(edits: readonly TaskEdit[], restore?: readonly BoardTask[]) {
    return commit({ kind: 'tasks', edits, context: context(), restore }, () =>
      applyTaskEdits(slug, edits),
    )
  }

  function apply(ids: readonly string[], change: Change, message?: Message) {
    const before = tasksOf(ids)
    const edits = before.flatMap((task, index) => {
      const wanted = typeof change === 'function' ? change(task, index) : change
      return (wanted && effectiveEdit(task, wanted)) ?? []
    })
    if (edits.length === 0) return
    const byId = new Map(before.map((task) => [task.id, task]))
    const undo = edits.flatMap((edit) => {
      const task = byId.get(edit.id)
      return task ? undoOf(task, edit) : []
    })
    const gone = edits.flatMap((edit) => (edit.deleted ? (byId.get(edit.id) ?? []) : []))

    void send(edits)
    if (message) {
      say(message(edits.length), { label: 'Deshacer', run: () => void send(undo, gone) })
    }
  }

  /** Cambiar un dato: de a una se ve en la fila; en varias, se avisa. */
  function change(ids: readonly string[], value: Change) {
    apply(
      ids,
      value,
      ids.length > 1
        ? (count) => plural(count, '1 tarea actualizada.', 'N tareas actualizadas.')
        : undefined,
    )
  }

  /** Las de un grupo que se ven en él, en orden (sin las de `Completados`). */
  function siblings(groupId: string): BoardTask[] {
    return get()
      .tasks.filter((task) => task.groupId === groupId && !task.archivedAt)
      .sort(compareByPosition)
  }

  /** Llevar tareas a un grupo, antes de `beforeId` (o al fondo). */
  function place(ids: readonly string[], groupId: string, beforeId: string | null) {
    const moving = tasksOf(ids)
    const changesGroup = moving.some((task) => task.groupId !== groupId || task.archivedAt)
    const positions = placeBefore(siblings(groupId), ids, beforeId)
    const touched = [...ids, ...[...positions.keys()].filter((id) => !ids.includes(id))]
    const name = groupName(groupId)
    const { groups, team } = get()
    const target = groups.find((group) => group.id === groupId)
    const losing = losingSight(moving, target, groups, team)
    const them = ids.length === 1 ? 'la' : 'las'
    const warning =
      losing.length > 0
        ? ` ${listNames(losing)} ${losing.length === 1 ? 'deja' : 'dejan'} de ver${them}.`
        : opensToTeam(moving, target, groups, team)
          ? ` Ahora ${them} ve todo el equipo.`
          : ''
    apply(
      touched,
      (task) => ({
        position: positions.get(task.id) ?? task.position,
        ...(ids.includes(task.id) ? { groupId, archived: false } : {}),
      }),
      changesGroup
        ? () =>
            plural(ids.length, `Tarea movida a ${name}.`, `N tareas movidas a ${name}.`) + warning
        : undefined,
    )
  }

  return {
    change,

    setStatus(ids: readonly string[], status: TaskStatus) {
      const [only] = ids.length === 1 ? tasksOf(ids) : []
      if (only?.archivedAt && status !== 'done') {
        // Ya no está lista: la base la saca de Completados.
        apply(ids, { status }, () => `Ya no está lista: volvió a ${groupName(only.groupId)}.`)
        return
      }
      change(ids, { status })
    },

    /** Soltar una tarjeta en otra columna del Kanban. */
    dropOnStatus(ids: readonly string[], status: TaskStatus) {
      apply(ids, { status }, (count) =>
        plural(
          count,
          `Pasó a ${STATUS_LABELS[status]}.`,
          `N tareas pasaron a ${STATUS_LABELS[status]}.`,
        ),
      )
    },

    /** A «Completados». */
    complete(ids: readonly string[]) {
      apply(ids, { status: 'done', archived: true }, (count) =>
        plural(count, 'Tarea completada.', 'N tareas completadas.'),
      )
    },

    /** De «Completados» de vuelta a su grupo, todavía lista. */
    bringBack(ids: readonly string[]) {
      const [first] = tasksOf(ids)
      apply(ids, { archived: false }, (count) =>
        plural(
          count,
          `Tarea movida a ${groupName(first?.groupId ?? '')}.`,
          'N tareas volvieron a su grupo.',
        ),
      )
    },

    place,

    /** Alt + flechas: un lugar arriba o abajo. */
    step(id: string, direction: 1 | -1) {
      const [task] = tasksOf([id])
      if (!task || task.archivedAt) return
      const list = siblings(task.groupId)
      const target = list.findIndex((item) => item.id === id) + direction
      if (target < 0 || target >= list.length) return
      place([id], task.groupId, list[direction === 1 ? target + 1 : target]?.id ?? null)
    },

    duplicate(ids: readonly string[], keepPicked: boolean) {
      const { tasks, team, groups } = get()
      const byGroup = new Map(
        groups.map((group) => [group.id, new Set(teamOf(group, team).map((member) => member.id))]),
      )
      const edits = duplicateEdits(
        tasksOf(ids),
        tasks,
        () => crypto.randomUUID(),
        (task, personId) => byGroup.get(task.groupId)?.has(personId) ?? false,
      )
      if (edits.length === 0) return
      const copies = edits.map((edit) => edit.id)
      void send(edits)
      if (keepPicked) setPicked(copies)
      say(
        plural(
          copies.length,
          'Tarea duplicada.',
          keepPicked
            ? 'N tareas duplicadas. Quedaron seleccionadas las copias.'
            : 'N tareas duplicadas.',
        ),
        {
          label: 'Deshacer',
          run: () => {
            if (keepPicked) setPicked([])
            void send(copies.map((id) => ({ id, deleted: true })))
          },
        },
      )
    },

    /** La borra un socio o quien la creó: de varias, se borran las que se puede. */
    remove(ids: readonly string[]) {
      const { canManage, me } = get()
      const allowed = tasksOf(ids).filter((task) => canManage || task.createdBy === me)
      const skipped = ids.length - allowed.length
      apply(
        allowed.map((task) => task.id),
        { deleted: true },
        (count) =>
          plural(count, 'Tarea borrada.', 'N tareas borradas.') +
          (skipped > 0 ? ' Las demás las borra un socio o quien las creó.' : ''),
      )
    },

    /** Una tarea nueva, o una por renglón si se pegó una lista. Quedan al fondo del grupo. */
    add(groupId: string, titles: readonly string[], extra: Omit<TaskChange, 'title'> = {}) {
      const start = newTaskPosition(siblings(groupId), 'bottom')
      const edits = titles.map(
        (title, index): TaskEdit => ({
          id: crypto.randomUUID(),
          create: true,
          groupId,
          title,
          position: start + index,
          ...extra,
        }),
      )
      void send(edits)
      if (edits.length > 1) {
        say(`${edits.length} tareas agregadas.`, {
          label: 'Deshacer',
          run: () => void send(edits.map(({ id }) => ({ id, deleted: true }))),
        })
      }
    },

    /** Va último. Devuelve su id, para bajar hasta él. */
    createGroup(input: Omit<BoardGroup, 'id' | 'position'>): string {
      const id = crypto.randomUUID()
      const last = get().groups.reduce((max, group) => Math.max(max, group.position), 0)
      const group: BoardGroup = { ...input, id, position: last + 1 }
      void commit({ kind: 'group', group }, () => createGroup(slug, { ...input, id }))
      return id
    },

    updateGroup(group: BoardGroup, changes: Partial<Omit<BoardGroup, 'id' | 'position'>>) {
      void commit({ kind: 'group', group: { ...group, ...changes } }, () =>
        updateGroup(slug, { id: group.id, ...changes }),
      )
    },

    removeGroup(group: BoardGroup) {
      const tasks = get().tasks.filter((task) => task.groupId === group.id)
      void commit({ kind: 'groupRemoved', id: group.id }, () =>
        setGroupDeleted(slug, { id: group.id, deleted: true }),
      )
      say('Grupo borrado.', {
        label: 'Deshacer',
        run: () =>
          void commit({ kind: 'groupRestored', group, tasks }, () =>
            setGroupDeleted(slug, { id: group.id, deleted: false }),
          ),
      })
    },

    /** Mover un grupo antes de otro (o al final). */
    placeGroup(id: string, beforeId: string | null) {
      const list = orderedGroups(get().groups)
      const current = list.findIndex((group) => group.id === id)
      if (current < 0 || beforeId === id || (list[current + 1]?.id ?? null) === beforeId) return
      const positions = placeBefore(list, [id], beforeId)
      const before = new Map(
        list.filter((group) => positions.has(group.id)).map((group) => [group.id, group.position]),
      )
      const move = (to: ReadonlyMap<string, number>) =>
        commit({ kind: 'groupsOrder', positions: to }, () =>
          moveGroups(
            slug,
            [...to].map(([groupId, position]) => ({ id: groupId, position })),
          ),
        )
      void move(positions)
      say('Grupo movido.', { label: 'Deshacer', run: () => void move(before) })
    },

    saveField(
      field: BoardField | null,
      input: Omit<BoardField, 'id' | 'position'>,
      groupId: string,
    ) {
      const { fields, groups } = get()
      if (field) {
        void commit({ kind: 'field', field: { ...field, ...input } }, () =>
          saveField(slug, { id: field.id, ...input }),
        )
        return
      }
      const id = crypto.randomUUID()
      const last = fields.reduce((max, item) => Math.max(max, item.position), 0)
      const group = groups.find((item) => item.id === groupId)
      void commit({ kind: 'field', field: { ...input, id, position: last + 1 } }, () =>
        saveField(slug, { id, ...input, groupId }),
      )
      // La acción la prende en el grupo; acá solo se pinta.
      if (group) {
        void commit(
          { kind: 'group', group: { ...group, columns: { ...group.columns, [id]: true } } },
          async () => ({ ok: true }),
        )
      }
    },

    removeField(field: BoardField) {
      void commit({ kind: 'fieldRemoved', id: field.id }, () =>
        setFieldDeleted(slug, { id: field.id, deleted: true }),
      )
      say('Columna borrada.', {
        label: 'Deshacer',
        run: () =>
          void commit({ kind: 'field', field }, () =>
            setFieldDeleted(slug, { id: field.id, deleted: false }),
          ),
      })
    },
  }
}
