'use client'

import { Check, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { requestVoid, voidPromo } from '@/lib/pos/cash/actions'
import { posFont } from '@/lib/pos/font'
import { LINE_WORD, lineState } from '@/lib/pos/order/tickets'
import type { SessionItem } from '@/lib/pos/types'
import {
  MADE_REASONS,
  NOT_MADE_REASONS,
  REASON_SOLD_OUT,
  voidReasonText,
} from '@/lib/pos/unsold/reasons'
import { cn } from '@/lib/utils'
import { modifierText } from './ticket-card'
import { useLast } from './use-last'

/**
 * Tocar un renglón que ya se mandó: marcarlo servido, o darlo de baja diciendo por qué.
 *
 * Servir no pregunta nada (se puede corregir). Dar de baja no tiene vuelta: el motivo es la
 * confirmación, y se espera la respuesta antes de tacharlo, porque quién puede darla la decide el
 * servidor: si cocina ya lo empezó, o la mesa ya pidió la cuenta o pagó algo, la baja la da el
 * encargado. En ese caso queda el pedido esperando su OK y el renglón sigue en la comanda.
 */

export { REASON_SOLD_OUT }

/**
 * Los motivos, en dos grupos (pedido de los socios, 16/11/2026: «bajar de stock lo mal comandado»):
 * lo que todavía no se hizo no se pierde; lo que ya estaba hecho, sí, y queda anotado así para que los
 * dueños vean cuánto salió sin venderse. Un toque sigue alcanzando: el grupo dice cuál de las dos es.
 */
const REASON_GROUPS = [
  {
    made: false,
    title: 'Todavía no se hizo',
    hint: 'No se pierde nada.',
    reasons: NOT_MADE_REASONS,
  },
  { made: true, title: 'Ya estaba hecho', hint: 'Se pierde el producto.', reasons: MADE_REASONS },
] as const

export type LineTarget = {
  item: SessionItem
  tanda: number
  /** La tanda ya salió a cocina (si está en espera, no hay nada que servir). */
  fired: boolean
  /** Es una de las cosas de una promo: cómo se llama. Se da de baja la promo entera, o solo eso. */
  promo?: string | null
}

export function LineSheet({
  target,
  slug,
  sessionId,
  onClose,
  onServe,
  onCancelled,
  onRequested,
}: {
  target: LineTarget | null
  slug: string
  sessionId: string
  onClose: () => void
  onServe: (item: SessionItem) => void
  onCancelled: (item: SessionItem, reason: string) => void
  /** La baja quedó pedida: espera el OK de quien puede darlo. */
  onRequested: (item: SessionItem) => void
}) {
  const shown = useLast(target)
  const [state, setState] = useState<{
    source: LineTarget | null
    asking: boolean
    /** De una promo: se da de baja entera, o solo este producto. */
    whole: boolean
    busy: string | null
    error: string | null
  }>({ source: null, asking: false, whole: true, busy: null, error: null })
  if (target !== null && state.source !== target) {
    setState({ source: target, asking: false, whole: true, busy: null, error: null })
  }
  const promoName = shown?.promo ?? null
  const whole = promoName !== null && state.whole

  const cancel = async (reason: string) => {
    if (!target || state.busy) return
    const item = target.item
    setState((s) => ({ ...s, busy: reason, error: null }))
    let result: Awaited<ReturnType<typeof requestVoid>>
    try {
      result =
        whole && item.promo_use
          ? await voidPromo(slug, { sessionId, use: item.promo_use, reason })
          : await requestVoid(slug, item.id, reason)
    } catch {
      result = {
        ok: false,
        message: 'No hay señal: la baja no se hizo. Probá de nuevo cuando vuelva.',
        code: 'network',
      }
    }
    if (!result.ok) {
      const message = result.message
      setState((s) => ({ ...s, busy: null, error: message }))
      return
    }
    // «Se terminó» de una promo entera no dice qué se terminó: ahí no se ofrece marcar agotado.
    if (result.data.applied) onCancelled(item, whole ? '' : reason)
    else onRequested(item)
    onClose()
  }

  const item = shown?.item ?? null
  const status = item ? lineState(item) : 'queued'
  const canServe = Boolean(shown?.fired) && status !== 'served' && status !== 'cancelled'

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(next) => {
        if (!next && !state.busy) onClose()
      }}
    >
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="line-sheet"
      >
        <SheetGrabber />
        {shown && item ? (
          <div className="pos-sheet-body cmd-sheet-body">
            <div className="cmd-sheet-head">
              <SheetTitle className="pos-sheet-title cmd-sheet-title">
                {item.quantity} × {item.name}
              </SheetTitle>
              <SheetDescription className="cmd-sheet-sub is-ink">
                Tanda {shown.tanda} · {shown.fired ? LINE_WORD[status] : 'En espera'}
                {promoName ? ` · de ${promoName}` : ''}
              </SheetDescription>
              {item.modifiers.length > 0 || item.notes ? (
                <p className="cmd-sheet-sub">
                  {[...item.modifiers.map(modifierText), item.notes ? `«${item.notes}»` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              ) : null}
            </div>

            {state.error ? (
              <p className="cmd-sheet-error" role="alert">
                {state.error}
              </p>
            ) : null}

            {state.asking && promoName ? (
              <div className="cmd-group">
                <p className="pos-sheet-q">¿Qué se da de baja?</p>
                <div className="cmd-reasons">
                  <button
                    type="button"
                    className="cmd-opt"
                    aria-pressed={state.whole}
                    onClick={() => setState((s) => ({ ...s, whole: true }))}
                    data-testid="void-whole"
                  >
                    La promo entera
                  </button>
                  <button
                    type="button"
                    className="cmd-opt"
                    aria-pressed={!state.whole}
                    onClick={() => setState((s) => ({ ...s, whole: false }))}
                    data-testid="void-one"
                  >
                    Solo {item.name}
                  </button>
                </div>
                {state.whole ? null : (
                  <p className="cmd-sheet-sub is-ink">
                    Lo que queda deja de ser la promo y se cobra a precio de carta, también las
                    vueltas de lo que era libre.
                  </p>
                )}
              </div>
            ) : null}

            {state.asking ? (
              <fieldset className="cmd-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Por qué se da de baja?</span>
                  <small>Queda anotado quién fue.</small>
                </legend>
                {/* Lo que no salió a cocina no pudo estar hecho: solo el primer grupo. */}
                {REASON_GROUPS.filter((group) => shown.fired || !group.made).map((group) => (
                  <div key={group.title} className="cmd-reason-group">
                    {shown.fired ? (
                      <p className="cmd-reason-title">
                        <b>{group.title}</b> {group.hint}
                      </p>
                    ) : null}
                    <div className="cmd-reasons">
                      {group.reasons.map((label, index) => {
                        const reason = voidReasonText(label, group.made)
                        return (
                          <button
                            key={reason}
                            type="button"
                            className="cmd-opt"
                            onClick={() => void cancel(reason)}
                            data-testid={`reason-${group.made ? 'made' : 'not-made'}-${index}`}
                          >
                            {state.busy === reason ? (
                              <LoaderCircle className="cmd-spin" aria-hidden />
                            ) : null}
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </fieldset>
            ) : null}

            <div className="cmd-sheet-foot">
              {state.asking ? (
                <button
                  type="button"
                  className="pos-btn pos-btn-quiet"
                  onClick={() => setState((s) => ({ ...s, asking: false, error: null }))}
                  disabled={state.busy !== null}
                >
                  No dar de baja
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="pos-btn pos-btn-quiet cmd-danger"
                    onClick={() => setState((s) => ({ ...s, asking: true }))}
                    data-testid="line-cancel"
                  >
                    Dar de baja
                  </button>
                  {canServe ? (
                    <button
                      type="button"
                      className={cn('pos-btn pos-btn-primary', status === 'ready' && 'is-ready')}
                      onClick={() => {
                        onServe(item)
                        onClose()
                      }}
                      data-testid="line-serve"
                    >
                      <Check className="size-5" aria-hidden strokeWidth={3} />
                      Servido
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
