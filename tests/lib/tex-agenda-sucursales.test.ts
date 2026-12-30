/**
 * Reservas, Calendario y Entradas de Tex por sucursal. Lo que se fija: cada lectura es de la sucursal que se mira; en
 * «Todas» la gente se cuenta junta, cada fila dice de cuál es y el cupo va sucursal por sucursal (nunca sumado); lo que
 * se busca por nombre se busca en todas y gana la que se mira; y todo lo que prepara lleva su sucursal: la del evento,
 * la que dijo la persona o la que mira, y en «Todas» se pregunta. En una sucursal sin plantas se elige sector.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => undefined, set: () => undefined })),
  headers: vi.fn(async () => ({ get: () => 'bar.test' })),
}))
vi.mock('@/lib/salon/actions', () => ({
  cancelSalonReservation: vi.fn(),
  closeTable: vi.fn(),
  createSalonReservation: vi.fn(),
  deleteScheduledEvent: vi.fn(),
  moveScheduledEvent: vi.fn(),
  transitionStatus: vi.fn(),
  updateActualGuests: vi.fn(),
  updateReservationTableLabel: vi.fn(),
  updateSalonReservation: vi.fn(),
  upsertScheduledEvent: vi.fn(),
  upsertScheduledTemplate: vi.fn(),
}))
vi.mock('@/lib/salon/segment-actions', () => ({
  removeSegmentOverride: vi.fn(),
  saveSegmentConfig: vi.fn(),
  upsertSegmentOverride: vi.fn(),
}))
vi.mock('@/lib/salon/queries', () => ({
  getBonusRule: vi.fn(),
  getDepositsByDay: vi.fn(),
  getManagerForUser: vi.fn(),
  getRangeReservationTotals: vi.fn(),
  getSalonReservation: vi.fn(),
  getScheduledEvent: vi.fn(),
  listCakeOptions: vi.fn(),
  listCommissionBreakdown: vi.fn(),
  listCommissionSummary: vi.fn(),
  listManagers: vi.fn(),
  listMyCommissionEntries: vi.fn(),
  listRateTiers: vi.fn(),
  listSalonReservations: vi.fn(),
  listScheduledEventsForDate: vi.fn(),
  listScheduledEventsForDateRange: vi.fn(),
  listScheduledTemplates: vi.fn(),
  listTimelineForDate: vi.fn(),
}))
vi.mock('@/lib/salon/segment-queries', () => ({
  getDayOverview: vi.fn(),
  getDaySegmentsSnapshot: vi.fn(),
  getMonthSegments: vi.fn(),
  getSegmentEditorData: vi.fn(),
  searchReservationsByGuest: vi.fn(),
}))
vi.mock('@/lib/salon/sector-queries', () => ({ listSectorsByBranch: vi.fn() }))
vi.mock('@/lib/customers/queries', () => ({ getCustomerById: vi.fn() }))
vi.mock('@/lib/customers/search', () => ({ searchCustomers: vi.fn() }))
vi.mock('@/lib/flows/queries', () => ({ getFlow: vi.fn(), listFlows: vi.fn() }))
vi.mock('@/lib/ticketing/queries', () => ({
  getTicketingSettings: vi.fn(),
  listRecentOrders: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: vi.fn(async () => 'https://bar.test') }))

import { applyBranchFilter, type BranchFilter, inBranchFilter } from '@/lib/branches/filter'
import { listFlows } from '@/lib/flows/queries'
import {
  createSalonReservation,
  updateSalonReservation,
  upsertScheduledEvent,
} from '@/lib/salon/actions'
import type { SegmentBranchScope } from '@/lib/salon/branch-scope'
import {
  getDepositsByDay,
  getManagerForUser,
  getRangeReservationTotals,
  getSalonReservation,
  getScheduledEvent,
  listCakeOptions,
  listCommissionBreakdown,
  listCommissionSummary,
  listManagers,
  listMyCommissionEntries,
  listSalonReservations,
  listScheduledEventsForDate,
  listScheduledEventsForDateRange,
  listScheduledTemplates,
  listTimelineForDate,
  type ScheduledEventWithTemplate,
} from '@/lib/salon/queries'
import {
  createSalonReservationSchema,
  scheduledEventSchema,
  updateSalonReservationSchema,
} from '@/lib/salon/schemas'
import { listSectorsByBranch } from '@/lib/salon/sector-queries'
import { saveSegmentConfig, upsertSegmentOverride } from '@/lib/salon/segment-actions'
import {
  getDayOverview,
  getDaySegmentsSnapshot,
  getMonthSegments,
  getSegmentEditorData,
  searchReservationsByGuest,
} from '@/lib/salon/segment-queries'
import {
  computeMonthSegments,
  type DaySegmentsSnapshot,
  resolveDaySegmentCaps,
  resolveSegmentSettings,
  type SegmentEventInput,
} from '@/lib/salon/segments'
import type { ReservationManagerRow, ReservationWithJoins } from '@/lib/salon/types'
import { agendaArea } from '@/lib/tex/areas/agenda'
import { pickPlace } from '@/lib/tex/tools/agenda/_branch'
import type {
  TexBranchView,
  TexPrepared,
  TexToolContext,
  TexToolResult,
} from '@/lib/tex/tools/types'
import { listRecentOrders } from '@/lib/ticketing/queries'
import { factoryPermissions } from './_permissions'
import { ALTA, CERRO, NO_BRANCHES, viewing, viewingAll } from './tex-branch-kit'

const TENANT = '00000000-0000-4000-8000-0000000000aa'
const MANAGER = '00000000-0000-4000-8000-000000000011'
const TEMPLATE = '00000000-0000-4000-8000-000000000031'
const SALON = '00000000-0000-4000-8000-0000000000e1'
const PATIO = '00000000-0000-4000-8000-0000000000e2'
const DAY = '2026-11-07' // sábado
const QUESTION = '¿En qué sucursal? Alta Córdoba o Cerro.'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function as(branch: TexBranchView): TexToolContext {
  return {
    slug: 'bar',
    tenantId: TENANT,
    tenantName: 'Un bar',
    userId: id(99),
    role: 'owner',
    roleLabel: 'Dueño',
    permissions: factoryPermissions('owner'),
    features: {} as never,
    isAccountant: false,
    access: { read: false, write: false, admin: false },
    today: '2026-11-05',
    branch,
  }
}

function reservation(patch: Partial<ReservationWithJoins> = {}): ReservationWithJoins {
  return {
    id: id(1),
    tenant_id: TENANT,
    branch_id: ALTA.id,
    customer_id: null,
    guest_name: 'Ana García',
    guest_phone: null,
    guest_email: null,
    guest_instagram: null,
    kind: 'normal',
    meal_type: 'dinner',
    reservation_date: DAY,
    reservation_time_local: '21:00:00',
    reservation_end_time_local: null,
    zone: 'planta_alta',
    area_id: null,
    area: null,
    scheduled_event_id: null,
    estimated_guests: 4,
    actual_guests: null,
    cake_count: 0,
    cake_option_id: null,
    champagne_count: 0,
    deposit_cents: 0,
    origin: 'whatsapp',
    primary_manager_id: MANAGER,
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
    created_at: '2026-11-01T12:00:00Z',
    updated_at: '2026-11-01T12:00:00Z',
    primary_manager: { id: MANAGER, display_name: 'Marta' },
    assistant_manager: null,
    scheduled_event: null,
    customer: null,
    cake_option: null,
    ...patch,
  }
}

function event(patch: Partial<ScheduledEventWithTemplate> = {}): ScheduledEventWithTemplate {
  return {
    id: id(21),
    tenant_id: TENANT,
    branch_id: ALTA.id,
    template_id: TEMPLATE,
    name_override: null,
    event_date: DAY,
    starts_at_local: '21:00:00',
    ends_at_local: null,
    capacity: 40,
    meal_type: 'dinner',
    full_bonus_active: true,
    attendance_points: 0,
    notes: null,
    private_group: false,
    created_at: '2026-11-01T12:00:00Z',
    updated_at: '2026-11-01T12:00:00Z',
    template: {
      id: TEMPLATE,
      name: 'Noche temática',
      slug: 'noche-tematica',
      color_hex: '#7c3aed',
      default_capacity: 40,
      consume_special_reservations: true,
    },
    ...patch,
  }
}

const MARTA: ReservationManagerRow = {
  id: MANAGER,
  tenant_id: TENANT,
  user_id: id(99),
  display_name: 'Marta',
  phone: null,
  email: null,
  commission_eligible: true,
  active: true,
  notes: null,
  created_at: '2026-11-01T12:00:00Z',
  updated_at: '2026-11-01T12:00:00Z',
}

/** El bar de la prueba: Alta Córdoba con 120 lugares y el Cerro con 90, cada una con lo suyo. */
const bar: { rows: ReservationWithJoins[]; events: ScheduledEventWithTemplate[] } = {
  rows: [],
  events: [],
}
const SEATS: Readonly<Record<string, number>> = { [ALTA.id]: 120, [CERRO.id]: 90 }
const WHOLE: BranchFilter = { ids: null }

