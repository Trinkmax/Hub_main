'use client'

import { ChevronRight } from 'lucide-react'
import type { MenuPromo } from '@/lib/promos/menu'
import { cn } from '@/lib/utils'

/**
 * Las promos que el bar muestra en su carta (docs/features/promos.md): vales de papel con el precio en el talón. Sin ninguna
 * marcada para los clientes no se dibuja nada y la carta es la de siempre.
 *
 * La usan las dos cartas (la clásica y la nueva): por eso trae sus colores puestos (`carta-tones`, en `carta.css`). La carta
 * es de solo lectura: una promo se le pide a quien atiende. Tocar una que va a un grupo («2x1 en hamburguesas») lo abre.
 */
export function PromosBand({
  promos,
  onGo,
  className,
}: {
  promos: MenuPromo[]
  onGo: (go: NonNullable<MenuPromo['go']>, from: HTMLElement) => void
  className?: string
}): React.JSX.Element | null {
  if (promos.length === 0) return null
  const only = promos.length === 1
  return (
    <section aria-labelledby="carta-promos" className={cn('carta-tones', className)}>
      <h2
        id="carta-promos"
        className="mx-auto w-full max-w-6xl px-4 font-serif text-[1.5rem] font-medium leading-none tracking-[-0.02em] sm:px-6"
      >
        {only ? 'Promo de hoy' : 'Promos de hoy'}
      </h2>
      <ul className="carta-scroller mx-auto mt-4 flex w-full max-w-6xl snap-x snap-mandatory scroll-px-4 gap-3 px-4 pb-1 sm:scroll-px-6 sm:px-6">
        {promos.map((promo) => {
          const { go } = promo
          return (
            <li
              key={promo.id}
              className={cn(
                'flex shrink-0 snap-start',
                only ? 'w-full max-w-xl' : 'w-[86%] max-w-md',
              )}
            >
              {go ? (
                <button
                  type="button"
                  onClick={(event) => onGo(go, event.currentTarget)}
                  className="carta-vale-wrap carta-press carta-focus"
                >
                  <Vale promo={promo} />
                </button>
              ) : (
                <div className="carta-vale-wrap">
                  <Vale promo={promo} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Vale({ promo }: { promo: MenuPromo }): React.JSX.Element {
  return (
    <span className="carta-vale">
      <span className="carta-vale-stub">
        <span data-size={promo.hero.length > 8 ? 'sm' : promo.hero.length > 4 ? 'md' : 'lg'}>
          {promo.hero}
        </span>
      </span>
      <span className="carta-vale-body">
        {promo.starts ? (
          <span className="text-[0.8125rem] font-semibold text-(--carta-green)">
            {promo.starts}
          </span>
        ) : null}
        <span className="flex items-start justify-between gap-2">
          <span className="font-serif text-[1.3125rem] font-medium leading-[1.1] tracking-[-0.02em] text-balance">
            {promo.name}
          </span>
          {promo.go ? (
            <ChevronRight className="mt-0.5 size-5 shrink-0 text-(--carta-green)" aria-hidden />
          ) : null}
        </span>
        <span className="text-[0.875rem] leading-[1.4] text-pretty">{promo.does}</span>
        {promo.conditions ? (
          <span className="text-[0.8125rem] font-semibold leading-[1.4] text-pretty">
            {promo.conditions}
          </span>
        ) : null}
        {promo.other ? (
          <span className="text-[0.8125rem] leading-[1.4] text-(--vale-soft)">{promo.other}</span>
        ) : null}
      </span>
    </span>
  )
}
