import { isOpen, saleStatus } from '@/lib/ticketing/availability'
import { footerPlaces, functionAddress, showBranchNames } from '@/lib/ticketing/branches'
import type { PublicExperiencePage } from '@/lib/ticketing/queries'
import { youtubeVideoId } from '@/lib/ticketing/video'
import { Footer, TopBar } from '../../../_components/chrome'
import { Reveal } from '../../../_components/reveal'
import { ExperienceProvider } from './experience-context'
import { ExperienceHero } from './experience-hero'
import { FunctionPicker } from './function-picker'
import { MenuReel } from './menu-reel'
import { SceneGallery } from './scene-gallery'
import { StickyCta } from './sticky-cta'
import { ActHeading, OtherFilms, VenuePolaroids } from './story-sections'
import { TicketCheckout } from './ticket-checkout'
import { VideoShort } from './video-short'
import { ViewContent } from './view-content'

/** La película ya con sus datos (la página solo los busca y valida ?fecha y ?sucursal). */
export function ExperienceView({
  page,
  fecha,
  sucursal = null,
  onlyAvailable = false,
}: {
  page: PublicExperiencePage
  fecha: string | null
  /** La sucursal con la que arranca la función elegida (el `slug`). */
  sucursal?: string | null
  /**
   * Llegó desde la cartelera filtrada por «Disponibles» (?ver=disponibles):
   * las fechas agotadas (las frenadas llegan como agotadas) no se muestran,
   * ni arriba ni en la entrada. Si no queda ninguna para comprar, se muestran
   * todas (y la entrada dice «Agotado»).
   */
  onlyAvailable?: boolean
}) {
  const { experience, venue, others, preview } = page
  const withSeats = experience.functions.filter(isOpen)
  const hideSoldOut = onlyAvailable && withSeats.length > 0
  const functions = hideSoldOut ? withSeats : experience.functions
  const hiddenSoldOut = experience.functions.length - functions.length
  const scenes = experience.gallery.filter((g) => g.kind === 'scene')
  const venuePhotos = experience.gallery.filter((g) => g.kind === 'venue')
  const sale = saleStatus(experience.functions)
  const fromCents = experience.depositCents > 0 ? experience.depositCents : experience.priceCents
  const videoId = youtubeVideoId(experience.videoUrl)
  // Dónde es: la película es del bar; cada función, de una sucursal. Con más de una vendiendo en
  // la cartelera, cada función lo dice, y la dirección es la de la función elegida.
  const showBranches = showBranchNames(page.branches)
  const filmBranches = page.branches.filter((b) =>
    experience.functions.some((fn) => fn.branch === b.slug),
  )
  const [onlyBranch] = filmBranches
  const defaultAddress = functionAddress(
    filmBranches.length === 1 ? onlyBranch : null,
    venue.address,
  )

  let act = 0
  const nextAct = () => ['I', 'II', 'III', 'IV', 'V'][act++] ?? String(act)

  return (
    <ExperienceProvider
      functions={functions}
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
          back={{ href: `/entradas/${venue.tenantSlug}`, label: 'Volver a la cartelera' }}
        />

        <ViewContent
          experienceId={experience.id}
          slug={experience.slug}
          title={experience.title}
          priceCents={experience.priceCents}
          category={experience.series}
        />

        {preview ? (
          <div className="relative z-30 mx-auto -mt-2 mb-2 max-w-6xl px-5 sm:px-8">
            <p className="rounded-xl border border-(--ent-gold)/40 bg-(--ent-gold)/10 px-4 py-2.5 text-sm text-(--ent-gold)">
              Vista previa: esta película no está publicada. Solo la ven los dueños del bar.
            </p>
          </div>
        ) : null}

        <main>
          <ExperienceHero
            experience={experience}
            venueName={venue.tenantName}
            address={defaultAddress}
          />

          <div className="mx-auto max-w-6xl px-5 sm:px-8 lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:gap-14">
            <div className="min-w-0">
              {experience.functions.length > 0 ? (
                <section aria-labelledby="funciones" className="pt-10 pb-16">
                  <ActHeading
                    id="funciones"
                    act={nextAct()}
                    kicker="La función"
                    title="Elegí tu noche."
                  />
                  <Reveal>
                    <FunctionPicker
                      hiddenSoldOut={hiddenSoldOut}
                      allDatesHref={`/entradas/${venue.tenantSlug}/${experience.slug}`}
                    />
                  </Reveal>
                </section>
              ) : null}

              {/* El video de la experiencia (pedido de los socios, 02/11): después
                  de elegir la noche y antes del menú, para el que todavía no
                  entiende qué es esto. */}
              {videoId ? (
                <section aria-labelledby="video-titulo" className="scroll-mt-24 pb-16" id="video">
                  <ActHeading
                    id="video-titulo"
                    act={nextAct()}
                    kicker="Mirá cómo es"
                    title="Así es una noche de cine."
                  />
                  <Reveal>
                    <div className="grid items-center gap-8 sm:grid-cols-[minmax(0,1fr)_16.5rem] sm:gap-10">
                      <p className="ent-display max-w-md text-[clamp(1.3rem,4.4vw,1.75rem)] leading-[1.3] font-normal text-(--ent-cream-2)">
                        La película en pantalla grande y, en cada escena, su plato. Dale play y mirá
                        cómo se vive.
                      </p>
                      <VideoShort id={videoId} title={experience.title} />
                    </div>
                  </Reveal>
                </section>
              ) : null}

              <section aria-labelledby="menu-titulo" className="scroll-mt-24 pb-16" id="menu">
                <ActHeading
                  id="menu-titulo"
                  act={nextAct()}
                  kicker="El menú"
                  title="Una película que también se come."
                />
                {experience.synopsis ? (
                  <Reveal>
                    <p className="ent-display mb-10 max-w-2xl text-[clamp(1.35rem,4.6vw,1.9rem)] leading-[1.25] font-normal tracking-[-0.015em] text-(--ent-cream-2)">
                      {experience.synopsis}
                    </p>
                  </Reveal>
                ) : null}
                {experience.steps.length > 0 ? (
                  <MenuReel steps={experience.steps} />
                ) : (
                  <Reveal className="rounded-2xl border border-dashed border-(--ent-line-strong) p-6">
                    <p className="ent-display text-2xl">El menú se está cocinando.</p>
                    <p className="mt-2 max-w-lg text-sm text-(--ent-cream-2)">
                      {experience.stepsNote ??
                        'Estamos terminando los pasos y bocados inspirados en la historia. Podés reservar desde ahora: el menú lo contamos muy pronto.'}
                    </p>
                  </Reveal>
                )}
              </section>

              {scenes.length > 0 ? (
                <section aria-labelledby="escenas" className="pb-16">
                  <ActHeading
                    id="escenas"
                    act={nextAct()}
                    kicker="La película"
                    title={`Escenas de ${experience.title}.`}
                  />
                  <SceneGallery items={scenes} title={experience.title} />
                </section>
              ) : null}

              {venuePhotos.length > 0 ? (
                <section aria-labelledby="asi-se-vive" className="pb-16">
                  <ActHeading
                    id="asi-se-vive"
                    act={nextAct()}
                    kicker={`Así se vive en ${venue.tenantName}`}
                    title="La pantalla es solo el comienzo."
                  />
                  <VenuePolaroids photos={venuePhotos} venueName={venue.tenantName} />
                </section>
              ) : null}
            </div>

            <aside
              id="entrada"
              aria-label="Tu entrada"
              // Fija al costado solo si la pantalla da: ver .ent-ticket-col.
              className="ent-ticket-col scroll-mt-24 pb-16 lg:self-start lg:pt-10"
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
          </div>

          <OtherFilms others={others} tenantSlug={venue.tenantSlug} />
        </main>
        <Footer
          venue={venue}
          places={footerPlaces(
            filmBranches.length > 0 ? filmBranches : page.branches,
            venue.address,
          )}
        />
        <StickyCta fromCents={fromCents} sale={sale} />
      </div>
    </ExperienceProvider>
  )
}
