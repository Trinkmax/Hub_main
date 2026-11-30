import { describe, expect, it } from 'vitest'
import { reservationToExportRow } from '@/lib/salon/export'
import { placeLabel } from '@/lib/salon/place-label'
import { createSalonReservationSchema, updateSalonReservationSchema } from '@/lib/salon/schemas'
import {
  NO_SECTOR_LABEL,
  offeredSectors,
  parseSectorParam,
  type ReservationSector,
  SECTOR_FILTER_NONE,
  sectorBreakdown,
  sectorById,
  sectorFill,
  sectorFillAria,
  sectorFillLabel,
  sectorParamOf,
  sectorsOfReservations,
  sortSectors,
} from '@/lib/salon/sectors'
import {
  computeDaySegments,
  type DaySegmentCaps,
  type DaySegmentsSnapshot,
  projectReservation,
  type ResolvedSegmentCap,
  resolveSegmentSettings,
  type SegmentReservationInput,
} from '@/lib/salon/segments'
import { groupByService, type ServiceRow } from '@/lib/salon/services'
import type { ReservationWithJoins } from '@/lib/salon/types'

/**
 * El sector del plano en las reservas (pedido de Nacho del 30/11/2026: «que aparezca para seleccionar los sectores del
 * Cerro… esto debe estar todo conectado»). Los sectores del Cerro como están cargados en el plano.
 */

const CERRO: ReservationSector[] = [
  { id: 'entrada', name: 'Entrada', position: 0, seats: 10, tables: 3, reservable: true },
  { id: 'salon', name: 'Salón', position: 1, seats: 15, tables: 7, reservable: true },
  { id: 'barra', name: 'Barra', position: 2, seats: 20, tables: 10, reservable: true },
  { id: 'patio', name: 'Patio', position: 3, seats: 68, tables: 22, reservable: true },
  { id: 'lateral', name: 'Lateral', position: 4, seats: 28, tables: 7, reservable: false },
  { id: 'terraza', name: 'Terraza', position: 5, seats: 20, tables: 6, reservable: true },
  { id: 'bajo', name: 'Bajo terraza', position: 6, seats: 24, tables: 6, reservable: true },
  { id: 'cava', name: 'Cava', position: 7, seats: 8, tables: 1, reservable: true },
]

describe('offeredSectors', () => {
  it('ofrece los que se reservan, en el orden de las pestañas del plano', () => {
    const shuffled = [...CERRO].reverse()
    expect(offeredSectors(shuffled).map((s) => s.name)).toEqual([
      'Entrada',
      'Salón',
      'Barra',
      'Patio',
      'Terraza',
      'Bajo terraza',
      'Cava',
    ])
  })

  it('el sector que la reserva ya tiene se ofrece aunque lo hayan apagado', () => {
    expect(offeredSectors(CERRO, 'lateral').map((s) => s.id)).toContain('lateral')
    expect(offeredSectors(CERRO, 'patio').map((s) => s.id)).not.toContain('lateral')
  })

  it('sin sectores (sucursal sin plano), nada', () => {
    expect(offeredSectors(undefined)).toEqual([])
    expect(offeredSectors([])).toEqual([])
  })

  it('sortSectors desempata por nombre', () => {
    expect(
      sortSectors([
        { name: 'Patio', position: 1 },
        { name: 'Barra', position: 1 },
        { name: 'Cava', position: 0 },
      ]).map((s) => s.name),
    ).toEqual(['Cava', 'Barra', 'Patio'])
  })

  it('sectorById busca entre los de la sucursal', () => {
    expect(sectorById(CERRO, 'cava')?.name).toBe('Cava')
    expect(sectorById(CERRO, 'otro')).toBeNull()
    expect(sectorById(CERRO, null)).toBeNull()
  })
})

