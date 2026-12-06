'use client'

import { Check, Plus, Ticket, X } from 'lucide-react'
import { useState } from 'react'
import { METHOD_LABEL, type PayMethod, type Payment } from '@/lib/pos/cash/types'
import {
  type DepositPick,
  type DepositState,
  depositSuggestions,
  NO_DEPOSIT,
} from '@/lib/pos/pay/deposit'
import { MIN_CHARGE_CENTS, type Portion } from '@/lib/pos/pay/split'
import { amountWindow, judgeTyped } from '@/lib/pos/pay/typed'
import { cn } from '@/lib/utils'
import { MoneyField } from './money-field'
import { money } from './pay-types'

/** Con qué dejaron la seña. Casi siempre, por transferencia («obvio fijándonos la transferencia»). */
const NEW_METHODS: readonly PayMethod[] = ['transfer', 'cash', 'qr', 'other']

/**
 * El vale de la seña, en el talón de cobro (HUB, 04–05/12/2026).
 *
 * La seña es plata que ya entró: un vale que se va cortando. Arriba dice cuánta hay y cuánta queda; quien cobra corta lo que
 * le toca a esta persona (lo de uno, lo de dos, o lo que escriba) y el monto a cobrar baja en el momento. Si la persona señó
 * y no figura en ningún lado, el encargado la carga acá mismo, con el medio con que la dejó.
 *
 * Todo junto y partes iguales no preguntan: la cuenta descuenta toda la seña, o una parte pareja por cobro.
 */