const rowsIn = (filter: BranchFilter = WHOLE) =>
  bar.rows.filter((row) => inBranchFilter(row.branch_id, filter))
const eventsIn = (filter: BranchFilter = WHOLE) =>
  bar.events.filter((e) => inBranchFilter(e.branch_id, filter))

function segmentEvent(e: ScheduledEventWithTemplate): SegmentEventInput {
  return {
    id: e.id,
    event_date: e.event_date,
    starts_at_local: e.starts_at_local,
    capacity: e.capacity,
    name_override: e.name_override,
    template: e.template ? { name: e.template.name, color_hex: e.template.color_hex } : null,
  }
}

/** Como la base: con una sola sucursal, su cupo; con varias, sin cupo (`segmentScopeFromFilter`). */
function configOf(scope: SegmentBranchScope | undefined) {
  const seats = scope?.capacity ? (SEATS[scope.capacity.id] ?? 0) : 0
  return { weekly: [], overrides: [], settings: [], fallbackTotal: seats }
}

function snapshotOf(date: string, scope: SegmentBranchScope | undefined): DaySegmentsSnapshot {
  return {
    date,
    caps: resolveDaySegmentCaps(date, configOf(scope)),
    settings: resolveSegmentSettings([]),
    reservations: rowsIn(scope?.filter).filter((r) => r.reservation_date === date),
    events: eventsIn(scope?.filter)
      .filter((e) => e.event_date === date)
      .map(segmentEvent),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  bar.rows = []
  bar.events = []
  vi.mocked(getDayOverview).mockImplementation(async ({ date, scope }) => {
    const snapshot = snapshotOf(date, scope)
    return {
      reservations: rowsIn(scope?.filter).filter((r) => r.reservation_date === date),
      events: snapshot.events,
      caps: snapshot.caps,
    } as never
  })
  vi.mocked(getDaySegmentsSnapshot).mockImplementation(async ({ date, scope }) =>
    snapshotOf(date, scope),
  )
  vi.mocked(getMonthSegments).mockImplementation(async ({ ym, events, scope }) =>
    computeMonthSegments({
      ym,
      reservations: rowsIn(scope?.filter),
      events,
      config: configOf(scope),
    }),
  )
  vi.mocked(getSegmentEditorData).mockImplementation(async ({ scope }) => ({
    ...configOf(scope),
    settings: resolveSegmentSettings([]) as never,
  }))
  vi.mocked(listScheduledEventsForDate).mockImplementation(async ({ date, branch }) =>
    eventsIn(branch).filter((e) => e.event_date === date),
  )
  vi.mocked(listScheduledEventsForDateRange).mockImplementation(async ({ from, to, branch }) =>
    eventsIn(branch).filter((e) => e.event_date >= from && e.event_date <= to),
  )
  vi.mocked(getScheduledEvent).mockImplementation(
    async ({ id: wanted, branch }) => eventsIn(branch).find((e) => e.id === wanted) ?? null,
  )
  vi.mocked(listTimelineForDate).mockImplementation(async ({ date, branch }) =>
    rowsIn(branch).filter((r) => r.reservation_date === date),
  )
  vi.mocked(getSalonReservation).mockImplementation(
    async ({ id: wanted, branch }) => rowsIn(branch).find((r) => r.id === wanted) ?? null,
  )
  vi.mocked(searchReservationsByGuest).mockImplementation(async ({ q, branch }) =>
    rowsIn(branch)
      .filter((r) => r.guest_name.toLowerCase().includes(q.toLowerCase()))
      .map((r) => ({
        id: r.id,
        guest_name: r.guest_name,
        reservation_date: r.reservation_date,
        reservation_time_local: r.reservation_time_local.slice(0, 5),
        guests: r.estimated_guests,
        status: r.status,
        segment: 'dinner' as const,
        eventName: null,
        branchId: r.branch_id,
      })),
  )
  vi.mocked(listSalonReservations).mockImplementation(async ({ branch }) => {
    const rows = rowsIn(branch)
    return { rows, total: rows.length } as never
  })
  vi.mocked(getRangeReservationTotals).mockImplementation(async ({ branch }) => {
    const rows = rowsIn(branch)
    return {
      reservations: rows.length,
      guests: rows.reduce((sum, r) => sum + r.estimated_guests, 0),
      byKind: {},
      cakes: 0,
    } as never
  })
  vi.mocked(listManagers).mockResolvedValue([MARTA])
  vi.mocked(getManagerForUser).mockResolvedValue(MARTA)
  vi.mocked(listCakeOptions).mockResolvedValue([])
  vi.mocked(listScheduledTemplates).mockResolvedValue([
    {
      id: TEMPLATE,
      tenant_id: TENANT,
      name: 'Noche temática',
      slug: 'noche-tematica',
      consume_special_reservations: true,
      default_capacity: 40,
      default_meal_type: 'dinner',
      color_hex: '#7c3aed',
      active: true,
      default_private_group: false,
      created_at: '2026-11-01T12:00:00Z',
      updated_at: '2026-11-01T12:00:00Z',
    },
  ])
  vi.mocked(listFlows).mockResolvedValue([])
  vi.mocked(listSectorsByBranch).mockResolvedValue({
    [CERRO.id]: [
      { id: SALON, name: 'Salón', position: 0, seats: 10, tables: 4, reservable: true },
      { id: PATIO, name: 'Patio', position: 1, seats: 30, tables: 9, reservable: true },
      { id: id(300), name: 'Depósito', position: 2, seats: 0, tables: 0, reservable: false },
    ],
  })
})