describe('sectorFill: gente contra lugares', () => {
  it('vacío, con lugar, casi lleno y pasado', () => {
    expect(sectorFill(0, 20)).toMatchObject({ tone: 'idle', ratio: 0, excess: 0 })
    expect(sectorFill(10, 20)).toMatchObject({ tone: 'ok', ratio: 0.5, excess: 0 })
    // 18 de 20 es el 90 %: ámbar, en enteros (sin depender de un float).
    expect(sectorFill(18, 20)).toMatchObject({ tone: 'warn', excess: 0 })
    expect(sectorFill(17, 20).tone).toBe('ok')
    expect(sectorFill(20, 20).tone).toBe('warn')
    expect(sectorFill(24, 20)).toMatchObject({ tone: 'over', ratio: 1, excess: 4 })
  })

  it('un sector sin mesas en el plano no tiene tope', () => {
    expect(sectorFill(6, 0)).toMatchObject({ tone: 'ok', ratio: 0, excess: 0 })
    expect(sectorFillLabel(sectorFill(6, 0))).toBe('6 reservados')
    expect(sectorFillLabel(sectorFill(0, 0))).toBe('Sin mesas en el plano')
  })

  it('números raros no rompen la cuenta', () => {
    expect(sectorFill(Number.NaN, 20)).toMatchObject({ people: 0, tone: 'idle' })
    expect(sectorFill(-3, 20)).toMatchObject({ people: 0, tone: 'idle' })
    expect(sectorFill(5, Number.NaN)).toMatchObject({ seats: 0, tone: 'ok' })
  })

  it('las etiquetas: «12 de 20» y, para el lector de pantalla, la oración entera', () => {
    expect(sectorFillLabel(sectorFill(12, 20))).toBe('12 de 20')
    expect(sectorFillAria('Terraza', sectorFill(12, 20), 'la cena')).toBe(
      'Terraza: 12 personas de 20 lugares en la cena',
    )
    expect(sectorFillAria('Cava', sectorFill(10, 8), 'la cena')).toBe(
      'Cava: 10 personas de 8 lugares en la cena, 2 de más',
    )
    expect(sectorFillAria('Patio', sectorFill(1, 0), null)).toBe('Patio: 1 persona')
  })
})

describe('sectorBreakdown: «Terraza 20 · Patio 34 · Sin ubicar 6»', () => {
  it('los sectores con gente, en el orden del plano, y lo que no tiene sector', () => {
    expect(sectorBreakdown({ terraza: 20, patio: 34 }, CERRO, 60)).toBe(
      'Patio 34 · Terraza 20 · Sin ubicar 6',
    )
  })

  it('sin nadie sin ubicar no aparece «Sin ubicar»; sin nadie en un sector, no se nombra', () => {
    expect(sectorBreakdown({ cava: 8 }, CERRO, 8)).toBe('Cava 8')
    expect(sectorBreakdown({}, CERRO, 0)).toBe('')
  })

  it('un sector borrado del plano (ya no está en la lista) cae en «Sin ubicar»', () => {
    expect(sectorBreakdown({ borrado: 4, patio: 2 }, CERRO, 6)).toBe('Patio 2 · Sin ubicar 4')
  })

  it('sectorsOfReservations junta los del join sin repetir y en orden', () => {
    const rows = [
      { area: { id: 'terraza', name: 'Terraza', position: 5 } },
      { area: null },
      { area: { id: 'patio', name: 'Patio', position: 3 } },
      { area: { id: 'terraza', name: 'Terraza', position: 5 } },
      {},
    ]
    expect(sectorsOfReservations(rows).map((s) => s.name)).toEqual(['Patio', 'Terraza'])
  })
})

describe('el filtro ?sector=', () => {
  const ID = '0df2de77-e458-4fa1-a5b9-b548dbd5b8b5'
  it('lee un id de sector o «sin»; lo demás se ignora', () => {
    expect(parseSectorParam(ID)).toBe(ID)
    expect(parseSectorParam(ID.toUpperCase())).toBe(ID)
    expect(parseSectorParam('sin')).toBe(SECTOR_FILTER_NONE)
    expect(parseSectorParam('terraza')).toBeUndefined()
    expect(parseSectorParam(['sin'])).toBeUndefined()
    expect(parseSectorParam(undefined)).toBeUndefined()
  })

  it('y vuelve a la URL igual', () => {
    expect(sectorParamOf(SECTOR_FILTER_NONE)).toBe('sin')
    expect(sectorParamOf(ID)).toBe(ID)
    expect(sectorParamOf(undefined)).toBeUndefined()
  })
})

describe('placeLabel con sector', () => {
  it('el sector solo, o el evento con el sector', () => {
    expect(placeLabel({ zone: null, scheduled_event_id: null, area: { name: 'Cava' } }, null)).toBe(
      'Cava',
    )
    expect(
      placeLabel(
        { zone: null, scheduled_event_id: 'e', area: { name: 'Terraza' } },
        'Noche de jazz',
      ),
    ).toBe('Noche de jazz · Terraza')
  })

  it('sin sector: «Sin ubicar» (nunca «Salón», que en el Cerro es un sector)', () => {
    expect(placeLabel({ zone: null, scheduled_event_id: null, area: null }, null)).toBe(
      NO_SECTOR_LABEL,
    )
  })
})

