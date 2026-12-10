import { describe, expect, it } from 'vitest'
import {
  guestPriceChoices,
  guestPriceToSave,
  priceOptionFrom,
  resolveGuestPrice,
  returnPriceCents,
} from '@/lib/salon/guest-price'
import { createSalonReservationSchema, updateSalonReservationSchema } from '@/lib/salon/schemas'
import { experienceFormSchema } from '@/lib/ticketing/schemas'

/** HUB, desde el 10/12/2026: $ 45.000, y quien ya vino a una función paga $ 35.000 en efectivo. */
const CINE = { priceCents: 4_500_000, discountCents: 1_000_000 }

describe('priceOptionFrom', () => {
  it('arma la opción con lo que viene de la base (bigint como texto incluido)', () => {
    expect(priceOptionFrom({ price_cents: '4500000', return_discount_cents: '1000000' })).toEqual(
      CINE,
    )
    expect(returnPriceCents(CINE)).toBe(3_500_000)
  })

  it('sin descuento, o con uno que no deja nada para cobrar, no ofrece nada', () => {
    expect(priceOptionFrom({ price_cents: 4_500_000, return_discount_cents: null })).toBeNull()
    expect(priceOptionFrom({ price_cents: 4_500_000, return_discount_cents: 0 })).toBeNull()
    expect(priceOptionFrom({ price_cents: 4_500_000, return_discount_cents: 4_500_000 })).toBeNull()
    expect(priceOptionFrom({ price_cents: null, return_discount_cents: 1_000_000 })).toBeNull()
  })
})

describe('resolveGuestPrice — alta', () => {
  it('sin pedir nada, o pidiendo el de siempre, queda vacío', () => {
    expect(resolveGuestPrice({ requested: undefined, option: CINE, mode: 'create' })).toEqual({
      ok: true,
      value: null,
    })
    expect(resolveGuestPrice({ requested: null, option: CINE, mode: 'create' })).toEqual({
      ok: true,
      value: null,
    })
  })

  it('el de quien vuelve vale si es el de esa función', () => {
    expect(resolveGuestPrice({ requested: 3_500_000, option: CINE, mode: 'create' })).toEqual({
      ok: true,
      value: 3_500_000,
    })
  })

  it('otro número, o una función sin descuento, se rechaza', () => {
    expect(resolveGuestPrice({ requested: 3_000_000, option: CINE, mode: 'create' }).ok).toBe(false)
    expect(resolveGuestPrice({ requested: 3_500_000, option: null, mode: 'create' }).ok).toBe(false)
  })
})

describe('resolveGuestPrice — edición', () => {
  it('sin mandarlo no se toca, mientras siga en la misma función', () => {
    expect(
      resolveGuestPrice({
        requested: undefined,
        option: null,
        mode: 'update',
        current: 3_500_000,
        sameEvent: true,
      }),
    ).toEqual({ ok: true, value: undefined })
  })

  it('si se va de la función con la que se pactó, vuelve al de siempre', () => {
    expect(
      resolveGuestPrice({
        requested: undefined,
        option: null,
        mode: 'update',
        current: 3_500_000,
        sameEvent: false,
      }),
    ).toEqual({ ok: true, value: null })
  })

  it('el pactado sigue valiendo aunque la película haya cambiado de precio', () => {
    const nueva = { priceCents: 5_000_000, discountCents: 1_000_000 }
    expect(
      resolveGuestPrice({
        requested: 3_500_000,
        option: nueva,
        mode: 'update',
        current: 3_500_000,
        sameEvent: true,
      }),
    ).toEqual({ ok: true, value: 3_500_000 })
    // En otra función, no: ahí vale el de quien vuelve de esa película.
    expect(
      resolveGuestPrice({
        requested: 3_500_000,
        option: nueva,
        mode: 'update',
        current: 3_500_000,
        sameEvent: false,
      }).ok,
    ).toBe(false)
  })
})

