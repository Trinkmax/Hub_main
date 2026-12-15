import { CalendarDays, MapPin, UtensilsCrossed } from 'lucide-react'
import Image from 'next/image'
import { footerPlaces, functionAddress, showBranchNames } from '@/lib/ticketing/branches'
import type { PublicExperiencePage } from '@/lib/ticketing/queries'
import { Footer, mapsUrl, TopBar } from '../../../../_components/chrome'
import { ExperienceProvider } from '../../_components/experience-context'
import { TicketCheckout } from '../../_components/ticket-checkout'
import { ViewContent } from '../../_components/view-content'

/**
 * La compra directa: qué es, dónde y la entrada. En el celular la entrada aparece en la primera pantalla; lo demás
 * (dirección, horario) va debajo, para quien lo busque. En la compu, a la izquierda.
 */
export function BuyView({
  page,
  fecha,
  sucursal,
  backHref,
}: {
  page: PublicExperiencePage
  fecha: string | null
  sucursal: string | null
  /** La página de la que vino, o la de la película. `null` = no hay a dónde volver. */
  backHref: string | null
}) {
  const { experience, venue, preview } = page
  const showBranches = showBranchNames(page.branches)
  const places = page.branches.filter((branch) =>
    experience.functions.some((fn) => fn.branch === branch.slug),
  )
  const [onlyBranch] = places
  const address = functionAddress(places.length === 1 ? onlyBranch : null, venue.address)
  // Sin foto horizontal de portada va el afiche, que es vertical: entero y al lado del título, no un pedazo del medio.
  const poster = experience.heroUrl ? null : (experience.posterUrl ?? experience.cardUrl)

  const facts = (
    <ul className="space-y-3 text-sm text-(--ent-cream-2)">
      {experience.scheduleNote ? (
        <li className="flex gap-3">
          <CalendarDays className="mt-0.5 size-4 shrink-0 text-(--ent-gold)" aria-hidden />
          {experience.scheduleNote}
        </li>
      ) : null}
      {experience.priceNote ? (
        <li className="flex gap-3">
          <UtensilsCrossed className="mt-0.5 size-4 shrink-0 text-(--ent-gold)" aria-hidden />
          {experience.priceNote}
        </li>
      ) : null}
      {address ? (
        <li className="flex gap-3">
          <MapPin className="mt-0.5 size-4 shrink-0 text-(--ent-gold)" aria-hidden />
          <a
            href={mapsUrl(address)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 hover:underline"
          >
            {onlyBranch && places.length === 1 && showBranches ? `${onlyBranch.name} · ` : ''}
            {address}
          </a>
        </li>
      ) : null}
    </ul>
  )

  return (
    <ExperienceProvider
      functions={experience.functions}
      initialDate={fecha}
      initialBranch={sucursal}
      branches={page.branches}
      showBranches={showBranches}
      venueAddress={venue.address}
      minPartySize={experience.minPartySize}
    >
      <div style={{ '--accent': experience.accent } as React.CSSProperties}>
        <TopBar
          venue={venue}
          back={backHref ? { href: backHref, label: 'Volver' } : undefined}
          linkHome={false}
        />
        <ViewContent
          experienceId={experience.id}
          slug={experience.slug}
          title={experience.title}
          priceCents={experience.priceCents}
          category={experience.series}
        />

        <main className="relative -mt-2 pb-16">
          <div className="ent-screen-glow" aria-hidden />
          <div className="relative mx-auto max-w-5xl px-4 sm:px-8 lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:gap-14">
            <header className="min-w-0 pb-6 lg:pt-10">
              {preview ? (
                <p className="mb-5 rounded-xl border border-(--ent-gold)/40 bg-(--ent-gold)/10 px-4 py-2.5 text-sm text-(--ent-gold)">
                  Vista previa: todavía no está a la venta. Solo la ven los dueños del bar.
                </p>
              ) : null}
              {experience.heroUrl ? (
                <div className="relative mb-5 aspect-[21/9] overflow-hidden rounded-2xl sm:aspect-[16/9] lg:mb-8">
                  <Image
                    src={experience.heroUrl}
                    alt=""
                    fill
                    priority
                    sizes="(min-width: 64rem) 34rem, 100vw"
                    className="object-cover"
                  />
                </div>
              ) : null}
              <div className={poster ? 'flex items-center gap-4 sm:gap-6' : undefined}>
                {poster ? (
                  <div className="relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-xl shadow-lg sm:w-36 lg:w-48">
                    <Image
                      src={poster}
                      alt=""
                      fill
                      priority
                      sizes="(min-width: 64rem) 12rem, (min-width: 40rem) 9rem, 6rem"
                      className="object-cover"
                    />
                  </div>
                ) : null}
                <div className="min-w-0">
                  <p className="ent-mono text-[0.7rem] text-(--ent-gold)">Reservá tu lugar</p>
                  <h1 className="ent-display mt-2 text-[clamp(2rem,8vw,3.6rem)] text-balance">
                    {experience.title}
                  </h1>
                  {experience.tagline ? (
                    <p className="mt-3 max-w-xl text-(--ent-cream-2) text-pretty">
                      {experience.tagline}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="mt-8 hidden lg:block">{facts}</div>
            </header>

            <aside
              id="entrada"
              aria-label="Tu entrada"
              className="ent-ticket-col scroll-mt-24 lg:self-start lg:pt-10"
            >
              <TicketCheckout
                preview={preview}
                experience={{
                  id: experience.id,
                  slug: experience.slug,
                  title: experience.title,
                  series: experience.series,
                  listed: experience.listed,
                  priceCents: experience.priceCents,
                  depositCents: experience.depositCents,
                  cashPriceCents: experience.cashPriceCents,
                  allowFullPayment: experience.allowFullPayment,
                  minPartySize: experience.minPartySize,
                  maxPartySize: experience.maxPartySize,
                  priceNote: experience.priceNote,
                  terms: experience.terms,
                }}
                venue={{
                  tenantSlug: venue.tenantSlug,
                  tenantName: venue.tenantName,
                  canSell: venue.canSell,
                  holdMinutes: venue.holdMinutes,
                  whatsapp: venue.whatsapp,
                  canTransfer: Boolean(venue.transfer),
                }}
              />
            </aside>

            <div className="mt-10 px-1 lg:hidden">{facts}</div>
          </div>
        </main>
        <Footer
          venue={venue}
          places={footerPlaces(places.length > 0 ? places : page.branches, venue.address)}
        />
      </div>
    </ExperienceProvider>
  )
}
