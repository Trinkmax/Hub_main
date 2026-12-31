'use client'

import { Check, GripVertical, MessageCircle, Paperclip, UserRound } from 'lucide-react'
import { memo, useEffect, useRef } from 'react'
import {
  type BoardTask,
  type ColumnDef,
  formatDue,
  isOverdue,
  optionOf,
} from '@/lib/marketing/board'
import { COLUMN_LABELS, GROUP_PAINT, STATUS_LABELS, STATUS_PAINT } from '@/lib/marketing/constants'
import { cn } from '@/lib/utils'
import { Avatars } from './avatar'
import { isPhone, type MenuView, paintStyle, useBoard } from './board-context'

export type RowProps = {
  task: BoardTask
  columns: readonly ColumnDef[]
  /** Hay tareas elegidas: tocar el nombre elige en vez de editar. */
  picking: boolean
  picked: boolean
  editing: 'title' | 'notes' | null
  /** Lo que se está arrastrando cae justo arriba de esta. */
  insertion: boolean
  /** En «Completados»: de qué grupo es. */
  origin: string | null
}

/** La casilla de elegir. */
export function Tick({ on }: { on: boolean }) {
  return <span className={cn('cb', on && 'on')}>{on ? <Check aria-hidden /> : null}</span>
}

/** Una tarea: el nombre, sus mensajes y una celda por columna. En el celular es una tarjeta. */
export const TaskRow = memo(function TaskRow({
  task,
  columns,
  picking,
  picked,
  editing,
  insertion,
  origin,
}: RowProps) {
  const { ui, commands } = useBoard()
  const done = task.status === 'done'

  return (
    <div
      className={cn('row', done && 'done', picked && 'sld', insertion && 'ins')}
      data-t={task.id}
    >
      {editing === 'title' ? (
        <InlineEdit task={task} field="title" />
      ) : (
        <button
          type="button"
          className="c t"
          aria-pressed={picking ? picked : undefined}
          title={task.title}
          onClick={() => {
            if (picking) ui.pick([task.id])
            else if (isPhone()) ui.openTask(task.id)
            else ui.edit({ taskId: task.id, key: 'title' })
          }}
        >
          {picking ? <Tick on={picked} /> : <GripVertical aria-hidden />}
          <span className="clip">{task.title}</span>
          {origin ? <span className="fr">{origin}</span> : null}
        </button>
      )}

      <button
        type="button"
        className={cn('op', task.updatesCount > 0 ? 'has' : 'vac')}
        aria-label={`Abrir ${task.title}: ${task.updatesCount} actualizaciones`}
        onClick={() => ui.openTask(task.id)}
      >
        <span>
          <MessageCircle aria-hidden />
          {task.updatesCount > 0 ? task.updatesCount : <em className="not-italic">Abrir</em>}
          <i>›</i>
        </span>
      </button>

      {columns.map((column) => (
        <Cell key={column.key} task={task} column={column} editing={editing} />
      ))}

      <button
        type="button"
        className="dots"
        aria-label={`Más opciones de ${task.title}`}
        onClick={(event) => ui.menu(event.currentTarget, { kind: 'task', ids: [task.id] })}
        onKeyDown={(event) => {
          if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
          event.preventDefault()
          commands.step(task.id, event.key === 'ArrowUp' ? -1 : 1)
        }}
      >
        ···
      </button>
    </div>
  )
})

const EMPTY = <span className="mut">—</span>

