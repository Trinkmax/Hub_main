import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { layoutRedirect, SESSION_REFRESH_PATH } from '@/lib/tenant/landing'
import {
  canOpenPanelPath,
  canOpenSalonPath,
  normalizePermissions,
  type Permission,
  type PermissionViewer,
} from '@/lib/tenant/permissions'
import type { TenantRole } from '@/lib/tenant/types'
import { viewerAs } from './_permissions'

/**
 * Cambiarle el rol a alguien que tiene la app abierta. El proxy rutea con lo que dice su sesión (hasta 1 h vieja) y el layout
 * con lo que dice la base: si cada uno lo manda a su inicio, el celular da vueltas sin parar. Acá se recorre el camino entero
 * —el proxy de verdad, la regla del layout y la puesta al día— para cada cambio posible, y tiene que terminar en una pantalla
 * que esa persona pueda abrir.
 */

const UID = '3924fd2f-4fc9-44f6-9cfd-352ac2972de9'

const state = vi.hoisted(() => ({
  claims: null as Record<string, unknown> | null,
  /** Lo que contesta la base cuando el token no trae la lista de bares. */
  db: null as { role: string; permissions: readonly string[] } | null,
}))

vi.mock('@/lib/env', () => ({
  getSupabaseClientEnv: () => ({ url: 'https://example.supabase.co', anonKey: 'anon' }),
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({
        data: state.db && { role: state.db.role, tenant_id: 't-1', tenants: { slug: 'hub' } },
        error: null,
      }),
    }
    return {
      auth: {
        getClaims: vi.fn(async () => ({ data: state.claims ? { claims: state.claims } : null })),
      },
      from: () => query,
      rpc: vi.fn(async (name: string) => ({
        data: name === 'my_permissions' ? (state.db?.permissions ?? null) : null,
        error: null,
      })),
    }
  }),
}))

const edited = (role: TenantRole, permissions: Permission[]): PermissionViewer =>
  viewerAs(role, normalizePermissions(permissions))

const PEOPLE: ReadonlyArray<readonly [string, PermissionViewer]> = [
  ['Encargado', viewerAs('cashier')],
  ['Mozo', viewerAs('waiter')],
  ['Cocina', viewerAs('kitchen')],
  ['Reservista', viewerAs('host')],
  ['Contenido', viewerAs('editor')],
  ['Contabilidad', viewerAs('accountant')],
  ['Encargado y Contenido', edited('cashier', ['floor', 'cash', 'reservations', 'menu', 'tasks'])],
  ['Mozo que solo prende la carta', edited('waiter', ['menu_availability'])],
  ['Cocina que solo prende la carta', edited('kitchen', ['menu_availability'])],
  ['Contenido con solo Mensajería', edited('editor', ['messaging'])],
  ['Reservista con solo la puerta', edited('host', ['door'])],
]
const STARTS = [
  '/hub',
  '/hub/salon',
  '/hub/salon/mapa',
  '/hub/salon/tele',
  '/hub/menu',
  '/hub/reservas',
  '/hub/operativo',
  '/hub/tareas',
  '/hub/mensajeria',
  '/hub/administracion',
  '/hub/configuracion/roles',
]

function claimsOf(viewer: PermissionViewer) {
  return {
    sub: UID,
    app_metadata: {
      active_tenant_id: 't-1',
      tenants: [{ id: 't-1', slug: 'hub', role: viewer.role, p: [...viewer.permissions] }],
    },
  }
}

async function proxy(path: string): Promise<string | null> {
  const { updateSession } = await import('@/lib/supabase/middleware')
  const response = await updateSession(new NextRequest(`https://app.example.test${path}`))
  const location = response.headers.get('location')
  if (!location) return null
  const url = new URL(location)
  return `${url.pathname}${url.search}`
}

const opens = (viewer: PermissionViewer, path: string) => {
  const rest = path.split('/').filter(Boolean).slice(1)
  return rest[0] === 'salon'
    ? canOpenSalonPath(viewer, rest.slice(1))
    : canOpenPanelPath(viewer, rest)
}

