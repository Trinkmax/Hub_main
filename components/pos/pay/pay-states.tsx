'use client'

import {
  BadgeCheck,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Stamp,
  Star,
  TriangleAlert,
} from 'lucide-react'
import Link from 'next/link'
import { groupThousands } from '@/lib/money'
import type { Bill, Payment, PointsAwarded } from '@/lib/pos/cash/types'
import { clockAt } from '@/lib/pos/order/clock'
import type { BillMode } from '@/lib/pos/pay/mode'
import { isCounterSale, placeNoun } from '@/lib/pos/place'
import { billNotCharged } from '@/lib/pos/unsold/report'
import { money } from './pay-types'

/**
 * Los momentos en que el talón no cobra: la caja está cerrada, la seña ya cubre todo, quedó cobrado
 * de más, la mesa ya se cobró. Cada uno dice qué pasa y deja a mano la única cosa que se puede hacer.
 */

const points = (n: number): string => groupThousands(String(Math.max(0, Math.round(n))))

export function NoShiftState({
  canOpenShift,
  cashHref,
}: {
  canOpenShift: boolean
  cashHref: string
}) {
  return (
    <div className="pay-state" data-testid="pay-no-shift">
      <h3>
        <LockKeyhole aria-hidden strokeWidth={2.3} />
        La caja está cerrada
      </h3>
      {canOpenShift ? (
        <>
          <p>Para cobrar hay que abrir el turno. Abrila y volvé: la cuenta te espera acá.</p>
          <Link href={cashHref} className="pay-go" data-testid="pay-open-shift">
            Abrir la caja
          </Link>
        </>
      ) : (
        <p>
          Para cobrar hay que abrir el turno. <b>Pedile al encargado que la abra desde Caja</b>:
          esta pantalla se pone al día sola.
        </p>
      )}
    </div>
  )
}

export function SettledState({
  mode,
  bill,
  busy,
  onClose,
}: {
  mode: Extract<BillMode, { kind: 'settled' }>
  bill: Bill
  busy: boolean
  onClose: () => void
}) {
  const why =
    mode.by === 'deposit'
      ? `La seña de ${money(bill.bill.deposit_cents)} cubre toda la cuenta.`
      : mode.by === 'discount'
        ? 'El descuento cubre toda la cuenta.'
        : mode.by === 'both'
          ? 'Entre la seña y el descuento, la cuenta quedó en cero.'
          : 'Con lo que ya se cobró, la cuenta está cubierta.'
  return (
    <div className="pay-state" data-testid="pay-settled">
      <h3>
        <BadgeCheck aria-hidden strokeWidth={2.3} />
        No falta cobrar nada
      </h3>
      <p>{why}</p>
      {mode.canClose ? (
        <button
          type="button"
          className="pay-go"
          onClick={onClose}
          disabled={busy}
          data-testid="pay-close-table"
        >
          {busy ? <LoaderCircle className="pay-spin" aria-hidden strokeWidth={2.6} /> : null}
          {busy
            ? 'Cerrando…'
            : mode.by === 'payments'
              ? `Cerrar la ${placeNoun(bill.session)}`
              : `Cerrar la ${placeNoun(bill.session)} sin cobrar`}
        </button>
      ) : (
        <p>
          <b>La cierra el encargado</b>: una cuenta en cero sin ningún cobro necesita su OK.
        </p>
      )}
    </div>
  )
}

export function OverpaidState({ mode }: { mode: Extract<BillMode, { kind: 'overpaid' }> }) {
  return (
    <div className="pay-state" data-testid="pay-overpaid">
      <h3>
        <TriangleAlert aria-hidden strokeWidth={2.3} />
        Quedaron {money(mode.cents)} cobrados de más
      </h3>
      <p>
        Pasa cuando se da algo de baja o se descuenta después de cobrar.{' '}
        {mode.canVoid ? (
          <>
            <b>Tocá un cobro en la cuenta y anulalo</b>; después cobralo de nuevo por lo que
            corresponde.
          </>
        ) : (
          <>
            <b>Avisale a la caja</b>: hay que anular un cobro y hacerlo de nuevo.
          </>
        )}
      </p>
    </div>
  )
}

/**
 * Una mesa abierta sin consumo: no hay nada que cobrar. Si se abrió sin querer (o se fueron sin pedir), se
 * libera acá mismo (28/11/2026: el cajero no encontraba cómo cerrar las mesas abiertas por error).
 */
export function EmptyState({
  orderHref,
  counter,
  busy,
  onRelease,
}: {
  orderHref: string
  /** Es una venta de mostrador: no hay mesa que liberar, se descarta. */
  counter: boolean
  busy: boolean
  onRelease: () => void
}) {
  return (
    <div className="pay-state" data-testid="pay-empty">
      <h3>{counter ? 'No queda nada en la venta' : 'Todavía no pidieron nada'}</h3>
      <p>
        {counter
          ? 'Se dio de baja todo lo que tenía. Cargale algo o descartala.'
          : 'No hay nada que cobrar en esta mesa. Si se abrió sin querer o se fueron, liberala.'}
      </p>
      <button
        type="button"
        className="pay-go"
        onClick={onRelease}
        disabled={busy}
        data-testid="pay-release"
      >
        {busy ? <LoaderCircle className="pay-spin" aria-hidden /> : null}
        {counter ? 'Descartar la venta' : 'Liberar la mesa'}
      </button>
      <Link href={orderHref} className="pos-btn pos-btn-quiet">
        Volver a la comanda
      </Link>
    </div>
  )
}

