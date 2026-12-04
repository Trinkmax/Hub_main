import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Las funciones de la pestaña Funciones y la que se va a tocar al guardar un cupo. Lo que se
 * fija: solo las de películas del bar, sin las privadas ni las que ya empezaron, con lo
 * reservado y lo que se está pagando por separado, todo filtrado por el bar y, si se pide, por
 * la sucursal que se mira.
 */

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  tenants: [] as Row[],
  films: [] as Row[],
  events: [] as Row[],
  seats: [] as Row[],
  tenantFilters: [] as Array<[string, unknown]>,
}))

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const filters: Array<[string, string, unknown]> = []
      const rows = (): Row[] => {
        let out =
          table === 'event_experiences'
            ? db.films
            : table === 'scheduled_events'
              ? db.events
              : table === 'tenants'
                ? db.tenants
                : []
        for (const [op, column, value] of filters) {
          if (op === 'eq') out = out.filter((r) => r[column] === value)
          if (op === 'in') out = out.filter((r) => (value as unknown[]).includes(r[column]))
          if (op === 'gte') out = out.filter((r) => String(r[column]) >= String(value))
          if (op === 'neq') out = out.filter((r) => r[column] !== value)
        }
        // Como la consulta real: por fecha y hora.
        return [...out].sort((a, b) =>
          `${a.event_date} ${a.starts_at_local}`.localeCompare(
            `${b.event_date} ${b.starts_at_local}`,
          ),
        )
      }
      const chain = {
        select: () => chain,
        order: () => chain,
        limit: () => chain,
        neq: (column: string, value: unknown) => {
          filters.push(['neq', column, value])
          return chain
        },
        eq: (column: string, value: unknown) => {
          if (column === 'tenant_id') db.tenantFilters.push([table, value])
          filters.push(['eq', column, value])
          return chain
        },
        in: (column: string, value: unknown) => {
          filters.push(['in', column, value])
          return chain
        },
        gte: (column: string, value: unknown) => {
          filters.push(['gte', column, value])
          return chain
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        // biome-ignore lint/suspicious/noThenProperty: imita el query builder de supabase-js
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(resolve, reject),
      }
      return chain
    },
    rpc: async (_name: string, args: { p_tenant_id: string; p_event_ids: string[] }) => ({
      data: db.seats.filter((s) => args.p_event_ids.includes(String(s.scheduled_event_id))),
      error: null,
    }),
  }),
}))

import {
  countFunctionsElsewhere,
  getCapacityFunction,
  getPublicCatalog,
  getPublicExperience,
  listCapacityFunctions,
} from '@/lib/ticketing/queries'

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const ALTA = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
const CERRO = 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2'

const event = (n: number, template: string, date: string, extra: Row = {}): Row => ({
  id: id(n),
  tenant_id: T,
  template_id: template,
  event_date: date,
  starts_at_local: '21:00:00',
  capacity: 54,
  private_group: false,
  branch_id: ALTA,
  ...extra,
})

beforeEach(() => {
  vi.useFakeTimers()
  // Miércoles 11/11/2026, 18:30 en Córdoba.
  vi.setSystemTime(new Date('2026-11-11T21:30:00.000Z'))
  db.films = [
    {
      id: 'cora',
      tenant_id: T,
      template_id: 'tpl-cora',
      slug: 'coraline',
      title: 'Coraline',
      accent_hex: '#2f4f7f',
      published: true,
      listed: true,
    },
    {
      id: 'chi',
      tenant_id: T,
      template_id: 'tpl-chi',
      slug: 'chihiro',
      title: 'El viaje de Chihiro',
      accent_hex: null,
      published: false,
      listed: true,
    },
    {
      id: 'otro',
      tenant_id: OTHER,
      template_id: 'tpl-otro',
      slug: 'otro',
      title: 'De otro bar',
      accent_hex: null,
      published: true,
      listed: true,
    },
  ]
  db.events = [
    event(1, 'tpl-cora', '2026-11-15'),
    event(2, 'tpl-chi', '2026-11-16', { capacity: 100, branch_id: CERRO }),
    // Hoy a las 18:00: ya empezó.
    event(3, 'tpl-cora', '2026-11-11', { starts_at_local: '18:00:00' }),
    // Hoy a las 21:00: todavía no.
    event(4, 'tpl-cora', '2026-11-11'),
    // Un grupo privado de la película.
    event(5, 'tpl-cora', '2026-11-20', { private_group: true }),
    // Un evento del calendario que no es una película (Sushi libre).
    event(6, 'tpl-sushi', '2026-11-18', { capacity: 120 }),
    // Ya pasó.
    event(7, 'tpl-cora', '2026-11-01'),
    // De otro bar.
    event(8, 'tpl-otro', '2026-11-15', { tenant_id: OTHER }),
  ]
  db.seats = [
    { scheduled_event_id: id(1), capacity: 54, taken: 46, held: 2 },
    { scheduled_event_id: id(2), capacity: 100, taken: 12, held: 0 },
    { scheduled_event_id: id(4), capacity: 54, taken: 56, held: 0 },
  ]
  db.tenantFilters = []
  db.tenants = [
    { id: T, slug: 'bar', name: 'Bar', logo_url: null, timezone: 'America/Argentina/Cordoba' },
  ]
})

