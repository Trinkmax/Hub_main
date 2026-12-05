// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SeatPicker } from '@/components/reservations/seat-picker'
import type { SeatDraft, SeatingPlan, SeatingTable } from '@/lib/salon/seating'

const table = (label: string, over: Partial<SeatingTable> = {}): SeatingTable => ({
  label,
  seats: 2,
  open: false,
  openReservationId: null,
  freedAt: null,
  ...over,
})

const PLAN: SeatingPlan = {
  savesSector: true,
  sectors: [
    { id: 'barra', name: 'Barra', position: 0, tables: [table('20')] },
    {
      id: 'terraza',
      name: 'Terraza',
      position: 1,
      tables: [table('70'), table('71'), table('72', { open: true })],
    },
  ],
}

const render = (plan: SeatingPlan | null | undefined, value: SeatDraft, guests = 2) =>
  renderToString(
    createElement(SeatPicker, {
      plan,
      value,
      onChange: vi.fn(),
      reservations: [],
      reservationId: 'r',
      guests,
    }),
  ).replace(/<!-- -->/g, '')

describe('SeatPicker', () => {
  it('antes de elegir sector: todos los del plano con sus mesas libres, y ninguna mesa', () => {
    const html = render(PLAN, { sectorId: null, label: '' })
    expect(html).toContain('aria-label="Barra, 1 mesa libre"')
    expect(html).toContain('aria-label="Terraza, 2 mesas libres"')
    expect(html).not.toContain('aria-label="Mesa 70')
  })

  it('con el sector elegido: solo sus mesas libres; las ocupadas, detrás de un toque', () => {
    const html = render(PLAN, { sectorId: 'terraza', label: '' })
    expect(html).toContain('Mesas libres en Terraza')
    expect(html).toContain('aria-label="Mesa 70, 2 lugares"')
    expect(html).not.toContain('aria-label="Mesa 20')
    expect(html).not.toContain('aria-label="Mesa 72')
    expect(html).toContain('Ver 1 ocupada')
  })

  it('si la elegida se abrió mientras tanto, no desaparece: avisa', () => {
    const html = render(PLAN, { sectorId: 'terraza', label: '72' })
    expect(html).toContain('La 72 tiene la cuenta abierta.')
  })

  it('si ya tiene su cuenta abierta, no promete guardar en una ocupada', () => {
    const [barra, terraza] = PLAN.sectors
    const mine = {
      ...PLAN,
      sectors: [
        { ...barra, tables: [table('20', { open: true, openReservationId: 'r' })] },
        terraza,
      ],
    } as SeatingPlan
    const html = render(mine, { sectorId: 'terraza', label: '72' })
    expect(html).toContain('Elegí otra, o cobrala o liberala primero.')
    expect(html).not.toContain('Se guarda igual')
  })

  it('un grupo más grande que la mesa: sugiere tocar las otras', () => {
    expect(render(PLAN, { sectorId: 'terraza', label: '70' }, 6)).toContain('para 2. Si juntan')
  })

  it('sin plano (o si no se pudo leer) queda el campo para escribirla', () => {
    for (const plan of [null, { savesSector: true, sectors: [] }]) {
      const html = render(plan, { sectorId: null, label: '12' })
      expect(html).toContain('¿A qué mesa van?')
      expect(html).toContain('value="12"')
    }
  })
})