async function run(name: string, input: unknown, ctx: TexToolContext): Promise<TexToolResult> {
  const tool = agendaArea.tools.find((t) => t.name === name)
  if (!tool) throw new Error(`No está ${name}`)
  return tool.run(tool.input.parse(input), ctx)
}

function asData(result: TexToolResult): Record<string, unknown> {
  if (result.kind !== 'data') throw new Error(`Se esperaba data: ${JSON.stringify(result)}`)
  return result.data as Record<string, unknown>
}

function asPrepared(result: TexToolResult): TexPrepared {
  if (result.kind !== 'prepared') throw new Error(`Se esperaba tique: ${JSON.stringify(result)}`)
  return result.prepared
}

function asError(result: TexToolResult): string {
  if (result.kind !== 'error') throw new Error(`Se esperaba error: ${JSON.stringify(result)}`)
  return result.message
}

const valuesOf = (prepared: TexPrepared) =>
  (prepared.payload as { values: Record<string, unknown> }).values
const patchOf = (prepared: TexPrepared) =>
  (prepared.payload as { patch: Record<string, unknown> }).patch
const rowOf = (prepared: TexPrepared, label: string) =>
  prepared.ticket.rows.find((row) => row.label === label)?.value ?? null

/** Dos cenas del mismo sábado, una en cada sucursal. */
function twoDinners() {
  bar.rows = [
    reservation({ id: id(1), estimated_guests: 45, guest_name: 'Ana García' }),
    reservation({
      id: id(2),
      branch_id: CERRO.id,
      zone: null as never,
      estimated_guests: 20,
      guest_name: 'Leo Ruiz',
      reservation_time_local: '20:30:00',
    }),
  ]
}

