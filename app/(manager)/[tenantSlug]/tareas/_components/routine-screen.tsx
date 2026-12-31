'use client'

import './board.css'

import Link from 'next/link'
import { useState } from 'react'
import type { RoutineRow } from '@/lib/marketing/queries'
import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'
import { OrganicChecklist } from './organic-checklist'

/** La rutina de la semana (`?vista=rutina`): el tilde de lo que se repite, con la misma franja de arriba. */
export function RoutineScreen({
  slug,
  routines,
  weekStart,
  weekTitle,
  isCurrentWeek,
  canManage,
}: {
  slug: string
  routines: RoutineRow[]
  weekStart: string
  weekTitle: string
  isCurrentWeek: boolean
  canManage: boolean
}) {
  const [newRoutine, setNewRoutine] = useState(0)
  return (
    <>
      <div className={cn(posFont.variable, 'tablero rutina')}>
        <header className="hdr">
          <div className="top">
            <div>
              <h1>Rutina</h1>
              <p className="sum">Lo que se repite todas las semanas.</p>
            </div>
            <div className="bar">
              <Link href={`/${slug}/tareas`} className="pill">
                ‹ Volver a las tareas
              </Link>
              {canManage ? (
                <button
                  type="button"
                  className="btn k"
                  onClick={() => setNewRoutine((count) => count + 1)}
                >
                  + Nueva rutina
                </button>
              ) : null}
            </div>
          </div>
        </header>
      </div>
      <div className="mx-auto w-full max-w-4xl px-4 pb-12 sm:px-6">
        <OrganicChecklist
          tenantSlug={slug}
          routines={routines}
          weekStart={weekStart}
          weekTitle={weekTitle}
          isCurrentWeek={isCurrentWeek}
          newRoutineNonce={newRoutine}
          canEdit={canManage}
        />
      </div>
    </>
  )
}
