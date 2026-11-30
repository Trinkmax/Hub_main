import { Receipt, Users } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type SalesTab = 'ventas' | 'funciones'

/**
 * Las dos caras de Ventas online: las compras, día por día, y las funciones con su cupo
 * (11/11/2026). Links de verdad, así cada una tiene su URL y el «atrás» del celular anda.
 *
 * `aside`: lo que va a la derecha de las pestañas en la compu (el buscador y «Por confirmar» de
 * Ventas), en la misma fila para no sumar una franja; en el celular, debajo.
 */
export function SalesTabs({
  tenantSlug,
  active,
  aside,
}: {
  tenantSlug: string
  active: SalesTab
  aside?: ReactNode
}) {
  const tabs = [
    { key: 'ventas', href: `/${tenantSlug}/ventas-online`, label: 'Ventas', icon: Receipt },
    {
      key: 'funciones',
      href: `/${tenantSlug}/ventas-online/funciones`,
      label: 'Funciones y cupos',
      icon: Users,
    },
  ] as const

  const nav = (
    <nav
      aria-label="Ventas online"
      className={cn(
        'flex items-center gap-1',
        aside ? 'border-b border-border/60 md:border-b-0' : 'border-b border-border/60',
      )}
    >
      {tabs.map((tab) => {
        const on = tab.key === active
        const Icon = tab.icon
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={on ? 'page' : undefined}
            className={cn(
              'relative flex min-h-11 items-center gap-2 whitespace-nowrap px-3 text-sm font-medium transition-colors',
              on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            {tab.label}
            {on ? (
              <span
                aria-hidden
                className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
              />
            ) : null}
          </Link>
        )
      })}
    </nav>
  )
  if (!aside) return nav
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-6 md:border-b md:border-border/60">
      {nav}
      <div className="md:pb-1.5">{aside}</div>
    </div>
  )
}
