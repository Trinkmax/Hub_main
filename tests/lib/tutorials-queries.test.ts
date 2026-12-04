import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Lo que se le manda a cada uno. La base ya decide qué tutoriales lee cada persona (tests/rls/tutorials.test.ts); acá se fija
 * lo que suma la app: con «Ver como» la sesión es la del dueño, así que el rol que se mira se filtra acá; en el salón no
 * van los apagados; y lo de administrar es solo de un dueño, en el panel.
 */

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ME = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const JOEL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const MOZO = '11111111-1111-4111-8111-111111111111'
const COCINA = '22222222-2222-4222-8222-222222222222'
const BARRA = '33333333-3333-4333-8333-333333333333'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  tutorials: [] as Row[],
  views: [] as Row[],
  viewsError: null as unknown,
  ranges: [] as Array<[number, number]>,
  filters: [] as Array<[string, string, unknown]>,
  rolesOk: true,
  membersOk: true,
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      let range: [number, number] | null = null
      const chain = {
        select: () => chain,
        order: () => chain,
        eq: (column: string, value: unknown) => {
          db.filters.push([table, column, value])
          return chain
        },
        range: (from: number, to: number) => {
          range = [from, to]
          db.ranges.push(range)
          return chain
        },
        // biome-ignore lint/suspicious/noThenProperty: imita el query builder de supabase-js
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
          const rows = table === 'tutorials' ? db.tutorials : db.views
          const error = table === 'tutorial_views' ? db.viewsError : null
          const data = error ? null : range ? rows.slice(range[0], range[1] + 1) : rows
          return Promise.resolve({ data, error }).then(resolve, reject)
        },
      }
      return chain
    },
  }),
}))

vi.mock('@/lib/tenant/team-roles-queries', () => ({
  listTeamRoles: vi.fn(async () => ({
    ok: db.rolesOk,
    roles: [
      { id: MOZO, base: 'waiter', builtin: true, name: 'Mozo', color: '#3d6ea8' },
      { id: COCINA, base: 'kitchen', builtin: true, name: 'Cocina', color: '#9a3f38' },
      { id: BARRA, base: 'waiter', builtin: false, name: 'Barra', color: '#2f5d50' },
    ],
  })),
  listTeamMembers: vi.fn(async () => ({
    ok: db.membersOk,
    members: [
      { userId: ME, name: 'Nacho', role: 'owner', roleIds: null },
      { userId: JOEL, name: 'Joel', role: 'waiter', roleIds: null },
      { userId: 'flor', name: 'Flor', role: 'kitchen', roleIds: [COCINA, BARRA] },
      { userId: 'silvia', name: 'Silvia', role: 'accountant', roleIds: null },
    ],
  })),
}))

import { loadTutorials } from '@/lib/tutorials/queries'

const row = (id: string, over: Row = {}): Row => ({
  id,
  title: id,
  description: null,
  video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  section: 'salon',
  for_everyone: false,
  role_ids: [],
  position: 1,
  published: true,
  created_at: '2026-12-04T12:00:00Z',
  ...over,
})

const seenRow = (tutorial: string, user: string, finished: string | null): Row => ({
  tutorial_id: tutorial,
  user_id: user,
  last_seen_at: '2026-12-04T10:00:00Z',
  finished_at: finished,
})

const access = (role: string, viewAs: { role: string; key: string } | null = null) =>
  ({
    tenant: { id: TENANT, slug: 'bar' },
    role,
    viewAs: viewAs ? { ...viewAs, name: '', permissions: [] } : null,
    user: { id: ME },
  }) as unknown as Parameters<typeof loadTutorials>[0]

const ids = (data: Awaited<ReturnType<typeof loadTutorials>>) => data.tutorials.map((t) => t.id)

beforeEach(() => {
  db.tutorials = [
    row('reservas', { section: 'reservas', for_everyone: true }),
    row('todos', { for_everyone: true, position: 2 }),
    row('mozos', { role_ids: [MOZO], position: 1 }),
    row('barra', { role_ids: [BARRA], position: 3 }),
    row('cocina', { role_ids: [COCINA], position: 4 }),
    row('dueños', { section: 'numeros' }),
    row('apagado', { for_everyone: true, published: false, position: 5 }),
  ]
  db.views = [
    seenRow('todos', ME, '2026-12-04T10:05:00Z'),
    seenRow('mozos', JOEL, '2026-12-04T11:05:00Z'),
    seenRow('todos', JOEL, null),
  ]
  db.viewsError = null
  db.ranges = []
  db.filters = []
  db.rolesOk = true
  db.membersOk = true
})

