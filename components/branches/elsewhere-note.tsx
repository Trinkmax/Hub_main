'use client'

import { Loader2, Store } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { branchShortLabel } from '@/lib/branches/types'
import { cn } from '@/lib/utils'
import { useBranchScope } from './branch-scope-provider'

/**
 * «Acá no hay, pero allá sí»: lo que se está buscando está en otra sucursal.
 *
 * Reunión del 02/12/2026: Nacho Badra miraba el Cerro y la pantalla le decía que ninguna película tenía fechas. Las tenían
 * todas, en Alta Córdoba; tardó un rato en darse cuenta. La pantalla ya sabía las dos cosas: que miraba una sucursal y que
 * en la otra había. Ahora lo dice, y se cambia con un toque.
 *
 * Solo cuenta las sucursales que esta persona ve.
 */
export function ElsewhereNote({
  counts,
  one,
  many,
  className,
}: {
  counts: ReadonlyArray<{ branchId: string; count: number }>
  /** «fecha a la venta» */
  one: string
  /** «fechas a la venta» */
  many: string
  className?: string
}) {
  const context = useBranchScope()
  if (!context?.current) return null
  const visible = counts.flatMap(({ branchId, count }) => {
    const branch = context.byId.get(branchId)
    return branch && count > 0 ? [{ branch, count }] : []
  })
  const [first] = visible
  if (!first) return null

  const only = visible.length === 1 ? first : null
  const places = visible.map(({ branch, count }) => `${count} en ${branch.name}`)
  const list =
    places.length < 2
      ? places.join('')
      : `${places.slice(0, -1).join(', ')} y ${places[places.length - 1]}`
  const total = visible.reduce((sum, { count }) => sum + count, 0)
  const target = only ? only.branch.id : 'all'

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-xl border border-border/70 bg-cream-tint px-4 py-3',
        className,
      )}
    >
      <p className="flex min-w-0 items-start gap-2.5 text-sm text-pretty">
        <Store className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span>
          Estás mirando <strong className="font-semibold">{context.current.name}</strong>. Hay{' '}
          <span className="tabular-nums">{list}</span> {total === 1 ? one : many} que acá no se ven.
        </span>
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-11 shrink-0 bg-card sm:h-9"
        disabled={context.switching}
        onClick={() => context.switchTo(target)}
      >
        {context.switching ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {only ? `Ver ${branchShortLabel(only.branch)}` : 'Ver todas las sucursales'}
      </Button>
    </div>
  )
}
