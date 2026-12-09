'use client'

import { GlassWater, Minus, Plus, UtensilsCrossed } from 'lucide-react'
import { useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatCentsShort } from '@/lib/money/format'
import { posFont } from '@/lib/pos/font'
import { MAX_PROMO_QUANTITY } from '@/lib/pos/order/cart'
import {
  buildCombos,
  type ComboCounts,
  type ComboPick,
  comboListCents,
  comboMissing,
  comboRegularCents,
  comboUnits,
  manualPriceCents,
} from '@/lib/promos/combo'
import type { ComboOffer } from '@/lib/promos/running'
import type { FreePour } from '@/lib/promos/session'
import type { Promo } from '@/lib/promos/types'
import { methodsWords, PAYS_WORDS, promoHero } from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import { promoPriceWords } from './promo-bits'
import { useLast } from './use-last'

/**
 * Cargar una promo con precio propio: se marca cuántos de cada cosa y sale la cantidad de promos. «2 Lomo del Chef y 1 Lomito
 * Veggie» son tres; el fernet va solo con cada una. Para una mesa de tres alcanza con tres toques y «Agregar».
 *
 * Las aclaraciones («sin huevo») se ponen después, en el pedido, tocando cada cosa.
 */

type Form = { source: ComboOffer | null; counts: Record<string, number>[] }

const NONE: Form = { source: null, counts: [] }

/**
 * Lo que dice debajo del nombre una rebaja que se carga (un 2x1 de hamburguesas, 09/12/2026): «2x1 en efectivo · la más
 * barata va gratis · con otro medio, a precio de carta».
 */
function manualWords(promo: Promo): string {
  const pays =
    promo.kind === 'nxm' && (promo.take ?? 2) > 1
      ? ` · ${PAYS_WORDS[promo.pays].what.replace(/\.$/, '').toLowerCase()}`
      : ''
  const other = promo.methods ? ' · con otro medio, a precio de carta' : ''
  return `${promoHero(promo)} ${methodsWords(promo.methods)}${pays}${other}`
}

function startForm(offer: ComboOffer): Form {
  const choosable = offer.parts.filter((part) => part.fixed === null)
  return {
    source: offer,
    counts: offer.parts.map((part, index) =>
      // Sin nada para elegir, arranca en una: es un solo toque más para cargarla.
      choosable.length === 0 && index === 0 && part.fixed ? { [part.fixed.id]: 1 } : {},
    ),
  }
}

