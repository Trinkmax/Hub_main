import { describe, expect, it } from 'vitest'
import {
  claimForSlug,
  claimForTenantId,
  claimMatches,
  readActiveTenantId,
  readTenantClaims,
} from '@/lib/tenant/claims'
import { PERMISSIONS } from '@/lib/tenant/permissions'
import { factoryPermissions, viewerAs } from './_permissions'

// Los claims los inyecta `custom_access_token_hook` (migración 20260827120000; `p` desde `roles_y_permisos`).
// El proxy rutea leyéndolos del JWT sin tocar la DB, así que el parser
// tiene que ser estricto: cualquier cosa rara → se ignora, nunca se inventa.
describe('readTenantClaims', () => {
  it('devuelve null si el claim no está (token viejo) para caer a la DB', () => {
    expect(readTenantClaims(undefined)).toBeNull()
    expect(readTenantClaims(null)).toBeNull()
    expect(readTenantClaims({})).toBeNull()
    expect(readTenantClaims({ active_tenant_id: 'x' })).toBeNull()
    expect(readTenantClaims({ tenants: 'nope' })).toBeNull()
  })

  it('devuelve [] si el claim está pero el usuario no tiene bares', () => {
    expect(readTenantClaims({ tenants: [] })).toEqual([])
  })

  it('devuelve null si el hook marcó la lista como recortada (resolver por DB)', () => {
    expect(
      readTenantClaims({
        tenants: [{ id: 't1', slug: 'hub', role: 'owner' }],
        tenants_truncated: true,
      }),
    ).toBeNull()
  })

  it('parsea memberships válidas y descarta las malformadas o con rol desconocido', () => {
    const claims = readTenantClaims({
      tenants: [
        { id: 't1', slug: 'hub', role: 'owner' },
        { id: 't2', slug: 'otro', role: 'waiter' },
        { id: 't3', slug: 'malo', role: 'superuser' },
        { id: 42, slug: 'sin-id', role: 'owner' },
        'basura',
        null,
      ],
    })
    expect(claims).toEqual([
      { id: 't1', slug: 'hub', role: 'owner', permissions: PERMISSIONS },
      { id: 't2', slug: 'otro', role: 'waiter', permissions: factoryPermissions('waiter') },
    ])
  })

  it('con `p`, lo que puede es eso; sin `p`, lo de fábrica; lo que no existe se ignora', () => {
    const read = (item: Record<string, unknown>) =>
      readTenantClaims({ tenants: [{ id: 't1', slug: 'hub', ...item }] })?.[0]?.permissions
    expect(read({ role: 'waiter', p: ['menu', 'floor', 'inventado', 7] })).toEqual([
      'floor',
      'menu',
    ])
    expect(read({ role: 'waiter', p: [] })).toEqual([])
    expect(read({ role: 'waiter', p: 'menu' })).toEqual(factoryPermissions('waiter'))
    // El dueño puede todo y la contadora nada de esto, diga lo que diga el token.
    expect(read({ role: 'owner', p: ['menu'] })).toEqual(PERMISSIONS)
    expect(read({ role: 'accountant', p: ['menu'] })).toEqual([])
  })
})

describe('readActiveTenantId', () => {
  it('lee el uuid del bar activo o null', () => {
    expect(readActiveTenantId({ active_tenant_id: 'abc' })).toBe('abc')
    expect(readActiveTenantId({ active_tenant_id: '' })).toBeNull()
    expect(readActiveTenantId({})).toBeNull()
    expect(readActiveTenantId(undefined)).toBeNull()
  })
})

describe('claimForSlug / claimForTenantId', () => {
  const claims = readTenantClaims({
    tenants: [
      { id: 't1', slug: 'hub', role: 'owner' },
      { id: 't2', slug: 'otro', role: 'host' },
    ],
  })
  if (!claims) throw new Error('unreachable')

  it('resuelve quién es por slug', () => {
    expect(claimForSlug(claims, 'hub')?.role).toBe('owner')
    expect(claimForSlug(claims, 'otro')?.role).toBe('host')
    expect(claimForSlug(claims, 'ajeno')).toBeNull()
  })

  it('resuelve la membership por id de tenant', () => {
    expect(claimForTenantId(claims, 't2')).toEqual({
      id: 't2',
      slug: 'otro',
      role: 'host',
      permissions: factoryPermissions('host'),
    })
    expect(claimForTenantId(claims, 'nope')).toBeNull()
  })
})

describe('claimMatches: ¿el token quedó viejo?', () => {
  it('mismo rol y mismos permisos (en cualquier orden): está al día', () => {
    expect(claimMatches(viewerAs('waiter'), viewerAs('waiter'))).toBe(true)
    expect(
      claimMatches(viewerAs('waiter', ['floor', 'menu']), viewerAs('waiter', ['menu', 'floor'])),
    ).toBe(true)
  })

  it('otro rol, un permiso de más o de menos, o sin token: hay que refrescar', () => {
    expect(claimMatches(viewerAs('waiter'), viewerAs('cashier'))).toBe(false)
    expect(claimMatches(viewerAs('waiter', ['floor']), viewerAs('waiter', ['floor', 'menu']))).toBe(
      false,
    )
    expect(claimMatches(viewerAs('waiter', ['floor', 'menu']), viewerAs('waiter', ['floor']))).toBe(
      false,
    )
    expect(claimMatches(viewerAs('waiter', ['menu']), viewerAs('waiter', ['floor']))).toBe(false)
    expect(claimMatches(null, viewerAs('waiter'))).toBe(false)
  })
})
