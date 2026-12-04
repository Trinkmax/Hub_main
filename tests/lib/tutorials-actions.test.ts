import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Lo que se escribe en Tutoriales. Lo que se fija:
 * - cargar, cambiar, ordenar, apagar y borrar es solo de un dueño (tampoco mirando como otro rol);
 * - «lo vi» lo marca cualquiera del equipo, menos la contadora, y con «Ver como» no escribe nada;
 * - se guarda el link escrito siempre igual, solo con roles que existen en ese bar, y al final de su tema;
 * - todo con el bar y el id, y queda en la auditoría;
 * - el nombre del video sale de YouTube y, si no contesta, se carga igual.
 */

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const VIDEO = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const OTHER = '0f8fad5b-d9cb-469f-a165-70867728950e'
const MOZO = '11111111-1111-4111-8111-111111111111'
const GONE_ROLE = '22222222-2222-4222-8222-222222222222'

type Write = {
  op: 'insert' | 'update' | 'delete'
  values: Record<string, unknown> | null
  filters: Array<[string, unknown]>
}

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  viewAs: null as unknown,
  session: true,
  writes: [] as Write[],
  reads: [] as Array<Array<[string, unknown]>>,
  /** Lo que devuelve la base al escribir. */
  written: { data: { id: 'x', title: 'Cobrar', video_url: 'https://y' }, error: null } as {
    data: unknown
    error: unknown
  },
  /** La fila que se está cambiando: su tema y su link. */
  current: null as { section: string; video_url: string } | null,
  /** El último lugar del tema. */
  last: null as { position: number } | null,
  rpc: { data: 1, error: null } as { data: unknown; error: unknown },
  rpcs: [] as Array<[string, Record<string, unknown>]>,
  rolesOk: true,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/tenant/team-roles-queries', () => ({
  listTeamRoles: vi.fn(async () => ({
    ok: state.rolesOk,
    roles: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Mozo' }],
  })),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.rpcs.push([name, args])
      return state.rpc
    },
    from: (table: string) => {
      if (table !== 'tutorials') throw new Error(`tabla ${table}`)
      const write = (op: Write['op'], values: Write['values']) => {
        const entry: Write = { op, values, filters: [] }
        state.writes.push(entry)
        const chain = {
          eq: (column: string, value: unknown) => {
            entry.filters.push([column, value])
            return chain
          },
          select: () => chain,
          single: async () => state.written,
          maybeSingle: async () => state.written,
        }
        return chain
      }
      return {
        insert: (values: Record<string, unknown>) => write('insert', values),
        update: (values: Record<string, unknown>) => write('update', values),
        delete: () => write('delete', null),
        select: (columns: string) => {
          const filters: Array<[string, unknown]> = []
          state.reads.push(filters)
          const chain = {
            eq: (column: string, value: unknown) => {
              filters.push([column, value])
              return chain
            },
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: columns === 'position' ? state.last : state.current,
              error: null,
            }),
          }
          return chain
        },
      }
    },
  }),
}))
vi.mock('@/lib/tenant', async (actual) => {
  const real = await actual<typeof import('@/lib/tenant')>()
  return {
    ...real,
    requireTenantAccess: vi.fn(async () => {
      if (!state.session) throw new real.UnauthenticatedError()
      return {
        tenant: { id: TENANT, name: 'Bar', slug: 'bar' },
        role: state.role,
        viewAs: state.viewAs,
        user: { id: USER },
      }
    }),
  }
})

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import {
  deleteTutorial,
  lookupTutorialVideo,
  markTutorialSeen,
  reorderTutorials,
  saveTutorial,
  setTutorialPublished,
} from '@/lib/tutorials/actions'
import type { TutorialFormInput } from '@/lib/tutorials/schemas'

