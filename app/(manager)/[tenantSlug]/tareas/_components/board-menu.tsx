'use client'

import type { ReactNode } from 'react'
import {
  addDays,
  type BoardTask,
  dueShortcuts,
  formatDayWithWeekday,
  showsColumn,
  showsField,
  teamOf,
} from '@/lib/marketing/board'
import {
  COLUMN_LABELS,
  FIXED_COLUMNS,
  GROUP_COLOR_LABELS,
  GROUP_COLORS,
  GROUP_PAINT,
  STATUS_LABELS,
  STATUS_PAINT,
  TASK_STATUSES,
} from '@/lib/marketing/constants'
import { Avatar } from './avatar'
import { isPhone, type MenuView, paintStyle, useBoard } from './board-context'
import { Floating } from './floating'

const TITLES: Record<MenuView['kind'], string> = {
  task: 'Opciones de la tarea',
  status: 'Estado',
  due: 'Vencimiento',
  owner: 'Responsable',
  people: 'Involucrados',
  group: 'Mover a',
  field: 'Opciones',
  section: 'Opciones del grupo',
  columns: 'Columnas del grupo',
  fields: 'Editar columnas',
  color: 'Color del grupo',
  completed: 'Opciones de Completados',
}

export type BoardMenuProps = {
  anchor: HTMLElement
  view: MenuView
  tasks: readonly BoardTask[]
  picked: ReadonlySet<string>
  /** Las que se ven de cada grupo (para «Seleccionar sus tareas»). */
  visibleIn: (groupId: string | null) => string[]
  onView: (view: MenuView) => void
  onClose: () => void
}

/** El menú flotante: uno solo, que muestra lo que pidió la celda o el botón que se tocó. */
export function BoardMenu(props: BoardMenuProps) {
  const { anchor, view, onClose } = props
  return (
    <Floating
      anchor={anchor}
      className="pop"
      label={TITLES[view.kind]}
      step={`${view.kind}:${'groupId' in view ? view.groupId : ''}`}
      onClose={onClose}
    >
      <Content {...props} />
    </Floating>
  )
}

/** Un renglón del menú, con su tilde si está puesto. */
function Item({
  children,
  on,
  danger,
  onClick,
}: {
  children: ReactNode
  on?: boolean
  danger?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={danger ? 'r' : undefined} aria-pressed={on} onClick={onClick}>
      {children}
      {on ? (
        <span className="ck" aria-hidden>
          ✓
        </span>
      ) : null}
    </button>
  )
}

function Content(props: BoardMenuProps) {
  const { view } = props
  switch (view.kind) {
    case 'section':
    case 'columns':
    case 'fields':
    case 'color':
      return <GroupMenu {...props} view={view} />
    case 'completed':
      return <PickAll ids={props.visibleIn(null)} onClose={props.onClose} />
    default:
      return <TasksMenu {...props} view={view} />
  }
}

// ──────────────────────────────────────────────
// De una tarea, o de todas las elegidas
// ──────────────────────────────────────────────

