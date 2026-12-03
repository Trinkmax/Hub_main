'use client'

import { ArrowRight, ChevronLeft } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type CartaRoot, type CartaSection, foldText, rootSummary } from '@/lib/menu/carta'
import { type ArtTone, artFor, bandTone } from '@/lib/menu/carta-art'
import type { CartaBranchView } from '@/lib/menu/carta-branch'
import type { MenuItem } from '@/lib/menu/queries'
import type { CartaSponsor } from '@/lib/menu/sponsors'
import { cn } from '@/lib/utils'
import { SponsorsLine } from '../../_components/sponsors'
import { Art } from './art'
import { BranchPill } from './branch-pill'
import { CartaFooter } from './carta-footer'
import { DishRow, type OpenDish } from './dish'
import { SectionRail } from './section-rail'

/** El id en el DOM de una sección (para bajar hasta ella). */
export const sectionDomId = (section: Pick<CartaSection, 'slug'>) => `seccion-${section.slug}`

/** Cuánto por debajo de las pestañas tiene que estar el título de una sección para contarla como «la de ahora». */
const SPY_SLACK = 28

/**
 * La página de un rubro: todas sus secciones, una debajo de la otra.
 *
 * - Arriba, los rubros como palabras grandes: la de este es el título, las demás llevan a su página.
 * - Las pestañas de las secciones se pegan arriba y siguen el recorrido: marcan la que se está mirando
 *   y, al tocarlas, bajan hasta ella.
 * - Cada sección abre con su franja de color y su dibujo, que se arma al llegar; abajo, sus productos.
 * - Al final, el rubro que sigue: se puede recorrer la carta entera sin volver al inicio.
 */
export function CartaCategory({
  tenantName,
  branch,
  roots,
  root,
  startSection,
  sponsors,
  onHome,
  onOpenRoot,
  onOpenItem,
}: {
  tenantName: string
  /** La sucursal de esta carta, si el bar tiene para elegir. */
  branch: CartaBranchView | null
  roots: CartaRoot[]
  root: CartaRoot
  /** La sección a la que se llegó por la dirección (`#bebidas/tragos-hub`), para arrancar ahí. */
  startSection: CartaSection | null
  sponsors: CartaSponsor[]
  onHome: () => void
  onOpenRoot: (slug: string) => void
  /** Abre un producto, con la lista de su sección para pasar al siguiente. */
  onOpenItem: (item: MenuItem, from: HTMLElement, list: MenuItem[]) => void
}): React.JSX.Element {
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState<string | null>(
    startSection?.id ?? root.sections[0]?.id ?? null,
  )
  const [stuck, setStuck] = useState(false)
  /** Mientras la página baja sola hasta una sección, las pestañas no persiguen lo que pasa por el camino. */
  const lockUntil = useRef(0)

  const hasRail = root.sections.length > 1
  // Los rubros arrancan por este y siguen en el orden de la carta, dando la vuelta: el título queda
  // siempre primero y todos los demás a la derecha, a la vista (ninguno escondido a la izquierda).
  const here = Math.max(
    0,
    roots.findIndex((each) => each.id === root.id),
  )
  const pager = [...roots.slice(here), ...roots.slice(0, here)]
  const nextRoot = pager[1]

  // Qué sección se está mirando: la última cuyo título ya pasó por debajo de las pestañas.
  useEffect(() => {
    if (!hasRail) return
    let frame = 0
    const read = () => {
      frame = 0
      if (performance.now() < lockUntil.current) return
      const line = railHeight() + SPY_SLACK
      let current = root.sections[0]?.id ?? null
      for (const section of root.sections) {
        const element = document.getElementById(sectionDomId(section))
        if (!element) continue
        if (element.getBoundingClientRect().top <= line) current = section.id
        else break
      }
      // Al fondo de la página manda la última, aunque su título no haya llegado arriba.
      const atBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
      if (atBottom) current = root.sections[root.sections.length - 1]?.id ?? current
      setActiveId(current)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [hasRail, root.sections])

  // ¿Las pestañas ya están pegadas arriba? (les aparece el fondo y la línea)
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasRail) return
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry?.isIntersecting), {
      threshold: 0,
    })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasRail])

  const goToSection = useCallback((section: CartaSection) => {
    const element = document.getElementById(sectionDomId(section))
    if (!element) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    setActiveId(section.id)
    lockUntil.current = performance.now() + (reduce ? 0 : 900)
    const top = element.getBoundingClientRect().top + window.scrollY - railHeight() - 6
    window.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' })
  }, [])

  return (
    <div className="pb-(--carta-dock-space)">
      <header className="mx-auto w-full max-w-6xl px-4 pt-[max(env(safe-area-inset-top),0.75rem)] sm:px-6">
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onHome}
            className="carta-press carta-focus -ml-2.5 inline-flex h-11 items-center gap-0.5 rounded-full pl-1.5 pr-3.5 text-[0.9375rem] font-semibold text-(--carta-soft)"
          >
            <ChevronLeft className="size-5" aria-hidden />
            Inicio
          </button>
          {branch ? <BranchPill branch={branch} className="h-10" /> : null}
        </div>

        <nav
          aria-label="Rubros de la carta"
          className="carta-scroller -mx-4 mt-3.5 flex items-baseline gap-x-6 px-4 pb-4 sm:-mx-6 sm:px-6"
        >
          {pager.map((each) =>
            each.id === root.id ? (
              <h1
                key={each.id}
                aria-current="page"
                className="shrink-0 font-serif text-[2.625rem] font-medium leading-[1.05] tracking-[-0.03em] lg:text-[3.25rem]"
              >
                <span className="inline-block" style={{ viewTransitionName: 'carta-title' }}>
                  {each.name}
                </span>
              </h1>
            ) : (
              <button
                key={each.id}
                type="button"
                onClick={() => onOpenRoot(each.slug)}
                className="carta-focus shrink-0 rounded-lg font-serif text-[2.625rem] font-medium leading-[1.05] tracking-[-0.03em] text-(--carta-soft)/85 transition-colors duration-200 hover:text-foreground lg:text-[3.25rem]"
              >
                {each.name}
              </button>
            ),
          )}
          <span aria-hidden className="w-2 shrink-0" />
        </nav>
      </header>

      {hasRail ? (
        <>
          <div ref={sentinelRef} aria-hidden className="h-px" />
          <div
            data-carta-rail
            data-stuck={stuck ? '' : undefined}
            className={cn(
              'sticky top-0 z-30 border-b transition-[background-color,border-color,backdrop-filter] duration-300',
              stuck
                ? 'border-(--carta-line) bg-background/88 backdrop-blur-xl backdrop-saturate-150'
                : 'border-transparent',
            )}
          >
            <SectionRail
              sections={root.sections}
              activeId={activeId}
              onSelect={goToSection}
              className="mx-auto h-(--carta-rail-h) w-full max-w-6xl"
            />
          </div>
        </>
      ) : null}

      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        {root.sections.map((section, index) => (
          <SectionBlock
            key={section.id}
            root={root}
            section={section}
            tone={bandTone(index)}
            first={index === 0}
            onOpenItem={onOpenItem}
          />
        ))}
      </div>

      {nextRoot && nextRoot.id !== root.id ? (
        <div className="mx-auto mt-14 w-full max-w-6xl px-4 sm:px-6">
          <button
            type="button"
            onClick={() => onOpenRoot(nextRoot.slug)}
            data-tone="green"
            className="carta-press carta-focus group relative isolate flex min-h-[9.5rem] w-full flex-col justify-between overflow-hidden rounded-[1.75rem] p-6 text-left sm:p-8"
          >
            <Art
              art={artFor(nextRoot.name, ...nextRoot.sections.map((section) => section.title))}
              className="absolute -bottom-4 -right-3 -z-10 size-[9.5rem]"
            />
            <span className="max-w-[60%] font-serif text-[1.875rem] font-medium leading-[1.06] tracking-[-0.028em] text-balance sm:text-[2.25rem]">
              <span className="text-(--tone-soft)">Seguí con </span>
              {nextRoot.name}
            </span>
            <span
              aria-hidden
              className="mt-5 flex size-11 shrink-0 items-center justify-center rounded-full bg-(--tone-fg) text-(--tone-bg) transition-transform duration-500 ease-(--carta-ease) group-hover:translate-x-1"
            >
              <ArrowRight className="size-5" />
            </span>
          </button>
        </div>
      ) : null}

      <CartaFooter tenantName={tenantName} className="mt-14">
        <SponsorsLine sponsors={sponsors} className="mb-9" />
      </CartaFooter>
    </div>
  )
}

