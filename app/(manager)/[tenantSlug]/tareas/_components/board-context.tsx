'use client'

import { createContext, type ReactNode, useContext } from 'react'
import type { BoardField, BoardGroup, TeamMember } from '@/lib/marketing/board'
import type { Paint, TaskStatus } from '@/lib/marketing/constants'
import type { Commands } from './commands'

/** Lo que se abre en el menú flotante. Hay uno solo en la pantalla: cada celda dice qué mostrar. */
export type MenuView =
  | { kind: 'task' | 'status' | 'due' | 'owner' | 'people' | 'group'; ids: string[] }
  | { kind: 'field'; ids: string[]; fieldId: string }
  | { kind: 'section' | 'columns' | 'fields' | 'color'; groupId: string }
  | { kind: 'completed' }

export type DialogView =
  | { kind: 'task'; status: TaskStatus }
  | { kind: 'group'; group: BoardGroup | null }
  | { kind: 'field'; field: BoardField | null; groupId: string }
  | { kind: 'text'; taskId: string; key: 'title' | 'notes' }
  | { kind: 'confirm'; title: string; text: string; action: string; run: () => void }
  | { kind: 'link'; add: (url: string, name: string) => void }

export type PanelTab = 'updates' | 'files'

/** Lo que la pantalla abre y cierra. Son siempre las mismas funciones: las filas no se redibujan. */
export type BoardUi = {
  menu: (anchor: HTMLElement, view: MenuView) => void
  dialog: (view: DialogView) => void
  openTask: (taskId: string, tab?: PanelTab) => void
  /** Editar en la fila; `null` termina. */
  edit: (editing: { taskId: string; key: 'title' | 'notes' } | null) => void
  toggleGroup: (groupId: string) => void
  /** Bajar hasta un grupo; `write` deja el cursor en su «Agregar tarea». */
  goToGroup: (groupId: string, write?: boolean) => void
  pick: (ids: readonly string[], on?: boolean) => void
  /** Sobre qué se actúa al tocar algo de esa tarea: ella sola o, si está elegida, todas las elegidas. */
  scope: (taskId: string) => string[]
}

export type BoardContextValue = {
  slug: string
  tenantId: string
  me: string
  today: string
  /** Un socio: arma los grupos, las columnas y la rutina, y borra cualquier tarea. */
  canManage: boolean
  team: readonly TeamMember[]
  groups: readonly BoardGroup[]
  fields: readonly BoardField[]
  paints: ReadonlyMap<string, Paint>
  nameOf: (userId: string) => string
  commands: Commands
  ui: BoardUi
}

const BoardContext = createContext<BoardContextValue | null>(null)

export function BoardProvider({
  value,
  children,
}: {
  value: BoardContextValue
  children: ReactNode
}) {
  return <BoardContext value={value}>{children}</BoardContext>
}

export function useBoard(): BoardContextValue {
  const value = useContext(BoardContext)
  if (!value) throw new Error('useBoard se usa adentro del tablero')
  return value
}

/** El mismo corte que el CSS: ahí cambian los menús, el panel y qué hace tocar una tarea. */
export function isPhone(): boolean {
  return window.matchMedia('(max-width: 700px)').matches
}

export function paintStyle(paint: Paint): { background: string; color: string } {
  return { background: paint.bg, color: paint.fg }
}