describe('leer: lo de la sucursal que se mira', () => {
  it('el cupo del Cerro no es el de Alta Córdoba', async () => {
    twoDinners()
    const cerro = asData(await run('ver_cupo', { fecha: DAY }, as(viewing(CERRO))))
    expect(cerro).toMatchObject({ sucursal: 'Cerro' })
    expect(cerro.servicios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ servicio: 'Cena', personas: 20, cupo: 90, libres: 70 }),
      ]),
    )
    const alta = asData(await run('ver_cupo', { fecha: DAY }, as(viewing(ALTA))))
    expect(alta.servicios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ servicio: 'Cena', personas: 45, cupo: 120, libres: 75 }),
      ]),
    )
  })

  it('en «Todas», el cupo va sucursal por sucursal y nunca sumado', async () => {
    twoDinners()
    const data = asData(await run('ver_cupo', { fecha: DAY }, as(viewingAll())))
    expect(data.sucursal).toBe('Todas')
    expect(data.servicios).toBeUndefined()
    expect(data.sucursales).toEqual([
      expect.objectContaining({
        sucursal: 'Alta Córdoba',
        servicios: expect.arrayContaining([
          expect.objectContaining({ servicio: 'Cena', cupo: 120 }),
        ]),
      }),
      expect.objectContaining({
        sucursal: 'Cerro',
        servicios: expect.arrayContaining([
          expect.objectContaining({ servicio: 'Cena', cupo: 90 }),
        ]),
      }),
    ])
    expect(JSON.stringify(data)).not.toContain('sin tope')
  })

  it('las reservas de un día en «Todas»: la gente junta, por hora, y cada fila con su sucursal', async () => {
    twoDinners()
    const data = asData(await run('ver_reservas', { fecha: DAY }, as(viewingAll())))
    expect(data).toMatchObject({ sucursal: 'Todas', reservas: 2, personas: 65 })
    expect(data.servicios).toBeUndefined()
    expect(data.por_sucursal).toEqual([
      expect.objectContaining({ sucursal: 'Alta Córdoba', reservas: 1, personas: 45 }),
      expect.objectContaining({ sucursal: 'Cerro', reservas: 1, personas: 20 }),
    ])
    expect((data.filas as Array<{ nombre: string; sucursal: string }>).map((r) => r)).toEqual([
      expect.objectContaining({ nombre: 'Leo Ruiz', sucursal: 'Cerro' }),
      expect.objectContaining({ nombre: 'Ana García', sucursal: 'Alta Córdoba' }),
    ])
  })

  it('mirando una sola, las filas no repiten la sucursal: la dice arriba', async () => {
    twoDinners()
    const data = asData(await run('ver_reservas', { fecha: DAY }, as(viewing(CERRO))))
    expect(data).toMatchObject({ sucursal: 'Cerro', reservas: 1, personas: 20 })
    const [row] = data.filas as Array<Record<string, unknown>>
    expect(row).toMatchObject({ nombre: 'Leo Ruiz' })
    expect(row).not.toHaveProperty('sucursal')
  })

  it('un bar de una sola sucursal no la nombra', async () => {
    bar.rows = [reservation()]
    for (const name of ['ver_reservas', 'ver_cupo', 'ver_eventos', 'ver_tablero']) {
      const data = asData(await run(name, {}, as(viewing(ALTA, [ALTA]))))
      expect(JSON.stringify(data)).not.toContain('ucursal')
    }
  })

  it('un rango en «Todas»: un renglón por día con las dos, y la alerta dice de cuál es', async () => {
    bar.rows = [
      reservation({ id: id(1), estimated_guests: 45 }),
      reservation({
        id: id(2),
        branch_id: CERRO.id,
        zone: null as never,
        estimated_guests: 95,
        guest_name: 'Leo Ruiz',
      }),
    ]
    const data = asData(await run('ver_reservas', { mes: '2026-11' }, as(viewingAll())))
    const [day] = data.dias as Array<Record<string, string>>
    expect(data.dias).toHaveLength(1)
    expect(day?.servicios).toMatch(/^Alta Córdoba: .+ · Cerro: .+/)
    expect(day?.alerta).toMatch(/^Cerro: Cena: /)
    expect(data.por_servicio).toEqual([
      expect.objectContaining({ servicio: 'Cena', personas: 140 }),
    ])
    expect(data.por_sucursal).toEqual([
      {
        sucursal: 'Alta Córdoba',
        servicios: [expect.objectContaining({ servicio: 'Cena', personas: 45 })],
      },
      {
        sucursal: 'Cerro',
        servicios: [expect.objectContaining({ servicio: 'Cena', personas: 95 })],
      },
    ])
  })

  it('el mismo evento el mismo día en las dos: cada uno con su gente', async () => {
    bar.events = [event(), event({ id: id(22), branch_id: CERRO.id, capacity: 30 })]
    bar.rows = [
      reservation({ scheduled_event_id: id(21), zone: 'event_floating', estimated_guests: 10 }),
      reservation({
        id: id(2),
        branch_id: CERRO.id,
        scheduled_event_id: id(22),
        zone: null as never,
        estimated_guests: 6,
      }),
    ]
    const data = asData(await run('ver_eventos', { fecha: DAY }, as(viewingAll())))
    expect(data.filas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: id(21), sucursal: 'Alta Córdoba', personas: 10, libres: 30 }),
        expect.objectContaining({ id: id(22), sucursal: 'Cerro', personas: 6, libres: 24 }),
      ]),
    )
  })

  it('el tablero de la noche en «Todas» dice cuántos faltan en cada una', async () => {
    twoDinners()
    const data = asData(await run('ver_tablero', { fecha: DAY }, as(viewingAll())))
    expect(data.por_sucursal).toEqual([
      expect.objectContaining({ sucursal: 'Alta Córdoba', por_llegar: 1 }),
      expect.objectContaining({ sucursal: 'Cerro', por_llegar: 1 }),
    ])
  })

  it('comisiones, señas, mis números y ventas online leen la que se mira', async () => {
    const ctx = as(viewing(CERRO))
    vi.mocked(listCommissionSummary).mockResolvedValue({ rows: [], truncated: false } as never)
    vi.mocked(listCommissionBreakdown).mockResolvedValue({ entries: [], truncated: false } as never)
    vi.mocked(listMyCommissionEntries).mockResolvedValue({ entries: [], truncated: false } as never)
    vi.mocked(getDepositsByDay).mockResolvedValue({
      days: [],
      totals: {},
      truncated: false,
    } as never)
    vi.mocked(listRecentOrders).mockResolvedValue([])
    await run('ver_comisiones', { mes: '2026-11' }, ctx)
    await run('ver_mis_numeros', { mes: '2026-11' }, ctx)
    await run('ver_ventas_entradas', {}, ctx)
    const cerro = { ids: [CERRO.id] }
    expect(vi.mocked(listCommissionSummary).mock.lastCall?.[0]).toMatchObject({ branch: cerro })
    expect(vi.mocked(listMyCommissionEntries).mock.lastCall?.[0]).toMatchObject({ branch: cerro })
    expect(vi.mocked(listRecentOrders).mock.lastCall?.[2]).toEqual(cerro)
  })
})

