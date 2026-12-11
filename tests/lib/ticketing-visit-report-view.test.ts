import { describe, expect, it } from 'vitest'
import {
  agoLabel,
  apportion,
  buildFunnel,
  buildMosaic,
  buildPixelView,
  parsePeriod,
  percent,
  periodRange,
  type VisitReportRaw,
} from '@/lib/ticketing/visit-report-view'

/**
 * Marketing › Píxel como se lee. Lo que se fija: el período en el reloj del bar; «de cada 100» nunca pasa de 100; el mosaico
 * reparte las visitas sin perder ninguna parte (las compras siempre se ven); el paso donde se va la mayoría; y lo que no se
 * midió no se muestra como cero.
 */

const TZ = 'America/Argentina/Cordoba'
// Viernes 11/12/2026, 12:00 en Córdoba (15:00 UTC).
const NOW = new Date('2026-12-11T15:00:00Z')

const RAW: VisitReportRaw = {
  first_at: '2026-12-01T03:00:00Z',
  last_at: '2026-12-11T14:57:00Z',
  visits: 1000,
  content: 450,
  checkout: 110,
  mobile: 920,
  orders: 35,
  tickets: 81,
  value_cents: 364_500_000,
  channels: [
    {
      channel: 'direct',
      visits: 300,
      content: 100,
      checkout: 20,
      orders: 5,
      tickets: 10,
      value_cents: 45_000_000,
    },
    {
      channel: 'meta',
      visits: 500,
      content: 250,
      checkout: 60,
      orders: 20,
      tickets: 46,
      value_cents: 207_000_000,
    },
    {
      channel: 'pages',
      visits: 200,
      content: 100,
      checkout: 30,
      orders: 10,
      tickets: 25,
      value_cents: 112_500_000,
    },
  ],
  campaigns: [
    {
      channel: 'meta',
      campaign: null,
      ad: 'link_in_bio',
      visits: 80,
      checkout: 9,
      orders: 3,
      tickets: 6,
      value_cents: 27_000_000,
    },
  ],
  experiences: [
    {
      experience_id: 'e-grinch',
      content: 200,
      checkout: 40,
      orders: 12,
      tickets: 30,
      value_cents: 135_000_000,
    },
    {
      experience_id: 'e-coraline',
      content: 300,
      checkout: 70,
      orders: 23,
      tickets: 51,
      value_cents: 229_500_000,
    },
    { experience_id: 'e-borrada', content: 5, checkout: 0, orders: 0, tickets: 0, value_cents: 0 },
  ],
  landings: [
    { landing_page_id: 'l-1', visits: 200, orders: 10, tickets: 25, value_cents: 112_500_000 },
  ],
  days: [
    { day: '2026-12-10', visits: 400, orders: 15, tickets: 35 },
    { day: '2026-12-11', visits: 600, orders: 20, tickets: 46 },
  ],
}

const META = {
  experiences: [
    { id: 'e-grinch', slug: 'el-grinch', title: 'El Grinch', posterUrl: null, accent: '#2f7f4f' },
    {
      id: 'e-coraline',
      slug: 'coraline',
      title: 'Coraline',
      posterUrl: 'https://x.test/c.jpg',
      accent: null,
    },
  ],
  landings: [{ id: 'l-1', slug: 'noche-coreana', title: 'Noche Coreana' }],
}

describe('el período', () => {
  it('arranca a la medianoche del bar y llega hasta ahora', () => {
    const week = periodRange('semana', NOW, TZ)
    expect(week.from.toISOString()).toBe('2026-12-05T03:00:00.000Z')
    expect(week.days).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
    ])
    expect(week.to.getTime()).toBeGreaterThan(NOW.getTime())
    const today = periodRange('hoy', NOW, TZ)
    expect(today.from.toISOString()).toBe('2026-12-11T03:00:00.000Z')
    expect(today.days).toEqual(['2026-12-11'])
    expect(periodRange('mes', NOW, TZ).days).toHaveLength(30)
  })

  it('a la madrugada, «hoy» sigue siendo el día del bar, no el de Londres', () => {
    // 01:30 del 12/12 en Córdoba = 04:30 UTC.
    const late = new Date('2026-12-12T04:30:00Z')
    expect(periodRange('hoy', late, TZ).days).toEqual(['2026-12-12'])
  })

  it('un período raro es la semana', () => {
    expect(parsePeriod('mes')).toBe('mes')
    expect(parsePeriod('año')).toBe('semana')
    expect(parsePeriod(undefined)).toBe('semana')
  })
})

