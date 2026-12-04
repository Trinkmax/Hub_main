import { describe, expect, it } from 'vitest'
import {
  hasUnknownTable,
  initialDraft,
  OPEN_TABLE_LABEL,
  type SeatingPlan,
  type SeatingReservation,
  type SeatingTable,
  seatChange,
  seatOptions,
  seatSummary,
  seatsOfLabel,
} from '@/lib/salon/seating'

const table = (label: string, over: Partial<SeatingTable> = {}): SeatingTable => ({
  label,
  seats: 2,
  open: false,
  openReservationId: null,
  freedAt: null,
  ...over,
})

const seated = (over: Partial<SeatingReservation>): SeatingReservation => ({
  id: 'r1',
  status: 'arrived',
  table_label: '70',
  guest_name: 'Ana Ruiz',
  arrived_at: '2026-12-05T00:10:00.000Z',
  ...over,
})

const CERRO: SeatingPlan = {
  savesSector: true,
  sectors: [
    {
      id: 'salon',
      name: 'Salón',
      position: 1,
      tables: [table('100'), table('12'), table('13', { seats: 4 })],
    },
    { id: 'terraza', name: 'Terraza', position: 5, tables: [table('70'), table('71')] },
  ],
}

const terraza = { tables: [table('71'), table('70')] }

describe('mesas libres de un sector', () => {
  it('trae solo las del sector, en orden de número (12 antes que 100)', () => {
    expect(seatOptions(CERRO.sectors[0] as never, []).map((o) => o.label)).toEqual([
      '12',
      '13',
      '100',
    ])
  })

  it('una cuenta abierta o alguien que ya llegó la ocupan', () => {
    const tables = { tables: [table('70'), table('71', { open: true }), table('72')] }
    expect(seatOptions(tables, [seated({})]).map((o) => o.takenBy)).toEqual([
      'Ana Ruiz',
      OPEN_TABLE_LABEL,
      null,
    ])
  })

  it('con mesas juntas («70+71») las dos quedan ocupadas', () => {
    expect(seatOptions(terraza, [seated({ table_label: '70 + 71' })]).every((o) => o.takenBy)).toBe(
      true,
    )
  })

  it('una reserva que todavía no llegó, o que no vino, no ocupa la mesa', () => {
    for (const status of ['pending', 'no_show', 'closed', 'cancelled'] as const) {
      expect(seatOptions(terraza, [seated({ status })]).every((o) => o.takenBy === null)).toBe(true)
    }
  })

  it('si la mesa se cobró después de que llegaron, vuelve a estar libre aunque la reserva siga en «Llegó»', () => {
    const later = { tables: [table('70', { freedAt: '2026-12-05T02:30:00.000Z' })] }
    expect(seatOptions(later, [seated({})])[0]?.takenBy).toBeNull()
    // La cobrada antes de que llegaran era de otra gente.
    const before = { tables: [table('70', { freedAt: '2026-12-04T23:30:00.000Z' })] }
    expect(seatOptions(before, [seated({})])[0]?.takenBy).toBe('Ana Ruiz')
  })

  it('la reserva que se está sentando no se choca consigo misma, ni con su propia cuenta', () => {
    expect(seatOptions(terraza, [seated({})], 'r1')[0]?.takenBy).toBeNull()
    const own = { tables: [table('70', { open: true, openReservationId: 'r1' })] }
    expect(seatOptions(own, [seated({})], 'r1')[0]?.takenBy).toBeNull()
    expect(seatOptions(own, [], 'otra')[0]?.takenBy).toBe(OPEN_TABLE_LABEL)
  })
})

describe('con qué abre la ventana', () => {
  const r = { table_label: null, area_id: null, zone: null }

  it('sin nada elegido no supone un sector; con el de la reserva, ese', () => {
    expect(initialDraft(CERRO, r)).toEqual({ sectorId: null, label: '' })
    expect(initialDraft(CERRO, { ...r, area_id: 'terraza' }).sectorId).toBe('terraza')
  })

  it('la mesa que ya tiene manda sobre el sector', () => {
    expect(initialDraft(CERRO, { ...r, table_label: '12', area_id: 'terraza' })).toEqual({
      sectorId: 'salon',
      label: '12',
    })
  })

  it('en una sucursal con plantas abre en la planta de la reserva', () => {
    const floors: SeatingPlan = {
      savesSector: false,
      sectors: [
        { id: 'pb', name: 'Planta Baja', position: 0, tables: [table('1')] },
        { id: 'pa', name: 'Planta Alta', position: 1, tables: [table('101')] },
      ],
    }
    expect(initialDraft(floors, { ...r, zone: 'planta_alta' }).sectorId).toBe('pa')
  })

  it('con un solo sector no hay nada que elegir', () => {
    const one: SeatingPlan = { savesSector: true, sectors: CERRO.sectors.slice(0, 1) }
    expect(initialDraft(one, r).sectorId).toBe('salon')
  })

  it('mientras el plano no llegó, conserva la mesa', () => {
    expect(initialDraft(undefined, { ...r, table_label: '12' })).toEqual({
      sectorId: null,
      label: '12',
    })
  })
})

describe('qué se guarda', () => {
  const r = { table_label: null, area_id: null }

  it('nada tocado: no se manda nada', () => {
    expect(seatChange({ sectorId: null, label: '' }, r, CERRO)).toEqual({})
    expect(
      seatChange(
        { sectorId: 'salon', label: '12' },
        { table_label: '12', area_id: 'salon' },
        CERRO,
      ),
    ).toEqual({})
  })

  it('el sector y la mesa', () => {
    expect(seatChange({ sectorId: 'terraza', label: ' 71 ' }, r, CERRO)).toEqual({
      tableLabel: '71',
      area: { id: 'terraza', name: 'Terraza', position: 5 },
    })
  })

  it('cambiar de sector sin elegir mesa borra la que tenía', () => {
    expect(
      seatChange(
        { sectorId: 'terraza', label: '' },
        { table_label: '12', area_id: 'salon' },
        CERRO,
      ),
    ).toEqual({ tableLabel: null, area: { id: 'terraza', name: 'Terraza', position: 5 } })
  })

  it('donde mandan las plantas no guarda sector', () => {
    expect(
      seatChange({ sectorId: 'salon', label: '12' }, r, { ...CERRO, savesSector: false }),
    ).toEqual({ tableLabel: '12' })
  })
})

describe('lo que dice la pantalla', () => {
  it('el botón', () => {
    expect(seatSummary(2, { sectorId: 'terraza', label: '71' }, 'Terraza')).toBe('2 en mesa 71')
    expect(seatSummary(8, { sectorId: 'salon', label: '12+13' }, 'Salón')).toBe('8 en mesas 12+13')
    expect(seatSummary(2, { sectorId: 'terraza', label: '' }, 'Terraza')).toBe('2 en Terraza')
    expect(seatSummary(1, { sectorId: null, label: '' }, null)).toBe('1 persona')
  })

  it('una mesa que no está en el plano se muestra escrita a mano', () => {
    expect(hasUnknownTable(CERRO.sectors, 'Barra')).toBe(true)
    expect(hasUnknownTable(CERRO.sectors, '12+13')).toBe(false)
    expect(hasUnknownTable(CERRO.sectors, '')).toBe(false)
  })

  it('los lugares de lo elegido; con una de afuera del plano no se sabe', () => {
    expect(seatsOfLabel(CERRO.sectors, '12+13')).toBe(6)
    expect(seatsOfLabel(CERRO.sectors, '12+Barra')).toBe(0)
  })
})
