'use client'

import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { type BoardTask, listNames, optionsFromText, teamOf } from '@/lib/marketing/board'
import { GROUP_COLORS, STATUS_LABELS } from '@/lib/marketing/constants'
import { cn } from '@/lib/utils'
import { type DialogView, useBoard } from './board-context'

/** Una ventana del navegador (`<dialog>`): atrapa el foco, se va con Escape o tocando afuera. */
export function Modal({
  className,
  label,
  onClose,
  children,
}: {
  className?: string
  label: string
  onClose: () => void
  children: (close: () => void) => ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal()
  }, [])
  const close = () => ref.current?.close()
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape ya la cierra; esto es tocar el fondo
    <dialog
      ref={ref}
      className={cn('dlg', className)}
      aria-label={label}
      onClose={onClose}
      onClick={(event) => {
        if (event.target !== ref.current) return
        const box = ref.current.getBoundingClientRect()
        const { clientX: x, clientY: y } = event
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) close()
      }}
    >
      {children(close)}
    </dialog>
  )
}

/** Un formulario con su título y sus dos botones. `onSave` devuelve qué está mal, si algo lo está. */
function Form({
  title,
  action,
  danger,
  onClose,
  onSave,
  children,
}: {
  title: string
  action: string
  danger?: boolean
  onClose: () => void
  onSave: (data: FormData) => string | undefined
  children?: ReactNode
}) {
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <Modal label={title} onClose={onClose}>
      {(close) => (
        <form
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            const wrong = onSave(new FormData(event.currentTarget))
            if (wrong) setProblem(wrong)
            else close()
          }}
        >
          <h2>{title}</h2>
          {children}
          {problem ? (
            <p className="mal" role="alert">
              {problem}
            </p>
          ) : null}
          <div className="act">
            <button type="button" className="btn" onClick={close}>
              Cancelar
            </button>
            <button type="submit" className={danger ? 'btn r k' : 'btn k'}>
              {action}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

const text = (data: FormData, key: string) => String(data.get(key) ?? '').trim()

export function BoardDialog({
  view,
  tasks,
  onClose,
}: {
  view: DialogView
  tasks: readonly BoardTask[]
  onClose: () => void
}) {
  switch (view.kind) {
    case 'task':
      return <NewTask status={view.status} onClose={onClose} />
    case 'group':
      return <GroupForm group={view.group} tasks={tasks} onClose={onClose} />
    case 'field':
      return <FieldForm view={view} onClose={onClose} />
    case 'text':
      return <TextForm view={view} tasks={tasks} onClose={onClose} />
    case 'link':
      return <LinkForm add={view.add} onClose={onClose} />
    case 'confirm':
      return (
        <Form
          title={view.title}
          action={view.action}
          danger
          onClose={onClose}
          onSave={() => {
            view.run()
            return undefined
          }}
        >
          <p>{view.text}</p>
        </Form>
      )
  }
}

function NewTask({
  status,
  onClose,
}: {
  status: Extract<DialogView, { kind: 'task' }>['status']
  onClose: () => void
}) {
  const { commands, groups, team, me } = useBoard()
  const [groupId, setGroupId] = useState(groups[0]?.id ?? '')
  const crew = teamOf(
    groups.find((group) => group.id === groupId),
    team,
  )
  const [owner, setOwner] = useState(me)
  const shownOwner = crew.some((member) => member.id === owner) ? owner : ''

  return (
    <Form
      title={status === 'todo' ? 'Nueva tarea' : `Nueva tarea en ${STATUS_LABELS[status]}`}
      action="Crear tarea"
      onClose={onClose}
      onSave={(data) => {
        const title = text(data, 'title')
        if (!title) return 'Escribí qué hay que hacer.'
        commands.add(groupId, [title], {
          status,
          dueDate: text(data, 'due') || null,
          responsibleIds: shownOwner ? [shownOwner] : [],
        })
        return undefined
      }}
    >
      <label>
        Tarea
        <input name="title" maxLength={160} required autoComplete="off" />
      </label>
      <label>
        Grupo
        <select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Responsable
        <select value={shownOwner} onChange={(event) => setOwner(event.target.value)}>
          <option value="">Sin asignar</option>
          {crew.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Vencimiento
        <input type="date" name="due" />
      </label>
    </Form>
  )
}

function GroupForm({
  group,
  tasks,
  onClose,
}: {
  group: Extract<DialogView, { kind: 'group' }>['group']
  tasks: readonly BoardTask[]
  onClose: () => void
}) {
  const { ui, commands, groups, fields, team } = useBoard()
  const others = team.filter((member) => member.role !== 'owner')
  // Lo nuevo nace entre los socios: abrirlo a todo el equipo es un toque, y se elige.
  const [visibility, setVisibility] = useState(
    group?.visibility ?? (others.length > 0 ? 'owners' : 'team'),
  )
  const hint = useId()

  const losing =
    group && group.visibility === 'team' && visibility === 'owners'
      ? others.filter((member) =>
          tasks.some(
            (task) =>
              task.groupId === group.id &&
              (task.responsibleIds.includes(member.id) || task.involvedIds.includes(member.id)),
          ),
        )
      : []

  return (
    <Form
      title={group ? 'Nombre y quién lo ve' : 'Nuevo grupo'}
      action={group ? 'Guardar' : 'Crear grupo'}
      onClose={onClose}
      onSave={(data) => {
        const name = text(data, 'name')
        if (!name) return 'Ponele un nombre al grupo.'
        if (group) {
          commands.updateGroup(group, { name, visibility })
          return undefined
        }
        const used = new Set(groups.map((item) => item.color))
        const color =
          GROUP_COLORS.find((item) => !used.has(item)) ??
          GROUP_COLORS[groups.length % GROUP_COLORS.length] ??
          'forest'
        // Nace con las columnas propias que ya usa algún grupo («Sucursal»).
        const columns = Object.fromEntries(
          fields
            .filter((field) => groups.some((item) => item.columns[field.id]))
            .map((field) => [field.id, true]),
        )
        const id = commands.createGroup({ name, color, visibility, columns })
        // Con la ventana ya cerrada y el grupo dibujado.
        window.setTimeout(() => ui.goToGroup(id, true), 80)
        return undefined
      }}
    >
      <label>
        Nombre
        <input name="name" defaultValue={group?.name} maxLength={60} required autoComplete="off" />
      </label>
      {others.length > 0 ? (
        <fieldset aria-describedby={hint}>
          <legend>Lo ven</legend>
          <div className="dos">
            <button
              type="button"
              aria-pressed={visibility === 'owners'}
              onClick={() => setVisibility('owners')}
            >
              Solo los socios
            </button>
            <button
              type="button"
              aria-pressed={visibility === 'team'}
              onClick={() => setVisibility('team')}
            >
              Todo el equipo
            </button>
          </div>
          <p id={hint} className="mut sm">
            {losing.length > 0
              ? `${listNames(losing)} ${losing.length === 1 ? 'tiene' : 'tienen'} tareas acá y ${
                  losing.length === 1 ? 'deja' : 'dejan'
                } de verlas.`
              : visibility === 'owners'
                ? `No lo ${others.length === 1 ? 've' : 'ven'} ${listNames(others)}.`
                : `También ${listNames(others)}.`}
          </p>
        </fieldset>
      ) : null}
    </Form>
  )
}

function FieldForm({
  view,
  onClose,
}: {
  view: Extract<DialogView, { kind: 'field' }>
  onClose: () => void
}) {
  const { commands } = useBoard()
  const { field, groupId } = view
  return (
    <Form
      title={field ? 'Editar columna' : 'Nueva columna'}
      action={field ? 'Guardar' : 'Crear columna'}
      onClose={onClose}
      onSave={(data) => {
        const name = text(data, 'name')
        const options = optionsFromText(text(data, 'options'), field?.options ?? [], () =>
          crypto.randomUUID(),
        )
        if (!name) return 'Ponele un nombre a la columna.'
        if (options.length === 0) return 'Escribí al menos una opción.'
        if (options.length > 30) return 'Hasta 30 opciones.'
        if (options.some((option) => option.label.length > 40)) {
          return 'Una opción no puede superar 40 caracteres.'
        }
        commands.saveField(field, { name, options }, groupId)
        return undefined
      }}
    >
      <label>
        Nombre
        <input name="name" defaultValue={field?.name} maxLength={40} required autoComplete="off" />
      </label>
      <label>
        Opciones, separadas por coma
        <input
          name="options"
          defaultValue={field?.options.map((option) => option.label).join(', ')}
          placeholder="Alta, Media, Baja"
          required
          autoComplete="off"
        />
      </label>
    </Form>
  )
}

function TextForm({
  view,
  tasks,
  onClose,
}: {
  view: Extract<DialogView, { kind: 'text' }>
  tasks: readonly BoardTask[]
  onClose: () => void
}) {
  const { commands } = useBoard()
  const task = tasks.find((item) => item.id === view.taskId)
  const isTitle = view.key === 'title'
  const title = isTitle ? 'Nombre de la tarea' : 'Notas'
  return (
    <Form
      title={title}
      action="Guardar"
      onClose={onClose}
      onSave={(data) => {
        const value = text(data, 'value')
        if (isTitle && !value) return 'La tarea necesita un nombre.'
        commands.change(
          [view.taskId],
          isTitle ? { title: value.replace(/\s+/g, ' ') } : { notes: value || null },
        )
        return undefined
      }}
    >
      <textarea
        name="value"
        rows={isTitle ? 2 : 6}
        maxLength={isTitle ? 160 : 10_000}
        defaultValue={task?.[view.key] ?? ''}
        aria-label={title}
      />
    </Form>
  )
}

function LinkForm({
  add,
  onClose,
}: {
  add: (url: string, name: string) => void
  onClose: () => void
}) {
  return (
    <Form
      title="Agregar link"
      action="Agregar"
      onClose={onClose}
      onSave={(data) => {
        const typed = text(data, 'url')
        const url = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`
        if (!typed || /\s/.test(typed) || !URL.canParse(url) || !url.includes('.')) {
          return 'Ese link no se entiende. Copialo de la barra del navegador.'
        }
        add(url, text(data, 'name'))
        return undefined
      }}
    >
      <label>
        Link
        <input name="url" inputMode="url" placeholder="https://…" required autoComplete="off" />
      </label>
      <label>
        Nombre, si querés
        <input name="name" maxLength={160} autoComplete="off" />
      </label>
    </Form>
  )
}