describe('buscar por nombre: en todas, y gana la que se mira', () => {
  const garcias = () => {
    bar.rows = [
      reservation({ id: id(1), guest_name: 'Ana García' }),
      reservation({
        id: id(2),
        guest_name: 'Beto García',
        branch_id: CERRO.id,
        zone: null as never,
      }),
    ]
  }

  it('«la de García» mirando el Cerro es la del Cerro', async () => {
    garcias()
    const data = asData(await run('ver_reserva', { reserva: 'García' }, as(viewing(CERRO))))
    expect(data).toMatchObject({ id: id(2), sucursal: 'Cerro' })
  })

  it('en «Todas» son dos: se pregunta, diciendo de dónde es cada una', async () => {
    garcias()
    const message = asError(await run('ver_reserva', { reserva: 'García' }, as(viewingAll())))
    expect(message).toContain('Alta Córdoba')
    expect(message).toContain('Cerro')
  })

  it('si en la que se mira no hay, aparece la de la otra', async () => {
    bar.rows = [reservation()]
    const data = asData(await run('ver_reserva', { reserva: 'García' }, as(viewing(CERRO))))
    expect(data).toMatchObject({ id: id(1), sucursal: 'Alta Córdoba' })
  })
})

describe('preparar una reserva', () => {
  const four = { nombre: 'Ana', personas: 4, fecha: DAY, hora: '21:00' }

  it('en «Todas» pregunta en cuál, y no arma nada', async () => {
    expect(asError(await run('preparar_reserva', four, as(viewingAll())))).toContain(QUESTION)
    expect(getDaySegmentsSnapshot).not.toHaveBeenCalled()
  })

  it('va a la que dijo, con su cupo, y el tique la nombra primero', async () => {
    twoDinners()
    const prepared = asPrepared(
      await run('preparar_reserva', { ...four, sucursal: 'cerro' }, as(viewingAll())),
    )
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro' })
    expect(rowOf(prepared, 'Cómo queda')).toContain('24')
    expect(rowOf(prepared, 'Cómo queda')).toContain('90')
    expect(rowOf(prepared, 'Dónde')).toBe('Sin ubicar')
    const values = valuesOf(prepared)
    expect(values).toMatchObject({ branch_id: CERRO.id, zone: null, area_id: null })
    expect(createSalonReservationSchema.safeParse(values).success).toBe(true)
    expect(prepared.payload).toMatchObject({ branchId: CERRO.id })
  })

  it('en Alta Córdoba sigue con su planta y sin sector', async () => {
    const prepared = asPrepared(await run('preparar_reserva', four, as(viewing(ALTA))))
    expect(valuesOf(prepared)).toMatchObject({ branch_id: ALTA.id, zone: 'planta_alta' })
    expect(valuesOf(prepared)).not.toHaveProperty('area_id')
    expect(rowOf(prepared, 'Dónde')).toBe('Planta Alta')
  })

  it('en el Cerro se elige sector, y avisa si se pasa de sus lugares', async () => {
    bar.rows = [
      reservation({
        branch_id: CERRO.id,
        zone: null as never,
        area_id: SALON,
        area: { id: SALON, name: 'Salón', position: 0 },
        estimated_guests: 8,
      }),
    ]
    const prepared = asPrepared(
      await run('preparar_reserva', { ...four, sector: 'salon' }, as(viewing(CERRO))),
    )
    expect(valuesOf(prepared)).toMatchObject({ area_id: SALON, zone: null })
    expect(rowOf(prepared, 'Dónde')).toBe('Salón')
    expect(prepared.ticket.warnings).toContainEqual(
      expect.objectContaining({
        key: 'sector_over',
        title: 'Salón quedaría con 12 para 10 lugares',
      }),
    )
  })

  it('pedir planta en el Cerro o sector en Alta Córdoba se aclara, con lo que hay', async () => {
    const cerro = asError(
      await run('preparar_reserva', { ...four, planta: 'alta' }, as(viewing(CERRO))),
    )
    expect(cerro).toContain('Salón, Patio')
    // Un sector que el plano no ofrece para reservar no se ofrece.
    expect(cerro).not.toContain('Depósito')
    expect(
      asError(await run('preparar_reserva', { ...four, sector: 'patio' }, as(viewing(ALTA)))),
    ).toContain('En Alta Córdoba se elige planta')
  })

  it('con evento, la sucursal es la del evento aunque se mire «Todas»', async () => {
    bar.events = [event({ branch_id: CERRO.id })]
    const prepared = asPrepared(
      await run(
        'preparar_reserva',
        { nombre: 'Ana', personas: 4, evento: 'noche temática' },
        as(viewingAll()),
      ),
    )
    expect(valuesOf(prepared)).toMatchObject({
      branch_id: CERRO.id,
      scheduled_event_id: id(21),
      zone: null,
    })
    expect(rowOf(prepared, 'Sucursal')).toBe('Cerro')
  })

  it('el evento de una y la sucursal de otra no se mezclan', async () => {
    bar.events = [event({ branch_id: CERRO.id })]
    const message = asError(
      await run(
        'preparar_reserva',
        { nombre: 'Ana', personas: 4, evento: id(21), sucursal: 'Alta Córdoba' },
        as(viewingAll()),
      ),
    )
    expect(message).toContain('es de Cerro, no de Alta Córdoba')
  })

  it('si queda en otra que la que se mira, el tique lo avisa', async () => {
    const prepared = asPrepared(
      await run('preparar_reserva', { ...four, sucursal: 'Cerro' }, as(viewing(ALTA))),
    )
    expect(prepared.ticket.warnings.map((w) => w.key)).toContain('tex_otra_sucursal')
  })

  it('al confirmar vuelve a mirar el cupo de esa sucursal, no el de todo el bar', async () => {
    const ctx = as(viewingAll())
    const prepared = asPrepared(await run('preparar_reserva', { ...four, sucursal: 'Cerro' }, ctx))
    // Mientras tanto se llenó Alta Córdoba: al Cerro no le importa.
    bar.rows = [reservation({ estimated_guests: 200 })]
    vi.mocked(createSalonReservation).mockResolvedValue({ ok: true, data: { id: id(7) } } as never)
    const executor = agendaArea.executors[prepared.executor]
    expect(await executor?.run(prepared.payload, ctx)).toMatchObject({ ok: true })
    // Y si se llenó el Cerro, vuelve con el aviso.
    bar.rows = [reservation({ branch_id: CERRO.id, zone: null as never, estimated_guests: 89 })]
    expect(await executor?.run(prepared.payload, ctx)).toMatchObject({ ok: false, kind: 'review' })
  })
})

