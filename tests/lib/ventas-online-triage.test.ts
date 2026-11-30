import { describe, expect, it } from 'vitest'
import { orderStatusView } from '@/lib/ticketing/order-view'
import {
  canMarkOrder,
  canUndoMark,
  markDetail,
  NO_FACTS,
  needsConfirmation,
  type PaidSibling,
  parseDismissReason,
  type ReservationSibling,
  resolutionView,
  resolveOrder,
  salesHref,
  salesSearch,
  salesView,
  type TriageFacts,
  type TriageOrder,
  toConfirmNote,
} from '@/lib/ticketing/sales-triage'

/**
 * «Por confirmar» en Ventas online (pedido de Nacho Badra, video del 27/11/2026). Los casos son
 * los del video: Agos Benavidez intentó el 25, otra vez el 26 y pagó el 26 en otra compra; Sandra
 * no pagó por ningún lado («es la que hay que revisar»).
 */

const NOW = new Date('2026-11-27T14:31:00.000Z') // viernes 27/11, 11:31 en Córdoba
const PHONE = '+5493516085390'
const CORALINE_14 = 'ev-coraline-14'
const CORALINE_02 = 'ev-coraline-02'
const CORALINE = 'exp-coraline'

function unpaid(over: Partial<TriageOrder> = {}): TriageOrder {
  return {
    id: 'intento',
    status: 'pending',
    guest_phone: PHONE,
    scheduled_event_id: CORALINE_14,
    experience_id: CORALINE,
    party_size: 2,
    event_date: '2026-12-14',
    created_at: '2026-11-26T16:04:00.000Z',
    hold_expires_at: '2026-11-26T16:19:00.000Z',
    dismissed_reason: null,
    ...over,
  }
}

function paid(over: Partial<PaidSibling> = {}): PaidSibling {
  return {
    id: 'pagada',
    guest_phone: PHONE,
    scheduled_event_id: CORALINE_14,
    experience_id: CORALINE,
    party_size: 2,
    title: 'Coraline',
    event_date: '2026-12-14',
    event_time: '21:00:00',
    created_at: '2026-11-26T16:04:30.000Z',
    paid_at: '2026-11-26T16:06:00.000Z',
    ...over,
  }
}

function reservation(over: Partial<ReservationSibling> = {}): ReservationSibling {
  return { id: 'res-1', guest_phone: PHONE, scheduled_event_id: CORALINE_14, guests: 2, ...over }
}

const facts = (over: Partial<TriageFacts>): TriageFacts => ({ ...NO_FACTS, ...over })

