'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { type BoardTask, columnsOf, formatDue, isOverdue, optionOf } from '@/lib/marketing/board'
import {
  COLUMN_LABELS,
  GROUP_PAINT,
  type Paint,
  STATUS_LABELS,
  STATUS_PAINT,
} from '@/lib/marketing/constants'
import { opensInViewer, taskFileKind } from '@/lib/marketing/files'
import type { TaskFileRow } from '@/lib/marketing/queries'
import { cn } from '@/lib/utils'
import { Attachments } from './attachments'
import { Avatar, Avatars } from './avatar'
import { type MenuView, type PanelTab, paintStyle, useBoard } from './board-context'
import type { Say } from './commands'
import type { ComposerHandle } from './composer'
import { type Drafts, Messages } from './messages'
import { useTaskDetail } from './use-task-detail'
import { downloadFile, Viewer } from './viewer'

/**
 * Una tarea abierta: lo que se fue diciendo y lo que se adjuntó. En la compu va al costado del
 * tablero; en Kanban, en el medio y con los datos al lado; en el celular, a pantalla completa.
 */
export function TaskPanel({
  task,
  tab,
  highlight,
  version,
  drafts,
  say,
  onTab,
  onMessages,
  onClose,
}: {
  task: BoardTask
  tab: PanelTab
  /** El mensaje al que lleva un aviso: se muestra y destella. */
  highlight: { updateId: string; turn: number } | null
  /** Sube cuando la base avisa que algo de esta tarea cambió. */
  version: number
  drafts: Drafts
  say: Say
  onTab: (tab: PanelTab) => void
  /** Los mensajes que se están mostrando (para saber si un «me gusta» es de acá). */
  onMessages: (ids: ReadonlySet<string>) => void
  onClose: () => void
}) {
  const { slug } = useBoard()
  const state = useTaskDetail(slug, task.id, version, say)
  const { detail } = state
  const panel = useRef<HTMLElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const [viewing, setViewing] = useState<TaskFileRow | null>(null)
  const [dropping, setDropping] = useState(false)

  // Al abrir, el foco entra al panel. En la compu lo toma el campo de escribir.
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus()
  }, [])

  useEffect(() => {
    onMessages(new Set(detail?.updates.map((update) => update.id)))
  }, [detail, onMessages])

  const ready = detail !== null
  useEffect(() => {
    if (!highlight || !ready) return
    const message = panel.current?.querySelector<HTMLElement>(`[data-u="${highlight.updateId}"]`)
    if (!message) return
    message.scrollIntoView({ block: 'center' })
    message.classList.remove('flash')
    // Leer la medida obliga a cerrar el cuadro: así el destello vuelve a empezar.
    void message.offsetWidth
    message.classList.add('flash')
  }, [highlight, ready])

  function view(file: TaskFileRow) {
    if (opensInViewer(taskFileKind(file.kind, file.mimeType))) setViewing(file)
    else void downloadFile(slug, file, say)
  }

  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files')
  const messages = detail?.updates.length ?? task.updatesCount
  const files = detail?.files.length ?? task.filesCount

  return (
    <>
      <aside
        ref={panel}
        className={cn('side', dropping && 'dropping')}
        role="dialog"
        aria-label={task.title}
        tabIndex={-1}
        onDragOver={(event) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          setDropping(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          setDropping(false)
          onTab('updates')
          composer.current?.addFiles([...event.dataTransfer.files], {
            x: event.clientX,
            y: event.clientY,
          })
        }}
      >
        <div className="sh">
          <h2>{task.title}</h2>
          <button type="button" className="btn" onClick={onClose}>
            Cerrar
          </button>
        </div>
        <Facts task={task} />
        <div className="tabs" role="tablist">
          {(
            [
              ['updates', 'Actualizaciones', messages],
              ['files', 'Adjuntos', files],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`tab-${key}`}
              aria-controls={`panel-${key}`}
              aria-selected={tab === key}
              onClick={() => onTab(key)}
            >
              {label}
              {count > 0 ? ` (${count})` : ''}
            </button>
          ))}
        </div>
        {/* Las dos quedan montadas: cambiar de pestaña no borra lo que se estaba escribiendo. */}
        <div
          className="sb"
          role="tabpanel"
          id="panel-updates"
          aria-labelledby="tab-updates"
          hidden={tab !== 'updates'}
        >
          <Messages
            taskId={task.id}
            groupId={task.groupId}
            state={state}
            drafts={drafts}
            say={say}
            onView={view}
            composer={composer}
          />
        </div>
        <div
          className="sb"
          role="tabpanel"
          id="panel-files"
          aria-labelledby="tab-files"
          hidden={tab !== 'files'}
        >
          <Attachments taskId={task.id} state={state} say={say} onView={view} />
        </div>
      </aside>
      {viewing ? (
        <Viewer file={viewing} slug={slug} say={say} onClose={() => setViewing(null)} />
      ) : null}
    </>
  )
}

