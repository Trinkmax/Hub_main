// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SectorPicker } from '@/app/(manager)/[tenantSlug]/reservas/_components/sector-picker'
import type { ReservationSector } from '@/lib/salon/sectors'

/**
 * «¿En qué sector?» del alta en el Cerro (SSR): los sectores del plano con su gente en el servicio contra sus lugares,
 * «A definir», y lo que oye el lector de pantalla.
 */

const SECTORS: ReservationSector[] = [
  { id: 'patio', name: 'Patio', position: 3, seats: 68, tables: 22, reservable: true },
  { id: 'terraza', name: 'Terraza', position: 5, seats: 20, tables: 6, reservable: true },
  { id: 'cava', name: 'Cava', position: 7, seats: 0, tables: 0, reservable: true },
]

function render(props: Partial<Parameters<typeof SectorPicker>[0]> = {}): string {
  return renderToString(
    createElement(SectorPicker, {
      sectors: SECTORS,
      value: null,
      onChange: () => {},
      others: { patio: 34, terraza: 12 },
      guests: 6,
      segmentLabel: 'la cena',
      loading: false,
      ...props,
    }),
  )
}

describe('SectorPicker', () => {
  it('cada sector con su gente en el servicio contra sus lugares, y «A definir» elegido', () => {
    const html = render()
    expect(html).toContain('¿En qué sector?')
    expect(html).toContain('Patio')
    expect(html).toContain('34 de 68')
    expect(html).toContain('12 de 20')
    expect(html).toContain('A definir')
    // Un sector sin mesas en el plano no tiene contra qué medir.
    expect(html).toContain('Sin mesas en el plano')
    expect(html).toContain('aria-label="Terraza: 12 personas de 20 lugares en la cena"')
    // «A definir» es el elegido (radio marcado).
    expect(html).toMatch(/checked="" value=""/)
  })

  it('el sector elegido suma esta reserva', () => {
    const html = render({ value: 'terraza' })
    expect(html).toContain('18 de 20')
    expect(html).toContain('aria-label="Terraza: 18 personas de 20 lugares en la cena"')
  })

  it('si se pasa, lo dice y no frena', () => {
    const html = render({ value: 'terraza', guests: 12 })
    expect(html).toContain('24 de 20')
    expect(html).toContain('4 de más')
    expect(html).toContain('Si se pasa, avisa y se guarda igual.')
  })

  it('mientras llega el cupo del día, sin números (esqueleto) pero se puede elegir igual', () => {
    const html = render({ others: null, loading: true, segmentLabel: null })
    expect(html).not.toContain('de 68')
    expect(html).toContain('type="radio"')
    expect(html).toContain('aria-label="Terraza: 20 lugares"')
  })

  it('si el cupo del día falló, los lugares del plano', () => {
    const html = render({ others: null, loading: false, segmentLabel: null })
    expect(html).toContain('68 lugares')
  })
})