export function PromoSheet({
  offer,
  people,
  onClose,
  onAdd,
}: {
  offer: ComboOffer | null
  /** Cuántos son en la mesa: para decir si ya hay una para cada uno. */
  people: number | null
  onClose: () => void
  onAdd: (offer: ComboOffer, lines: { quantity: number; picks: ComboPick[] }[]) => void
}) {
  const shown = useLast(offer)
  const [form, setForm] = useState<Form>(NONE)
  if (offer !== null && form.source !== offer) setForm(startForm(offer))

  const promo = shown?.promo ?? null
  const parts = shown?.parts ?? []
  const counts: ComboCounts = form.counts
  const units = comboUnits(parts, counts)
  const missing = comboMissing(parts, counts)
  const lines = buildCombos(parts, counts)
  const choosable = parts.filter((part) => part.fixed === null)
  const fixed = parts.filter((part) => part.fixed !== null)
  const price = promo?.price_cents ?? 0
  // Una rebaja que se carga no tiene un precio propio: sale lo elegido, menos lo que baja su regla.
  const manual = promo !== null && promo.kind !== 'combo' && promo.manual

  const priceOf = (id: string) =>
    parts.flatMap((part) => part.options).find((item) => item.id === id)?.price_cents ?? 0
  // Con otro medio: lo que dice el dueño. Si no dice, lo que suma la carta con lo que se eligió.
  const regular =
    promo === null || manual
      ? null
      : promo.other_price_cents !== null
        ? comboRegularCents(promo, 0)
        : lines[0]
          ? comboRegularCents(promo, comboListCents(lines[0].picks, priceOf))
          : null

  const change = (part: number, itemId: string, by: number) =>
    setForm((current) => ({
      ...current,
      counts: current.counts.map((row, index) => {
        if (index !== part) return row
        const limit = MAX_PROMO_QUANTITY * (parts[part]?.part.qty ?? 1)
        const total = Object.values(row).reduce((sum, count) => sum + count, 0)
        const next = Math.max(0, (row[itemId] ?? 0) + by)
        return by > 0 && total >= limit ? row : { ...row, [itemId]: next }
      }),
    }))

  const confirm = () => {
    if (!offer || lines.length === 0) return
    onAdd(offer, lines)
    onClose()
  }

  return (
    <Sheet open={offer !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="promo-sheet"
      >
        <SheetGrabber />
        {shown && promo ? (
          <>
            <div className="pos-sheet-body cmd-sheet-body has-foot">
              <div className="cmd-sheet-head">
                <SheetTitle className="pos-sheet-title cmd-sheet-title">{promo.name}</SheetTitle>
                <SheetDescription className="cmd-sheet-sub">
                  {manual ? manualWords(promo) : promoPriceWords(promo, regular)}
                </SheetDescription>
                {promo.description ? (
                  <p className="cmd-sheet-sub is-ink">{promo.description}</p>
                ) : null}
              </div>

              {choosable.map(({ index, part, options }) => (
                <fieldset key={index} className="cmd-group">
                  <legend>
                    <span className="pos-sheet-q">{part.label}</span>
                    <small>
                      {part.qty === 1 ? 'Uno por promo' : `${part.qty} por promo`}
                      {part.free ? ', después sale libre' : ''}
                    </small>
                  </legend>
                  <ul className="cmd-choose">
                    {options.map((item) => {
                      const count = counts[index]?.[item.id] ?? 0
                      return (
                        <li key={item.id} className={cn(count > 0 && 'has-qty')}>
                          <button
                            type="button"
                            className="cmd-choose-name"
                            onClick={() => change(index, item.id, 1)}
                            disabled={item.sold_out}
                            data-testid={`promo-pick-${item.id}`}
                          >
                            {item.name}
                            {item.sold_out ? <small>Agotado</small> : null}
                          </button>
                          {count > 0 ? (
                            <>
                              <button
                                type="button"
                                className="cmd-step"
                                onClick={() => change(index, item.id, -1)}
                                aria-label={`Uno menos de ${item.name}`}
                              >
                                <Minus aria-hidden />
                              </button>
                              <output className="cmd-bump" key={count} aria-label="Cantidad">
                                {count}
                              </output>
                            </>
                          ) : null}
                          {item.sold_out ? null : (
                            <button
                              type="button"
                              className="cmd-step is-plus"
                              onClick={() => change(index, item.id, 1)}
                              aria-label={`Uno más de ${item.name}`}
                            >
                              <Plus aria-hidden strokeWidth={2.6} />
                            </button>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </fieldset>
              ))}

              {choosable.length === 0 && parts[0]?.fixed ? (
                <div className="cmd-qty-step">
                  <button
                    type="button"
                    className="cmd-step"
                    onClick={() => change(0, parts[0]?.fixed?.id ?? '', -1)}
                    disabled={units <= 1}
                    aria-label="Una menos"
                  >
                    <Minus aria-hidden />
                  </button>
                  <output className="cmd-bump" key={units} aria-label="Cantidad">
                    {units}
                  </output>
                  <button
                    type="button"
                    className="cmd-step"
                    onClick={() => change(0, parts[0]?.fixed?.id ?? '', 1)}
                    disabled={units >= MAX_PROMO_QUANTITY}
                    aria-label="Una más"
                  >
                    <Plus aria-hidden />
                  </button>
                </div>
              ) : null}

              {fixed.length > 0 ? (
                <div className="cmd-group">
                  <p className="pos-sheet-q">{choosable.length > 0 ? 'Va con cada una' : 'Trae'}</p>
                  <ul className="cmd-goes">
                    {fixed.map(({ index, part, fixed: item }) => (
                      <li key={index}>
                        {part.free ? (
                          <GlassWater aria-hidden strokeWidth={2.3} />
                        ) : (
                          <UtensilsCrossed aria-hidden strokeWidth={2.3} />
                        )}
                        <span>
                          {part.qty > 1 ? `${part.qty} ` : ''}
                          {item?.name}
                          {part.free ? (
                            <small>
                              {' '}
                              {part.free_max === null
                                ? 'libre: las vueltas se cargan sin cargo'
                                : `hasta ${part.free_max}, sin cargo después de la primera`}
                            </small>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <div className="cmd-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-primary"
                onClick={confirm}
                disabled={missing !== null || lines.length === 0}
                data-testid="promo-confirm"
              >
                {missing
                  ? units === 0
                    ? `Elegí qué ${missing.label.toLowerCase()}`
                    : manual
                      ? `Falta elegir ${missing.units}`
                      : `Falta elegir: ${missing.units} ${missing.label.toLowerCase()}`
                  : `Agregar ${units > 1 ? `${units} ` : ''}· ${formatCentsShort(manual ? manualPriceCents(promo, lines, priceOf) : price * units)}${people && units > 1 && units === people ? ' · una por persona' : ''}`}
              </button>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

/**
 * Pidieron algo que esta mesa tiene libre, pero lo tocaron en la carta: puede ser del que tiene la promo o de otro. Se
 * pregunta una vez; si no, o se cobra de más o se regala.
 */
export function PourAskSheet({
  ask,
  onClose,
  onFree,
  onCharge,
}: {
  ask: { pour: FreePour; item: { id: string; name: string; price_cents: number } } | null
  onClose: () => void
  onFree: (pour: FreePour, itemId: string) => void
  onCharge: (itemId: string) => void
}) {
  const shown = useLast(ask)
  return (
    <Sheet open={ask !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="pour-ask"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body cmd-sheet-body">
            <div className="cmd-sheet-head">
              <SheetTitle className="pos-sheet-title cmd-sheet-title">{shown.item.name}</SheetTitle>
              <SheetDescription className="cmd-sheet-sub is-ink">
                Esta mesa tiene {shown.pour.label.toLowerCase()} libre. ¿Es de esos?
              </SheetDescription>
            </div>
            <div className="cmd-ask">
              <button
                type="button"
                className="cmd-opt is-free"
                onClick={() => {
                  onFree(shown.pour, shown.item.id)
                  onClose()
                }}
                data-testid="pour-free"
              >
                <span>
                  Sí, va con la promo
                  <small>
                    Van {shown.pour.taken}
                    {shown.pour.left === null ? '' : `, quedan ${shown.pour.left}`}
                  </small>
                </span>
                <b>Sin cargo</b>
              </button>
              <button
                type="button"
                className="cmd-opt"
                onClick={() => {
                  onCharge(shown.item.id)
                  onClose()
                }}
                data-testid="pour-charge"
              >
                <span>
                  No, es aparte
                  <small>Para quien no tiene la promo</small>
                </span>
                <b>{formatCentsShort(shown.item.price_cents)}</b>
              </button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
