import { describe, expect, it } from 'vitest'
import { calculateCommission, type RateTier } from '@/lib/commissions/calculate'
import {
  directPct,
  type EventExtra,
  extraApplies,
  extraChecks,
  extraLine,
  extraRuleText,
  extraWithReservation,
  groupManagerExtras,
  parseEventExtra,
} from '@/lib/commissions/event-extra'
import { bonusRuleSchema } from '@/lib/salon/schemas'

/**
 * El extra por función llena de lo que se vende online (reunión con Nacho Badra, 02/12/2026). Los mismos casos se corrieron
 * contra `private.event_extra` en la base: acá se fija que la vista previa de una reserva diga lo mismo, y que la
 * explicación sea la que corresponde.
 */

const extra = (partial: Partial<EventExtra> = {}): EventExtra => ({
  eventId: 'e1',
  ruled: true,
  capacity: 54,
  minParty: 2,
  sold: 54,
  direct: 20,
  isFull: true,
  advertised: true,
  requiresAds: true,
  maxDirectPct: 65,
  bonusPerGuestCents: 20_000,
  applies: true,
  reason: 'ok',
  onlineManagerIds: ['venta-online', 'venta-online-de-antes'],
  ...partial,
})

describe('extraApplies — en paridad con private.event_extra', () => {
  it('con pauta, llena y vendida por quien reserva: hay extra', () => {
    expect(extraApplies(extra())).toBe(true)
  })

  it('«si la película se llena sola, sin publicidad, no hay extra»', () => {
    expect(extraApplies(extra({ advertised: false }))).toBe(false)
    // Nadie lo dijo todavía: es que no.
    expect(extraApplies(extra({ advertised: null }))).toBe(false)
    // Si el bar no pide pauta, no se mira.
    expect(extraApplies(extra({ advertised: null, requiresAds: false }))).toBe(true)
  })

  it('«si se llena en un 65 % sola, tampoco»: con 65 justo no, con 64 sí', () => {
    expect(extraApplies(extra({ capacity: 100, sold: 100, direct: 65 }))).toBe(false)
    expect(extraApplies(extra({ capacity: 100, sold: 100, direct: 64 }))).toBe(true)
    expect(extraApplies(extra({ capacity: 100, sold: 100, direct: 100, maxDirectPct: null }))).toBe(
      true,
    )
  })

  it('llena es que no entra nadie más: de a 2, con 1 libre ya está', () => {
    expect(extraApplies(extra({ sold: 53, direct: 0 }))).toBe(true)
    expect(extraApplies(extra({ sold: 52, direct: 0 }))).toBe(false)
    expect(extraApplies(extra({ sold: 53, direct: 0, minParty: 1 }))).toBe(false)
    expect(extraApplies(extra({ sold: 56, direct: 0 }))).toBe(true)
  })

  it('sin nadie anotado no hay porcentaje que mirar ni función llena', () => {
    expect(extraApplies(extra({ sold: 0, direct: 0 }))).toBe(false)
  })
})

describe('la comisión estimada de una reserva', () => {
  const tiers: RateTier[] = [
    {
      meal_type: 'dinner',
      min_guests: 1,
      max_guests: null,
      rate_per_guest_cents: 9000,
      active: true,
    },
  ]
  const estimate = (online: EventExtra | null, used: number) =>
    calculateCommission(
      {
        guests: 4,
        meal_type: 'dinner',
        primary: { id: 'luz', eligible: true },
        assistant: null,
        scheduledEvent: {
          capacity: 54,
          total_used: used,
          full_bonus_active: true,
          online,
        },
        status: 'closed',
      },
      tiers,
      20_000,
    )[0]

  it('no promete un extra que después no se paga', () => {
    expect(estimate(extra({ advertised: false }), 54)?.payable_cents).toBe(36_000)
    expect(estimate(extra({ advertised: true }), 54)?.payable_cents).toBe(116_000)
    // Con la reserva que se está cargando, la función llega a 53 de 54: de a 2, está llena.
    expect(estimate(extra({ advertised: true, direct: 0 }), 53)?.bonus_total_cents).toBe(80_000)
  })

  it('lo que no tiene condiciones sigue como siempre: lleno es el cupo', () => {
    expect(estimate(null, 53)?.bonus_total_cents).toBe(0)
    expect(estimate(null, 54)?.bonus_total_cents).toBe(80_000)
  })
})