function Cell({
  task,
  column,
  editing,
}: {
  task: BoardTask
  column: ColumnDef
  editing: RowProps['editing']
}) {
  const { ui, commands, nameOf, today } = useBoard()
  const menu = (kind: Exclude<MenuView, { kind: 'field' }>['kind']) => ({
    onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
      ui.menu(event.currentTarget, { kind, ids: [task.id] } as MenuView),
  })

  if (column.kind === 'field') {
    const option = optionOf(column.field, task)
    return (
      <button
        type="button"
        className={option ? 'st' : 'c vac'}
        style={option ? paintStyle(GROUP_PAINT[option.color]) : undefined}
        aria-label={`${column.field.name}: ${option?.label ?? 'sin definir'}`}
        onClick={(event) =>
          ui.menu(event.currentTarget, {
            kind: 'field',
            ids: [task.id],
            fieldId: column.field.id,
          })
        }
      >
        {option?.label ?? EMPTY}
      </button>
    )
  }

  switch (column.key) {
    case 'owner':
      return (
        <button
          type="button"
          data-c="owner"
          className={cn('c pp', task.responsibleIds.length === 0 && 'vac')}
          aria-label={`Responsable: ${task.responsibleIds.map(nameOf).join(', ') || 'sin asignar'}`}
          {...menu('owner')}
        >
          {task.responsibleIds.length > 0 ? (
            <Avatars ids={task.responsibleIds} />
          ) : (
            <span className="none">
              <UserRound aria-hidden />
            </span>
          )}
        </button>
      )
    case 'people':
      return (
        <button
          type="button"
          data-c="people"
          className={cn('c pp', task.involvedIds.length === 0 && 'vac')}
          aria-label={`Involucrados: ${task.involvedIds.map(nameOf).join(', ') || 'nadie'}`}
          {...menu('people')}
        >
          {task.involvedIds.length > 0 ? <Avatars ids={task.involvedIds} /> : EMPTY}
        </button>
      )
    case 'status':
      return (
        <div className="stc">
          <button
            type="button"
            className="st"
            style={paintStyle(STATUS_PAINT[task.status])}
            aria-label={`Estado: ${STATUS_LABELS[task.status]}`}
            {...menu('status')}
          >
            {STATUS_LABELS[task.status]}
          </button>
          {task.status === 'done' && !task.archivedAt ? (
            <button
              type="button"
              className="mv"
              onClick={() => commands.complete(ui.scope(task.id))}
            >
              Mover a completados
            </button>
          ) : null}
        </div>
      )
    case 'due': {
      const late = isOverdue(task, today)
      const day = task.dueDate ? formatDue(task.dueDate, today) : null
      return (
        <button
          type="button"
          data-c="due"
          className={cn('c', late && 'late', !day && 'vac')}
          aria-label={`${COLUMN_LABELS.due}: ${day ?? 'sin fecha'}${late ? ', vencida' : ''}`}
          {...menu('due')}
        >
          {day ?? EMPTY}
        </button>
      )
    }
    case 'notes':
      return editing === 'notes' ? (
        <InlineEdit task={task} field="notes" />
      ) : (
        <button
          type="button"
          className={cn('c nt', !task.notes && 'vac')}
          aria-label={`Notas: ${task.notes ?? 'vacías'}`}
          title={task.notes ?? undefined}
          onClick={() => {
            // Con renglones (o en el celular) no entra en la fila: se edita en una ventana.
            if (isPhone() || task.notes?.includes('\n')) {
              ui.dialog({ kind: 'text', taskId: task.id, key: 'notes' })
            } else {
              ui.edit({ taskId: task.id, key: 'notes' })
            }
          }}
        >
          {task.notes ? <span className="clip">{task.notes}</span> : EMPTY}
        </button>
      )
    case 'files':
      return (
        <button
          type="button"
          data-c="files"
          className={cn('c mut', task.filesCount === 0 && 'vac')}
          aria-label={`Adjuntos: ${task.filesCount}`}
          onClick={() => ui.openTask(task.id, 'files')}
        >
          <Paperclip aria-hidden />
          {task.filesCount > 0 ? task.filesCount : null}
        </button>
      )
  }
}

/** El nombre o las notas, en la misma fila: Enter o salir guarda, Escape lo deja como estaba. */
function InlineEdit({ task, field }: { task: BoardTask; field: 'title' | 'notes' }) {
  const { ui, commands } = useBoard()
  const input = useRef<HTMLInputElement>(null)
  const finished = useRef(false)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  function finish(save: boolean) {
    if (finished.current) return
    finished.current = true
    const text = input.current?.value.trim() ?? ''
    if (save && (text || field === 'notes')) {
      commands.change([task.id], field === 'title' ? { title: text } : { notes: text || null })
    }
    ui.edit(null)
  }

  return (
    <div className={field === 'title' ? 'c t' : 'c nt'}>
      <input
        ref={input}
        defaultValue={task[field] ?? ''}
        maxLength={field === 'title' ? 160 : 1000}
        aria-label={field === 'title' ? 'Nombre de la tarea' : 'Notas'}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') finish(true)
          if (event.key === 'Escape') {
            event.stopPropagation()
            finish(false)
          }
        }}
      />
    </div>
  )
}
