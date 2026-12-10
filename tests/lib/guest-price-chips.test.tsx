import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InfoStrip } from '@/components/pos/order/info-strip'
import { GuestPriceChip } from '@/components/reservations/guest-price-chip'
import type { SessionDetail } from '@/lib/pos/types'

/**
 * El precio del cine pactado al reservar (docs/reservas.md › «Precio del cine») se ve donde se cobra: la franja de la
 * mesa del punto de venta y el chip de las tarjetas de reservas. El de siempre no se marca.
 */

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function detail(guestPrice: number | null | undefined): SessionDetail {
  return {
    now: '2026-12-10T23:00:00.000Z',
    session: {
      id: '00000000-0000-4000-8000-000000000001',
      status: 'open',
      branch_id: '00000000-0000-4000-8000-000000000002',
      table_id: null,
      opened_at: '2026-12-10T22:00:00.000Z',
      party_size: 2,
      alias: null,
      note: null,
      bill_requested_at: null,
      total_cents: 0,
      is_practice: false,
      kind: 'table',
      paid_at: null,
    },
    table: { id: 't1', label: '12', capacity: 4, area: 'Salón' },
    reservation: {
      id: 'r1',
      name: 'Ana',
      time: '21:00',
      guests: 2,
      deposit_cents: 4_000_000,
      kind: 'normal',
      comments: null,
      alerts: [],
      cake_count: 0,
      champagne_count: 0,
      event: 'Shrek',
      ...(guestPrice === undefined ? {} : { guest_price_cents: guestPrice }),
    },
    customer: null,
    tickets: [],
  } as unknown as SessionDetail
}

describe('la mesa del punto de venta', () => {
  it('con el precio de quien vuelve, lo dice junto al evento', () => {
    const html = renderToStaticMarkup(
      <InfoStrip detail={detail(3_500_000)} live="live" elapsed={10} billMinutes={null} />,
    )
    expect(text(html)).toContain('$ 35.000 c/u · ya vino, en efectivo')
    expect(html).toContain('data-testid="order-guest-price"')
  })

  it('con el de siempre, o con la base de antes (sin el dato), no dice nada', () => {
    for (const value of [null, undefined]) {
      const html = renderToStaticMarkup(
        <InfoStrip detail={detail(value)} live="live" elapsed={10} billMinutes={null} />,
      )
      expect(html).not.toContain('order-guest-price')
      expect(text(html)).toContain('Shrek')
    }
  })
})

describe('GuestPriceChip', () => {
  it('muestra el precio por persona', () => {
    expect(text(renderToStaticMarkup(<GuestPriceChip cents={3_500_000} />))).toBe(
      '$ 35.000 c/u · ya vino',
    )
  })

  it('sin precio pactado no se dibuja', () => {
    expect(renderToStaticMarkup(<GuestPriceChip cents={null} />)).toBe('')
    expect(renderToStaticMarkup(<GuestPriceChip cents={undefined} />)).toBe('')
  })
})
