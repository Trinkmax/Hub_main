'use client'

import { ArrowRight, Search } from 'lucide-react'
import type { CSSProperties } from 'react'
import { type CartaRoot, rootSummary } from '@/lib/menu/carta'
import { type ArtKey, type ArtTone, artFor, type TileSpot, tileSpots } from '@/lib/menu/carta-art'
import type { CartaBranchView } from '@/lib/menu/carta-branch'
import type { MenuItem } from '@/lib/menu/queries'
import type { CartaSponsor } from '@/lib/menu/sponsors'
import type { MenuPromo } from '@/lib/promos/menu'
import { cn } from '@/lib/utils'
import { CartaBrand } from '../../_components/carta-brand'
import { OpeningBanner } from '../../_components/celebration'
import { formatARS } from '../../_components/format'
import { PromosBand } from '../../_components/promos-band'
import { SponsorsBand } from '../../_components/sponsors'
import { Art } from './art'
import { BranchPill } from './branch-pill'
import { CartaFooter } from './carta-footer'
import type { OpenDish } from './dish'

/**
 * El inicio de la carta: la sucursal, el saludo según la hora del bar, el buscador y los rubros como un
 * mosaico de colores, cada uno con su dibujo. En un celular se ve casi toda la carta sin bajar. Tocar un
 * rubro lo abre; su nombre viaja hasta el título de la página que se abre.
 */
export function CartaHome({
  tenantName,
  logoUrl,
  branch,
  greeting,
  roots,
  featured,
  promos,
  artOf,
  sponsors,
  member,
  intro,
  titleFor,
  onOpenRoot,
  onOpenItem,
  onPromo,
  onSearch,
  onClub,
}: {
  tenantName: string
  logoUrl: string | null
  /** La sucursal de esta carta, si el bar tiene para elegir. */
  branch: CartaBranchView | null
  /** «Buenas noches» / «Buenas noches, Nacho». */
  greeting: string
  roots: CartaRoot[]
  featured: MenuItem[]
  promos: MenuPromo[]
  /** El dibujo de un producto. */
  artOf: (itemId: string) => ArtKey
  sponsors: CartaSponsor[]
  /** Este celular ya tiene una sesión del club. */
  member: boolean
  /** La entrada animada: solo la primera vez que se dibuja el inicio. */
  intro: boolean
  /** El rubro cuyo nombre viaja en el cambio de pantalla (el que se abre o del que se vuelve). */
  titleFor: string | null
  onOpenRoot: (slug: string) => void
  onOpenItem: OpenDish
  /** Ir a lo que va una promo. */
  onPromo: (go: NonNullable<MenuPromo['go']>, from: HTMLElement) => void
  onSearch: () => void
  onClub: () => void
}): React.JSX.Element {
  const spots = tileSpots(roots.length)

  return (
    <div className={cn('pb-(--carta-dock-space)', intro && 'carta-intro')}>
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <header className="flex items-center justify-between gap-4 pt-[max(env(safe-area-inset-top),1rem)]">
          <CartaBrand tenantName={tenantName} logoUrl={logoUrl} className="h-11 max-w-[11rem]" />
          {branch ? <BranchPill branch={branch} /> : null}
        </header>

        {branch?.celebration === 'opening' ? (
          <div className="pt-5">
            <OpeningBanner branchName={branch.name} color={branch.color} />
          </div>
        ) : null}

        <div className="pt-7 lg:pt-14">
          <h1
            data-rise
            style={{ '--i': 0 } as CSSProperties}
            className="font-serif text-[2.5rem] font-medium leading-[1.02] tracking-[-0.032em] text-balance sm:text-[3.25rem] lg:text-[4rem]"
          >
            {greeting}.<span className="block text-(--carta-green)">¿Qué vas a pedir?</span>
          </h1>

          <button
            type="button"
            onClick={onSearch}
            data-rise
            style={{ '--i': 1 } as CSSProperties}
            className="carta-press carta-focus mt-5 flex h-[3.25rem] w-full max-w-xl items-center gap-3 rounded-full bg-card pl-5 pr-6 text-left text-[1rem] text-(--carta-soft) shadow-sm ring-1 ring-(--carta-line)"
          >
            <Search className="size-5 text-(--carta-green)" aria-hidden />
            Buscar un plato o una bebida
          </button>
        </div>
      </div>

      <PromosBand promos={promos} onGo={onPromo} className="mt-7" />

      {featured.length > 0 ? (
        <FeaturedStrip items={featured} artOf={artOf} onOpen={onOpenItem} />
      ) : null}

      <nav
        aria-label="Rubros de la carta"
        className="mx-auto mt-5 grid w-full max-w-6xl grid-cols-2 gap-3 px-4 sm:px-6 md:grid-cols-4 md:gap-4 lg:mt-10"
      >
        {roots.map((root, index) => {
          const spot = spots[index]
          return spot ? (
            <RootTile
              key={root.id}
              root={root}
              spot={spot}
              index={index}
              intro={intro}
              travels={titleFor === root.slug}
              onOpen={() => onOpenRoot(root.slug)}
            />
          ) : null
        })}
      </nav>

      {roots.length === 0 ? <EmptyCarta /> : null}

      <SponsorsBand sponsors={sponsors} className="mt-12" />

      {member ? null : (
        <div className="mx-auto mt-12 w-full max-w-6xl px-4 sm:px-6">
          <ClubInvite tenantName={tenantName} onJoin={onClub} />
        </div>
      )}

      <CartaFooter tenantName={tenantName} className="mt-12" />
    </div>
  )
}

