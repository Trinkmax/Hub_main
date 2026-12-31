'use client'

import { Bell, Check, Columns3, UserRound } from 'lucide-react'
import type { TeamMember } from '@/lib/marketing/board'

/** La franja de arriba: cómo viene todo y los filtros. */
export function BoardHeader({
  counts,
  unread,
  mine,
  mineCount,
  person,
  team,
  hideDone,
  kanban,
  query,
  onlyOverdue,
  onBell,
  onMine,
  onPerson,
  onHideDone,
  onKanban,
  onQuery,
  onOverdue,
  onNew,
}: {
  counts: { open: number; total: number; overdue: number }
  unread: number
  mine: boolean
  mineCount: number
  person: string | null
  team: readonly TeamMember[]
  hideDone: boolean
  kanban: boolean
  query: string
  onlyOverdue: boolean
  onBell: (anchor: HTMLElement) => void
  onMine: () => void
  onPerson: (personId: string | null) => void
  onHideDone: () => void
  onKanban: () => void
  onQuery: (query: string) => void
  onOverdue: () => void
  /** `null`: no hay dónde ponerla (todavía no hay grupos). */
  onNew: (() => void) | null
}) {
  return (
    <header className="hdr">
      <div className="top">
        <div>
          <h1>Tareas</h1>
          <p className="sum">
            {counts.total === 0 ? (
              'Sin tareas todavía'
            ) : (
              <>
                {counts.open} {counts.open === 1 ? 'abierta' : 'abiertas'} · {counts.total} en total
                {counts.overdue > 0 || onlyOverdue ? (
                  <>
                    {' · '}
                    <button type="button" aria-pressed={onlyOverdue} onClick={onOverdue}>
                      {counts.overdue} {counts.overdue === 1 ? 'vencida' : 'vencidas'}
                    </button>
                  </>
                ) : null}
              </>
            )}
          </p>
        </div>

        <div className="bar">
          <button
            type="button"
            className="pill bell"
            aria-label={unread > 0 ? `Notificaciones: ${unread} sin leer` : 'Notificaciones'}
            onClick={(event) => onBell(event.currentTarget)}
          >
            <Bell aria-hidden />
            {unread > 0 ? <b>{unread > 99 ? '99+' : unread}</b> : null}
          </button>
          <button type="button" className="pill" aria-pressed={mine} onClick={onMine}>
            Mis tareas<b>{mineCount}</b>
          </button>
          <span className={person ? 'pill sel on' : 'pill sel'}>
            <UserRound aria-hidden />
            <select
              aria-label="Ver las tareas de una persona"
              value={person ?? ''}
              onChange={(event) => onPerson(event.target.value || null)}
            >
              <option value="">Persona</option>
              {team.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </span>
          <button type="button" className="pill" aria-pressed={hideDone} onClick={onHideDone}>
            {hideDone ? <Check aria-hidden /> : null}
            Ocultar listas
          </button>
          <button type="button" className="pill" aria-pressed={kanban} onClick={onKanban}>
            <Columns3 aria-hidden />
            {kanban ? 'Ver por área' : 'Modelo Kanban'}
          </button>
          <input
            type="search"
            className="find"
            placeholder="Buscar…"
            aria-label="Buscar tareas"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
          {onNew ? (
            <button type="button" className="btn k" onClick={onNew}>
              + Nueva tarea
            </button>
          ) : null}
        </div>
      </div>
    </header>
  )
}
