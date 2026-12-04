'use client'

import { UserRound } from 'lucide-react'
import { cn } from '@/lib/utils'
import './counter.css'

/** A nombre de quién va la venta, arriba, al lado de su número. Se toca para ponerlo o cambiarlo. */
export function NamePill({ name, onClick }: { name: string | null; onClick: () => void }) {
  const set = name?.trim() || null
  return (
    <button
      type="button"
      className={cn('ctr-name', set && 'is-set')}
      onClick={onClick}
      aria-label={set ? `A nombre de ${set}. Cambiarlo` : 'Ponerle un nombre, para llamarlo'}
      data-testid="counter-name"
    >
      <UserRound aria-hidden strokeWidth={2.4} />
      <span>{set ?? 'Nombre'}</span>
    </button>
  )
}