describe('un dueño en el panel', () => {
  it('ve todos, en el orden de la pantalla, con lo de administrar', async () => {
    const data = await loadTutorials(access('owner'), { manage: true })
    expect(ids(data)).toEqual([
      'mozos',
      'todos',
      'barra',
      'cocina',
      'apagado',
      'reservas',
      'dueños',
    ])
    expect(data.owner).toBe(true)
    expect(data.manage?.roles.map((r) => r.name)).toEqual(['Mozo', 'Cocina', 'Barra'])
    // Siempre del bar que se mira.
    expect(
      db.filters.every(([, column, value]) => column === 'tenant_id' && value === TENANT),
    ).toBe(true)
  })

  it('lo suyo es lo que vio él, no lo del equipo', async () => {
    const data = await loadTutorials(access('owner'), { manage: true })
    expect(Object.keys(data.seen)).toEqual(['todos'])
    expect(data.manage?.views).toHaveLength(3)
  })

  it('la gente, con sus roles (el de fábrica o los suyos) y sin la contadora', async () => {
    const people = (await loadTutorials(access('owner'), { manage: true })).manage?.people
    expect(people?.map((p) => [p.name, p.owner, p.roleIds])).toEqual([
      ['Nacho', true, []],
      ['Joel', false, [MOZO]],
      ['Flor', false, [COCINA, BARRA]],
    ])
  })

  it('un rol que se borró no cuenta: si era el único, hoy es de los dueños', async () => {
    db.tutorials = [row('huérfano', { role_ids: ['rol-borrado'] })]
    const data = await loadTutorials(access('owner'), { manage: true })
    expect(data.tutorials[0]?.roleIds).toEqual([])
  })

  it('sin los roles no se puede administrar: antes que sacarle el video a alguien, se reintenta', async () => {
    db.rolesOk = false
    await expect(loadTutorials(access('owner'), { manage: true })).rejects.toThrow()
  })

  it('si no se sabe quién los vio, no dice «nadie»', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    db.viewsError = { code: '500' }
    const data = await loadTutorials(access('owner'), { manage: true })
    expect(data.manage?.viewsOk).toBe(false)
    expect(ids(data)).toHaveLength(7)
    db.viewsError = null
    db.membersOk = false
    expect((await loadTutorials(access('owner'), { manage: true })).manage?.viewsOk).toBe(false)
    quiet.mockRestore()
  })

  it('con más de mil vistas las trae todas', async () => {
    db.views = Array.from({ length: 2300 }, (_, index) => seenRow(`t-${index}`, JOEL, null))
    const data = await loadTutorials(access('owner'), { manage: true })
    expect(data.manage?.views).toHaveLength(2300)
    expect(db.ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ])
  })
})

describe('el resto, y un dueño en el salón', () => {
  it('lo que manda la base, sin nada para administrar', async () => {
    // Lo que la base le devuelve a un mozo: lo suyo, publicado.
    db.tutorials = [row('todos', { for_everyone: true }), row('mozos', { role_ids: [MOZO] })]
    const data = await loadTutorials(access('waiter'), { manage: true })
    expect(ids(data)).toEqual(['todos', 'mozos'])
    expect(data).toMatchObject({ owner: false, manage: null })
  })

  it('en el salón un dueño no ve los apagados ni lo de cargarlos', async () => {
    const data = await loadTutorials(access('owner'))
    expect(ids(data)).not.toContain('apagado')
    expect(data).toMatchObject({ owner: true, manage: null })
  })

  it('si no se pudo leer lo que vio, los videos se ven igual', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    db.viewsError = { code: '500' }
    const data = await loadTutorials(access('waiter'))
    expect(data.seen).toEqual({})
    expect(data.tutorials.length).toBeGreaterThan(0)
    quiet.mockRestore()
  })
})

describe('«Ver como»: la sesión es la del dueño, se ve lo del rol', () => {
  it('como Mozo: los de todos y los de mozos, nada más', async () => {
    const data = await loadTutorials(access('waiter', { role: 'waiter', key: 'waiter' }), {
      manage: true,
    })
    expect(ids(data)).toEqual(['mozos', 'todos', 'reservas'])
    // Como lo ve alguien que recién entra: sin nada visto, y sin administrar.
    expect(data).toMatchObject({ seen: {}, owner: false, manage: null })
    // Ni pregunta quién vio qué: eso es del dueño.
    expect(db.filters.map(([table]) => table)).not.toContain('tutorial_views')
  })

  it('como un rol que armó el bar, o uno de fábrica elegido por su id', async () => {
    const as = (key: string) => loadTutorials(access('waiter', { role: 'waiter', key }))
    expect(ids(await as(BARRA))).toEqual(['todos', 'barra', 'reservas'])
    expect(ids(await as(MOZO))).toEqual(['mozos', 'todos', 'reservas'])
  })

  it('como un rol que ya no existe: solo los de todos', async () => {
    const gone = '99999999-9999-4999-8999-999999999999'
    expect(ids(await loadTutorials(access('waiter', { role: 'waiter', key: gone })))).toEqual([
      'todos',
      'reservas',
    ])
  })
})

describe('lo que llega raro', () => {
  it('un link que no se entiende se saltea; un tema nuevo cae en «Para empezar»', async () => {
    db.tutorials = [
      row('roto', { video_url: 'https://example.com/video' }),
      row('tema-nuevo', { section: 'algo_nuevo', for_everyone: true }),
      row('parado', { video_url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ' }),
    ]
    const data = await loadTutorials(access('waiter'))
    expect(data.tutorials.map((t) => [t.id, t.section, t.vertical])).toEqual([
      ['tema-nuevo', 'general', false],
      ['parado', 'salon', true],
    ])
  })
})