/** Lo que hay adentro, en una línea: los nombres de sus secciones, o cuántas opciones tiene. */
function insideOf(root: CartaRoot): string {
  if (root.sections.length <= 1) return rootSummary(root)
  return root.sections.map((section) => section.title).join(' · ')
}

function RootTile({
  root,
  spot,
  index,
  intro,
  travels,
  onOpen,
}: {
  root: CartaRoot
  spot: TileSpot
  index: number
  intro: boolean
  travels: boolean
  onOpen: () => void
}): React.JSX.Element {
  const wide = spot.span !== 'half'
  return (
    <button
      type="button"
      onClick={onOpen}
      data-tone={spot.tone}
      data-rise
      style={{ '--i': index + 2, '--art-delay': `${220 + index * 90}ms` } as CSSProperties}
      className={cn(
        'carta-press carta-focus group relative isolate flex flex-col overflow-hidden rounded-[1.75rem] p-5 text-left',
        wide ? 'col-span-2 min-h-[11rem] md:min-h-[15rem]' : 'min-h-[12rem] md:min-h-[15rem]',
        spot.span === 'row' && 'md:col-span-4',
      )}
    >
      <Art
        art={artFor(root.name, ...root.sections.map((section) => section.title))}
        play={intro}
        className={cn(
          'absolute -z-10 transition-transform duration-500 ease-(--carta-ease) group-hover:scale-[1.04]',
          wide
            ? '-bottom-3 -right-2 size-[11.25rem] md:-bottom-4 md:right-2 md:size-[15rem]'
            : '-bottom-4 -right-2 size-[9.25rem] md:size-[11.5rem]',
        )}
      />
      <h2
        className={cn(
          'font-serif font-medium tracking-[-0.03em] text-balance',
          wide
            ? 'max-w-[62%] text-[2.25rem] md:text-[2.75rem]'
            : 'text-[1.75rem] md:text-[2.125rem]',
          // Después del tamaño: `cn` descarta un interlineado que venga antes.
          'leading-none md:leading-none',
        )}
      >
        <span
          className="inline-block"
          style={travels ? { viewTransitionName: 'carta-title' } : undefined}
        >
          {root.name}
        </span>
      </h2>
      {/* En los chicos, el nombre y el dibujo alcanzan: un renglón más se pisaría con él. */}
      {wide ? (
        <p className="mt-2.5 line-clamp-4 max-w-[52%] text-[0.8125rem] leading-[1.42] text-(--tone-soft) md:text-[0.9375rem]">
          {insideOf(root)}
        </p>
      ) : null}
    </button>
  )
}

