'use client'

import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Ticket, TicketRow, TicketRule } from '@/components/administracion/kit/ticket'
import { PromoCoupon, PromoTag } from '@/components/pos/order/promo-bits'
import { formatCentsShort } from '@/lib/money/format'
import { posFont } from '@/lib/pos/font'
import { comboParts, promoParts } from '@/lib/promos/combo'
import { type EditorMenu, flatPriceWords, promoExample } from '@/lib/promos/draft'
import type { Promo } from '@/lib/promos/types'
import { methodsSuffix, methodsWords, promoHero } from '@/lib/promos/words'
import { cn } from '@/lib/utils'

/**
 * Lo que va a pasar, antes de prenderla: cómo la ve el mozo en su celular y cómo queda una cuenta con productos de verdad,
 * con cada medio de pago. Los cálculos son los del salón.
 */
export function PromoPreview({ promo, menu }: { promo: Promo; menu: EditorMenu }) {
  const [turn, setTurn] = useState(0)
  const example = promoExample(promo, menu, turn)
  const sample = promo.kind === 'combo' ? null : example?.lines[example.lines.length - 1]
  // Una rebaja que se carga desde Promociones se ve como un combo: un vale en Promociones, sin cartelito en los productos.
  const coupon = promo.kind === 'combo' || promo.manual

  return (
    <div className="space-y-6">
      <section aria-labelledby="promo-mozo">
        <h3 id="promo-mozo" className="pb-2.5 font-serif text-lg font-semibold tracking-tight">
          {promo.loaded_by === 'cash' ? 'Así la ve el encargado' : 'Así la ve el mozo'}
        </h3>
        <div
          className={cn(
            'pos force-light rounded-2xl border bg-(--pos-paper) p-3 text-(--pos-ink)',
            posFont.variable,
          )}
          style={{ ['--cmd-press' as string]: '1' }}
          // Es un dibujo de la comanda: no se toca ni se lee dos veces.
          inert
        >
          {coupon ? (
            <PromoCoupon
              offer={{
                promo,
                parts:
                  promo.kind === 'combo'
                    ? comboParts(promo, { categories: [], items: [] })
                    : promoParts(promo, menu).map((part, index) => ({
                        index,
                        part,
                        options: [],
                        fixed: null,
                      })),
                blocked: null,
              }}
              quantity={0}
              onPick={() => {}}
            />
          ) : (
            <div className="space-y-2.5">
              <p className="text-[0.92rem] leading-snug text-(--pos-ink-soft)">
                <b className="font-extrabold text-(--pos-ink)">{promo.name}</b>
                {methodsSuffix(promo)}
                {promo.returning_only ? ' · solo en la mesa de quien ya vino a una función' : null}
              </p>
              <p className="rounded-xl bg-(--pos-paper-2) px-3 py-2.5 leading-tight font-bold shadow-[inset_0_0_0_1.5px_var(--pos-rule)]">
                {sample?.name ?? 'Un producto de la promo'}
                {promo.scope.all ? null : (
                  <PromoTag label={promo.kind === 'price' ? 'Precio especial' : promoHero(promo)} />
                )}
                {sample ? (
                  <span className="mt-1 block text-[0.88rem] font-semibold text-(--pos-carbon)">
                    {formatCentsShort(sample.cents / sample.quantity)}
                  </span>
                ) : null}
              </p>
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby="promo-cuenta">
        <div className="flex items-center justify-between gap-2 pb-2.5">
          <h3 id="promo-cuenta" className="font-serif text-lg font-semibold tracking-tight">
            Así queda la cuenta
          </h3>
          {example ? (
            <button
              type="button"
              onClick={() => setTurn((current) => current + 1)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="promo-example-turn"
            >
              <RefreshCw className="size-3.5" aria-hidden />
              Otro ejemplo
            </button>
          ) : null}
        </div>
        {example ? (
          <>
            <Ticket aria-label="Una cuenta de ejemplo">
              {example.lines.map((line, index) => (
                <TicketRow
                  // biome-ignore lint/suspicious/noArrayIndexKey: un ejemplo, no se reordena
                  key={index}
                  label={`${line.quantity} ${line.name}`}
                  hint={line.detail}
                  value={line.cents === 0 ? 'Sin cargo' : formatCentsShort(line.cents)}
                />
              ))}
              {example.off ? (
                <>
                  <TicketRule />
                  <TicketRow
                    label={example.off.label}
                    hint={promo.methods ? methodsWords(promo.methods) : undefined}
                    value={formatCentsShort(-example.off.cents)}
                  />
                </>
              ) : null}
              <TicketRule double />
              {example.totals.map((total, index) => (
                <div
                  key={total.words ?? 'total'}
                  className="flex items-baseline justify-between gap-3 py-0.5"
                >
                  <span className={cn(index === 0 ? 'font-semibold' : 'text-muted-foreground')}>
                    Paga{total.words ? ` ${total.words}` : ''}
                  </span>
                  <span
                    className={cn(
                      'whitespace-nowrap font-serif font-semibold tabular-nums',
                      index === 0 ? 'text-2xl' : 'text-base text-muted-foreground',
                    )}
                    data-testid={index === 0 ? 'promo-example-total' : undefined}
                  >
                    {formatCentsShort(total.cents)}
                  </span>
                </div>
              ))}
            </Ticket>
            {example.note ? (
              <p className="mt-3 text-sm text-muted-foreground text-pretty">{example.note}</p>
            ) : null}
          </>
        ) : (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-sm text-muted-foreground text-pretty">
            {flatPriceWords(promo, menu)
              ? 'Con este precio la cuenta queda igual que sin la promo.'
              : `Cuando elijas los productos${
                  promo.kind === 'combo' || promo.kind === 'price' ? ' y el precio' : ''
                }, acá vas a ver una cuenta de ejemplo con lo que paga.`}
          </p>
        )}
      </section>
    </div>
  )
}