/** El alto de las pestañas pegadas (con el área segura de arriba), o 0 si este rubro no las tiene. */
function railHeight(): number {
  return document.querySelector<HTMLElement>('[data-carta-rail]')?.offsetHeight ?? 0
}

function SectionBlock({
  root,
  section,
  tone,
  first,
  onOpenItem,
}: {
  root: CartaRoot
  section: CartaSection
  tone: ArtTone
  first: boolean
  onOpenItem: (item: MenuItem, from: HTMLElement, list: MenuItem[]) => void
}): React.JSX.Element {
  const open: OpenDish = useCallback(
    (item, from) => onOpenItem(item, from, section.items),
    [onOpenItem, section.items],
  )
  const headingId = `${sectionDomId(section)}-titulo`
  // Un rubro de una sola sección que se llama igual ya tiene su nombre arriba: la franja dice cuánto hay.
  const named = root.sections.length > 1 || foldText(section.title) !== foldText(root.name)
  const count = rootSummary({ sections: [section], itemCount: section.items.length })

  return (
    <section
      id={sectionDomId(section)}
      aria-labelledby={headingId}
      className={first ? 'pt-3' : 'pt-9'}
    >
      <div
        data-tone={tone}
        className="relative isolate flex min-h-[7.5rem] flex-col justify-end overflow-hidden rounded-[1.5rem] px-5 py-[1.125rem] md:min-h-[10rem] md:px-7 md:py-6"
      >
        <Art
          art={artFor(section.title, root.name)}
          className="absolute -bottom-5 -right-1 -z-10 size-[8.25rem] md:right-5 md:size-[11rem]"
        />
        <h2
          id={headingId}
          className="max-w-[64%] font-serif text-[1.75rem] font-medium leading-[1.04] tracking-[-0.026em] text-balance md:text-[2.375rem]"
        >
          {named ? section.title : count}
        </h2>
        {named ? (
          <p className="mt-1.5 text-[0.8125rem] leading-none text-(--tone-soft)">{count}</p>
        ) : null}
      </div>

      <ul className="mt-1 divide-y divide-(--carta-line) px-1 lg:grid lg:grid-cols-2 lg:gap-x-14 lg:divide-y-0">
        {section.items.map((item) => (
          <li key={item.id} className="lg:border-b lg:border-(--carta-line)">
            <DishRow item={item} onOpen={open} />
          </li>
        ))}
      </ul>
    </section>
  )
}