describe('cambiar una reserva', () => {
  const cerroRow = (patch: Partial<ReservationWithJoins> = {}) =>
    reservation({
      branch_id: CERRO.id,
      zone: null as never,
      area_id: SALON,
      area: { id: SALON, name: 'Salón', position: 0 },
      ...patch,
    })

  it('la mesa «12» ocupada en la otra sucursal no molesta', async () => {
    bar.rows = [
      cerroRow({ id: id(1), guest_name: 'Ana García' }),
      reservation({ id: id(2), guest_name: 'Leo Ruiz', table_label: '12', status: 'seated' }),
    ]
    const free = asPrepared(
      await run('preparar_cambio_reserva', { reserva: 'García', mesa: '12' }, as(viewingAll())),
    )
    expect(free.ticket.warnings).toEqual([])
    expect(rowOf(free, 'Sucursal')).toBe('Cerro')

    bar.rows.push(cerroRow({ id: id(3), guest_name: 'Eva', table_label: '12', status: 'seated' }))
    const taken = asPrepared(
      await run('preparar_cambio_reserva', { reserva: 'García', mesa: '12' }, as(viewingAll())),
    )
    expect(taken.ticket.warnings.map((w) => w.title)).toEqual(['La mesa 12 ya la tiene Eva'])
  })

  it('cambiarle la hora no le toca ni la sucursal ni el sector', async () => {
    bar.rows = [cerroRow()]
    const prepared = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', hora: '22:00' },
        as(viewing(CERRO)),
      ),
    )
    expect(patchOf(prepared)).toEqual({ reservation_time_local: '22:00' })
  })

  it('cambiarla de sector: solo el sector', async () => {
    bar.rows = [cerroRow()]
    const prepared = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', sector: 'Patio' },
        as(viewingAll()),
      ),
    )
    expect(patchOf(prepared)).toMatchObject({ area_id: PATIO, zone: null })
    expect(rowOf(prepared, 'Dónde')).toBe('Salón → Patio')
    const out = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', sector: 'sin ubicar' },
        as(viewingAll()),
      ),
    )
    expect(rowOf(out, 'Dónde')).toBe('Salón → Sin ubicar')
  })

  it('pasarla a otra sucursal: dice de cuál a cuál, y pierde el sector y la mesa', async () => {
    bar.rows = [cerroRow({ table_label: '7' })]
    const without = asError(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', sucursal: 'Alta Córdoba' },
        as(viewingAll()),
      ),
    )
    expect(without).toContain('En Alta Córdoba se elige planta')

    const prepared = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', sucursal: 'Alta Córdoba', planta: 'baja' },
        as(viewingAll()),
      ),
    )
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro → Alta Córdoba' })
    expect(patchOf(prepared)).toMatchObject({
      branch_id: ALTA.id,
      zone: 'planta_baja',
      area_id: null,
      table_label: null,
    })
    expect(rowOf(prepared, 'Cómo queda')).toContain('120')

    vi.mocked(updateSalonReservation).mockResolvedValue({ ok: true } as never)
    await agendaArea.executors[prepared.executor]?.run(prepared.payload, as(viewingAll()))
    const sent = vi.mocked(updateSalonReservation).mock.lastCall?.[1]
    expect(sent).toMatchObject({ branch_id: ALTA.id, zone: 'planta_baja', area_id: null })
    expect(updateSalonReservationSchema.safeParse(sent).success).toBe(true)
  })

  it('con la gente adentro no se pasa de sucursal', async () => {
    bar.rows = [reservation({ status: 'seated' })]
    expect(
      asError(
        await run(
          'preparar_cambio_reserva',
          { reserva: 'García', sucursal: 'Cerro' },
          as(viewingAll()),
        ),
      ),
    ).toContain('no se pasa a otra sucursal con la gente adentro')
  })

  it('a un evento que solo está en la otra: va con él', async () => {
    bar.rows = [reservation()]
    bar.events = [event({ branch_id: CERRO.id })]
    const prepared = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', evento: 'noche temática' },
        as(viewingAll()),
      ),
    )
    expect(rowOf(prepared, 'Sucursal')).toBe('Alta Córdoba → Cerro')
    expect(patchOf(prepared)).toMatchObject({
      branch_id: CERRO.id,
      scheduled_event_id: id(21),
      zone: null,
    })
  })

  it('si el evento está en las dos, es el de la sucursal de la reserva', async () => {
    bar.rows = [reservation()]
    bar.events = [event({ id: id(22), branch_id: CERRO.id }), event()]
    const prepared = asPrepared(
      await run(
        'preparar_cambio_reserva',
        { reserva: 'García', evento: 'noche temática' },
        as(viewing(CERRO)),
      ),
    )
    expect(patchOf(prepared)).toMatchObject({ scheduled_event_id: id(21) })
    expect(patchOf(prepared)).not.toHaveProperty('branch_id')
  })
})