describe('resolveOrder — ¿ya se resolvió por otro lado?', () => {
  it('pagó la misma función en otra compra (Agos, Joaquín): resuelta', () => {
    expect(resolveOrder(unpaid(), facts({ paid: [paid()] }))).toEqual({
      kind: 'paid_same',
      orderId: 'pagada',
      paidAt: '2026-11-26T16:06:00.000Z',
    })
    // Aunque el intento sea de antes (el miércoles) o de después de pagar (un doble toque).
    expect(
      resolveOrder(unpaid({ created_at: '2026-11-25T23:24:00Z' }), facts({ paid: [paid()] })),
    ).toMatchObject({ kind: 'paid_same' })
    expect(
      resolveOrder(unpaid({ created_at: '2026-11-26T16:08:00Z' }), facts({ paid: [paid()] })),
    ).toMatchObject({ kind: 'paid_same' })
  })

  it('si pagó para menos personas, la transferencia del resto puede ser de verdad: no se resuelve', () => {
    expect(
      resolveOrder(unpaid({ party_size: 4 }), facts({ paid: [paid({ party_size: 2 })] })),
    ).toBeNull()
    expect(
      resolveOrder(unpaid({ party_size: 2 }), facts({ paid: [paid({ party_size: 4 })] })),
    ).toMatchObject({ kind: 'paid_same' })
  })

  it('otro WhatsApp no cuenta (puede ser otra persona con el mismo nombre)', () => {
    expect(
      resolveOrder(unpaid(), facts({ paid: [paid({ guest_phone: '+5493515551234' })] })),
    ).toBeNull()
  })

  it('con una reserva en pie para esa función y su WhatsApp (cargada a mano): resuelta', () => {
    expect(resolveOrder(unpaid(), facts({ reservations: [reservation()] }))).toEqual({
      kind: 'reservation',
      reservationId: 'res-1',
    })
    // Para menos personas, o de otra función, no.
    expect(resolveOrder(unpaid(), facts({ reservations: [reservation({ guests: 1 })] }))).toBeNull()
    expect(
      resolveOrder(
        unpaid(),
        facts({ reservations: [reservation({ scheduled_event_id: CORALINE_02 })] }),
      ),
    ).toBeNull()
  })

  it('pagar la misma función gana a la reserva: es el dato más fuerte', () => {
    expect(
      resolveOrder(unpaid(), facts({ paid: [paid()], reservations: [reservation()] })),
    ).toMatchObject({ kind: 'paid_same' })
  })

  it('cambió de fecha en el medio: pagó otra de la misma película en el mismo rato', () => {
    const otherDate = paid({
      scheduled_event_id: CORALINE_02,
      event_date: '2026-12-02',
      created_at: '2026-11-26T16:05:00.000Z',
    })
    expect(resolveOrder(unpaid(), facts({ paid: [otherDate] }))).toEqual({
      kind: 'paid_other',
      orderId: 'pagada',
      title: 'Coraline',
      date: '2026-12-02',
      time: '21:00:00',
    })
    // Tres días después ya es otra salida: esa transferencia hay que mirarla.
    expect(
      resolveOrder(
        unpaid(),
        facts({ paid: [{ ...otherDate, created_at: '2026-11-29T16:05:00Z' }] }),
      ),
    ).toBeNull()
    // Otra película, tampoco.
    expect(
      resolveOrder(unpaid(), facts({ paid: [{ ...otherDate, experience_id: 'exp-grinch' }] })),
    ).toBeNull()
  })

  it('Sandra: nada por ningún lado, sigue sin resolver', () => {
    expect(
      resolveOrder(unpaid({ guest_phone: '+5493513214195' }), facts({ paid: [paid()] })),
    ).toBeNull()
    expect(resolveOrder(unpaid(), NO_FACTS)).toBeNull()
  })

  it('una paga, devuelta o sin función no se resuelve (no hay nada que resolver)', () => {
    for (const status of ['approved', 'refunded'] as const) {
      expect(resolveOrder(unpaid({ status }), facts({ paid: [paid()] }))).toBeNull()
    }
    // Ella misma no cuenta como «otra compra».
    expect(resolveOrder(unpaid({ id: 'pagada' }), facts({ paid: [paid()] }))).toBeNull()
  })
})

describe('needsConfirmation y las marcas', () => {
  it('va en «Por confirmar» la sin pagar, sin resolver, sin marca y con la función por delante', () => {
    expect(needsConfirmation(unpaid(), null, NOW)).toBe(true)
    expect(needsConfirmation(unpaid(), { kind: 'reservation', reservationId: 'r' }, NOW)).toBe(
      false,
    )
    expect(needsConfirmation(unpaid({ dismissed_reason: 'not_paid' }), null, NOW)).toBe(false)
    expect(needsConfirmation(unpaid({ event_date: '2026-11-26' }), null, NOW)).toBe(false)
    expect(needsConfirmation(unpaid({ status: 'approved' }), null, NOW)).toBe(false)
  })

  it('se marca recién cuando se le venció el lugar (mientras paga, Mercado Pago la puede aprobar)', () => {
    expect(canMarkOrder(unpaid(), null, NOW)).toBe(true)
    expect(canMarkOrder(unpaid({ hold_expires_at: '2026-11-27T14:40:00.000Z' }), null, NOW)).toBe(
      false,
    )
    expect(canMarkOrder(unpaid({ dismissed_reason: 'paid_elsewhere' }), null, NOW)).toBe(false)
  })

  it('una marca se deshace mientras siga sin pagar', () => {
    expect(canUndoMark({ status: 'pending', dismissed_reason: 'not_paid' })).toBe(true)
    expect(canUndoMark({ status: 'rejected', dismissed_reason: 'paid_elsewhere' })).toBe(true)
    // Si Mercado Pago la aprobó después, manda el pago.
    expect(canUndoMark({ status: 'approved', dismissed_reason: 'paid_elsewhere' })).toBe(false)
    expect(canUndoMark({ status: 'pending', dismissed_reason: null })).toBe(false)
  })

  it('de la base solo valen los dos motivos', () => {
    expect(parseDismissReason('paid_elsewhere')).toBe('paid_elsewhere')
    expect(parseDismissReason('not_paid')).toBe('not_paid')
    expect(parseDismissReason('otra cosa')).toBeNull()
    expect(parseDismissReason(null)).toBeNull()
  })

  it('el estado de una marcada: «Ya pagó» (en calma) y «No pagó» (gris)', () => {
    const base = { status: 'pending' as const, hold_expires_at: '2026-11-26T16:19:00.000Z' }
    expect(orderStatusView({ ...base, dismissed_reason: 'paid_elsewhere' }, NOW)).toMatchObject({
      label: 'Ya pagó',
      tone: 'resolved',
    })
    expect(orderStatusView({ ...base, dismissed_reason: 'not_paid' }, NOW)).toMatchObject({
      label: 'No pagó',
      tone: 'unpaid',
    })
    // Mientras paga, «Pagando…» manda; y paga, «Pagado».
    expect(
      orderStatusView(
        { ...base, hold_expires_at: '2026-11-27T14:40:00.000Z', dismissed_reason: 'not_paid' },
        NOW,
      ).label,
    ).toBe('Pagando…')
    expect(
      orderStatusView({ ...base, status: 'approved', dismissed_reason: 'paid_elsewhere' }, NOW)
        .label,
    ).toBe('Pagado')
  })
})