// ──────────────────────────────────────────────────────────
// La cuenta por sector en el servicio
// ──────────────────────────────────────────────────────────

const OPEN: ResolvedSegmentCap = {
  capacity: null,
  warnAt: null,
  warnNote: null,
  source: 'none',
  overrideReason: null,
}
const CAPS: DaySegmentCaps = { breakfast: OPEN, lunch: OPEN, tea_time: OPEN, dinner: OPEN }
const DATE = '2026-12-05'

let seq = 0
function res(p: Partial<SegmentReservationInput> = {}): SegmentReservationInput {
  seq += 1
  return {
    id: `r${seq}`,
    reservation_date: DATE,
    meal_type: 'dinner',
    reservation_time_local: '21:00:00',
    scheduled_event_id: null,
    zone: null,
    area_id: null,
    status: 'pending',
    estimated_guests: 2,
    actual_guests: null,
    kind: 'normal',
    cake_count: 0,
    ...p,
  }
}

describe('computeDaySegments por sector', () => {
  it('cuenta la gente de cada sector en su servicio; las canceladas y las de otro servicio no', () => {
    const day = computeDaySegments({
      date: DATE,
      reservations: [
        res({ area_id: 'terraza', estimated_guests: 30 }),
        res({ area_id: 'terraza', estimated_guests: 6, actual_guests: 4 }),
        res({ area_id: 'patio', estimated_guests: 8 }),
        res({ area_id: null, estimated_guests: 5 }),
        res({ area_id: 'patio', estimated_guests: 12, status: 'cancelled' }),
        res({ area_id: 'patio', estimated_guests: 3, meal_type: 'lunch' }),
      ],
      events: [],
      caps: CAPS,
    })
    expect(day.segments.dinner.byArea).toEqual({ terraza: 34, patio: 8 })
    expect(day.segments.dinner.people).toBe(47)
    expect(day.segments.lunch.byArea).toEqual({ patio: 3 })
    expect(sectorBreakdown(day.segments.dinner.byArea, CERRO, day.segments.dinner.people)).toBe(
      'Patio 8 · Terraza 34 · Sin ubicar 5',
    )
  })

  it('una reserva de evento con sector suma al evento y a su sector', () => {
    const day = computeDaySegments({
      date: DATE,
      reservations: [
        res({ scheduled_event_id: 'jazz', area_id: 'terraza', estimated_guests: 10 }),
        res({ scheduled_event_id: 'jazz', estimated_guests: 4 }),
      ],
      events: [
        {
          id: 'jazz',
          event_date: DATE,
          starts_at_local: '21:00:00',
          capacity: 40,
          name_override: 'Noche de jazz',
          template: null,
        },
      ],
      caps: CAPS,
    })
    const dinner = day.segments.dinner
    expect(dinner.byArea).toEqual({ terraza: 10 })
    expect(dinner.events[0]?.byArea).toEqual({ terraza: 10 })
    expect(dinner.events[0]?.used).toBe(14)
  })
})

describe('projectReservation con sector', () => {
  const snapshot: DaySegmentsSnapshot = {
    date: DATE,
    caps: CAPS,
    settings: resolveSegmentSettings([]),
    reservations: [
      res({ id: 'a', area_id: 'terraza', estimated_guests: 12 }),
      res({ id: 'b', area_id: 'patio', estimated_guests: 6 }),
    ],
    events: [],
  }

  it('el alta suma la reserva a su sector', () => {
    const p = projectReservation(snapshot, {
      reservation_date: DATE,
      meal_type: 'dinner',
      reservation_time_local: '21:00',
      scheduled_event_id: null,
      zone: null,
      area_id: 'terraza',
      guests: 6,
      kind: 'normal',
      cake_count: 0,
    })
    expect(p?.before.byArea).toEqual({ terraza: 12, patio: 6 })
    expect(p?.after.byArea).toEqual({ terraza: 18, patio: 6 })
  })

  it('mover una reserva de sector en la edición la saca del viejo y la pone en el nuevo', () => {
    const p = projectReservation(snapshot, {
      id: 'b',
      reservation_date: DATE,
      meal_type: 'dinner',
      reservation_time_local: '21:00',
      scheduled_event_id: null,
      zone: null,
      area_id: 'terraza',
      guests: 6,
      kind: 'normal',
      cake_count: 0,
    })
    expect(p?.after.byArea).toEqual({ terraza: 18 })
  })
})