const form = (over: Partial<TutorialFormInput> = {}): TutorialFormInput => ({
  link: 'https://youtu.be/dQw4w9WgXcQ?si=abc&t=95',
  title: 'Cómo cobrar una mesa',
  description: '',
  section: 'salon',
  audience: 'roles',
  roleIds: [MOZO],
  published: true,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  state.role = 'owner'
  state.viewAs = null
  state.session = true
  state.writes = []
  state.reads = []
  state.rpcs = []
  state.written = {
    data: { id: VIDEO, title: 'Cómo cobrar una mesa', video_url: 'https://www.youtube.com/x' },
    error: null,
  }
  state.current = null
  state.last = null
  state.rpc = { data: 1, error: null }
  state.rolesOk = true
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Todo lo que cambia la lista. */
const MANAGE: ReadonlyArray<[string, () => Promise<{ ok: boolean; message?: string }>]> = [
  ['cargar uno', () => saveTutorial('bar', null, form())],
  ['cambiarlo', () => saveTutorial('bar', VIDEO, form())],
  ['apagarlo', () => setTutorialPublished('bar', VIDEO, false)],
  ['borrarlo', () => deleteTutorial('bar', VIDEO)],
  ['ordenar', () => reorderTutorials('bar', [VIDEO, OTHER])],
  ['buscar el nombre', () => lookupTutorialVideo('bar', 'https://youtu.be/dQw4w9WgXcQ')],
]

describe('los maneja un dueño y nadie más', () => {
  for (const role of ['cashier', 'waiter', 'kitchen', 'host', 'editor', 'accountant']) {
    it(`${role}: no, y no se escribe nada`, async () => {
      state.role = role
      for (const [name, run] of MANAGE) {
        const result = await run()
        expect(result.ok, name).toBe(false)
        expect(result.message, name).toContain('dueño')
      }
      expect(state.writes).toEqual([])
      expect(state.rpcs).toEqual([])
      expect(logAudit).not.toHaveBeenCalled()
    })
  }

  it('con la sesión cerrada lo dice', async () => {
    state.session = false
    for (const [name, run] of [
      ...MANAGE,
      ['lo vi', () => markTutorialSeen('bar', VIDEO, true)],
    ] as typeof MANAGE) {
      expect((await run()).message, name).toContain('Se cerró tu sesión')
    }
    expect(state.writes).toEqual([])
  })
})

describe('cargar uno', () => {
  it('va al final de su tema, con el link escrito siempre igual y sin el minuto', async () => {
    state.last = { position: 4 }
    expect(await saveTutorial('bar', null, form())).toEqual({ ok: true, id: VIDEO })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]).toMatchObject({
      op: 'insert',
      values: {
        tenant_id: TENANT,
        title: 'Cómo cobrar una mesa',
        description: null,
        video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        section: 'salon',
        for_everyone: false,
        role_ids: [MOZO],
        published: true,
        position: 5,
        created_by: USER,
        updated_by: USER,
      },
    })
    // El último lugar se busca en ese bar y en ese tema.
    expect(state.reads).toEqual([
      [
        ['tenant_id', TENANT],
        ['section', 'salon'],
      ],
    ])
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'tutorial.created', entity: 'tutorial', entityId: VIDEO }),
    )
    expect(revalidatePath).toHaveBeenCalledWith('/bar/tutoriales')
    expect(revalidatePath).toHaveBeenCalledWith('/bar/salon/tutoriales')
  })

  it('el primero de un tema va primero', async () => {
    await saveTutorial('bar', null, form())
    expect(state.writes[0]?.values?.position).toBe(1)
  })

  it('«Todos» y «Solo dueños» no guardan roles, aunque hayan quedado marcados', async () => {
    await saveTutorial('bar', null, form({ audience: 'everyone' }))
    await saveTutorial('bar', null, form({ audience: 'owners' }))
    expect(state.writes.map((w) => [w.values?.for_everyone, w.values?.role_ids])).toEqual([
      [true, []],
      [false, []],
    ])
  })

  it('un rol que ya no existe en el bar se descarta; si era el único, lo dice', async () => {
    await saveTutorial('bar', null, form({ roleIds: [MOZO, GONE_ROLE, MOZO] }))
    expect(state.writes[0]?.values?.role_ids).toEqual([MOZO])
    expect(await saveTutorial('bar', null, form({ roleIds: [GONE_ROLE] }))).toEqual({
      ok: false,
      field: 'roleIds',
      message: 'Ese rol ya no existe. Elegí otro, o «Todos».',
    })
    expect(state.writes).toHaveLength(1)
  })

  it('si los roles no se pudieron leer, no se guarda a ciegas', async () => {
    state.rolesOk = false
    expect((await saveTutorial('bar', null, form())).ok).toBe(false)
    expect(state.writes).toEqual([])
  })

  it('lo que falta vuelve con el campo, para marcarlo ahí', async () => {
    expect(await saveTutorial('bar', null, form({ link: 'https://vimeo.com/1' }))).toMatchObject({
      ok: false,
      field: 'link',
    })
    expect(await saveTutorial('bar', null, form({ title: ' ' }))).toMatchObject({
      ok: false,
      field: 'title',
    })
    expect(state.writes).toEqual([])
  })
})