describe('cómo se dice', () => {
  it('cada resolución, con su línea corta', () => {
    expect(
      resolutionView({ kind: 'paid_same', orderId: 'x', paidAt: '2026-11-27T13:04:00.000Z' }, NOW),
    ).toMatchObject({ label: 'Pagó en otra compra', tone: 'resolved', detail: 'Pagó hoy 10:04' })
    expect(
      resolutionView({ kind: 'paid_same', orderId: 'x', paidAt: '2026-11-25T23:24:00.000Z' }, NOW)
        .detail,
    ).toBe('Pagó 25/11 20:24')
    expect(resolutionView({ kind: 'reservation', reservationId: 'r' }, NOW)).toMatchObject({
      label: 'Ya tiene reserva',
      detail: 'Cargada a mano',
    })
    expect(
      resolutionView(
        {
          kind: 'paid_other',
          orderId: 'x',
          title: 'Coraline',
          date: '2026-12-02',
          time: '21:00:00',
        },
        NOW,
      ),
    ).toMatchObject({ label: 'Compró otra fecha', detail: 'Coraline · Mié 02 dic 21:00' })
  })

  it('quién marcó y cuándo', () => {
    expect(markDetail({ dismissed_at: '2026-11-27T14:10:00.000Z' }, 'Luz', NOW)).toBe(
      'Marcó Luz · hoy 11:10',
    )
    expect(markDetail({ dismissed_at: '2026-11-26T22:00:00.000Z' }, null, NOW)).toBe(
      'Marcado ayer 19:00',
    )
    expect(markDetail({ dismissed_at: null }, null, NOW)).toBeNull()
  })

  it('lo que dice abajo de «Por confirmar»', () => {
    expect(toConfirmNote(0, 0)).toBe('Son las compras sin pagar de funciones que vienen.')
    expect(toConfirmNote(1, 0)).toContain('No están la que ya se resolvió sola')
    expect(toConfirmNote(0, 2)).toContain(
      'No están las 2 marcadas «Ya pagó» o «No pagó»: las ves en «Todas».',
    )
    expect(toConfirmNote(50, 1)).toContain(
      'las 50 que ya se resolvieron solas (pagaron en otra compra o tienen reserva) ni la marcada',
    )
  })
})

describe('la URL', () => {
  it('?ver=por-confirmar, y cualquier otra cosa es «Todas»', () => {
    expect(salesView('por-confirmar')).toBe('to_confirm')
    expect(salesView(['por-confirmar', 'x'])).toBe('to_confirm')
    expect(salesView('todas')).toBe('all')
    expect(salesView(undefined)).toBe('all')
  })

  it('lo que se busca, limpio (y nada con menos de 2 letras)', () => {
    expect(salesSearch('  Agos   Benavidez ')).toBe('Agos Benavidez')
    expect(salesSearch('a')).toBeNull()
    expect(salesSearch(undefined)).toBeNull()
    expect(salesSearch('x'.repeat(200))).toHaveLength(60)
  })

  it('los links mantienen lo que se busca y no llevan la semana', () => {
    expect(salesHref('hub')).toBe('/hub/ventas-online')
    expect(salesHref('hub', { view: 'to_confirm' })).toBe('/hub/ventas-online?ver=por-confirmar')
    expect(salesHref('hub', { view: 'to_confirm', q: 'Agos B' })).toBe(
      '/hub/ventas-online?ver=por-confirmar&q=Agos+B',
    )
    expect(salesHref('hub', { view: 'all', q: 'Agos' })).toBe('/hub/ventas-online?q=Agos')
  })
})
