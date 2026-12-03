'use client'

import { ArrowRight, Loader2, Scissors } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type CSSProperties, useState, useTransition } from 'react'
import { cartaGreeting, type Daypart } from '@/lib/menu/carta'
import {
  type CartaPickerBranch,
  celebrationSeenKey,
  sceneOf,
  shortAddress,
} from '@/lib/menu/carta-branch'
import { cn } from '@/lib/utils'
import { BranchLandscape } from './branch-landscape'
import { CartaBrand } from './carta-brand'
import { OpeningRibbon, OpeningStamp, stampText } from './celebration'
import { confettiBurst } from './confetti'

/** Lo que tarda en caer la cinta antes de abrir la carta (el papel sigue cayendo encima de la carta). */
const CUT_MS = 620

/**
 * Lo primero que se ve al escanear el QR de un bar con varias sucursales (docs/features/carta-por-sucursal.md).
 * Es la puerta de la carta y habla su mismo idioma: el saludo de la hora, la misma letra y los mismos dibujos
 * recortados. Cada sucursal es una tarjeta con su paisaje en su color, que ocupa todo lo que queda de pantalla:
 * no hay nada más que elegir. La que se inaugura hoy tiene la cinta: el toque la corta, tira papel picado y entra.
 */
export function BranchPicker({
  tenantName,
  logoUrl,
  daypart,
  branches,
}: {
  tenantName: string
  logoUrl: string | null
  /** La parte del día en el reloj del bar: el saludo, y si hay sol o luna. */
  daypart: Daypart
  branches: CartaPickerBranch[]
}): React.JSX.Element {
  const router = useRouter()
  const [cutId, setCutId] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const open = (branch: CartaPickerBranch) => {
    setOpeningId(branch.id)
    startTransition(() => router.push(branch.href))
  }

  const onOpen = (event: React.MouseEvent<HTMLAnchorElement>, branch: CartaPickerBranch) => {
    // Abrir en otra pestaña (o con el botón del medio) queda en manos del navegador.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return
    event.preventDefault()
    if (openingId || cutId) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (branch.celebration !== 'opening' || calm) {
      open(branch)
      return
    }
    setCutId(branch.id)
    try {
      // Ya festejó al cortar: la carta no vuelve a tirar papel al abrirse.
      sessionStorage.setItem(celebrationSeenKey(branch.slug), '1')
    } catch {
      // Sin almacenamiento (modo privado estricto): a lo sumo, un poco más de papel.
    }
    const bow = event.currentTarget.querySelector('.carta-ribbon-bow')
    const box = (bow ?? event.currentTarget).getBoundingClientRect()
    confettiBurst({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
    window.setTimeout(() => open(branch), CUT_MS)
  }

  return (
    <div className="carta">
      <main className="carta-intro mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-[max(env(safe-area-inset-top),1rem)] sm:px-6 lg:max-w-5xl lg:pb-12 lg:pt-10">
        <header>
          <CartaBrand tenantName={tenantName} logoUrl={logoUrl} className="h-11 max-w-[11rem]" />
        </header>

        <h1
          data-rise
          style={{ '--i': 0 } as CSSProperties}
          className="pt-7 font-serif text-[2.5rem] font-medium leading-[1.02] tracking-[-0.032em] text-balance sm:text-[3.25rem] lg:pt-12 lg:text-[4rem]"
        >
          {cartaGreeting(daypart)}.
          <span className="block text-(--carta-green)">¿Dónde estás hoy?</span>
        </h1>

        <ul className="mt-6 grid flex-1 auto-rows-fr gap-3 lg:mt-10 lg:max-h-[30rem] lg:grid-cols-2 lg:gap-5">
          {branches.map((branch, index) => {
            const isOpening = branch.celebration === 'opening'
            const isCut = cutId === branch.id
            const chosen = isCut || (openingId === branch.id && isPending)
            const passed = !chosen && (cutId !== null || (openingId !== null && isPending))
            return (
              <li
                key={branch.id}
                data-rise
                style={{ '--i': index + 1 } as CSSProperties}
                className="flex"
              >
                <Link
                  href={branch.href}
                  prefetch
                  onClick={(event) => onOpen(event, branch)}
                  aria-label={
                    isOpening
                      ? `Cortar la cinta y ver la carta de ${branch.name}`
                      : `Ver la carta de ${branch.name}`
                  }
                  data-cut={isCut || undefined}
                  className={cn(
                    'group relative isolate flex min-h-[13.5rem] w-full flex-col items-start overflow-hidden rounded-[1.75rem] p-5 text-[#fbf7ef] outline-none transition-[transform,opacity] duration-300 ease-(--carta-ease) focus-visible:ring-2 focus-visible:ring-(--carta-green) focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.985] sm:p-6',
                    passed && 'opacity-45',
                  )}
                  style={
                    { '--branch': branch.color, backgroundColor: branch.color } as CSSProperties
                  }
                >
                  <BranchLandscape
                    scene={sceneOf(branch.name)}
                    night={daypart === 'night'}
                    index={index}
                    className="absolute inset-0 -z-10"
                  />

                  <span className="flex max-w-[calc(100%-4.5rem)] flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="font-serif text-[2.375rem] font-medium leading-none tracking-[-0.034em] text-balance sm:text-[3rem]">
                      {branch.name}
                    </span>
                    {branch.celebration === 'new' ? (
                      <span className="rounded-full bg-[#f3d98b] px-2.5 py-1 text-[0.75rem] font-semibold leading-none text-[#4a2414]">
                        Nuevo
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-2.5 flex min-h-5 max-w-[calc(100%-5rem)] items-center gap-1.5 text-[0.9375rem] leading-snug text-[#fbf7ef]/88">
                    {chosen ? (
                      'Abriendo la carta…'
                    ) : isOpening ? (
                      <>
                        <Scissors aria-hidden className="size-4 shrink-0" />
                        Tocá para cortar la cinta
                      </>
                    ) : (
                      shortAddress(branch.address, branch.name)
                    )}
                  </span>

                  {isOpening ? (
                    <>
                      <OpeningRibbon cut={isCut} className="absolute inset-x-0 top-[46%]" />
                      <OpeningStamp
                        text={stampText('Inauguramos hoy')}
                        className="absolute bottom-4 right-4 size-[5.75rem] text-[#fbf7ef]"
                      />
                    </>
                  ) : (
                    <span
                      aria-hidden
                      className="absolute bottom-5 right-5 flex size-12 items-center justify-center rounded-full bg-[#fbf7ef] text-[#14281f] transition-transform duration-500 ease-(--carta-ease) group-hover:translate-x-1"
                    >
                      {chosen ? (
                        <Loader2 className="size-5 animate-spin" />
                      ) : (
                        <ArrowRight className="size-5" />
                      )}
                    </span>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      </main>
    </div>
  )
}
