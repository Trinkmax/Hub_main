import { ArrowRight, Clock, MessageCircle, UtensilsCrossed } from 'lucide-react'
import Link from 'next/link'
import { buildWaMeUrl } from '@/lib/phone'
import { type SaleStatus, saleStatus, urgencyBannerText } from '@/lib/ticketing/availability'
import { filmHref, previewImage, stepsSummary } from '@/lib/ticketing/catalog'
import { formatPesos } from '@/lib/ticketing/pricing'
import type { PublicExperience } from '@/lib/ticketing/types'
import { FunctionStub } from '../../_components/function-stub'
import { Poster } from '../../_components/poster'

/**
 * Una película en la cartelera: afiche, de qué se trata y sus fechas como
 * talones. Tocar una fecha lleva a la película con esa fecha ya elegida (y su
 * sucursal: la misma película puede ir la misma noche en las dos).
 */
export function FilmCard({
  experience,
  index,
  tenantSlug,
  whatsapp,
  venueName,
  priority = false,
  sale: saleProp,
  onlyAvailable = false,
  branch = null,
  branchLabel,
  onSeeAvailable,
}: {
  experience: PublicExperience
  index: number
  tenantSlug: string
  whatsapp: string | null
  venueName: string
  priority?: boolean
  /**
   * Cómo viene la venta de la película entera (a la venta o agotada). Con un filtro,
   * `experience` trae solo parte de las fechas.
   */
  sale?: SaleStatus
  /** La cartelera está filtrada por «Disponibles»: la película tampoco muestra las agotadas. */
  onlyAvailable?: boolean
  /** La sucursal elegida arriba: la película arranca con una función de ahí. */
  branch?: string | null
  /** El nombre de la sucursal de cada función, si hay que decirlo (más de una con funciones). */
  branchLabel?: (slug: string | null) => string | null
  /**
   * Filtrar la cartelera por las que tienen lugar. Falta si no hay ninguna otra para comprar: ahí
   * una agotada ofrece avisar por WhatsApp.
   */
  onSeeAvailable?: () => void
}) {
  const href = filmHref(tenantSlug, experience.slug, { onlyAvailable, branch })
  const fromCents = experience.depositCents > 0 ? experience.depositCents : experience.priceCents
  const sale = saleProp ?? saleStatus(experience.functions)
  // Sin fechas para comprar (llenas o con la venta frenada, que la gente ve igual): «Agotado».
  const soldOut = sale === 'sold_out'
  const steps = stepsSummary(experience.steps)
  const firstTime = experience.functions[0]?.time ?? null
  const urgentFn = experience.functions.find((fn) => fn.state === 'last') ?? null
  const urgencyText = urgentFn ? urgencyBannerText(urgentFn) : null
  const urgentHref = urgentFn
    ? `${filmHref(tenantSlug, experience.slug, {
        date: urgentFn.date,
        onlyAvailable,
        branch: branchLabel?.(urgentFn.branch) ? urgentFn.branch : branch,
      })}#entrada`
    : href
  // Con otra película para comprar, quien quería esta se queda en la cartelera en vez de irse a
  // WhatsApp (pedido de Nacho Badra, 02/12/2026).
  const waitlist =
    soldOut && whatsapp && !onSeeAvailable
      ? buildWaMeUrl(
          whatsapp,
          `¡Hola ${venueName}! Quería ir a ${experience.title} pero está todo agotado. ¿Me avisan si se libera un lugar o si suman fechas?`,
        )
      : null

  return (
    <article
      className="ent-film relative"
      style={{ '--accent': experience.accent } as React.CSSProperties}
      aria-labelledby={`film-${experience.id}`}
    >
      <div className="flex gap-4 sm:gap-6">
        <Link
          href={href}
          className="ent-press relative w-[38%] max-w-[12.5rem] shrink-0 self-start"
          tabIndex={-1}
          aria-hidden
        >
          <div className="ent-poster-glow" />
          <Poster
            title={experience.title}
            series={experience.series}
            url={previewImage(experience)}
            sizes="(min-width: 1024px) 200px, 38vw"
            priority={priority}
          >
            <span className="ent-sweep" />
          </Poster>
        </Link>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="ent-mono flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[0.62rem] text-(--ent-gold)">
              {experience.series ?? 'Experiencia'}
              {experience.draft ? (
                <span className="whitespace-nowrap rounded border border-(--ent-gold)/50 px-1.5 py-0.5 text-[0.55rem] text-(--ent-cream)">
                  Sin publicar
                </span>
              ) : null}
            </p>
            <span aria-hidden className="ent-outline-num ent-num -mt-1 text-5xl sm:text-6xl">
              {String(index + 1).padStart(2, '0')}
            </span>
          </div>
          <h3
            id={`film-${experience.id}`}
            className="ent-display mt-1 text-[clamp(1.85rem,7.5vw,2.75rem)] text-balance"
          >
            <Link href={href} className="underline-offset-[6px] hover:underline">
              {experience.title}
            </Link>
          </h3>
          {experience.tagline ? (
            <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-(--ent-cream-2)">
              {experience.tagline}
            </p>
          ) : null}
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-(--ent-muted)">
            {firstTime ? (
              <li className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" aria-hidden />
                {firstTime} hs
              </li>
            ) : null}
            {steps ? (
              <li className="inline-flex items-center gap-1.5">
                <UtensilsCrossed className="size-3.5" aria-hidden />
                {steps}
              </li>
            ) : null}
          </ul>
          <p className="mt-3 text-sm">
            <span className="text-(--ent-muted)">
              {experience.depositCents > 0 ? 'Reservás con ' : 'Entrada '}
            </span>
            <strong className="ent-num font-semibold text-(--ent-cream)">
              {formatPesos(fromCents)}
            </strong>
            <span className="text-(--ent-muted)"> por persona</span>
          </p>
        </div>
      </div>

      {experience.functions.length > 0 ? (
        <div className="mt-5">
          <p className="sr-only">Fechas de {experience.title}</p>
          <ul className="-mx-5 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-5 pt-1 pb-3 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            {experience.functions.map((fn) => (
              <li key={fn.eventId} className="snap-start">
                <FunctionStub
                  fn={fn}
                  branchLabel={branchLabel?.(fn.branch) ?? null}
                  href={filmHref(tenantSlug, experience.slug, {
                    date: fn.date,
                    onlyAvailable,
                    branch: branchLabel?.(fn.branch) ? fn.branch : null,
                  })}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-5 rounded-xl border border-dashed border-(--ent-line-strong) px-4 py-3 text-sm text-(--ent-cream-2)">
          Muy pronto, nuevas fechas.
        </p>
      )}

      {urgencyText ? (
        <div className="mt-2">
          <Link href={urgentHref} className="ent-urgency-btn ent-press group">
            <span className="ent-pulse shrink-0 text-white" aria-hidden />
            <span className="min-w-0 flex-1">{urgencyText}</span>
            <ArrowRight
              className="size-4 shrink-0 text-white transition-transform duration-200 group-hover:translate-x-0.5"
              aria-hidden
            />
          </Link>
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {soldOut ? (
          <p className="text-sm text-(--ent-cream-2)">
            Se agotaron todas las fechas.
            {onSeeAvailable ? (
              <>
                {' '}
                <button
                  type="button"
                  onClick={onSeeAvailable}
                  className="font-semibold text-(--ent-gold) underline-offset-4 hover:underline"
                >
                  Ver las que tienen lugar
                </button>
              </>
            ) : null}
            {waitlist ? (
              <>
                {' '}
                <a
                  href={waitlist}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-(--ent-gold) underline-offset-4 hover:underline"
                >
                  <MessageCircle className="size-3.5" aria-hidden />
                  Avisame si se libera un lugar
                </a>
              </>
            ) : null}
          </p>
        ) : (
          <span />
        )}
        <Link
          href={href}
          className="ent-press group inline-flex h-11 items-center gap-2 text-sm font-semibold text-(--ent-cream)"
        >
          Ver la película y el menú
          <ArrowRight
            className="size-4 transition-transform duration-200 group-hover:translate-x-0.5"
            aria-hidden
          />
        </Link>
      </div>
    </article>
  )
}