describe('cómo queda la función con la reserva que se está cargando', () => {
  const web = (guests: number, managerId = 'venta-online') => ({ guests, managerId, web: true })
  const taken = (guests: number, managerId = 'luz') => ({ guests, managerId, web: false })

  it('una nueva suma', () => {
    const after = extraWithReservation(extra({ sold: 50 }), { before: null, after: taken(4) })
    expect(after).toMatchObject({ sold: 54, direct: 20 })
    expect(extraApplies(after)).toBe(true)
  })

  it('al editar se cuenta una sola vez, con lo reservado y no con lo que vino', () => {
    // 54 vendidos, dos no vinieron: para el extra sigue llena.
    const same = extraWithReservation(extra(), { before: taken(4), after: taken(4) })
    expect(same).toMatchObject({ sold: 54, direct: 20 })
    const fewer = extraWithReservation(extra(), { before: taken(4), after: taken(2) })
    expect(fewer.sold).toBe(52)
    expect(extraApplies(fewer)).toBe(false)
  })

  it('tomar como propia una compra de la web baja lo que se vendió solo', () => {
    const before = extra({ direct: 36 }) // 66 %: sin extra.
    expect(extraApplies(before)).toBe(false)
    const after = extraWithReservation(before, { before: web(2), after: web(2, 'luz') })
    expect(after.direct).toBe(34) // 62 %
    expect(extraApplies(after)).toBe(true)
    // Y devolverla, al revés.
    expect(extraWithReservation(after, { before: web(2, 'luz'), after: web(2) }).direct).toBe(36)
  })

  it('lo que se compró solo lo sigue siendo aunque después se cambie a nombre de quién queda', () => {
    const old = extraWithReservation(extra({ direct: 20 }), {
      before: web(2, 'venta-online-de-antes'),
      after: web(2, 'venta-online-de-antes'),
    })
    expect(old.direct).toBe(20)
    const taken = extraWithReservation(extra({ direct: 20 }), {
      before: web(2, 'venta-online-de-antes'),
      after: web(2, 'luz'),
    })
    expect(taken.direct).toBe(18)
  })

  it('mudada desde otra noche, suma como nueva', () => {
    expect(
      extraWithReservation(extra({ sold: 50, direct: 20 }), { before: null, after: web(2) }),
    ).toMatchObject({ sold: 52, direct: 22 })
  })
})

describe('la explicación', () => {
  it('el porcentaje va para abajo: 64,9 no se lee «65 %» al lado de «hay extra»', () => {
    expect(directPct({ sold: 1000, direct: 649 })).toBe(64)
    expect(directPct({ sold: 100, direct: 65 })).toBe(65)
    expect(directPct({ sold: 0, direct: 0 })).toBe(0)
  })

  it('las tres condiciones, con lo que se cumplió y lo que no', () => {
    expect(extraChecks(extra({ direct: 41, advertised: null, isFull: true }), true)).toEqual([
      { key: 'ads', ok: false, text: 'Sin pauta' },
      {
        key: 'direct',
        ok: false,
        text: 'Compró sola el 75 %',
        hint: 'tiene que ser menos del 65 %',
      },
      { key: 'full', ok: true, text: 'Se llenó', hint: '54 de 54' },
    ])
  })

  it('con un lugar libre y «llena», dice por qué', () => {
    const [, , full] = extraChecks(extra({ sold: 53 }), false)
    expect(full).toMatchObject({ ok: true, hint: '53 de 54, y se vende de a 2' })
  })

  it('una que viene todavía se puede llenar; una que pasó, ya no', () => {
    const half = extra({ sold: 30, isFull: false })
    expect(extraChecks(half, false).at(-1)?.text).toBe('Falta llenarse')
    expect(extraChecks(half, true).at(-1)?.text).toBe('No se llenó')
  })

  it('no nombra condiciones que el bar no puso', () => {
    expect(
      extraChecks(extra({ requiresAds: false, maxDirectPct: null }), false).map((c) => c.key),
    ).toEqual(['full'])
  })

  it('en una línea, para la lista de funciones', () => {
    expect(extraLine(extra({ direct: 16 }))).toBe('Con extra: se llenó · compró sola el 29 %')
    expect(extraLine(extra({ sold: 53, direct: 16 }))).toBe(
      'Con extra: llena, se vende de a 2 · compró sola el 30 %',
    )
    expect(extraLine(extra({ reason: 'direct', direct: 41 }))).toBe(
      'No hay extra: el 75 % compró solo',
    )
    expect(extraLine(extra({ reason: 'no_ads', direct: 41 }))).toBe(
      'Sin pauta, no hay extra · compró sola el 75 %',
    )
    expect(extraLine(extra({ reason: 'not_full', sold: 30, direct: 9 }))).toBe(
      'Hay extra si se llena · compró sola el 30 %',
    )
    // Un evento sin condiciones, o con el extra apagado, no dice nada.
    expect(extraLine(extra({ ruled: false }))).toBeNull()
    expect(extraLine(extra({ reason: 'off' }))).toBeNull()
  })

  it('las condiciones del bar, en una frase', () => {
    expect(
      extraRuleText({
        online_requires_ads: true,
        online_max_direct_pct: 65,
        online_from: '2026-12-01',
      }),
    ).toBe(
      'En lo que se vende online, el extra es solo si la función se llenó, tuvo pauta y menos del 65 % de la gente compró sola por la web.',
    )
    expect(
      extraRuleText({
        online_requires_ads: true,
        online_max_direct_pct: null,
        online_from: '2026-12-01',
      }),
    ).toBe('En lo que se vende online, el extra es solo si la función se llenó y tuvo pauta.')
    expect(
      extraRuleText({ online_requires_ads: true, online_max_direct_pct: 65, online_from: null }),
    ).toBeNull()
    expect(extraRuleText(null)).toBeNull()
  })
})