describe('los números', () => {
  it('«de cada 100»: un decimal abajo de 10, entero arriba, nunca más de 100', () => {
    expect(percent(35, 1000)).toBe('3,5')
    expect(percent(3, 100)).toBe('3')
    expect(percent(450, 1000)).toBe('45')
    expect(percent(5, 3)).toBe('100')
    expect(percent(1, 5000)).toBe('0,1')
    expect(percent(0, 10)).toBe('0')
    expect(percent(3, 0)).toBeNull()
  })

  it('hace cuánto', () => {
    expect(agoLabel('2026-12-11T14:59:40Z', NOW, TZ)).toBe('recién')
    expect(agoLabel('2026-12-11T14:57:00Z', NOW, TZ)).toBe('hace 3 minutos')
    expect(agoLabel('2026-12-11T13:00:00Z', NOW, TZ)).toBe('hace 2 horas')
    expect(agoLabel('2026-12-09T22:15:00Z', NOW, TZ)).toBe('el miércoles 09/12 a las 19:15')
    expect(agoLabel(null, NOW, TZ)).toBeNull()
  })
})

describe('el mosaico', () => {
  it('una visita, un cuadradito, de lo más lejos a lo más cerca', () => {
    const mosaic = buildMosaic({ visits: 10, content: 6, checkout: 3, orders: 1 })
    expect(mosaic.unit).toBe(1)
    expect(mosaic.cells).toEqual([
      'bought',
      'started',
      'started',
      'looked',
      'looked',
      'looked',
      'only',
      'only',
      'only',
      'only',
    ])
    expect(mosaic.stages.map((stage) => stage.value)).toEqual([1, 2, 3, 4])
  })

  it('con muchas, cada cuadradito vale varias y las compras no desaparecen', () => {
    const mosaic = buildMosaic({ visits: 4000, content: 1800, checkout: 300, orders: 2 })
    expect(mosaic.unit).toBe(10)
    expect(mosaic.cells).toHaveLength(400)
    expect(mosaic.cells.filter((cell) => cell === 'bought')).toHaveLength(1)
    // La leyenda dice los números de verdad.
    expect(mosaic.stages.map((stage) => stage.value)).toEqual([2, 298, 1500, 2200])
  })

  it('una compra de una visita de ayer no hace que haya más compras que visitas', () => {
    const mosaic = buildMosaic({ visits: 2, content: 0, checkout: 0, orders: 3 })
    expect(mosaic.cells).toEqual(['bought', 'bought'])
  })

  it('reparte sin que sobre ni falte', () => {
    expect(apportion([3, 7, 0, 990], 10)).toEqual([1, 1, 0, 98])
    expect(apportion([250, 250, 250, 250], 10)).toEqual([25, 25, 25, 25])
    // Si no alcanzan los cuadraditos, cada parte que existe igual se ve: mejor uno de más que una compra escondida.
    expect(apportion([5, 5, 5, 5], 10)).toEqual([1, 1, 1, 1])
  })
})

describe('dónde se quedan', () => {
  it('cuántos siguieron en cada paso y dónde se va la mayoría', () => {
    const { steps, worstHint } = buildFunnel({
      visits: 1000,
      content: 450,
      checkout: 110,
      orders: 35,
    })
    expect(
      steps.map((step) => [step.key, step.value, step.keptPct, step.lost, step.worst]),
    ).toEqual([
      ['visits', 1000, null, 0, false],
      ['content', 450, '45', 550, false],
      ['checkout', 110, '24', 340, true],
      ['orders', 35, '32', 75, false],
    ])
    expect(worstHint).toContain('Abren la función y no empiezan a comprar')
  })

  it('con muy poca gente no señala nada', () => {
    const { steps, worstHint } = buildFunnel({ visits: 3, content: 1, checkout: 0, orders: 0 })
    expect(steps.some((step) => step.worst)).toBe(false)
    expect(worstHint).toBeNull()
  })
})