afterEach(() => {
  vi.useRealTimers()
})

describe('listCapacityFunctions', () => {
  it('las funciones de las películas del bar que vienen, con lo reservado y lo que se paga', async () => {
    const list = await listCapacityFunctions(T)
    expect(list.map((fn) => fn.eventId)).toEqual([id(4), id(1), id(2)])
    expect(list[1]).toEqual({
      eventId: id(1),
      date: '2026-11-15',
      time: '21:00',
      capacity: 54,
      reserved: 46,
      paying: 2,
      left: 6,
      slug: 'coraline',
      title: 'Coraline',
      accent: '#2f4f7f',
      published: true,
      paused: false,
      showLeft: false,
      branchId: ALTA,
    })
    // Con más reservas que cupo no quedan lugares negativos.
    expect(list[0]?.left).toBe(0)
    // La película apagada aparece (el cupo se puede dejar listo), con el color de siempre.
    expect(list[2]).toMatchObject({
      published: false,
      accent: '#c0573e',
      capacity: 100,
      branchId: CERRO,
    })
    expect(db.tenantFilters.every(([, tenant]) => tenant === T)).toBe(true)
  })

  it('la que tiene la venta frenada lo dice; las demás, no', async () => {
    db.events = db.events.map((e) => (e.id === id(2) ? { ...e, online_sales_paused: true } : e))
    const list = await listCapacityFunctions(T)
    expect(list.map((fn) => [fn.eventId, fn.paused])).toEqual([
      [id(4), false],
      [id(1), false],
      [id(2), true],
    ])
    // Una base que todavía no tiene la columna (o la trae vacía) no frena nada.
    db.events = db.events.map((e) => ({ ...e, online_sales_paused: null }))
    expect((await listCapacityFunctions(T)).some((fn) => fn.paused)).toBe(false)
  })

  it('la que tiene «Avisar» prendido lo dice (30/11/2026); vacío es apagado', async () => {
    db.events = db.events.map((e) => (e.id === id(1) ? { ...e, online_show_left: true } : e))
    expect((await listCapacityFunctions(T)).map((fn) => [fn.eventId, fn.showLeft])).toEqual([
      [id(4), false],
      [id(1), true],
      [id(2), false],
    ])
    db.events = db.events.map((e) => ({ ...e, online_show_left: null }))
    expect((await listCapacityFunctions(T)).some((fn) => fn.showLeft)).toBe(false)
  })

  it('mirando una sucursal, solo sus funciones (el cupo nunca se suma entre dos)', async () => {
    expect((await listCapacityFunctions(T, { ids: [CERRO] })).map((fn) => fn.eventId)).toEqual([
      id(2),
    ])
    expect((await listCapacityFunctions(T, { ids: [ALTA] })).map((fn) => fn.eventId)).toEqual([
      id(4),
      id(1),
    ])
    // «Todas» de un dueño: sin filtro.
    expect(await listCapacityFunctions(T, { ids: null })).toHaveLength(3)
    // Alguien sin sucursales no ve nada.
    expect(await listCapacityFunctions(T, { ids: [] })).toEqual([])
  })
})

describe('getCapacityFunction', () => {
  it('una función que viene: sus números y su sucursal', async () => {
    expect(await getCapacityFunction(T, id(1))).toEqual({
      capacity: 54,
      reserved: 46,
      paying: 2,
      paused: false,
      showLeft: false,
      branchId: ALTA,
    })
  })

  it('y si su venta está frenada', async () => {
    db.events = db.events.map((e) => (e.id === id(1) ? { ...e, online_sales_paused: true } : e))
    expect(await getCapacityFunction(T, id(1))).toMatchObject({ paused: true, capacity: 54 })
  })

  it('la que ya empezó, la privada, la que no es película o la de otro bar: no', async () => {
    expect(await getCapacityFunction(T, id(3))).toBeNull()
    expect(await getCapacityFunction(T, id(5))).toBeNull()
    expect(await getCapacityFunction(T, id(6))).toBeNull()
    expect(await getCapacityFunction(T, id(7))).toBeNull()
    expect(await getCapacityFunction(T, id(8))).toBeNull()
  })
})

/**
 * Lo que viaja a la cartelera (30/11/2026): una fecha frenada llega como agotada y sin su número
 * (ni la página ni el navegador saben que está frenada), y una con «Avisar» prendido llega con el
 * número real para decir «Quedan N».
 */
