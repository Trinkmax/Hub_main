// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ScheduledEventWithTemplate } from '@/lib/salon/queries'
import type { DaySegmentCaps, ResolvedSegmentCap } from '@/lib/salon/segments'
import type { ReservationWithJoins } from '@/lib/salon/types'

/**
 * Smoke de render del tablero operativo: el primer paint (SSR) de la pantalla
 * con una noche realista tiene que salir sin tirar y con lo importante puesto.
 * No prueba interacción (para eso está el smoke manual): prueba que ninguna
 * pieza explota al montar con datos reales, que es donde suelen romperse las
 * pantallas grandes (un join que llega null, un estado sin rama, un import
 * server-only en un client component).
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/hub/operativo',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    createElement('a', { href, ...rest }, children),
}))
vi.mock('@/lib/salon/actions', () => ({
  markArrived: vi.fn(),
  markNoShow: vi.fn(),
  revertStatus: vi.fn(),
  updateActualGuests: vi.fn(),
  updateReservationTableLabel: vi.fn(),
  updateSalonReservation: vi.fn(),
  closeTable: vi.fn(),
  linkReservationCustomer: vi.fn(),
}))
vi.mock('@/lib/points/actions', () => ({ awardPointsByAmount: vi.fn() }))
vi.mock('@/lib/salon/client-actions', () => ({
  fetchOperativoExtras: vi.fn(),
  fetchReservationsForDate: vi.fn(),
  fetchSeatingPlan: vi.fn(),
}))
vi.mock('@/lib/realtime/subscribe', () => ({ subscribeChanges: () => () => {} }))
vi.mock('@/components/messaging/contact-button', () => ({
  ContactButton: () => createElement('button', { type: 'button' }, 'Contactar'),
}))
vi.mock('@/app/(manager)/[tenantSlug]/acreditar/_components/punch-stamper', () => ({
  PunchStamper: () => createElement('div', null, 'stamper'),
}))

function reservation(over: Partial<ReservationWithJoins>): ReservationWithJoins {
  return {
    id: 'r',
    tenant_id: 't',
    branch_id: 'b',
    customer_id: null,
    guest_name: 'Nombre',
    guest_phone: null,
    guest_email: null,
    guest_instagram: null,
    kind: 'normal',
    meal_type: 'dinner',
    reservation_date: '2026-09-05',
    reservation_time_local: '21:00:00',
    reservation_end_time_local: null,
    zone: 'planta_alta',
    scheduled_event_id: null,
    estimated_guests: 4,
    actual_guests: null,
    cake_count: 0,
    cake_option_id: null,
    champagne_count: 0,
    deposit_cents: 0,
    origin: 'whatsapp',
    primary_manager_id: 'm1',
    assistant_manager_id: null,
    comments: null,
    service_alerts: [],
    highlight_comment: false,
    table_label: null,
    status: 'pending',
    arrived_at: null,
    seated_at: null,
    closed_at: null,
    cancelled_at: null,
    cancelled_reason: null,
    arrived_by: null,
    seated_by: null,
    closed_by: null,
    created_by: null,
    created_at: '2026-09-01T12:00:00Z',
    updated_at: '2026-09-01T12:00:00Z',
    primary_manager: { id: 'm1', display_name: 'Luz' },
    assistant_manager: null,
    scheduled_event: null,
    customer: null,
    cake_option: null,
    ...over,
  }
}

function weekly(capacity: number, warn?: { at: number; note: string }): ResolvedSegmentCap {
  return {
    capacity,
    warnAt: warn?.at ?? null,
    warnNote: warn?.note ?? null,
    source: 'weekly',
    overrideReason: null,
  }
}

/** Cupos por servicio de un sábado del HUB: 120 en los tres. */
const SAT_CAPS: DaySegmentCaps = {
  breakfast: weekly(130),
  lunch: weekly(120),
  tea_time: weekly(120),
  dinner: weekly(120),
}