describe('groupByService por sector (la barra de la lista)', () => {
  function row(p: Partial<ServiceRow>): ServiceRow {
    return {
      meal_type: 'dinner',
      zone: null,
      status: 'pending',
      kind: 'normal',
      cake_count: 0,
      estimated_guests: 2,
      actual_guests: null,
      reservation_time_local: '21:00:00',
      ...p,
    } as ServiceRow
  }

  it('reparte los cubiertos y las mesas por sector, en el orden del plano', () => {
    const [cena] = groupByService([
      row({ estimated_guests: 20, area: { id: 'terraza', name: 'Terraza', position: 5 } }),
      row({ estimated_guests: 4, area: { id: 'patio', name: 'Patio', position: 3 } }),
      row({ estimated_guests: 6, area: { id: 'terraza', name: 'Terraza', position: 5 } }),
      row({ estimated_guests: 3 }),
      row({
        estimated_guests: 9,
        status: 'cancelled',
        area: { id: 'patio', name: 'Patio', position: 3 },
      }),
    ])
    expect(cena?.covers).toBe(33)
    expect(cena?.bySector.map((s) => [s.name, s.covers, s.tables])).toEqual([
      ['Patio', 4, 1],
      ['Terraza', 26, 2],
    ])
    // Lo que no tiene sector sigue en `noZone`: 33 cubiertos, 3 de ellos sin sector.
    expect(cena?.noZone).toEqual({ covers: 33, tables: 4 })
  })
})

describe('el sector en el borde (zod): elegido, sacado a propósito o sin tocar', () => {
  const base = {
    guest_name: 'Juan',
    meal_type: 'dinner',
    reservation_date: '2026-12-05',
    reservation_time_local: '21:00',
    zone: null,
    estimated_guests: 4,
    primary_manager_id: '11111111-1111-4111-8111-111111111111',
  }
  const SECTOR = '0df2de77-e458-4fa1-a5b9-b548dbd5b8b5'

  it('un id de sector pasa tal cual; vacío o null es «sin sector»', () => {
    expect(createSalonReservationSchema.parse({ ...base, area_id: SECTOR }).area_id).toBe(SECTOR)
    expect(createSalonReservationSchema.parse({ ...base, area_id: '' }).area_id).toBeNull()
    expect(createSalonReservationSchema.parse({ ...base, area_id: null }).area_id).toBeNull()
  })

  it('ausente queda ausente: la edición rápida y Tex no lo mandan y no lo tocan', () => {
    const r = updateSalonReservationSchema.parse({
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'normal',
      origin: 'whatsapp',
    })
    expect(r.area_id).toBeUndefined()
  })

  it('algo que no es un id se rechaza en el campo', () => {
    const r = createSalonReservationSchema.safeParse({ ...base, area_id: 'Terraza' })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.issues[0]?.path[0]).toBe('area_id')
  })
})

describe('exportar: la columna Zona dice el sector', () => {
  function reservation(over: Partial<ReservationWithJoins>): ReservationWithJoins {
    return {
      id: 'r1',
      tenant_id: 't',
      branch_id: 'cerro',
      customer_id: null,
      guest_name: 'Grupo de 30',
      guest_phone: null,
      guest_email: null,
      guest_instagram: null,
      kind: 'normal',
      meal_type: 'dinner',
      reservation_date: '2026-12-05',
      reservation_time_local: '21:00:00',
      reservation_end_time_local: null,
      // En el Cerro la base guarda la reserva sin planta.
      zone: null as unknown as ReservationWithJoins['zone'],
      scheduled_event_id: null,
      estimated_guests: 30,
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
      created_at: '',
      updated_at: '',
      primary_manager: { id: 'm1', display_name: 'Luz' },
      assistant_manager: null,
      scheduled_event: null,
      customer: null,
      cake_option: null,
      ...over,
    }
  }

  it('con sector, su nombre; sin sector, «Sin ubicar»', () => {
    const withSector = reservationToExportRow(
      reservation({ area_id: 'terraza', area: { id: 'terraza', name: 'Terraza', position: 5 } }),
    )
    expect(withSector).toContain('Terraza')
    const without = reservationToExportRow(reservation({ area_id: null, area: null }))
    expect(without).toContain(NO_SECTOR_LABEL)
  })
})
