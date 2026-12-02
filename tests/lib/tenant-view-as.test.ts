import { describe, expect, it } from 'vitest'
import { PERMISSIONS, type Permission } from '@/lib/tenant/permissions'
import { type AccountingAccess, TENANT_ROLES, type TenantRole } from '@/lib/tenant/types'
import {
  accountingAs,
  canViewAs,
  encodeViewAs,
  readViewAs,
  resolveViewAs,
  routingViewer,
  VIEW_AS_CHOICES,
  VIEW_AS_ROLES,
  type ViewAsTarget,
} from '@/lib/tenant/view-as'
import { factoryPermissions, viewerAs } from './_permissions'

const UID = '3924fd2f-4fc9-44f6-9cfd-352ac2972de9'
const OTHER = '0f6b1f0e-0000-4000-8000-000000000001'

/** Un rol como viene de fábrica, para mirar. */
const target = (role: TenantRole, patch: Partial<ViewAsTarget> = {}): ViewAsTarget => ({
  ...viewerAs(role),
  key: role,
  name: role,
  ...patch,
})
const cookieOf = (uid: string, role: TenantRole) => encodeViewAs(uid, target(role))

const FULL: AccountingAccess = {
  enabled: true,
  setUp: true,
  read: true,
  write: true,
  admin: true,
  canSetUp: false,
}

describe('readViewAs', () => {
  it('devuelve el rol de la cookie del mismo usuario', () => {
    expect(readViewAs(cookieOf(UID, 'waiter'), UID)).toEqual(target('waiter'))
    expect(readViewAs(cookieOf(UID, 'accountant'), UID)).toEqual(target('accountant'))
  })

  it('un rol del bar, con su nombre y lo que puede hoy', () => {
    const barra = target('waiter', {
      key: '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      name: 'Barra: tragos & café',
      permissions: ['floor', 'kitchen', 'menu_availability'] satisfies Permission[],
    })
    expect(readViewAs(encodeViewAs(UID, barra), UID)).toEqual(barra)
  })

  it('una cookie de antes (sin permisos) vale con lo de fábrica', () => {
    expect(readViewAs(`${UID}:host`, UID)).toEqual(target('host', { name: '' }))
  })

  it('no vale para otro usuario (otra persona que entra en la misma compu)', () => {
    expect(readViewAs(cookieOf(UID, 'waiter'), OTHER)).toBeNull()
  })

  it('ignora «dueño», roles que no existen y cookies rotas', () => {
    expect(readViewAs(`${UID}:owner`, UID)).toBeNull()
    expect(readViewAs(`${UID}:superadmin`, UID)).toBeNull()
    expect(readViewAs('waiter', UID)).toBeNull()
    expect(readViewAs(':waiter', UID)).toBeNull()
    expect(readViewAs('', UID)).toBeNull()
    expect(readViewAs(undefined, UID)).toBeNull()
    expect(readViewAs(cookieOf(UID, 'waiter'), null)).toBeNull()
  })
})

describe('canViewAs', () => {
  it('el dueño de ese bar (prueba un rol que editó); nadie más', () => {
    expect(canViewAs('owner')).toBe(true)
    for (const role of TENANT_ROLES.filter((item) => item !== 'owner')) {
      expect(canViewAs(role), role).toBe(false)
    }
  })
})

describe('accountingAs', () => {
  it('el dueño queda igual', () => {
    expect(accountingAs(FULL, viewerAs('owner'))).toEqual(FULL)
  })

  it('la contadora lee pero no carga, no cierra ni da accesos', () => {
    expect(accountingAs(FULL, viewerAs('accountant'))).toEqual({
      enabled: true,
      setUp: true,
      read: true,
      write: false,
      admin: false,
      canSetUp: false,
      // Lee Compras y pagos como el resto de Administración; cargar, no.
      buyRead: true,
      buyWrite: false,
      scope: null,
    })
  })

  it('la contadora no lee si el dueño tampoco', () => {
    expect(accountingAs({ ...FULL, read: false, write: false }, viewerAs('accountant')).read).toBe(
      false,
    )
  })

  it('el encargado ve Compras y pagos, como «solo compras y pagos» (01/12/2026)', () => {
    const view = accountingAs(FULL, viewerAs('cashier'))
    expect(view.read || view.write || view.admin || view.canSetUp).toBe(false)
    expect(view.buyRead && view.buyWrite).toBe(true)
    expect(view.scope).toBe('purchases')
    // Un dueño que no carga compras no puede mirar más de lo que ve.
    const none = accountingAs(
      { ...FULL, read: false, write: false, buyRead: false, buyWrite: false },
      viewerAs('cashier'),
    )
    expect(none.buyRead || none.buyWrite).toBe(false)
  })

  it('el resto del equipo no ve Administración', () => {
    for (const role of ['waiter', 'kitchen', 'editor', 'host'] as const) {
      const view = accountingAs(FULL, viewerAs(role))
      expect(view.read || view.write || view.admin || view.canSetUp).toBe(false)
      expect(view.buyRead || view.buyWrite).toBe(false)
    }
  })
})

