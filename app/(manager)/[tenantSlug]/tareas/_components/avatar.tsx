'use client'

import { initials } from '@/lib/marketing/board'
import { paintStyle, useBoard } from './board-context'

/** Las iniciales de una persona, siempre en su color. */
export function Avatar({ id }: { id: string }) {
  const { paints, nameOf } = useBoard()
  const paint = paints.get(id)
  // Quien ya no trabaja el tablero (o no está más) no tiene color.
  if (!paint) {
    return (
      <span className="none" title="Ya no está en el equipo">
        ?
      </span>
    )
  }
  const name = nameOf(id)
  return (
    <span className="av" title={name} style={paintStyle(paint)}>
      {initials(name)}
    </span>
  )
}

/** Hasta tres, encimados, y cuántos más. */
export function Avatars({ ids }: { ids: readonly string[] }) {
  return (
    <>
      {ids.slice(0, 3).map((id) => (
        <Avatar key={id} id={id} />
      ))}
      {ids.length > 3 ? <span className="sm">+{ids.length - 3}</span> : null}
    </>
  )
}