describe('eventos y cupos', () => {
  it('un evento nuevo en «Todas» pregunta en cuál; con la sucursal, la guarda', async () => {
    const input = { formato: 'Noche temática', fecha: DAY }
    expect(asError(await run('preparar_evento', input, as(viewingAll())))).toContain(QUESTION)
    // El mismo formato el mismo día en la otra no es un repetido.
    bar.events = [event()]
    const prepared = asPrepared(
      await run('preparar_evento', { ...input, sucursal: 'Cerro' }, as(viewingAll())),
    )
    expect(valuesOf(prepared)).toMatchObject({ branch_id: CERRO.id })
    expect(scheduledEventSchema.safeParse(valuesOf(prepared)).success).toBe(true)
    expect(
      asError(await run('preparar_evento', { ...input, sucursal: 'Alta' }, as(viewingAll()))),
    ).toContain('un formato va una vez por día')
  })

  it('cambiar uno que ya está no lo muda', async () => {
    bar.events = [event({ branch_id: CERRO.id })]
    vi.mocked(listSalonReservations).mockResolvedValue({ rows: [], total: 0 } as never)
    const prepared = asPrepared(
      await run('preparar_evento', { evento: 'noche temática', cupo: 50 }, as(viewing(ALTA))),
    )
    expect(valuesOf(prepared)).toMatchObject({ id: id(21), capacity: 50 })
    expect(valuesOf(prepared)).not.toHaveProperty('branch_id')
    expect(rowOf(prepared, 'Sucursal')).toBe('Cerro')
    vi.mocked(upsertScheduledEvent).mockResolvedValue({ ok: true } as never)
  })

  it('el cupo especial y el de la semana son de una sucursal', async () => {
    const special = { fecha: DAY, servicio: 'cena', cupo: 100 }
    expect(asError(await run('preparar_cupo_especial', special, as(viewingAll())))).toContain(
      QUESTION,
    )
    const day = asPrepared(await run('preparar_cupo_especial', special, as(viewing(CERRO))))
    expect(day.payload).toMatchObject({ branch_id: CERRO.id, capacity: 100 })
    expect(rowOf(day, 'Cupo')).toBe('90 → 100')

    const week = asPrepared(
      await run(
        'preparar_cupo_semanal',
        { dia: 'sabado', servicio: 'cena', cupo: 100, sucursal: 'Cerro' },
        as(viewingAll()),
      ),
    )
    expect(week.payload).toMatchObject({ branch_id: CERRO.id })
    expect(rowOf(week, 'Cupo')).toBe('El general (90) → 100')

    vi.mocked(upsertSegmentOverride).mockResolvedValue({ ok: true } as never)
    vi.mocked(saveSegmentConfig).mockResolvedValue({ ok: true } as never)
    await agendaArea.executors[day.executor]?.run(day.payload, as(viewing(CERRO)))
    await agendaArea.executors[week.executor]?.run(week.payload, as(viewingAll()))
    expect(vi.mocked(upsertSegmentOverride).mock.lastCall?.[1]).toMatchObject({
      branch_id: CERRO.id,
    })
    expect(vi.mocked(saveSegmentConfig).mock.lastCall?.[1]).toMatchObject({ branch_id: CERRO.id })
  })
})

