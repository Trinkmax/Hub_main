'use client'

import { Clock, MessageCircle, Paperclip } from 'lucide-react'
import { memo } from 'react'
import { type BoardTask, formatDue, isOverdue } from '@/lib/marketing/board'
import {
  GROUP_PAINT,
  STATUS_LABELS,
  STATUS_PAINT,
  type TaskStatus,
} from '@/lib/marketing/constants'
import { cn } from '@/lib/utils'
import { Avatars } from './avatar'
import { paintStyle, useBoard } from './board-context'
import { Tick } from './task-row'

/** Las mismas tareas, una columna por estado y primero lo que vence antes. */
export function Kanban({
  columns,
  picked,
  over,
  completed,
  onSeeCompleted,
}: {
  columns: ReadonlyArray<{ status: TaskStatus; tasks: BoardTask[] }>
  picked: ReadonlySet<string>
  /** La columna sobre la que se está por soltar. */
  over: TaskStatus | null
  /** Cuántas hay en «Completados» (acá no se muestran). */
  completed: number
  onSeeCompleted: () => void
}) {
  const { ui } = useBoard()
  return (
    <div className="kanban">
      {columns.map(({ status, tasks }) => (
        <section
          key={status}
          className={cn('kcol', over === status && 'over')}
          data-s={status}
          aria-label={STATUS_LABELS[status]}
        >
          <div className="kh">
            <h2 style={paintStyle(STATUS_PAINT[status])}>{STATUS_LABELS[status]}</h2>
            <span className="mut">{tasks.length}</span>
          </div>
          <div className="kl">
            {tasks.map((task) => (
              <Card
                key={task.id}
                task={task}
                picking={picked.size > 0}
                picked={picked.has(task.id)}
              />
            ))}
          </div>
          <button
            type="button"
            className="kadd"
            onClick={() => ui.dialog({ kind: 'task', status })}
          >
            + Agregar tarea
          </button>
          {status === 'done' && completed > 0 ? (
            <button type="button" className="kadd" onClick={onSeeCompleted}>
              Ver completados ({completed})
            </button>
          ) : null}
        </section>
      ))}
    </div>
  )
}

const Card = memo(function Card({
  task,
  picking,
  picked,
}: {
  task: BoardTask
  picking: boolean
  picked: boolean
}) {
  const { ui, commands, groups, today, nameOf } = useBoard()
  const group = groups.find((item) => item.id === task.groupId)
  const people = [...new Set([...task.responsibleIds, ...task.involvedIds])]
  const late = isOverdue(task, today)
  const open = () => (picking ? ui.pick([task.id]) : ui.openTask(task.id))

  return (
    <article className={cn('kc', picked && 'sld')} data-t={task.id}>
      <div className="kt">
        <button
          type="button"
          className="kn"
          aria-pressed={picking ? picked : undefined}
          onClick={open}
        >
          {picking ? <Tick on={picked} /> : null}
          {task.title}
        </button>
        <button
          type="button"
          className="dots"
          aria-label={`Más opciones de ${task.title}`}
          onClick={(event) => ui.menu(event.currentTarget, { kind: 'task', ids: [task.id] })}
        >
          ···
        </button>
      </div>
      {group ? (
        <div className="kg">
          <i className="sq" style={{ background: GROUP_PAINT[group.color].bg }} />
          {group.name}
        </div>
      ) : null}
      {task.dueDate || task.updatesCount || task.filesCount || people.length > 0 ? (
        <div className="kf">
          {task.dueDate ? (
            <button
              type="button"
              className={cn('kd', late && 'late')}
              aria-label={`Vencimiento: ${formatDue(task.dueDate, today)}${late ? ', vencida' : ''}`}
              onClick={(event) => ui.menu(event.currentTarget, { kind: 'due', ids: [task.id] })}
            >
              <Clock aria-hidden />
              {formatDue(task.dueDate, today)}
            </button>
          ) : null}
          {task.updatesCount > 0 ? (
            <button
              type="button"
              aria-label={`Actualizaciones: ${task.updatesCount}`}
              onClick={() => ui.openTask(task.id)}
            >
              <MessageCircle aria-hidden />
              {task.updatesCount}
            </button>
          ) : null}
          {task.filesCount > 0 ? (
            <button
              type="button"
              aria-label={`Adjuntos: ${task.filesCount}`}
              onClick={() => ui.openTask(task.id, 'files')}
            >
              <Paperclip aria-hidden />
              {task.filesCount}
            </button>
          ) : null}
          {people.length > 0 ? (
            <button
              type="button"
              className="ka pp"
              aria-label={people.map(nameOf).join(', ')}
              onClick={open}
            >
              <Avatars ids={people} />
            </button>
          ) : null}
        </div>
      ) : null}
      {task.status === 'done' ? (
        <button type="button" className="mv" onClick={() => commands.complete(ui.scope(task.id))}>
          Mover a completados
        </button>
      ) : null}
    </article>
  )
})