describe('el formulario', () => {
  it('ofrece los dos precios solo si la función tiene descuento', () => {
    expect(guestPriceChoices(null, null)).toBeNull()
    expect(guestPriceChoices(CINE, null)).toEqual({
      regularCents: 4_500_000,
      returnCents: 3_500_000,
    })
    // En la edición, en la misma función, el que ya tenía pactado.
    expect(guestPriceChoices(CINE, 3_000_000)).toEqual({
      regularCents: 4_500_000,
      returnCents: 3_000_000,
    })
  })

  it('manda el de quien vuelve solo si es el de la función que quedó elegida', () => {
    const choices = guestPriceChoices(CINE, null)
    expect(guestPriceToSave(3_500_000, choices)).toBe(3_500_000)
    expect(guestPriceToSave(null, choices)).toBeNull()
    expect(guestPriceToSave(undefined, choices)).toBeNull()
    // Elegido en una película y después cambiaron a una sin descuento, o con otro precio.
    expect(guestPriceToSave(3_500_000, null)).toBeNull()
    expect(
      guestPriceToSave(
        3_500_000,
        guestPriceChoices({ priceCents: 5_000_000, discountCents: 1_000_000 }, null),
      ),
    ).toBeNull()
  })

  it('si a la película le sacaron el descuento, editar otra cosa no le cambia el precio pactado', () => {
    expect(guestPriceToSave(3_500_000, null, 3_500_000)).toBe(3_500_000)
  })
})

describe('los esquemas de la reserva', () => {
  const base = {
    guest_name: 'Ana Test',
    kind: 'normal',
    meal_type: 'dinner',
    reservation_date: '2026-12-20',
    reservation_time_local: '21:00',
    zone: 'event_floating',
    scheduled_event_id: '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    estimated_guests: 2,
    primary_manager_id: '7f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  }

  it('el de siempre llega como null, no como 0', () => {
    const parsed = createSalonReservationSchema.parse({ ...base, guest_price_cents: null })
    expect(parsed.guest_price_cents).toBeNull()
  })

  it('el de quien vuelve llega como número; ausente queda ausente', () => {
    expect(
      createSalonReservationSchema.parse({ ...base, guest_price_cents: '3500000' })
        .guest_price_cents,
    ).toBe(3_500_000)
    expect(createSalonReservationSchema.parse(base).guest_price_cents).toBeUndefined()
    expect(
      updateSalonReservationSchema.parse({
        ...base,
        id: '8f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
        origin: 'whatsapp',
      }).guest_price_cents,
    ).toBeUndefined()
  })

  it('no acepta un precio negativo', () => {
    expect(createSalonReservationSchema.safeParse({ ...base, guest_price_cents: -1 }).success).toBe(
      false,
    )
  })
})

describe('Entradas › Precios: el descuento para quien vuelve', () => {
  const film = {
    id: '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
    slug: 'shrek',
    published: true,
    title: 'Shrek',
    series: '',
    tagline: '',
    synopsis: '',
    schedule_note: '',
    poster_url: '',
    hero_url: '',
    card_image_url: '',
    video_url: '',
    accent_hex: '#c0573e',
    steps: [],
    steps_note: '',
    gallery: [],
    price: '45.000',
    deposit: '20.000',
    cash_price: '',
    price_note: '',
    terms: '',
    allow_full_payment: false,
    min_party_size: 2,
    max_party_size: 10,
  }

  it('se escribe en pesos y se guarda en centavos', () => {
    const parsed = experienceFormSchema.parse({ ...film, return_discount: '10.000' })
    expect(parsed.return_discount).toBe(1_000_000)
  })

  it('vacío o 0 es «no hay»; ausente (una pestaña vieja) no se toca', () => {
    expect(experienceFormSchema.parse({ ...film, return_discount: '' }).return_discount).toBeNull()
    expect(experienceFormSchema.parse({ ...film, return_discount: '0' }).return_discount).toBeNull()
    expect(
      experienceFormSchema.parse({ ...film, return_discount: null }).return_discount,
    ).toBeNull()
    expect(experienceFormSchema.parse(film).return_discount).toBeUndefined()
  })

  it('tiene que dejar algo para cobrar', () => {
    const parsed = experienceFormSchema.safeParse({ ...film, return_discount: '45.000' })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.path).toEqual(['return_discount'])
  })
})