export function DepositCoupon({
  state,
  portion,
  pick,
  payments,
  canAddNew,
  onPick,
}: {
  state: DepositState
  portion: Portion
  pick: DepositPick
  payments: ReadonlyArray<Pick<Payment, 'status' | 'deposit_cents'>>
  /** Puede cargar una seña que no figuraba (quien aprueba descuentos). */
  canAddNew: boolean
  onPick: (pick: DepositPick) => void
}) {
  const [custom, setCustom] = useState(false)
  const [kept, setKept] = useState<number | null>(null)
  const [adding, setAdding] = useState(pick.kind === 'new')

  // Todo junto y partes iguales: la cuenta la pone sola. Se dice, y nada más.
  if (portion.depositAuto && pick.kind !== 'new') {
    if (portion.depositCents <= 0) return null
    return (
      <p className="pay-sena is-auto" data-testid="pay-sena">
        <span className="pay-sena-stub" aria-hidden>
          <Ticket strokeWidth={2.2} />
        </span>
        <span className="pay-sena-auto">
          <b>Seña − {money(portion.depositCents)}</b>
          <span>
            {portion.even && !portion.closes
              ? 'su parte de la seña'
              : state.usedCents > 0
                ? 'la que quedaba'
                : 'ya descontada'}
          </span>
        </span>
      </p>
    )
  }

  const value = portion.valueCents
  const left = state.leftCents
  // Siempre queda algo para cobrar: la seña que no entra se la lleva el último cobro.
  const room = Math.max(0, value - MIN_CHARGE_CENTS)
  // Una seña que no figuraba: cuánto dejó y con qué.
  if (adding || pick.kind === 'new') {
    const cents = pick.kind === 'new' ? pick.cents : null
    const method = pick.kind === 'new' ? pick.method : 'transfer'
    // Sin techo: lo que señó, señó. Si cubre todo lo de esta persona, no se le cobra (se avisa abajo).
    const range = { lo: Math.min(100_000, Math.max(room, 100)), hi: null, min: 100, max: null }
    const verdict = judgeTyped(cents, range)
    const close = () => {
      setAdding(false)
      onPick(NO_DEPOSIT)
    }
    return (
      <section className="pay-sena is-new" aria-label="Seña que no figuraba" data-testid="pay-sena">
        <div className="pay-sena-head">
          <span className="pay-sena-stub" aria-hidden>
            <Plus strokeWidth={2.6} />
          </span>
          <p>
            <b>Seña que no figuraba</b>
            <span>Fijate la transferencia antes de cobrar.</span>
          </p>
          <button
            type="button"
            className="pay-sena-x"
            onClick={close}
            aria-label="No cargar la seña"
          >
            <X aria-hidden strokeWidth={2.6} />
          </button>
        </div>
        <MoneyField
          id="pay-sena-new"
          label="¿Cuánto señó?"
          value={cents}
          onChange={(next) =>
            onPick(next !== null && next > 0 ? { kind: 'new', cents: next, method } : NO_DEPOSIT)
          }
          range={range}
          kept={kept}
          onKeep={(next) => {
            setKept(next)
            onPick({ kind: 'new', cents: next, method })
          }}
          autoFocus
          testId="pay-sena-new"
        />
        <fieldset className="pay-opts is-row pay-sena-set">
          <legend className="sr-only">¿Con qué la dejó?</legend>
          {NEW_METHODS.map((each) => (
            <button
              key={each}
              type="button"
              className="pay-opt"
              aria-pressed={method === each}
              onClick={() =>
                onPick(cents && cents > 0 ? { kind: 'new', cents, method: each } : NO_DEPOSIT)
              }
              disabled={!cents || cents <= 0}
            >
              {METHOD_LABEL[each]}
            </button>
          ))}
        </fieldset>
        {portion.blocked === 'deposit_covers' ? (
          <p className="pay-sena-says is-stop" role="alert" data-testid="pay-sena-covers">
            <X aria-hidden strokeWidth={3} />
            Su seña cubre todo lo suyo ({money(value)}): no paga nada. Cargala en «Seña de la mesa»,
            abajo de la cuenta, y se les descuenta a los demás.
          </p>
        ) : portion.blocked === 'deposit_covers_table' ? (
          <p className="pay-sena-says is-stop" role="alert" data-testid="pay-sena-covers">
            <X aria-hidden strokeWidth={3} />
            Con esa seña ya no falta cobrar nada de la mesa. Cargala en «Seña de la mesa», abajo de
            la cuenta, y cerrá la mesa.
          </p>
        ) : verdict.kind === 'ok' && cents ? (
          <p className="pay-sena-says" aria-live="polite">
            <Check aria-hidden strokeWidth={3} />
            Se suma a la seña de la mesa y se le descuenta a este cobro.
          </p>
        ) : null}
      </section>
    )
  }

  // No hay seña para descontar: solo quien puede cargar una la ve. También si la de la mesa ya se usó toda: cuando cada uno
  // señó por su lado y nadie la cargó, el segundo que paga también tiene que poder (HUB, 05/12/2026: «cada uno pagó los
  // 5.000 pesos ya»). Se dice cuánta se descontó, para no cargar dos veces la misma.
  if (left <= 0) {
    if (!canAddNew) return null
    return (
      <button
        type="button"
        className="pay-sena-open"
        onClick={() => setAdding(true)}
        data-testid="pay-sena-add"
      >
        <Ticket aria-hidden strokeWidth={2.2} />
        {state.totalCents > 0 ? (
          <span className="pay-sena-open-text">
            <small data-testid="pay-sena-used">
              Ya se descontaron los {money(state.totalCents)} de seña de la mesa.
            </small>
            ¿Señó y no figura?
          </span>
        ) : (
          '¿Señó y no figura? '
        )}
        <b>Descontar seña</b>
      </button>
    )
  }

  const max = Math.min(left, room)
  if (max <= 0) return null
  // «Toda» solo si entra entera en lo que paga: si no, no es la de esta persona.
  const all = left <= room ? left : null
  const chips = depositSuggestions(state, payments, max).filter((cents) => cents !== all)
  const chosen = pick.kind === 'pool' ? Math.min(pick.cents, left) : 0
  // Lo que de verdad se descuenta (nunca todo lo que paga: algo se cobra).
  const applied = pick.kind === 'pool' ? portion.depositCents : 0
  const preset = chosen > 0 && (chips.includes(chosen) || chosen === all)
  const showCustom = custom || (chosen > 0 && !preset)
  const range = amountWindow(max)
  return (
    <section
      className={cn('pay-sena', applied > 0 && 'is-on')}
      aria-label="Seña"
      data-testid="pay-sena"
    >
      <div className="pay-sena-head">
        <span className="pay-sena-stub" aria-hidden>
          <Ticket strokeWidth={2.2} />
        </span>
        <p>
          <b>{applied > 0 ? `Seña − ${money(applied)}` : '¿Descuenta seña?'}</b>
          <span>
            {state.usedCents > 0 || applied > 0
              ? `Quedan ${money(Math.max(0, left - applied))} de ${money(state.totalCents)}`
              : `Hay ${money(left)} de seña en la mesa`}
          </span>
        </p>
      </div>
      <fieldset className="pay-sena-chips">
        <legend className="sr-only">Cuánto de la seña</legend>
        <button
          type="button"
          className="pay-opt"
          aria-pressed={chosen === 0 && !custom}
          onClick={() => {
            setCustom(false)
            onPick(NO_DEPOSIT)
          }}
          data-testid="pay-sena-none"
        >
          No
        </button>
        {chips.map((cents) => (
          <button
            key={cents}
            type="button"
            className="pay-opt"
            aria-pressed={!showCustom && chosen === cents}
            onClick={() => {
              setCustom(false)
              onPick({ kind: 'pool', cents })
            }}
          >
            {money(cents)}
            {state.perPersonCents && cents % state.perPersonCents === 0 ? (
              <small>
                {cents / state.perPersonCents === 1
                  ? '1 persona'
                  : `${cents / state.perPersonCents} personas`}
              </small>
            ) : null}
          </button>
        ))}
        {all !== null ? (
          <button
            type="button"
            className="pay-opt"
            aria-pressed={!showCustom && chosen === all}
            onClick={() => {
              setCustom(false)
              onPick({ kind: 'pool', cents: all })
            }}
            data-testid="pay-sena-all"
          >
            Toda
            <small>{money(all)}</small>
          </button>
        ) : null}
        <button
          type="button"
          className="pay-opt"
          aria-pressed={showCustom}
          onClick={() => {
            setCustom(true)
            setKept(null)
            onPick(NO_DEPOSIT)
          }}
          data-testid="pay-sena-other"
        >
          Otro
        </button>
      </fieldset>
      {showCustom ? (
        <MoneyField
          id="pay-sena-amount"
          label="¿Cuánto señó?"
          value={chosen > 0 ? chosen : null}
          onChange={(cents) =>
            onPick(cents !== null && cents > 0 ? { kind: 'pool', cents } : NO_DEPOSIT)
          }
          range={range}
          kept={kept}
          onKeep={(cents) => {
            setKept(cents)
            onPick({ kind: 'pool', cents })
          }}
          tooHigh={
            max < left
              ? `Es más que lo que paga: ${money(value)}.`
              : `De la seña quedan ${money(left)}.`
          }
          autoFocus
          testId="pay-sena-amount"
        />
      ) : null}
      {canAddNew ? (
        <button
          type="button"
          className="pay-sena-link"
          onClick={() => {
            setAdding(true)
            onPick(NO_DEPOSIT)
          }}
        >
          Es otra seña, no figuraba
        </button>
      ) : null}
    </section>
  )
}