describe('resolveViewAs', () => {
  const base = { accounting: FULL, userId: UID, permissions: PERMISSIONS }

  it('un dueño con cookie: mira ese rol y, si era superadmin, deja de serlo', () => {
    expect(
      resolveViewAs({
        ...base,
        realRole: 'owner',
        isPlatformAdmin: true,
        cookie: cookieOf(UID, 'host'),
      }),
    ).toEqual({
      ...viewerAs('host'),
      realRole: 'owner',
      viewAs: target('host'),
      canViewAs: true,
      isPlatformAdmin: false,
      accounting: accountingAs(FULL, viewerAs('host')),
    })
  })

  it('sin cookie: todo como siempre, y puede usar el selector', () => {
    expect(
      resolveViewAs({ ...base, realRole: 'owner', isPlatformAdmin: true, cookie: undefined }),
    ).toEqual({
      ...viewerAs('owner'),
      realRole: 'owner',
      viewAs: null,
      canViewAs: true,
      isPlatformAdmin: true,
      accounting: FULL,
    })
  })

  it('un dueño que no es superadmin también (entra desde Equipo › Roles)', () => {
    const view = resolveViewAs({
      ...base,
      realRole: 'owner',
      isPlatformAdmin: false,
      cookie: cookieOf(UID, 'waiter'),
    })
    expect(view.role).toBe('waiter')
    expect(view.permissions).toEqual(factoryPermissions('waiter'))
    expect(view.canViewAs).toBe(true)
  })

  it('quien no es dueño no, ni siendo superadmin (nunca sube permisos)', () => {
    const view = resolveViewAs({
      ...base,
      permissions: factoryPermissions('host'),
      realRole: 'host',
      isPlatformAdmin: true,
      cookie: cookieOf(UID, 'cashier'),
    })
    expect(view.role).toBe('host')
    expect(view.canViewAs).toBe(false)
    expect(view.isPlatformAdmin).toBe(true)
  })

  it('la cookie de otro usuario no cuenta', () => {
    const view = resolveViewAs({
      ...base,
      realRole: 'owner',
      isPlatformAdmin: true,
      cookie: cookieOf(OTHER, 'waiter'),
    })
    expect(view.role).toBe('owner')
    expect(view.viewAs).toBeNull()
  })
})

describe('routingViewer (proxy)', () => {
  const claim = (role: TenantRole) => ({ ...viewerAs(role), id: 't1', slug: 'hub' })

  it('el dueño con cookie se rutea como el rol que mira, con lo que puede', () => {
    expect(routingViewer(claim('owner'), cookieOf(UID, 'waiter'), UID)).toEqual(target('waiter'))
    expect(routingViewer(claim('owner'), cookieOf(UID, 'editor'), UID)?.role).toBe('editor')
  })

  it('sin cookie, con la de otro o sin ser dueño: lo que dice el JWT', () => {
    expect(routingViewer(claim('owner'), undefined, UID)?.role).toBe('owner')
    expect(routingViewer(claim('owner'), cookieOf(OTHER, 'waiter'), UID)?.role).toBe('owner')
    expect(routingViewer(claim('waiter'), cookieOf(UID, 'host'), UID)?.role).toBe('waiter')
    expect(routingViewer(null, cookieOf(UID, 'host'), UID)).toBeNull()
  })
})

describe('opciones del selector', () => {
  it('están todos los roles una vez, con dueño primero', () => {
    const roles = VIEW_AS_CHOICES.map((choice) => choice.role)
    expect(roles[0]).toBe('owner')
    expect([...roles].sort()).toEqual([...TENANT_ROLES].sort())
    expect(new Set(roles).size).toBe(roles.length)
  })

  it('«dueño» no es un rol para mirar: es salir', () => {
    expect(VIEW_AS_ROLES).not.toContain('owner')
    expect(VIEW_AS_ROLES).toHaveLength(TENANT_ROLES.length - 1)
  })
})