export function GoneState({
  mapHref,
  counter,
  onBack,
}: {
  mapHref: string
  counter: boolean
  /** La cuenta vive adentro del mostrador: se vuelve sin cambiar de pantalla. */
  onBack?: () => void
}) {
  const label = `Volver al ${counter ? 'mostrador' : 'salón'}`
  return (
    <div className="pay-state" data-testid="pay-gone">
      <h3>Esta {counter ? 'venta' : 'mesa'} ya no está abierta</h3>
      <p>{counter ? 'La descartaron.' : 'Se juntó con otra o se liberó. Buscala en el salón.'}</p>
      {onBack ? (
        <button type="button" className="pay-go" onClick={onBack} data-testid="pay-gone-back">
          {label}
        </button>
      ) : (
        <Link href={mapHref} className="pay-go">
          {label}
        </Link>
      )}
    </div>
  )
}

export function ClosedState({
  bill,
  awarded,
  lastPayment,
  timeZone,
  mapHref,
  invoices,
  onAnother,
}: {
  bill: Bill
  /** Las facturas de la mesa (si la sucursal factura sola con ARCA). */
  invoices?: React.ReactNode
  /** Los puntos que sumó el socio (los trae el cobro que cerró, o la cuenta ya cerrada). */
  awarded: PointsAwarded | null
  /** El cobro que cerró la mesa recién: si hubo vuelto, se sigue viendo. */
  lastPayment: Payment | null
  timeZone: string
  /** A dónde se vuelve: al salón, o al mostrador si fue una venta sin mesa. */
  mapHref: string
  /** En el mostrador: seguir con la venta que sigue sin cambiar de pantalla. */
  onAnother?: () => void
}) {
  const counter = isCounterSale(bill.session)
  const number = counter ? bill.session.counter_number : null
  const name = bill.session.alias?.trim() || null
  const change = lastPayment?.change_cents ?? 0
  const closedAt = bill.closed?.at ?? bill.session.paid_at
  // Cerró sin que entrara plata (consumo de socios, una invitación).
  const comp = billNotCharged(bill.bill)
  return (
    <div className="pay-state" data-testid="pay-closed">
      <h3>
        <Stamp aria-hidden strokeWidth={2.3} />
        {comp ? 'Cerrada sin cobrar' : counter ? 'Venta cobrada' : 'Mesa cobrada'}
      </h3>
      {number ? (
        // El número con el que sale el pedido: lo que se le dice a quien espera y lo que lee la barra.
        <p className="pay-turn" data-testid="pay-turn">
          <b>{number}</b>
          <span>
            {name ? <strong>{name}</strong> : null}
            Ya salió a preparar con ese número.
          </span>
        </p>
      ) : null}
      {comp ? (
        <p data-testid="pay-comp-note">
          No entró plata ni cuenta como venta. Quedó anotado, con sus productos, en «Salió sin
          venderse» de Resumen › En vivo.
        </p>
      ) : null}
      {change > 0 ? (
        <p className="pay-change" data-testid="pay-change">
          <span>Vuelto</span>
          <b>{money(change)}</b>
        </p>
      ) : null}
      {invoices ?? null}
      {awarded ? (
        awarded.failed ? (
          <p className="pay-alert" role="status">
            <TriangleAlert aria-hidden strokeWidth={2.4} />
            <span>
              No se le pudieron sumar los puntos a {awarded.first_name}.
              <small>La mesa se cobró igual. Avisale al dueño para que se los cargue.</small>
            </span>
          </p>
        ) : (
          <p className="pay-points" data-testid="pay-points">
            <Star aria-hidden strokeWidth={2.4} />
            <span>
              {awarded.awarded > 0 ? (
                <>
                  <b>
                    {awarded.first_name} sumó {points(awarded.awarded)}{' '}
                    {awarded.awarded === 1 ? 'punto' : 'puntos'}.
                  </b>{' '}
                  Ahora tiene {points(awarded.balance)}.
                </>
              ) : (
                <>
                  {awarded.first_name} no sumó puntos con esta cuenta. Tiene{' '}
                  {points(awarded.balance)}.
                </>
              )}
            </span>
          </p>
        )
      ) : null}
      {bill.closed ? (
        <p>
          La cerró {bill.closed.by_name}
          {closedAt ? ` a las ${clockAt(closedAt, timeZone)}` : ''}.
          {comp ? '' : ' Un cobro mal cargado se corrige desde Caja.'}
        </p>
      ) : null}
      {onAnother ? (
        <button
          type="button"
          className="pay-go"
          onClick={onAnother}
          // Con teclado, Enter sigue con el que viene.
          // biome-ignore lint/a11y/noAutofocus: es lo único que se hace acá, y se llega tocando «Cobrar»
          autoFocus
          data-testid="pay-another"
        >
          <Plus aria-hidden strokeWidth={2.8} />
          Otra venta
        </button>
      ) : (
        <Link href={mapHref} className="pay-go" data-testid="pay-back-to-floor">
          {counter ? 'Volver al mostrador' : 'Volver al salón'}
        </Link>
      )}
    </div>
  )
}