function scheduledEvent(over: Partial<ScheduledEventWithTemplate>): ScheduledEventWithTemplate {
  return {
    id: 'ev',
    tenant_id: 't',
    branch_id: 'b',
    template_id: 'tpl',
    name_override: null,
    event_date: '2026-09-05',
    starts_at_local: '21:00:00',
    ends_at_local: null,
    capacity: 140,
    meal_type: 'dinner',
    full_bonus_active: true,
    attendance_points: 0,
    notes: null,
    private_group: false,
    created_at: '',
    updated_at: '',
    template: {
      id: 'tpl',
      name: 'Pizza libre',
      slug: 'pizza',
      color_hex: '#e11d48',
      consume_special_reservations: true,
      default_capacity: 140,
    },
    ...over,
  }
}

const NIGHT: ReservationWithJoins[] = [
  reservation({
    id: 'a',
    guest_name: 'Enrique Vives',
    reservation_time_local: '13:30:00',
    meal_type: 'lunch',
    estimated_guests: 2,
    status: 'closed',
    closed_at: '2026-09-05T18:00:00Z',
    actual_guests: 2,
    table_label: '4',
  }),
  reservation({
    id: 'b',
    guest_name: 'Aldana Antonutti',
    reservation_time_local: '20:30:00',
    estimated_guests: 24,
    service_alerts: ['celiac', 'reduced_mobility'],
    customer: {
      id: 'c1',
      first_name: 'Aldana',
      last_name: 'Antonutti',
      phone: '+5493515551234',
      service_alerts: [],
      points_balance: 1250,
      tier: { name: 'Gold', color: '#b8860b' },
    },
    customer_id: 'c1',
  }),
  reservation({
    id: 'c',
    guest_name: 'Adriana Carranza',
    reservation_time_local: '21:00:00',
    estimated_guests: 20,
    status: 'arrived',
    actual_guests: 18,
    arrived_at: '2026-09-06T00:05:00Z',
    table_label: '12+13',
  }),
  reservation({
    id: 'd',
    guest_name: 'Rosario Garip',
    reservation_time_local: '21:00:00',
    estimated_guests: 22,
    kind: 'birthday',
    cake_count: 1,
    cake_option_id: 'k1',
    cake_option: { id: 'k1', name: 'Opción 2', base: 'Chocolate', fillings: ['Dulce de leche'] },
    champagne_count: 1,
    comments: 'Silla de ruedas eléctrica',
    highlight_comment: true,
    scheduled_event_id: 'ev',
    zone: 'event_floating',
    scheduled_event: {
      id: 'ev',
      capacity: 140,
      starts_at_local: '21:00:00',
      meal_type: 'dinner',
      template: {
        id: 'tpl',
        name: 'Pizza libre',
        slug: 'pizza',
        color_hex: '#e11d48',
        consume_special_reservations: true,
      },
    },
  }),
  reservation({
    id: 'e',
    guest_name: 'Maximiliano García',
    reservation_time_local: '22:30:00',
    estimated_guests: 6,
    status: 'no_show',
  }),
  reservation({
    id: 'f',
    guest_name: 'Cancelada Pérez',
    reservation_time_local: '23:00:00',
    estimated_guests: 3,
    status: 'cancelled',
    cancelled_reason: 'Se enfermó',
  }),
  reservation({
    id: 'g',
    guest_name: 'Trasnoche Ruiz',
    reservation_time_local: '00:30:00',
    estimated_guests: 5,
  }),
]