/** Los recomendados del bar: una tira de tarjetas que se corre con el dedo. */
function FeaturedStrip({
  items,
  artOf,
  onOpen,
}: {
  items: MenuItem[]
  artOf: (itemId: string) => ArtKey
  onOpen: OpenDish
}): React.JSX.Element {
  const tones: readonly ArtTone[] = ['green', 'butter', 'night', 'sage']
  return (
    <section aria-labelledby="carta-recomendados" className="mt-7">
      <h2
        id="carta-recomendados"
        className="mx-auto w-full max-w-6xl px-4 font-serif text-[1.5rem] font-medium leading-none tracking-[-0.02em] sm:px-6"
      >
        Los elegidos de la casa
      </h2>
      <ul className="carta-scroller mx-auto mt-4 flex w-full max-w-6xl snap-x snap-mandatory scroll-px-4 gap-3 px-4 pb-1 sm:scroll-px-6 sm:px-6">
        {items.map((item, index) => (
          <li key={item.id} className="w-[58vw] max-w-[14.5rem] shrink-0 snap-start">
            <button
              type="button"
              onClick={(event) => onOpen(item, event.currentTarget)}
              data-tone={tones[index % tones.length]}
              data-dish={item.id}
              className="carta-press carta-focus relative isolate flex h-full min-h-[13.5rem] w-full flex-col overflow-hidden rounded-[1.5rem] p-4 text-left"
            >
              <Art
                art={artOf(item.id)}
                className="absolute -bottom-3 -right-3 -z-10 size-[8.5rem]"
              />
              <h3 className="font-serif text-[1.3125rem] font-medium leading-[1.1] tracking-[-0.02em] text-pretty">
                {item.name}
              </h3>
              <p className="mt-1.5 text-[0.9375rem] font-semibold">{formatARS(item.price_cents)}</p>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** La invitación al club, para quien todavía no entró en este celular. */
function ClubInvite({
  tenantName,
  onJoin,
}: {
  tenantName: string
  onJoin: () => void
}): React.JSX.Element {
  return (
    <section
      aria-labelledby="carta-club"
      className="flex flex-col gap-5 rounded-[1.75rem] bg-card p-6 shadow-sm ring-1 ring-(--carta-line) sm:flex-row sm:items-center sm:justify-between sm:p-8"
    >
      <div>
        <h2
          id="carta-club"
          className="font-serif text-[1.75rem] font-medium leading-[1.05] tracking-[-0.025em]"
        >
          El club de {tenantName}
        </h2>
        <p className="mt-2 max-w-md text-[0.9375rem] leading-[1.5] text-(--carta-soft)">
          Puntos en cada visita, beneficios y novedades.
        </p>
      </div>
      <button
        type="button"
        onClick={onJoin}
        className="carta-press carta-focus inline-flex h-[3.25rem] shrink-0 items-center justify-center gap-2 rounded-full bg-(--carta-green) px-7 text-[1rem] font-semibold text-(--carta-on-green)"
      >
        Sumarme o entrar
        <ArrowRight className="size-[1.125rem]" aria-hidden />
      </button>
    </section>
  )
}

function EmptyCarta(): React.JSX.Element {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-20 sm:px-6">
      <p className="font-serif text-[1.75rem] font-medium leading-tight tracking-[-0.02em]">
        La carta se está armando.
      </p>
      <p className="mt-2 text-[0.9375rem] text-(--carta-soft)">
        Todavía no hay nada para mostrar. Volvé en un rato.
      </p>
    </div>
  )
}