describe('parseEventExtra', () => {
  it('lee la fila de la base, con los bigint como texto', () => {
    expect(
      parseEventExtra({
        scheduled_event_id: 'e9',
        ruled: true,
        capacity: 54,
        min_party: 2,
        sold: 10,
        direct: 4,
        is_full: false,
        advertised: null,
        requires_ads: true,
        max_direct_pct: 65,
        bonus_per_guest_cents: '20000',
        applies: false,
        reason: 'no_ads',
        online_manager_ids: ['venta-online', null, 'venta-online-de-antes'],
      }),
    ).toEqual(
      extra({
        eventId: 'e9',
        sold: 10,
        direct: 4,
        isFull: false,
        advertised: null,
        applies: false,
        reason: 'no_ads',
      }),
    )
  })

  it('ante algo raro no inventa un extra', () => {
    expect(parseEventExtra({ scheduled_event_id: 'e', reason: '¿?' })).toMatchObject({
      ruled: false,
      applies: false,
      reason: 'off',
      advertised: null,
      minParty: 1,
      onlineManagerIds: [],
    })
  })
})

describe('groupManagerExtras', () => {
  const entry = (event: string, guests: number, bonus: number, half = false, paid = false) => ({
    guests_billed: guests,
    bonus_total_cents: bonus,
    split_factor_numerator: 1,
    split_factor_denominator: half ? 2 : 1,
    paid_at: paid ? '2026-12-08T00:00:00Z' : null,
    reservation: { scheduled_event_id: event },
  })
  const fn = (eventId: string, date: string) => ({
    eventId,
    title: eventId,
    date,
    time: '21:00',
    branchId: null,
  })

  it('suma lo de cada función y reparte lo que fue a medias', () => {
    const rows = groupManagerExtras({
      functions: [fn('a', '2026-12-06'), fn('b', '2026-12-13')],
      extras: new Map([
        ['a', extra({ eventId: 'a' })],
        ['b', extra({ eventId: 'b', applies: false, reason: 'not_full' })],
      ]),
      entries: [entry('a', 4, 80_000), entry('a', 3, 60_000, true), entry('b', 2, 0)],
      today: '2026-12-10',
    })
    // De la más nueva a la más vieja.
    expect(rows.map((r) => [r.eventId, r.past, r.guests, r.bonusCents])).toEqual([
      ['b', false, 2, 0],
      ['a', true, 7, 110_000],
    ])
    // Lo que sumaría la que todavía se puede llenar.
    expect(rows[0]?.potentialCents).toBe(40_000)
  })

  it('lo que ya se pagó no promete nada más', () => {
    const [row] = groupManagerExtras({
      functions: [fn('a', '2026-12-06')],
      extras: new Map([['a', extra({ eventId: 'a' })]]),
      entries: [entry('a', 4, 0, false, true)],
      today: '2026-12-10',
    })
    expect(row).toMatchObject({ paid: true, potentialCents: 0, bonusCents: 0 })
  })

  it('una función sin respuesta de la base no se muestra', () => {
    expect(
      groupManagerExtras({
        functions: [fn('a', '2026-12-06')],
        extras: new Map(),
        entries: [entry('a', 4, 0)],
        today: '2026-12-10',
      }),
    ).toEqual([])
  })
})

describe('bonusRuleSchema', () => {
  const base = { bonus_per_guest_cents: 20_000, active: true }

  it('sin condiciones (Tex, una pestaña vieja) no las toca', () => {
    expect(bonusRuleSchema.parse(base).online).toBeUndefined()
  })

  it('las condiciones piden desde cuándo valen', () => {
    const result = bonusRuleSchema.safeParse({
      ...base,
      online: { requires_ads: true, max_direct_pct: 65, from: null },
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('Elegí desde qué función valen.')
    expect(
      bonusRuleSchema.safeParse({
        ...base,
        online: { requires_ads: false, max_direct_pct: null, from: null },
      }).success,
    ).toBe(true)
  })

  it('el porcentaje vacío o fuera de rango se explica', () => {
    const message = (max_direct_pct: number) =>
      bonusRuleSchema.safeParse({
        ...base,
        online: { requires_ads: true, max_direct_pct, from: '2026-12-01' },
      }).error?.issues[0]?.message
    expect(message(Number.NaN)).toBe('Poné el porcentaje.')
    expect(message(0)).toBe('El porcentaje va de 1 a 100.')
    expect(message(101)).toBe('El porcentaje va de 1 a 100.')
    expect(message(65)).toBeUndefined()
  })
})
