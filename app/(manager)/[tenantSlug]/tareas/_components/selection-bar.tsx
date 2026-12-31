'use client'

import type { MenuView } from './board-context'
import { useBoard } from './board-context'

/** Lo que se puede hacer con las elegidas, todas juntas. */
export function SelectionBar({
  ids,
  canDelete,
  onClear,
}: {
  ids: string[]
  canDelete: boolean
  onClear: () => void
}) {
  const { ui, commands } = useBoard()
  const menus: Array<[kind: 'status' | 'due' | 'owner' | 'people' | 'group', label: string]> = [
    ['status', 'Estado'],
    ['due', 'Fecha'],
    ['owner', 'Responsable'],
    ['people', 'Involucrados'],
    ['group', 'Mover'],
  ]
  return (
    // Ocupa el borde de abajo de punta a punta: mientras está, la barra del celular y Tex se corren.
    <section
      className="picked"
      aria-label="Tareas seleccionadas"
      data-dock-hide=""
      data-tex-away="always"
    >
      <b aria-live="polite">
        {ids.length} {ids.length === 1 ? 'seleccionada' : 'seleccionadas'}
      </b>
      <div>
        {menus.map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            onClick={(event) => ui.menu(event.currentTarget, { kind, ids } as MenuView)}
          >
            {label}
          </button>
        ))}
        <button type="button" onClick={() => commands.duplicate(ids, true)}>
          Duplicar
        </button>
        <button type="button" onClick={() => commands.complete(ids)}>
          Completar
        </button>
        {canDelete ? (
          <button type="button" className="del" onClick={() => commands.remove(ids)}>
            Borrar
          </button>
        ) : null}
      </div>
      <button type="button" className="y" onClick={onClear}>
        Cerrar
      </button>
    </section>
  )
}