describe('la pantalla', () => {
  const range = periodRange('semana', NOW, TZ)
  const view = buildPixelView({ raw: RAW, period: 'semana', range, now: NOW, tz: TZ, ...META })

  it('el número y la oración', () => {
    expect(view.orders).toBe(35)
    expect(view.per100).toBe('3,5')
    expect(view.sentence).toBe(
      'De 1.000 visitas a la cartelera, 35 terminaron en una compra: 3,5 de cada 100. Suman $\u00a03.645.000 en entradas.',
    )
    expect(view.mobilePct).toBe('92')
    expect(view.last).toBe('hace 3 minutos')
    // Se mide desde antes de la semana: no hay «desde».
    expect(view.since).toBeNull()
  })

  it('los orígenes, de más a menos visitas, con sus campañas y sus páginas', () => {
    expect(view.channels.map((row) => [row.channel, row.visits, row.per100])).toEqual([
      ['meta', 500, '4'],
      ['direct', 300, '1,7'],
      ['pages', 200, '5'],
    ])
    expect(view.channels[0]?.details).toEqual([
      expect.objectContaining({ label: 'Link de la bio', visits: 80, orders: 3 }),
    ])
    expect(view.channels[2]?.details).toEqual([
      expect.objectContaining({ label: 'Noche Coreana', sublabel: 'noche-coreana', orders: 10 }),
    ])
    expect(view.adsTagged).toBe(false)
    expect(view.metaUntagged).toBe(500)
  })

  it('las películas, de las más miradas a las menos, sin las que ya no existen', () => {
    expect(view.experiences.map((row) => [row.title, row.content, row.per100])).toEqual([
      ['Coraline', 300, '7,7'],
      ['El Grinch', 200, '6'],
    ])
  })

  it('día por día, con los días sin visitas en cero', () => {
    expect(view.days).toHaveLength(7)
    expect(view.days.at(-1)).toMatchObject({
      day: '2026-12-11',
      visits: 600,
      orders: 20,
      today: true,
    })
    expect(view.days[0]).toMatchObject({ day: '2026-12-05', visits: 0, orders: 0, today: false })
  })

  it('si se empezó a medir en el medio del período, lo dice', () => {
    const fresh = buildPixelView({
      raw: { ...RAW, first_at: '2026-12-11T14:40:00Z' },
      period: 'semana',
      range,
      now: NOW,
      tz: TZ,
      ...META,
    })
    expect(fresh.since).toBe('desde el viernes 11/12 a las 11:40')
  })

  it('sin nada medido nunca, es el estado vacío; sin visitas en el período, la oración lo dice', () => {
    const none: VisitReportRaw = {
      ...RAW,
      first_at: null,
      last_at: null,
      visits: 0,
      content: 0,
      checkout: 0,
      mobile: 0,
      orders: 0,
      tickets: 0,
      value_cents: 0,
      channels: [],
      campaigns: [],
      experiences: [],
      landings: [],
      days: [],
    }
    const empty = buildPixelView({ raw: none, period: 'hoy', range, now: NOW, tz: TZ, ...META })
    expect(empty.empty).toBe(true)
    const quiet = buildPixelView({
      raw: { ...none, first_at: '2026-12-01T03:00:00Z' },
      period: 'hoy',
      range: periodRange('hoy', NOW, TZ),
      now: NOW,
      tz: TZ,
      ...META,
    })
    expect(quiet.empty).toBe(false)
    expect(quiet.sentence).toBe('Nadie entró a la cartelera hoy.')
    expect(quiet.per100).toBeNull()
  })
})
