/**
 * La campanita de Tareas. La base escribe una fila por persona y cambio
 * (`marketing_task_notices`); acá se juntan las que son un mismo gesto (mover cinco tareas de una
 * vez es un aviso, no cinco) y se redactan. Puro: lo usan la pantalla y los tests.
 */

import { formatDue } from './board'
import { isTaskStatus, STATUS_LABELS } from './constants'

export const NOTICE_KINDS = [
  'mention',
  'comment',
  'reply',
  'new',
  'deleted',
  'status',
  'group',
  'due',
  'owner',
  'people',
  'notes',
  'title',
  'field',
] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]

export function isNoticeKind(value: unknown): value is NoticeKind {
  return typeof value === 'string' && (NOTICE_KINDS as readonly string[]).includes(value)
}

export type NoticeRow = {
  id: string
  actorId: string
  taskId: string
  taskTitle: string
  updateId: string | null
  kind: NoticeKind
  fieldId: string | null
  oldValue: unknown
  newValue: unknown
  excerpt: string | null
  read: boolean
  createdAt: string
}

/** Un aviso como se lee: puede juntar varias filas. */
export type Notice = {
  id: string
  /** Las filas que junta (para marcarlas leídas todas). */
  ids: string[]
  first: NoticeRow
  count: number
  unread: boolean
}

/** Los mensajes van de a uno: cada uno dice algo distinto. */
const NEVER_TOGETHER: ReadonlySet<NoticeKind> = new Set(['mention', 'comment', 'reply'])

/**
 * Lo que alguien cambió de una vez comparte la hora exacta (es una sola transacción): mismo autor,
 * mismo instante, mismo cambio. Llegan de la más nueva a la más vieja y así quedan.
 */
export function groupNotices(rows: readonly NoticeRow[]): Notice[] {
  const notices: Notice[] = []
  const byKey = new Map<string, Notice>()
  for (const row of rows) {
    const key = NEVER_TOGETHER.has(row.kind)
      ? row.id
      : [row.createdAt, row.actorId, row.kind, row.fieldId, JSON.stringify(row.newValue)].join('|')
    const known = byKey.get(key)
    if (known) {
      known.ids.push(row.id)
      known.count += 1
      known.unread ||= !row.read
      continue
    }
    const notice: Notice = { id: row.id, ids: [row.id], first: row, count: 1, unread: !row.read }
    byKey.set(key, notice)
    notices.push(notice)
  }
  return notices
}

export type NoticeContext = {
  me: string
  today: string
  nameOf: (userId: string) => string
  /** El nombre de hoy de la tarea; `null` si ya no está. */
  taskTitle: (taskId: string) => string | null
  groupName: (groupId: string) => string | null
  fieldName: (fieldId: string) => string | null
  optionLabel: (fieldId: string, optionId: string) => string | null
}

/** Un pedazo de la frase; `strong` va en negrita. */
export type NoticePart = { text: string; strong?: true }

const asIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []

/** «**Porte** pasó **Cierre de cajas** a En curso». */
export function noticeText(notice: Notice, context: NoticeContext): NoticePart[] {
  const row = notice.first
  const many = notice.count > 1
  const who: NoticePart = { text: context.nameOf(row.actorId), strong: true }
  const task: NoticePart = {
    text: many ? `${notice.count} tareas` : (context.taskTitle(row.taskId) ?? row.taskTitle),
    strong: true,
  }
  const say = (before: string, after = ''): NoticePart[] => [
    who,
    { text: ` ${before} ` },
    task,
    ...(after ? [{ text: ` ${after}` }] : []),
  ]
  const value = row.newValue
  const mine = (list: unknown) => asIds(list).includes(context.me)

  switch (row.kind) {
    case 'mention':
      return say('te etiquetó en')
    case 'comment':
      return say('comentó en')
    case 'reply':
      return say('respondió en')
    case 'new':
      return many ? say('te sumó a', 'nuevas') : say('te sumó a una tarea nueva:')
    case 'deleted':
      return say(many ? 'borró' : 'borró la tarea')
    case 'status': {
      const now = (value ?? {}) as { s?: unknown; a?: unknown }
      const before = (row.oldValue ?? {}) as { s?: unknown; a?: unknown }
      if (now.a === true) return say('completó')
      if (now.s === before.s && before.a === true) return say('sacó', 'de Completados')
      return say('pasó', isTaskStatus(now.s) ? `a ${STATUS_LABELS[now.s]}` : 'a otro estado')
    }
    case 'group':
      return say(
        'movió',
        `a ${(typeof value === 'string' && context.groupName(value)) || 'otro grupo'}`,
      )
    case 'due':
      return typeof value === 'string'
        ? say(
            'cambió la fecha de',
            ((day) => (/^\d/.test(day) ? `al ${day}` : `a ${day.toLowerCase()}`))(
              formatDue(value, context.today),
            ),
          )
        : say('sacó la fecha de')
    case 'owner': {
      const names = asIds(value).map(context.nameOf)
      if (mine(value) && !mine(row.oldValue)) return say('te puso como responsable de')
      if (names.length === 0) return say('dejó sin responsable')
      return [who, { text: ` puso a ${names.join(' y ')} como responsable de ` }, task]
    }
    case 'people':
      if (mine(value) && !mine(row.oldValue)) return say('te sumó a')
      if (mine(row.oldValue) && !mine(value)) return say('te sacó de')
      return say('cambió los involucrados de')
    case 'notes':
      return say('editó las notas de')
    case 'title':
      return say('le cambió el nombre a')
    case 'field': {
      const column = (row.fieldId && context.fieldName(row.fieldId)) || 'un dato'
      const label =
        row.fieldId && typeof value === 'string' ? context.optionLabel(row.fieldId, value) : null
      return say(`cambió ${column} de`, label ? `a ${label}` : '')
    }
  }
}

export function noticePlain(parts: readonly NoticePart[]): string {
  return parts.map((part) => part.text).join('')
}

/** «Recién», «Hace 5 min», «Hace 3 h» o, de ayer para atrás, el día y la hora. */
export function timeAgo(iso: string, now: number, moment: (iso: string) => string): string {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'Recién'
  if (minutes < 60) return `Hace ${minutes} min`
  if (minutes < 1440) return `Hace ${Math.round(minutes / 60)} h`
  return moment(iso)
}