describe('las lecturas con la sucursal a elección', () => {
  it('cada lectura de la agenda que mira una sucursal lo declara', () => {
    // Los formatos, las tortas, los gestores y las tarifas son del bar; buscar por nombre busca en todas y dice de cuál es.
    const wholeBar = new Set([
      'ver_formatos',
      'ver_tortas',
      'ver_gestores',
      'ver_tarifas_comision',
      'buscar_reserva',
    ])
    const undeclared = agendaArea.tools
      .filter((tool) => /^(ver|buscar)_/.test(tool.name) && !tool.byBranch)
      .map((tool) => tool.name)
      .filter((name) => !wholeBar.has(name))
    expect(undeclared).toEqual([])
  })

  it('sin sucursales a la vista, todo el bar como siempre', () => {
    expect(
      pickPlace({ view: NO_BRANCHES, branchId: null, planta: 'alta', sectors: [] }),
    ).toMatchObject({ ok: true, place: { floors: true, sector: null } })
    // La suma de las filas de prueba usa el mismo filtro que la base.
    const calls: unknown[] = []
    const query = {
      eq: (...args: unknown[]) => {
        calls.push(['eq', ...args])
        return query
      },
      in: (...args: unknown[]) => {
        calls.push(['in', ...args])
        return query
      },
    }
    applyBranchFilter(query, WHOLE)
    expect(calls).toEqual([])
  })
})