describe('OperativoBoard (SSR)', () => {
  it('renderiza una noche completa sin tirar', async () => {
    const { OperativoBoard } = await import(
      '@/app/(manager)/[tenantSlug]/operativo/_components/operativo-board'
    )
    const html = renderToString(
      createElement(OperativoBoard, {
        tenantSlug: 'hub',
        tenantId: 't',
        role: 'owner',
        date: '2026-09-05',
        today: '2026-09-05',
        initialReservations: NIGHT,
        branchFilter: { ids: ['b'] },
        capacityHidden: false,
        initialSegmentCaps: SAT_CAPS,
        initialEvents: [scheduledEvent({})],
        initialAwards: [
          {
            customer_id: 'c1',
            points: 120,
            amount_cents: 1200000,
            created_at: '2026-09-05T23:41:00Z',
          },
        ],
        earnRate: { points: 1, everyCents: 100000 },
        canOperate: true,
        canAward: true,
        canDoor: false,
        canLink: true,
        canManage: true,
        isOwner: true,
      }),
    )

    // Lo que tiene que estar en el primer paint.
    expect(html).toContain('Aldana Antonutti')
    expect(html).toContain('Adriana Carranza')
    expect(html).toContain('12+13') // la mesa en el riel
    expect(html).toContain('Llegó') // la acción primaria
    expect(html).toContain('Apareció') // reversión de no vino
    expect(html).toContain('Pizza libre') // el hito del evento
    expect(html).toContain('Opción 2') // qué torta
    expect(html).toContain('Canceladas') // sección colapsada
    expect(html).toContain('Almuerzo')
    expect(html).toContain('Cena')
    // Sin marcador de "ahora" en SSR (el reloj arranca en null para no romper la hidratación).
    expect(html).not.toContain('data-now-marker')

    // Cupo POR SERVICIO, nunca "usado/total del salón" (el viejo "171 de 130").
    // Cena de la noche: 24 + 18 (real) + 5 (trasnoche) normales y 22 en Pizza
    // libre; el no_show y la cancelada no cuentan. Pizza libre (140) aparta los
    // 120 de la cena, así que las 47 normales la pasan: rojo con su porqué.
    expect(html).not.toContain('del salón')
    expect(html).toContain('Cena 69/120')
    expect(html).toContain('Alm 2')
    expect(html).toContain('Te pasaste por 47: Pizza libre tiene apartados 120 lugares')
    expect(html).toContain('Cena · 69 de 120')
    // La gente de evento sin planta es "Sin ubicar" (antes "En eventos").
    expect(html).toContain('En la cena: Planta Alta 47 · Planta Baja 0 · Sin ubicar 22')
    expect(html).not.toContain('En eventos')
    expect(html).not.toMatch(/rose-|amber-|emerald-/)
  })

  it('el 10/09 se lee por servicio: Cena 119/120 en ámbar y Alm 19 · Mer 33', async () => {
    const { OperativoBoard } = await import(
      '@/app/(manager)/[tenantSlug]/operativo/_components/operativo-board'
    )
    const day = '2026-09-10'
    const at = (id: string, over: Partial<ReservationWithJoins>) =>
      reservation({ id, reservation_date: day, ...over })
    const sushi = (id: string, guests: number, over: Partial<ReservationWithJoins> = {}) =>
      at(id, {
        estimated_guests: guests,
        zone: 'event_floating',
        scheduled_event_id: 'sushi',
        ...over,
      })
    const html = renderToString(
      createElement(OperativoBoard, {
        tenantSlug: 'hub',
        tenantId: 't',
        role: 'owner',
        date: day,
        today: '2026-09-21',
        initialReservations: [
          at('l1', {
            meal_type: 'lunch',
            reservation_time_local: '13:00:00',
            zone: 'planta_baja',
            estimated_guests: 19,
          }),
          at('t1', {
            meal_type: 'tea_time',
            reservation_time_local: '16:00:00',
            zone: 'planta_baja',
            estimated_guests: 20,
          }),
          at('t2', {
            meal_type: 'tea_time',
            reservation_time_local: '16:00:00',
            zone: 'planta_baja',
            estimated_guests: 13,
          }),
          sushi('s1', 40),
          sushi('s2', 18, { kind: 'birthday', cake_count: 1 }),
          // Planta dentro del evento (22/09): sigue contando en Sushi libre por
          // su scheduled_event_id; la zona solo dice dónde se sienta.
          sushi('s3', 15, {
            guest_name: 'Grupo Arriba',
            zone: 'planta_alta',
            scheduled_event: {
              id: 'sushi',
              capacity: 70,
              starts_at_local: '21:00:00',
              meal_type: 'dinner',
              template: {
                id: 'tpl-sushi',
                name: 'Sushi libre',
                slug: 'sushi',
                color_hex: '#0ea5e9',
                consume_special_reservations: true,
              },
            },
          }),
          at('n1', { estimated_guests: 16 }),
          at('n2', { estimated_guests: 15, kind: 'birthday' }),
          at('n3', { estimated_guests: 15, kind: 'birthday' }),
          at('x1', { estimated_guests: 10, status: 'cancelled' }),
          at('x2', { estimated_guests: 6, status: 'no_show' }),
        ],
        branchFilter: { ids: ['b'] },
        capacityHidden: false,
        initialSegmentCaps: {
          breakfast: weekly(130),
          lunch: weekly(70, { at: 50, note: 'Conviene abrir la terraza' }),
          tea_time: weekly(120),
          dinner: weekly(120),
        },
        initialEvents: [
          scheduledEvent({
            id: 'sushi',
            event_date: day,
            capacity: 70,
            template: {
              id: 'tpl-sushi',
              name: 'Sushi libre',
              slug: 'sushi',
              color_hex: '#0ea5e9',
              consume_special_reservations: true,
              default_capacity: 70,
            },
          }),
        ],
        initialAwards: [],
        earnRate: null,
        canOperate: true,
        canAward: true,
        canDoor: false,
        canLink: true,
        canManage: true,
        isOwner: true,
      }),
    )

    expect(html).not.toContain('del salón')
    expect(html).not.toContain('171/')
    expect(html).toMatch(/text-warning-text[^"]*"[^>]*>Cena 119\/120</)
    expect(html).toContain('Alm 19')
    expect(html).toContain('Mer 33')
    expect(html).toContain('Queda 1 lugar para reservas normales')
    // Los 15 de Sushi libre sentados arriba suman a Planta Alta (46 + 15) y
    // salen de "Sin ubicar" (73 − 15); el cupo de la cena no se mueve.
    expect(html).toContain('En la cena: Planta Alta 61 · Planta Baja 0 · Sin ubicar 58')
    // La tarjeta dice las dos cosas: el evento y la planta.
    expect(html).toContain('Sushi libre · Planta Alta')
  })

  it('renderiza un día vacío y uno futuro', async () => {
    const { OperativoBoard } = await import(
      '@/app/(manager)/[tenantSlug]/operativo/_components/operativo-board'
    )
    const base = {
      tenantSlug: 'hub',
      tenantId: 't',
      role: 'host' as const,
      branchFilter: { ids: ['b'] },
      capacityHidden: false,
      initialSegmentCaps: SAT_CAPS,
      initialEvents: [],
      initialAwards: [],
      earnRate: null,
      canOperate: true,
      canAward: false,
      canDoor: false,
      canLink: true,
      canManage: true,
      isOwner: false,
    }
    const empty = renderToString(
      createElement(OperativoBoard, {
        ...base,
        date: '2026-09-05',
        today: '2026-09-05',
        initialReservations: [],
      }),
    )
    expect(empty).toContain('Nada reservado para hoy')

    const future = renderToString(
      createElement(OperativoBoard, {
        ...base,
        date: '2026-09-07',
        today: '2026-09-05',
        initialReservations: [reservation({ id: 'x', reservation_date: '2026-09-07' })],
      }),
    )
    expect(future).toContain('todavía no se puede marcar llegadas')
    expect(future).not.toContain('>Llegó<')
  })

  it('quien no gestiona reservas no ve «Nueva reserva» ni «Edición completa» (`canManage`)', async () => {
    const { OperativoBoard } = await import(
      '@/app/(manager)/[tenantSlug]/operativo/_components/operativo-board'
    )
    const waiter = {
      tenantSlug: 'hub',
      tenantId: 't',
      role: 'waiter' as const,
      branchFilter: { ids: ['b'] },
      capacityHidden: false,
      initialSegmentCaps: SAT_CAPS,
      initialEvents: [],
      initialAwards: [],
      earnRate: null,
      canOperate: true,
      canAward: true,
      canDoor: false,
      canLink: false,
      canManage: false,
      isOwner: false,
      date: '2026-09-05',
      today: '2026-09-05',
    }
    const empty = renderToString(
      createElement(OperativoBoard, { ...waiter, initialReservations: [] }),
    )
    expect(empty).toContain('Nada reservado para hoy')
    expect(empty).not.toContain('/reservas/nuevo')
    expect(empty).not.toContain('Cargar una reserva')

    const night = renderToString(
      createElement(OperativoBoard, {
        ...waiter,
        initialReservations: [reservation({ id: 'x', reservation_date: '2026-09-05' })],
      }),
    )
    expect(night).not.toContain('/reservas/nuevo')
    expect(night).not.toContain('Nueva reserva')

    // Quien gestiona reservas (dueño, encargado, reservista) sigue con los dos.
    const staff = renderToString(
      createElement(OperativoBoard, {
        ...waiter,
        role: 'cashier' as const,
        canLink: true,
        canManage: true,
        initialReservations: [],
      }),
    )
    expect(staff).toContain('/reservas/nuevo')
  })
})

describe('CapacityHeader del salón (SSR)', () => {
  it('muestra un chip por servicio con gente y los eventos, sin Total ni plantas', async () => {
    const { CapacityHeader } = await import(
      '@/app/(salon)/[tenantSlug]/salon/reservas-operativo/_components/capacity-header'
    )
    const { computeDaySegments } = await import('@/lib/salon/segments')
    const { eventUsedById } = await import('@/lib/salon/day-counter')
    const event = scheduledEvent({})
    const segments = computeDaySegments({
      date: '2026-09-05',
      reservations: NIGHT,
      events: [event],
      caps: SAT_CAPS,
    })
    const html = renderToString(
      createElement(CapacityHeader, {
        segments,
        focus: 'dinner',
        // La gente del evento sale de la misma cuenta por servicio (ya no de la RPC por bar).
        usedByEvent: eventUsedById(segments),
        events: [event],
      }),
    )

    expect(html).not.toContain('Total')
    expect(html).not.toMatch(/Planta alta|Planta Alta|44\/60/)
    // La cena (el foco) primero y destacada; el almuerzo después.
    expect(html.indexOf('Cena 69/120')).toBeGreaterThan(-1)
    expect(html.indexOf('Cena 69/120')).toBeLessThan(html.indexOf('Alm 2/120'))
    expect(html).toContain('ring-primary/40')
    expect(html).toContain('Pizza libre')
    expect(html).toContain('22/140')
    // La merienda no tiene nada: no ocupa lugar en la tira.
    expect(html).not.toContain('Mer ')
  })

  it('un día sin reservas ni eventos no dibuja nada', async () => {
    const { CapacityHeader } = await import(
      '@/app/(salon)/[tenantSlug]/salon/reservas-operativo/_components/capacity-header'
    )
    const { computeDaySegments } = await import('@/lib/salon/segments')
    const html = renderToString(
      createElement(CapacityHeader, {
        segments: computeDaySegments({
          date: '2026-09-05',
          reservations: [],
          events: [],
          caps: SAT_CAPS,
        }),
        focus: 'dinner',
        usedByEvent: new Map(),
        events: [],
      }),
    )
    expect(html).toBe('')
  })
})

describe('ReservationCard del salón (SSR)', () => {
  it('la fila dice dónde se sienta: planta, evento o los dos', async () => {
    const { ReservationCard } = await import(
      '@/app/(salon)/[tenantSlug]/salon/reservas-operativo/_components/reservation-card'
    )
    const pizza: ReservationWithJoins['scheduled_event'] = {
      id: 'ev',
      capacity: 140,
      starts_at_local: '21:00:00',
      meal_type: 'dinner',
      template: {
        id: 'tpl',
        name: 'Pizza libre',
        slug: 'pizza',
        color_hex: '#e11d48',
        consume_special_reservations: true,
      },
    }
    const row = (r: ReservationWithJoins) =>
      renderToString(
        createElement(ReservationCard, {
          tenantSlug: 'hub',
          reservation: r,
          reservations: [r],
          canOperate: true,
        }),
      )

    // Evento con planta (el pedido del 22/09): las dos cosas.
    expect(
      row(
        reservation({
          id: 'pa',
          zone: 'planta_alta',
          scheduled_event_id: 'ev',
          scheduled_event: pizza,
        }),
      ),
    ).toContain('Pizza libre · Planta Alta')
    // Evento sin planta: el evento.
    const floating = row(
      reservation({
        id: 'fl',
        zone: 'event_floating',
        scheduled_event_id: 'ev',
        scheduled_event: pizza,
      }),
    )
    expect(floating).toContain('Pizza libre')
    expect(floating).not.toContain('· Planta')
    // Normal: la planta (antes la fila no decía ninguna).
    expect(row(reservation({ id: 'pb', zone: 'planta_baja' }))).toContain('Planta Baja')
  })
})
