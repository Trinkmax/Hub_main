import { describe, expect, it } from 'vitest'
import { arrivalSuggestions } from '@/lib/pos/floor/arrivals'
import { serviceMinutesOf } from '@/lib/pos/table-state'
import type { FloorReservation } from '@/lib/pos/types'

/**
 * «¿Son ellos?» al abrir una mesa libre: la reserva de esa mesa, y después las que llegan sin mesa, primero las del
 * sector de la mesa (la reservista ya dijo dónde se sientan; pedido de Nacho del 30/11/2026).
 */

function reservation(p: Partial<FloorReservation> & { id: string }): FloorReservation {
  return {
    time: '21:00',
    name: p.id,
    guests: 4,
    status: 'pending',
    table_label: null,
    deposit_cents: 0,
    kind: 'normal',
    comments: null,
    alerts: [],
    customer_id: null,
    event: null,
    area_id: null,
    ...p,
  }
}

const NOW = serviceMinutesOf('20:50') ?? 0
const TERRAZA_92 = { label: '92', areaId: 'terraza' }

describe('arrivalSuggestions', () => {
  it('la reserva de esta mesa va primero, aunque sea de otro sector', () => {
    const list = arrivalSuggestions(
      TERRAZA_92,
      [
        reservation({ id: 'patio', area_id: 'terraza', time: '20:55' }),
        reservation({ id: 'mia', table_label: '92+93', area_id: 'patio', time: '21:30' }),
      ],
      NOW,
    )
    expect(list.map((s) => s.r.id)).toEqual(['mia', 'patio'])
    expect(list[0]?.mine).toBe(true)
  })

  it('las del sector de la mesa antes que las de otro, aunque lleguen más tarde', () => {
    const list = arrivalSuggestions(
      TERRAZA_92,
      [
        reservation({ id: 'patio-ya', area_id: 'patio', time: '20:50' }),
        reservation({ id: 'sin-sector', time: '20:52' }),
        reservation({ id: 'terraza-21', area_id: 'terraza', time: '21:15' }),
      ],
      NOW,
    )
    expect(list.map((s) => s.r.id)).toEqual(['terraza-21', 'patio-ya', 'sin-sector'])
    expect(list[0]?.sameSector).toBe(true)
    expect(list[1]?.sameSector).toBe(false)
  })

  it('dentro del mismo sector, las que ya llegaron primero y después por cercanía', () => {
    const list = arrivalSuggestions(
      TERRAZA_92,
      [
        reservation({ id: 'lejos', area_id: 'terraza', time: '21:40' }),
        reservation({ id: 'cerca', area_id: 'terraza', time: '20:55' }),
        reservation({ id: 'llego', area_id: 'terraza', time: '21:30', status: 'arrived' }),
      ],
      NOW,
    )
    expect(list.map((s) => s.r.id)).toEqual(['llego', 'cerca', 'lejos'])
  })

  it('una reserva con otra mesa no se ofrece; una muy lejos en el tiempo, tampoco', () => {
    const list = arrivalSuggestions(
      TERRAZA_92,
      [
        reservation({ id: 'otra-mesa', table_label: '95', area_id: 'terraza' }),
        reservation({ id: 'tarde', area_id: 'terraza', time: '23:30' }),
        reservation({ id: 'temprano', area_id: 'terraza', time: '18:30' }),
        reservation({ id: 'ok', area_id: 'terraza', time: '21:00' }),
      ],
      NOW,
    )
    expect(list.map((s) => s.r.id)).toEqual(['ok'])
  })

  it('una mesa sin sector (o reservas sin sector) se ordena como antes', () => {
    const list = arrivalSuggestions(
      { label: '7' },
      [
        reservation({ id: 'b', time: '21:20' }),
        reservation({ id: 'a', time: '20:55', area_id: 'patio' }),
      ],
      NOW,
    )
    expect(list.map((s) => s.r.id)).toEqual(['a', 'b'])
    expect(list.every((s) => !s.sameSector)).toBe(true)
  })

  it('a lo sumo cuatro', () => {
    const many = Array.from({ length: 7 }, (_, i) =>
      reservation({ id: `r${i}`, area_id: 'terraza', time: '21:00' }),
    )
    expect(arrivalSuggestions(TERRAZA_92, many, NOW)).toHaveLength(4)
  })
})
