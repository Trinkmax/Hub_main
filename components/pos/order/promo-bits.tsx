'use client'

import { BadgePercent, GlassWater, Plus } from 'lucide-react'
import { formatCentsShort } from '@/lib/money/format'
import type { ComboOffer, RunningPromos } from '@/lib/promos/running'
import type { FreePour, TableTotals } from '@/lib/promos/session'
import type { Promo } from '@/lib/promos/types'
import { methodsSuffix, methodsWords, promoHero } from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import './promo.css'

/**
 * Las promos en la comanda (docs/features/promos.md).
 *
 * Las que se cargan son vales de papel madera, con el precio en el talón: se tocan como un producto. Las que se aplican solas
 * se dicen una vez, para que el mozo las ofrezca: no hay nada que hacer con ellas. Y lo que la mesa tiene libre se sirve con
 * un toque, sin cargo y contado.
 */

/** Una promo con precio propio: un vale. */
export function PromoCoupon({
  offer,
  quantity,
  onPick,
}: {
  offer: ComboOffer
  quantity: number
  onPick: (offer: ComboOffer) => void
}) {
  const { promo, blocked } = offer
  return (
    <button
      type="button"
      className={cn('cmd-coupon', quantity > 0 && 'has-qty', blocked && 'is-out')}
      onClick={() => onPick(offer)}
      disabled={blocked !== null}
      data-testid={`promo-${promo.id}`}
    >
      <span className="cmd-coupon-price">{promoHero(promo)}</span>
      <span className="cmd-coupon-body">
        <b>{promo.name}</b>
        {blocked || promo.methods ? <small>{blocked ?? methodsWords(promo.methods)}</small> : null}
      </span>
      {quantity > 0 ? (
        <span className="cmd-badge cmd-bump" key={quantity}>
          {quantity}
          <span className="sr-only"> en el pedido</span>
        </span>
      ) : blocked ? null : (
        <i aria-hidden>
          <Plus strokeWidth={2.8} />
        </i>
      )}
    </button>
  )
}

/** Lo que corre ahora, arriba de la carta. */
export function PromoShelf({
  running,
  quantities,
  onPick,
  onAuto,
}: {
  running: RunningPromos
  quantities: ReadonlyMap<string, number>
  onPick: (offer: ComboOffer) => void
  /** Ir a los productos de una rebaja, si son un solo grupo de la carta. */
  onAuto: (promo: Promo) => void
}) {
  const { combos, autos } = running
  if (combos.length === 0 && autos.length === 0) return null
  return (
    <section className="cmd-sec" aria-labelledby="cmd-promos-h" data-testid="picker-promos">
      <h2 className="cmd-h" id="cmd-promos-h">
        Promos de ahora
      </h2>
      {combos.length > 0 ? (
        <ul className="cmd-coupons">
          {combos.map((offer) => (
            <li key={offer.promo.id}>
              <PromoCoupon
                offer={offer}
                quantity={quantities.get(offer.promo.id) ?? 0}
                onPick={onPick}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {autos.length > 0 ? (
        <>
          <p className="cmd-autos-h" id="cmd-autos-h">
            {autos.length === 1 ? 'Se aplica sola en la cuenta' : 'Se aplican solas en la cuenta'}
          </p>
          <ul className="cmd-autos" aria-labelledby="cmd-autos-h">
            {autos.map((promo) => (
              <li key={promo.id}>
                <button type="button" className="cmd-auto" onClick={() => onAuto(promo)}>
                  <BadgePercent aria-hidden strokeWidth={2.3} />
                  <span>
                    <b>{promo.name}</b>
                    {methodsSuffix(promo)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}

/** «Fernet libre · van 4»: otra vuelta, sin cargo, con un toque. */
export function PourButton({
  pour,
  itemName,
  unsent,
  onPour,
  onBoard = false,
}: {
  pour: FreePour
  /** Lo que se carga: lo último que pidieron de eso. */
  itemName: string
  /** Cuántas hay sin enviar. */
  unsent: number
  onPour: (pour: FreePour) => void
  /** Sobre el paño (en la comanda), no sobre el papel de la carta. */
  onBoard?: boolean
}) {
  const full = pour.left !== null && pour.left <= 0
  return (
    <button
      type="button"
      className={cn('cmd-round cmd-pour', onBoard && 'is-board')}
      onClick={() => onPour(pour)}
      disabled={full}
      data-testid={`pour-${pour.promoId}`}
    >
      <GlassWater aria-hidden strokeWidth={2.3} />
      <span>
        <b>
          {pour.label} libre
          {pour.people > 1 ? ` · ${pour.people} personas` : ''}
        </b>
        <small>
          {full
            ? `Ya se sirvieron las ${pour.taken} que entran`
            : `Van ${pour.taken}${pour.left === null ? '' : `, quedan ${pour.left}`} · ${itemName}, sin cargo`}
        </small>
      </span>
      {full ? null : unsent > 0 ? (
        <span className="cmd-badge cmd-bump" key={unsent}>
          +{unsent}
          <span className="sr-only"> sin enviar</span>
        </span>
      ) : (
        <i aria-hidden>
          <Plus strokeWidth={2.8} />
        </i>
      )}
    </button>
  )
}

/** Lo que consumió la mesa, con sus promos: cuánto es y con qué. */
export function TableTotal({
  totals,
  pendingCents,
  label = 'Total de la mesa',
}: {
  totals: TableTotals
  /** Lo que ya se mandó y el servidor todavía no sumó. */
  pendingCents: number
  label?: string
}) {
  const total = totals.cents + pendingCents
  if (total <= 0) return null
  const twoPrices = totals.regularCents > totals.cents
  return (
    <div className="cmd-sum" data-testid="order-total">
      {totals.applied.map((promo) => (
        <p key={promo.id} className="cmd-grand is-promo">
          <span>{promo.name}</span>
          <i className="cmd-dots" aria-hidden />
          <b>{formatCentsShort(-promo.cents)}</b>
        </p>
      ))}
      <p className="cmd-grand">
        <span>
          {label}
          {twoPrices ? `, ${methodsWords(totals.methods)}` : ''}
        </span>
        <i className="cmd-dots" aria-hidden />
        <b>{formatCentsShort(total)}</b>
      </p>
      {twoPrices ? (
        <p className="cmd-grand is-other">
          <span>Con otro medio</span>
          <i className="cmd-dots" aria-hidden />
          <b>{formatCentsShort(totals.regularCents + pendingCents)}</b>
        </p>
      ) : null}
    </div>
  )
}

/** El cartelito de un producto en promo: «2x1». */
export function PromoTag({ label }: { label: string }) {
  return <span className="cmd-promotag">{label}</span>
}

/** «$ 27.000 en efectivo o QR · $ 33.000 con otro medio». */
export function promoPriceWords(promo: Promo, regularCents: number | null): string {
  const main = `${promoHero(promo)} ${methodsWords(promo.methods)}`
  return promo.methods && regularCents !== null && regularCents > (promo.price_cents ?? 0)
    ? `${main} · ${formatCentsShort(regularCents)} con otro medio`
    : main
}