function Chip({ paint, children }: { paint: Paint; children: ReactNode }) {
  return (
    <span className="ch" style={paintStyle(paint)}>
      {children}
    </span>
  )
}

/** Los datos de la tarea, uno por renglón. En la compu con la tabla a la vista no hacen falta. */
function Facts({ task }: { task: BoardTask }) {
  const { ui, commands, groups, fields, today, nameOf } = useBoard()
  const group = groups.find((item) => item.id === task.groupId)
  const ids = [task.id]
  const late = isOverdue(task, today)
  const menu = (view: MenuView) => (event: React.MouseEvent<HTMLButtonElement>) =>
    ui.menu(event.currentTarget, view)
  const choose = <span className="mut">Elegir</span>

  const row = (
    key: string,
    label: string,
    value: ReactNode,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => void,
  ) => (
    <button key={key} type="button" className="d" onClick={onClick}>
      <span className="mut">{label}</span>
      <span className="v">{value}</span>
    </button>
  )

  return (
    <div className="det">
      {row(
        'status',
        COLUMN_LABELS.status,
        <Chip paint={STATUS_PAINT[task.status]}>{STATUS_LABELS[task.status]}</Chip>,
        menu({ kind: 'status', ids }),
      )}
      {task.status === 'done' && !task.archivedAt ? (
        <button type="button" className="btn k" onClick={() => commands.complete(ids)}>
          Mover a completados
        </button>
      ) : null}
      {(group ? columnsOf(group, fields) : []).map((column) => {
        if (column.kind === 'field') {
          const option = optionOf(column.field, task)
          return row(
            column.key,
            column.field.name,
            option ? <Chip paint={GROUP_PAINT[option.color]}>{option.label}</Chip> : choose,
            menu({ kind: 'field', ids, fieldId: column.field.id }),
          )
        }
        if (column.key === 'owner') {
          const [only] = task.responsibleIds
          return row(
            'owner',
            COLUMN_LABELS.owner,
            only && task.responsibleIds.length === 1 ? (
              <>
                <Avatar id={only} />
                <span>{nameOf(only)}</span>
              </>
            ) : only ? (
              <span className="pp">
                <Avatars ids={task.responsibleIds} />
              </span>
            ) : (
              choose
            ),
            menu({ kind: 'owner', ids }),
          )
        }
        if (column.key === 'people') {
          return row(
            'people',
            COLUMN_LABELS.people,
            task.involvedIds.length > 0 ? (
              <span className="pp">
                <Avatars ids={task.involvedIds} />
              </span>
            ) : (
              choose
            ),
            menu({ kind: 'people', ids }),
          )
        }
        if (column.key === 'due') {
          return row(
            'due',
            COLUMN_LABELS.due,
            task.dueDate ? (
              <span className={late ? 'late' : undefined}>
                {formatDue(task.dueDate, today)}
                {late ? ', vencida' : ''}
              </span>
            ) : (
              choose
            ),
            menu({ kind: 'due', ids }),
          )
        }
        return null
      })}
      {row('group', 'Grupo', group?.name ?? '', menu({ kind: 'group', ids }))}
      {row('title', 'Nombre', <span className="mut">Editar</span>, () =>
        ui.dialog({ kind: 'text', taskId: task.id, key: 'title' }),
      )}
      {row(
        'notes',
        COLUMN_LABELS.notes,
        task.notes ? (
          <span className="nv">{task.notes}</span>
        ) : (
          <span className="mut">Agregar</span>
        ),
        () => ui.dialog({ kind: 'text', taskId: task.id, key: 'notes' }),
      )}
    </div>
  )
}