function TasksMenu({
  view,
  tasks,
  picked,
  onView,
  onClose,
}: BoardMenuProps & { view: Extract<MenuView, { ids: string[] }> }) {
  const { ui, commands, team, groups, fields, today, canManage, me } = useBoard()
  const { ids } = view
  const chosen = tasks.filter((task) => ids.includes(task.id))
  const [first] = chosen
  if (!first) return <p className="mut">Esa tarea ya no está en el tablero.</p>
  const many = chosen.length > 1

  /** Hacerlo y cerrar. */
  const pick = (run: () => void) => () => {
    run()
    onClose()
  }
  // A quién se le puede dar: los que ven todos los grupos de las elegidas.
  const crew = team.filter((member) =>
    chosen.every((task) =>
      teamOf(
        groups.find((group) => group.id === task.groupId),
        [member],
      ).includes(member),
    ),
  )

  switch (view.kind) {
    case 'status':
      return TASK_STATUSES.map((status) => (
        <button
          key={status}
          type="button"
          className="s"
          style={paintStyle(STATUS_PAINT[status])}
          onClick={pick(() => commands.setStatus(ids, status))}
        >
          {STATUS_LABELS[status]}
        </button>
      ))

    case 'field': {
      const field = fields.find((item) => item.id === view.fieldId)
      if (!field) return <p className="mut">Esa columna ya no existe.</p>
      return (
        <>
          {field.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="s"
              style={paintStyle(GROUP_PAINT[option.color])}
              onClick={pick(() => commands.change(ids, { fields: { [field.id]: option.id } }))}
            >
              {option.label}
            </button>
          ))}
          <Item onClick={pick(() => commands.change(ids, { fields: { [field.id]: null } }))}>
            Sin definir
          </Item>
        </>
      )
    }

    case 'due': {
      const same = chosen.every((task) => task.dueDate === first.dueDate) ? first.dueDate : null
      return (
        <>
          {dueShortcuts(today).map((shortcut) => (
            <button
              key={shortcut.key}
              type="button"
              onClick={pick(() => commands.change(ids, { dueDate: shortcut.date }))}
            >
              {shortcut.label}
              <small>{formatDayWithWeekday(shortcut.date)}</small>
            </button>
          ))}
          <label>
            Otra fecha
            <input
              type="date"
              defaultValue={same ?? ''}
              min={addDays(today, -365)}
              onChange={(event) => {
                // Mientras se tipea el año pasan fechas como 0002-01-04.
                const date = event.target.value
                if (date < '2020') return
                commands.change(ids, { dueDate: date })
                if (!isPhone()) onClose()
              }}
            />
          </label>
          {many || first.dueDate ? (
            <Item onClick={pick(() => commands.change(ids, { dueDate: null }))}>Sin fecha</Item>
          ) : null}
        </>
      )
    }

    case 'owner':
      return (
        <>
          {crew.map((member) => (
            <Item
              key={member.id}
              on={chosen.every((task) => task.responsibleIds.includes(member.id))}
              onClick={pick(() => commands.change(ids, { responsibleIds: [member.id] }))}
            >
              <Avatar id={member.id} />
              {member.name}
            </Item>
          ))}
          {many || first.responsibleIds.length > 0 ? (
            <Item onClick={pick(() => commands.change(ids, { responsibleIds: [] }))}>
              Sin asignar
            </Item>
          ) : null}
        </>
      )

    case 'people':
      // Se tocan varios seguidos: cada toque guarda y el menú sigue abierto.
      return crew.map((member) => {
        const on = chosen.every((task) => task.involvedIds.includes(member.id))
        return (
          <Item
            key={member.id}
            on={on}
            onClick={() =>
              commands.change(ids, (task) => ({
                involvedIds: on
                  ? task.involvedIds.filter((id) => id !== member.id)
                  : [...new Set([...task.involvedIds, member.id])],
              }))
            }
          >
            <Avatar id={member.id} />
            {member.name}
          </Item>
        )
      })

    case 'group':
      return groups
        .filter((group) => many || first.archivedAt || group.id !== first.groupId)
        .map((group) => (
          <button
            key={group.id}
            type="button"
            onClick={pick(() => commands.place(ids, group.id, null))}
          >
            <i className="sq" style={{ background: GROUP_PAINT[group.color].bg }} />
            {group.name}
          </button>
        ))

    case 'task': {
      const archived = chosen.every((task) => task.archivedAt)
      const home = groups.find((group) => group.id === first.groupId)
      const canDelete = chosen.some((task) => canManage || task.createdBy === me)
      return (
        <>
          {many ? (
            <p className="mut sm">{chosen.length} tareas</p>
          ) : (
            <Item onClick={pick(() => ui.openTask(first.id))}>Abrir</Item>
          )}
          <Item onClick={pick(() => ui.pick(ids))}>
            {ids.every((id) => picked.has(id)) ? 'Quitar de la selección' : 'Seleccionar'}
          </Item>
          <Item onClick={() => onView({ kind: 'status', ids })}>Cambiar estado</Item>
          {many ? (
            <Item onClick={() => onView({ kind: 'due', ids })}>Cambiar fecha</Item>
          ) : (
            <Item onClick={pick(() => ui.dialog({ kind: 'text', taskId: first.id, key: 'title' }))}>
              Editar nombre
            </Item>
          )}
          <Item onClick={pick(() => commands.duplicate(ids, picked.size > 0))}>
            {many ? 'Duplicar todas' : 'Duplicar'}
          </Item>
          {many ? null : (
            <Item
              onClick={pick(() => {
                const url = new URL(window.location.href)
                url.search = `?tarea=${first.id}`
                void navigator.clipboard?.writeText(url.toString())
              })}
            >
              Copiar link
            </Item>
          )}
          <hr />
          {archived ? (
            <Item onClick={pick(() => commands.bringBack(ids))}>
              {many ? 'Volver a su grupo' : `Volver a ${home?.name ?? 'su grupo'}`}
            </Item>
          ) : (
            <Item onClick={pick(() => commands.complete(ids))}>Mover a completados</Item>
          )}
          {groups.length > 1 || archived ? (
            <Item onClick={() => onView({ kind: 'group', ids })}>Mover a otro grupo</Item>
          ) : null}
          {canDelete ? (
            <>
              <hr />
              <Item danger onClick={pick(() => commands.remove(ids))}>
                {many ? 'Borrar todas' : 'Borrar'}
              </Item>
            </>
          ) : null}
        </>
      )
    }
  }
}