describe('cambiarlo', () => {
  it('se queda en su lugar si no cambia de tema', async () => {
    state.current = {
      section: 'salon',
      video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    }
    await saveTutorial('bar', VIDEO, form({ title: 'Cobrar' }))
    expect(state.writes[0]).toMatchObject({
      op: 'update',
      filters: [
        ['tenant_id', TENANT],
        ['id', VIDEO],
      ],
    })
    expect(state.writes[0]?.values).not.toHaveProperty('position')
    expect(state.writes[0]?.values).not.toHaveProperty('tenant_id')
    const audit = vi.mocked(logAudit).mock.calls[0]?.[0]
    expect(audit).toMatchObject({ action: 'tutorial.updated' })
    expect(audit?.payload).not.toHaveProperty('new_video')
  })

  it('si cambia de tema va al final del nuevo; si cambia el video, queda dicho', async () => {
    state.current = {
      section: 'reservas',
      video_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    }
    state.last = { position: 2 }
    await saveTutorial('bar', VIDEO, form())
    expect(state.writes[0]?.values?.position).toBe(3)
    expect(vi.mocked(logAudit).mock.calls[0]?.[0].payload).toMatchObject({ new_video: true })
  })

  it('un Short pegado de nuevo como youtu.be sigue siendo el mismo, y parado', async () => {
    state.current = {
      section: 'salon',
      video_url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    }
    await saveTutorial('bar', VIDEO, form({ link: 'https://youtu.be/dQw4w9WgXcQ?si=otro' }))
    expect(state.writes[0]?.values?.video_url).toBe('https://www.youtube.com/shorts/dQw4w9WgXcQ')
    expect(vi.mocked(logAudit).mock.calls[0]?.[0].payload).not.toHaveProperty('new_video')
  })

  it('uno que ya borraron', async () => {
    expect((await saveTutorial('bar', VIDEO, form())).ok).toBe(false)
    expect((await saveTutorial('bar', 'cualquiera', form())).ok).toBe(false)
    expect(state.writes).toEqual([])
    state.written = { data: null, error: null }
    expect(await setTutorialPublished('bar', VIDEO, true)).toMatchObject({ ok: false })
    expect(await deleteTutorial('bar', VIDEO)).toMatchObject({ ok: false })
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('si la base falla, no queda como hecho', async () => {
    state.written = { data: null, error: { code: '42501' } }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await saveTutorial('bar', null, form())).ok).toBe(false)
    expect((await setTutorialPublished('bar', VIDEO, true)).ok).toBe(false)
    expect((await deleteTutorial('bar', VIDEO)).ok).toBe(false)
    expect(logAudit).not.toHaveBeenCalled()
    quiet.mockRestore()
  })
})

describe('apagar, borrar y ordenar', () => {
  it('siempre con el bar y el id, y en la auditoría', async () => {
    await setTutorialPublished('bar', VIDEO, false)
    await deleteTutorial('bar', VIDEO)
    const where = [
      ['tenant_id', TENANT],
      ['id', VIDEO],
    ]
    expect(state.writes.map((w) => [w.op, w.filters])).toEqual([
      ['update', where],
      ['delete', where],
    ])
    expect(vi.mocked(logAudit).mock.calls.map(([entry]) => entry.action)).toEqual([
      'tutorial.unpublished',
      'tutorial.deleted',
    ])
    // Con el link: si se borró sin querer, se vuelve a cargar.
    expect(vi.mocked(logAudit).mock.calls[1]?.[0].payload).toHaveProperty('video_url')
  })

  it('el orden va de una sola vez; si no se movió nada, no hay qué anotar', async () => {
    expect(await reorderTutorials('bar', [OTHER, VIDEO])).toEqual({ ok: true })
    expect(state.rpcs).toEqual([
      ['reorder_tutorials', { p_tenant_id: TENANT, p_ordered_ids: [OTHER, VIDEO] }],
    ])
    expect(logAudit).toHaveBeenCalledTimes(1)
    state.rpc = { data: 0, error: null }
    expect(await reorderTutorials('bar', [OTHER, VIDEO])).toEqual({ ok: true })
    expect(logAudit).toHaveBeenCalledTimes(1)
    expect((await reorderTutorials('bar', [VIDEO, VIDEO])).ok).toBe(false)
    expect((await reorderTutorials('bar', [])).ok).toBe(false)
    expect(state.rpcs).toHaveLength(2)
  })
})