/** El camino que hace el navegador: proxy → (puesta al día) → layout, hasta que algo se muestra. */
async function walk(session: PermissionViewer, real: PermissionViewer, start: string) {
  let token = session
  let refreshed = false
  let path = start
  const steps = [start]
  while (steps.length < 12) {
    state.claims = claimsOf(token)
    const bounced = await proxy(path)
    if (bounced) {
      path = bounced
      steps.push(path)
      continue
    }
    if (path.startsWith(SESSION_REFRESH_PATH)) {
      token = real
      refreshed = true
      path = new URLSearchParams(path.split('?')[1]).get('next') ?? '/'
      steps.push(path)
      continue
    }
    const moved = layoutRedirect(
      { ...real, user: { tenants: [{ id: 't-1', slug: 'hub', ...token }] }, viewAs: null },
      'hub',
      path,
      refreshed,
    )
    if (!moved) return { path, steps }
    path = moved
    steps.push(path)
  }
  return { path: null, steps }
}

beforeEach(() => {
  state.claims = null
  state.db = null
})

describe('le cambian el rol con la app abierta', () => {
  const changes = PEOPLE.flatMap(([from, session]) =>
    PEOPLE.filter(([to]) => to !== from).map(([to, real]) => [from, to, session, real] as const),
  )

  it.each(
    changes,
  )('de %s a %s: llega a una pantalla suya, sin dar vueltas', async (_f, _t, session, real) => {
    for (const start of STARTS) {
      const { path, steps } = await walk(session, real, start)
      expect(path, steps.join(' → ')).not.toBeNull()
      expect(opens(real, path ?? ''), steps.join(' → ')).toBe(true)
    }
  })

  it('con la sesión al día no pasa por la puesta al día', async () => {
    for (const [name, viewer] of PEOPLE) {
      const { steps } = await walk(viewer, viewer, '/hub/configuracion/roles')
      expect(
        steps.some((step) => step.startsWith(SESSION_REFRESH_PATH)),
        name,
      ).toBe(false)
    }
  })

  it('si recién se puso al día y sigue distinta, no insiste', () => {
    const real = viewerAs('editor')
    const old = [{ id: 't-1', slug: 'hub', ...viewerAs('waiter') }]
    const access = { ...real, user: { tenants: old }, viewAs: null }
    expect(layoutRedirect(access, 'hub', '/hub/salon', false)).toBe(
      `${SESSION_REFRESH_PATH}?next=%2Fhub%2Fmenu`,
    )
    expect(layoutRedirect(access, 'hub', '/hub/salon', true)).toBeNull()
  })

  it('el dueño y quien mira como otro rol no se ponen al día por esto', () => {
    const owner = { ...viewerAs('owner'), user: { tenants: [] }, viewAs: null }
    expect(layoutRedirect(owner, 'hub', '/hub/configuracion', false)).toBeNull()
    const looking = {
      ...viewerAs('waiter'),
      user: { tenants: [{ id: 't-1', slug: 'hub', ...viewerAs('owner') }] },
      viewAs: { key: 'waiter', name: 'Mozo' },
    }
    expect(layoutRedirect(looking, 'hub', '/hub/clientes', false)).toBe('/hub/salon')
    // Sin saber qué pidió, nunca rebota.
    expect(layoutRedirect(looking, 'hub', null, false)).toBeNull()
  })
})

describe('si el token no trae la lista de bares', () => {
  it('el proxy rutea con lo que esa persona puede de verdad, no con lo de fábrica', async () => {
    state.claims = { sub: UID, app_metadata: {} }
    state.db = { role: 'waiter', permissions: ['menu_availability'] }
    expect(await proxy('/hub/menu')).toBeNull()
    expect(await proxy('/hub/operativo')).toBe('/hub/menu')
    state.db = { role: 'waiter', permissions: viewerAs('waiter').permissions }
    expect(await proxy('/hub/menu')).toBe('/hub/salon')
  })
})