// ──────────────────────────────────────────────
// De un grupo
// ──────────────────────────────────────────────

function PickAll({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { ui } = useBoard()
  if (ids.length === 0) return null
  return (
    <Item
      onClick={() => {
        ui.pick(ids, true)
        onClose()
      }}
    >
      Seleccionar sus tareas
    </Item>
  )
}

function GroupMenu({
  view,
  tasks,
  visibleIn,
  onView,
  onClose,
}: BoardMenuProps & { view: Extract<MenuView, { groupId: string }> }) {
  const { ui, commands, groups, fields, canManage } = useBoard()
  const index = groups.findIndex((group) => group.id === view.groupId)
  const group = groups[index]
  if (!group) return <p className="mut">Ese grupo ya no está.</p>
  const { id: groupId } = group

  const pick = (run: () => void) => () => {
    run()
    onClose()
  }

  if (!canManage) return <PickAll ids={visibleIn(groupId)} onClose={onClose} />

  switch (view.kind) {
    case 'columns': {
      const set = (key: string, on: boolean) =>
        commands.updateGroup(group, { columns: { ...group.columns, [key]: on } })
      return (
        <>
          {FIXED_COLUMNS.filter((key) => key !== 'status').map((key) => {
            const on = showsColumn(group, key)
            return (
              <Item key={key} on={on} onClick={() => set(key, !on)}>
                {COLUMN_LABELS[key]}
              </Item>
            )
          })}
          <hr />
          {fields.map((field) => {
            const on = showsField(group, field.id)
            return (
              <Item key={field.id} on={on} onClick={() => set(field.id, !on)}>
                {field.name}
              </Item>
            )
          })}
          <Item onClick={pick(() => ui.dialog({ kind: 'field', field: null, groupId }))}>
            Crear columna
          </Item>
          {fields.length > 0 ? (
            <Item onClick={() => onView({ kind: 'fields', groupId })}>Editar columnas</Item>
          ) : null}
        </>
      )
    }

    case 'fields':
      return fields.map((field) => (
        <div key={field.id}>
          <Item onClick={pick(() => ui.dialog({ kind: 'field', field, groupId }))}>
            Editar {field.name}
          </Item>
          <Item danger onClick={pick(() => commands.removeField(field))}>
            Borrar {field.name}
          </Item>
        </div>
      ))

    case 'color':
      return (
        <div className="sw">
          {GROUP_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              style={paintStyle(GROUP_PAINT[color])}
              aria-label={GROUP_COLOR_LABELS[color]}
              aria-pressed={group.color === color}
              onClick={pick(() => commands.updateGroup(group, { color }))}
            >
              {group.color === color ? '✓' : ''}
            </button>
          ))}
        </div>
      )

    case 'section': {
      const count = tasks.filter((task) => task.groupId === groupId).length
      return (
        <>
          <PickAll ids={visibleIn(groupId)} onClose={onClose} />
          <Item onClick={() => onView({ kind: 'columns', groupId })}>Columnas</Item>
          <Item onClick={pick(() => ui.dialog({ kind: 'group', group }))}>
            Nombre y quién lo ve
          </Item>
          <Item onClick={() => onView({ kind: 'color', groupId })}>Cambiar color</Item>
          {index > 0 ? (
            <Item onClick={pick(() => commands.placeGroup(groupId, groups[index - 1]?.id ?? null))}>
              Subir
            </Item>
          ) : null}
          {index < groups.length - 1 ? (
            <Item onClick={pick(() => commands.placeGroup(groupId, groups[index + 2]?.id ?? null))}>
              Bajar
            </Item>
          ) : null}
          <hr />
          <Item
            danger
            onClick={pick(() =>
              ui.dialog({
                kind: 'confirm',
                title: `¿Borrar ${group.name}?`,
                text:
                  count === 0
                    ? 'El grupo no tiene tareas.'
                    : count === 1
                      ? 'Se borra también la tarea del grupo, para todo el equipo.'
                      : `Se borran también las ${count} tareas del grupo, para todo el equipo.`,
                action: 'Borrar grupo',
                run: () => commands.removeGroup(group),
              }),
            )}
          >
            Borrar grupo
          </Item>
        </>
      )
    }
  }
}