describe('«lo vi»', () => {
  it('lo marca cualquiera del equipo, con su sesión', async () => {
    for (const role of ['owner', 'cashier', 'waiter', 'kitchen', 'host', 'editor']) {
      state.role = role
      expect((await markTutorialSeen('bar', VIDEO, true)).ok, role).toBe(true)
    }
    expect(state.rpcs).toHaveLength(6)
    expect(state.rpcs[0]).toEqual([
      'mark_tutorial_seen',
      { p_tutorial_id: VIDEO, p_finished: true },
    ])
  })

  it('abrirlo no hace pedir la pantalla de nuevo; terminarlo, sí', async () => {
    await markTutorialSeen('bar', VIDEO, false)
    expect(revalidatePath).not.toHaveBeenCalled()
    await markTutorialSeen('bar', VIDEO, true)
    expect(revalidatePath).toHaveBeenCalled()
  })

  it('la contadora no', async () => {
    state.role = 'accountant'
    expect((await markTutorialSeen('bar', VIDEO, true)).ok).toBe(false)
    expect(state.rpcs).toEqual([])
  })

  it('mirando como otro rol no se anota nada: la sesión es la del dueño', async () => {
    state.role = 'waiter'
    state.viewAs = { role: 'waiter', key: 'waiter', name: 'Mozo', permissions: [] }
    expect((await markTutorialSeen('bar', VIDEO, true)).ok).toBe(true)
    expect(state.rpcs).toEqual([])
  })

  it('uno que no es suyo (o que borraron) no existe', async () => {
    state.rpc = { data: null, error: { code: 'P0001', message: 'tutorial_not_found' } }
    expect(await markTutorialSeen('bar', VIDEO, true)).toMatchObject({
      ok: false,
      message: expect.stringContaining('ya no está'),
    })
  })
})

describe('el nombre del video', () => {
  const answers = (response: () => Promise<Response> | Response) =>
    vi.stubGlobal('fetch', vi.fn(response))

  const ask = () => lookupTutorialVideo('bar', 'https://www.youtube.com/shorts/dQw4w9WgXcQ')

  it('sale de YouTube, y solo viaja el id del video', async () => {
    answers(() => Response.json({ title: '  Cómo cobrar una mesa en HUB ' }))
    expect(await ask()).toEqual({
      ok: true,
      title: 'Cómo cobrar una mesa en HUB',
      warning: null,
    })
    const [url] = vi.mocked(fetch).mock.calls[0] ?? []
    expect(String(url)).toBe(
      'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fshorts%2FdQw4w9WgXcQ',
    )
  })

  it('uno larguísimo se corta en una palabra entera', async () => {
    answers(() => Response.json({ title: `${'palabra '.repeat(15)}final` }))
    const found = await ask()
    const title = found.ok ? (found.title ?? '') : ''
    expect(title.length).toBeLessThanOrEqual(90)
    expect(title).toMatch(/palabra…$/)
  })

  it('un video «Privado» se avisa antes de que se entere un mozo', async () => {
    for (const status of [401, 403]) {
      answers(() => new Response('Forbidden', { status }))
      expect(await ask()).toMatchObject({
        ok: true,
        title: null,
        warning: expect.stringContaining('No listado'),
      })
    }
  })

  it('un link a medias, también', async () => {
    for (const status of [400, 404]) {
      answers(() => new Response('Bad Request', { status }))
      expect(await ask()).toMatchObject({
        ok: true,
        warning: expect.stringContaining('no encuentra'),
      })
    }
  })

  it('si YouTube no contesta, se carga igual con el nombre a mano', async () => {
    answers(() => Promise.reject(new DOMException('tarde', 'TimeoutError')))
    expect(await ask()).toEqual({ ok: true, title: null, warning: null })
    answers(() => new Response('<html>', { status: 200 }))
    expect(await ask()).toEqual({ ok: true, title: null, warning: null })
    answers(() => new Response('', { status: 503 }))
    expect(await ask()).toEqual({ ok: true, title: null, warning: null })
  })

  it('un link que no es de YouTube ni sale a preguntar', async () => {
    answers(() => Response.json({ title: 'x' }))
    expect((await lookupTutorialVideo('bar', 'https://vimeo.com/1')).ok).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})
