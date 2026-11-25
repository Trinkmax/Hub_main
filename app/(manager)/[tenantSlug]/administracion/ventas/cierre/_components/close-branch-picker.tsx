'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { moneyLabel } from '@/components/administracion/cajas-ventas/money'
import { BranchField } from '@/components/branches/branch-field'
import { useBranchScope } from '@/components/branches/branch-scope-provider'
import { BranchTag } from '@/components/branches/branch-tag'

/**
 * De qué sucursal es el cierre (entrega 2: uno por sucursal por día y turno). Mirando «Todas» todavía no se sabe:
 * se elige acá y la pantalla se vuelve a pedir con `?sucursal=` (no toca lo que eligió el dispositivo, como el cupo
 * del salón). Ya elegida, sirve para pasar al cierre de la otra sin salir.
 *
 * Mirando «Todas», debajo van los cierres que ese día ya cargó cada sucursal. Con una sola sucursal no se ve.
 */
export function CloseBranchPicker({
  value,
  date,
  closes = [],
  base,
}: {
  /** La sucursal del cierre; `null` mirando «Todas». */
  value: string | null
  /** El día del cierre (`yyyy-MM-dd`): se conserva al cambiar de sucursal. */
  date: string
  /** Mirando «Todas»: los cierres que ese día ya tiene cada sucursal. */
  closes?: ReadonlyArray<{ id: string; title: string; totalCents: number; branchId: string | null }>
  /** `/<bar>/administracion`. */
  base: string
}) {
  const router = useRouter()
  const pathname = usePathname()
  const context = useBranchScope()
  const [pending, startTransition] = useTransition()
  if (!context?.scope.multi) return null

  return (
    <div className="space-y-3">
      <BranchField
        value={value}
        label="¿De qué sucursal es el cierre?"
        disabled={pending}
        onChange={(next) => {
          const slug = context.byId.get(next)?.slug
          if (!slug || next === value) return
          startTransition(() =>
            router.push(
              `${pathname}?fecha=${encodeURIComponent(date)}&sucursal=${encodeURIComponent(slug)}`,
            ),
          )
        }}
      />
      {value === null ? (
        <p className="text-sm text-muted-foreground text-pretty">
          Cada sucursal carga su propio cierre: elegí de cuál es este y seguimos.
        </p>
      ) : null}
      {value === null && closes.length > 0 ? (
        <ul className="space-y-1.5 text-sm">
          {closes.map((close) => (
            <li key={close.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <BranchTag branchId={close.branchId} />
              <span>
                Ya cargó su cierre:{' '}
                <span className="font-medium tabular-nums">{moneyLabel(close.totalCents)}</span>
              </span>
              <Link
                href={`${base}/comprobantes/${close.id}`}
                className="rounded-sm text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                Ver
                <span className="sr-only"> {close.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