describe('getPublicCatalog — frenada y «Avisar»', () => {
  const coraline = async () => {
    const catalog = await getPublicCatalog('bar')
    return catalog?.experiences.find((e) => e.slug === 'coraline')?.functions ?? []
  }

  it('la frenada llega agotada, con 0 lugares y sin «Avisar»', async () => {
    db.events = db.events.map((e) =>
      e.id === id(1) ? { ...e, online_sales_paused: true, online_show_left: true } : e,
    )
    const fn = (await coraline()).find((f) => f.eventId === id(1))
    expect(fn).toMatchObject({ state: 'sold_out', left: 0 })
    expect(fn).not.toHaveProperty('showLeft')
    expect(JSON.stringify(await getPublicCatalog('bar'))).not.toContain('paused')
  })

  it('con «Avisar», el número real aunque no sean los últimos 10', async () => {
    db.seats = db.seats.map((s) =>
      s.scheduled_event_id === id(1) ? { ...s, taken: 41, held: 2 } : s,
    )
    expect((await coraline()).find((f) => f.eventId === id(1))).toMatchObject({
      state: 'available',
      left: 11,
    })
    db.events = db.events.map((e) => (e.id === id(1) ? { ...e, online_show_left: true } : e))
    expect((await coraline()).find((f) => f.eventId === id(1))).toMatchObject({
      state: 'last',
      left: 11,
      showLeft: true,
    })
  })

  it('con un número X configurado (online_show_left_cap), resta ventas y queda en un mínimo de 2 mientras haya cupo real', async () => {
    // 21 reservados + 8 configurados => online_show_left_cap = 29
    db.seats = db.seats.map((s) =>
      s.scheduled_event_id === id(1) ? { ...s, taken: 21, held: 0 } : s,
    )
    db.events = db.events.map((e) =>
      e.id === id(1) ? { ...e, online_show_left: true, online_show_left_cap: 29 } : e,
    )
    expect((await coraline()).find((f) => f.eventId === id(1))).toMatchObject({
      state: 'last',
      left: 33,
      showLeft: true,
      shownLeft: 8,
    })

    // Se venden 2 entradas (taken = 23): shownLeft baja a 6
    db.seats = db.seats.map((s) =>
      s.scheduled_event_id === id(1) ? { ...s, taken: 23, held: 0 } : s,
    )
    expect((await coraline()).find((f) => f.eventId === id(1))).toMatchObject({
      state: 'last',
      left: 31,
      showLeft: true,
      shownLeft: 6,
    })

    // Se venden 10 entradas más (taken = 33, realLeft = 21): queda en el piso mínimo de 2 y sigue vendiendo
    db.seats = db.seats.map((s) =>
      s.scheduled_event_id === id(1) ? { ...s, taken: 33, held: 0 } : s,
    )
    expect((await coraline()).find((f) => f.eventId === id(1))).toMatchObject({
      state: 'last',
      left: 21,
      showLeft: true,
      shownLeft: 2,
    })
  })
})

/**
 * Mirando el Cerro, «sin fechas» se leía como que las películas no tenían ninguna, y estaban todas en Alta Córdoba
 * (reunión con Nacho Badra, 02/12/2026).
 */
describe('countFunctionsElsewhere', () => {
  it('cuántas hay en las otras sucursales, por sucursal', async () => {
    expect(await countFunctionsElsewhere(T, { ids: [CERRO] })).toEqual([
      { branchId: ALTA, count: 2 },
    ])
    expect(await countFunctionsElsewhere(T, { ids: [ALTA] })).toEqual([
      { branchId: CERRO, count: 1 },
    ])
  })

  it('mirando todas no hay «otras»', async () => {
    expect(await countFunctionsElsewhere(T, { ids: null })).toEqual([])
  })
})

/** Un evento que se vende con su link (Noche Coreana): se compra igual, pero no está en la cartelera. */
describe('lo que no va en la cartelera', () => {
  beforeEach(() => {
    db.films = [
      ...db.films,
      {
        id: 'sushi',
        tenant_id: T,
        template_id: 'tpl-sushi',
        slug: 'sushi-libre',
        title: 'Sushi libre',
        accent_hex: null,
        published: true,
        listed: false,
      },
    ]
  })

  it('no aparece en la cartelera, ni en la vista previa del dueño', async () => {
    const slugs = async (includeUnpublished: boolean) =>
      (await getPublicCatalog('bar', { includeUnpublished }))?.experiences.map((e) => e.slug)
    expect(await slugs(false)).toEqual(['coraline'])
    expect(await slugs(true)).toEqual(['coraline', 'chihiro'])
  })

  it('con su link se abre y trae sus fechas', async () => {
    const page = await getPublicExperience('bar', 'sushi-libre')
    expect(page?.experience).toMatchObject({ title: 'Sushi libre', listed: false })
    expect(page?.experience.functions.map((fn) => fn.eventId)).toEqual([id(6)])
  })

  it('no sale en «También en cartelera» de una película', async () => {
    const page = await getPublicExperience('bar', 'coraline')
    expect(page?.others.map((other) => other.slug)).toEqual([])
  })

  it('su cupo se maneja igual que el de las películas', async () => {
    expect((await listCapacityFunctions(T)).map((fn) => fn.slug)).toContain('sushi-libre')
  })
})
