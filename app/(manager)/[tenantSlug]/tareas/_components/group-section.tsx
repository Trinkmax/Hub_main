'use client'

import { ChevronDown, LockKeyhole } from 'lucide-react'
import { type CSSProperties, memo, useState } from 'react'
import {
  type BoardGroup,
  type BoardTask,
  type ColumnDef,
  splitTaskList,
  statusBreakdown,
} from '@/lib/marketing/board'
import { COLUMN_LABELS, GROUP_PAINT, STATUS_LABELS, STATUS_PAINT } from '@/lib/marketing/constants'
import { COMPLETED } from '@/lib/marketing/prefs'
import { cn } from '@/lib/utils'
import { useBoard } from './board-context'
import { TaskRow, Tick } from './task-row'

export type GroupSectionProps = {
  /** `null`: es «Completados», que junta las de todos. */
  group: BoardGroup | null
  all: readonly BoardTask[]
  visible: readonly BoardTask[]
  /** Cuántas hay en total, si no se trajeron todas. */
  total?: number
  columns: readonly ColumnDef[]
  shut: boolean
  /** Las elegidas; vacío, no se está eligiendo. */
  picked: ReadonlySet<string>
  editing: { taskId: string; key: 'title' | 'notes' } | null
  /**
   * Lo que se arrastra caería acá: arriba de esa tarea, o al final (`null`). Sin definir, no está
   * sobre este grupo.
   */
  drop?: string | null
  /** Se están ordenando los grupos: van todos plegados. */
  moving?: 'lifted' | 'target' | 'folded'
}

/** Un área del bar: la cabecera con sus columnas y, abajo, sus tareas. */
export const GroupSection = memo(function GroupSection({
  group,
  all,
  visible,
  total = all.length,
  columns,
  shut,
  picked,
  editing,
  drop,
  moving,
}: GroupSectionProps) {
  const { ui, groups, canManage } = useBoard()
  const id = group?.id ?? COMPLETED
  const color = GROUP_PAINT[group?.color ?? 'forest'].bg
  const picking = picked.size > 0
  const allPicked = visible.length > 0 && visible.every((task) => picked.has(task.id))
  const open = !shut && !moving

  const widths = [
    't',
    'op',
    ...columns.map((column) => (column.kind === 'field' ? 'x' : column.key)),
    'm',
  ].map((key) => `var(--w-${key})`)

  return (
    <section
      className={cn(
        'g',
        !open && 'shut',
        !group && 'fin',
        group && canManage && 'movible',
        drop !== undefined && 'over',
        moving === 'lifted' && 'lift',
        moving === 'target' && 'gins',
      )}
      data-g={id}
      aria-label={group?.name ?? 'Completados'}
      style={{ '--gc': color } as CSSProperties}
    >
      <div className="gb">
        <div
          className="in"
          style={
            {
              '--c': ['minmax(var(--w-t), 1fr)', ...widths.slice(1)].join(' '),
              '--min': `calc(${widths.join(' + ')})`,
            } as CSSProperties
          }
        >
          <div className="row hd">
            <div className="gh">
              {picking && visible.length > 0 ? (
                <button
                  type="button"
                  className="gck"
                  aria-label={allPicked ? 'Quitar todo el grupo' : 'Seleccionar todo el grupo'}
                  aria-pressed={allPicked}
                  onClick={() =>
                    ui.pick(
                      visible.map((task) => task.id),
                      !allPicked,
                    )
                  }
                >
                  <Tick on={allPicked} />
                </button>
              ) : null}
              <button
                type="button"
                className="gt"
                aria-expanded={open}
                title={
                  group && canManage ? 'Mantené apretado y arrastrá para mover el grupo' : undefined
                }
                onClick={() => ui.toggleGroup(id)}
              >
                <ChevronDown aria-hidden />
                <h2>{group?.name ?? 'Completados'}</h2>
                {group?.visibility === 'owners' ? (
                  <LockKeyhole className="lock" aria-label="Lo ven solo los socios" />
                ) : null}
                <span className="sm">
                  {total}
                  <span className="wd"> {total === 1 ? 'tarea' : 'tareas'}</span>
                </span>
              </button>
              {canManage || visible.length > 0 ? (
                <button
                  type="button"
                  className="dots"
                  aria-label={`Más opciones de ${group?.name ?? 'Completados'}`}
                  onClick={(event) =>
                    ui.menu(
                      event.currentTarget,
                      group ? { kind: 'section', groupId: group.id } : { kind: 'completed' },
                    )
                  }
                >
                  ···
                </button>
              ) : null}
            </div>
            {columns.map((column) =>
              column.kind === 'fixed' && column.key === 'status' ? (
                <Progress key="status" tasks={all} />
              ) : (
                <span key={column.key}>
                  {column.kind === 'field' ? column.field.name : COLUMN_LABELS[column.key]}
                </span>
              ),
            )}
            <span />
          </div>

          {open ? (
            <>
              <div className={cn('rs', group && drop === null && 'ins')}>
                {visible.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    columns={columns}
                    picking={picking}
                    picked={picked.has(task.id)}
                    editing={editing?.taskId === task.id ? editing.key : null}
                    insertion={drop === task.id}
                    origin={
                      group ? null : (groups.find((item) => item.id === task.groupId)?.name ?? null)
                    }
                  />
                ))}
              </div>
              {visible.length === 0 && (all.length > 0 || !group) ? (
                <div className="void">
                  {all.length > 0
                    ? 'Ninguna tarea coincide con los filtros.'
                    : 'Cuando una tarea esté en Listo, arrastrala hasta acá o tocá «Mover a completados».'}
                </div>
              ) : null}
              {total > all.length ? (
                <div className="void">Se ven las últimas {all.length}.</div>
              ) : null}
              {group ? <AddTask group={group} /> : null}
            </>
          ) : null}
        </div>
      </div>
    </section>
  )
})

/** Cómo viene el grupo: una barra con un tramo por estado. */
function Progress({ tasks }: { tasks: readonly BoardTask[] }) {
  const breakdown = statusBreakdown(tasks)
  return (
    <div>
      <div
        className="prog"
        role="img"
        aria-label={`Estado: ${
          breakdown.map(({ status, count }) => `${STATUS_LABELS[status]} ${count}`).join(', ') ||
          'sin tareas'
        }`}
      >
        {breakdown.map(({ status, count }) => (
          <i
            key={status}
            style={{
              background: STATUS_PAINT[status].bg,
              width: `${(count / tasks.length) * 100}%`,
            }}
          />
        ))}
      </div>
    </div>
  )
}

/** El último renglón: escribir y Enter. Una lista pegada crea una tarea por renglón. */
function AddTask({ group }: { group: BoardGroup }) {
  const { commands } = useBoard()
  const [text, setText] = useState('')

  return (
    <div className="add">
      <input
        value={text}
        placeholder="+  Agregar tarea"
        aria-label={`Agregar una tarea a ${group.name}`}
        maxLength={160}
        enterKeyHint="done"
        onChange={(event) => setText(event.target.value)}
        onPaste={(event) => {
          const titles = splitTaskList(event.clipboardData.getData('text/plain'))
          if (titles.length < 2) return
          event.preventDefault()
          commands.add(group.id, titles)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setText('')
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          const title = text.trim()
          if (!title) return
          commands.add(group.id, [title])
          setText('')
        }}
      />
    </div>
  )
}
