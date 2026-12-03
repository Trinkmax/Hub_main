'use client'

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import './promos.css'

/**
 * Una promo como lo que es: un vale de papel, con el precio en el talón y la línea de corte. El mismo objeto en la lista, en
 * el armador y en la comanda del mozo (`components/pos/order/promo-bits.tsx`).
 */
export function PromoCouponCard({
  hero,
  title,
  children,
  aside,
  dim = false,
  className,
}: {
  /** El número grande del talón: «$ 27.000», «2x1». */
  hero: string
  title: ReactNode
  children?: ReactNode
  /** Lo que va a la derecha: el interruptor, el menú. */
  aside?: ReactNode
  /** Apagada o terminada: papel sin color. */
  dim?: boolean
  className?: string
}) {
  return (
    // Es papel: adentro valen los colores claros, también de noche.
    <div className={cn('promo-vale-wrap force-light', className)}>
      <div className={cn('promo-vale', dim && 'is-dim')}>
        <div className="promo-vale-stub">
          <span data-size={hero.length > 8 ? 'sm' : hero.length > 5 ? 'md' : 'lg'}>{hero}</span>
        </div>
        <div className="promo-vale-body">
          <div className="min-w-0 flex-1">
            {title}
            {children}
          </div>
          {aside ? <div className="promo-vale-aside">{aside}</div> : null}
        </div>
      </div>
    </div>
  )
}
