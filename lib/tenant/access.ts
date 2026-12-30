import { cookies } from 'next/headers'
import { cache } from 'react'
import { parseBranchRefs } from '@/lib/branches/parse'
import type { BranchRef } from '@/lib/branches/types'
import { acting, oncePerActing } from '@/lib/supabase/acting'
import { createClient } from '@/lib/supabase/server'
import { type CurrentUser, getCurrentUser } from './current'
import { RoleRequiredError, TenantNotFoundError, UnauthenticatedError } from './errors'
import {
  type AccessNeed,
  can,
  meetsNeed,
  type Permission,
  type PermissionViewer,
  readPermissions,
} from './permissions'
import {
  type AccountingAccess,
  isTenantRole,
  type MembershipWithTenant,
  type Tenant,
  type TenantRole,
} from './types'
import { resolveViewAs, VIEW_AS_COOKIE, type ViewAsTarget } from './view-as'

/**
 * Todo lo que el layout, el shell y la page necesitan para un tenant, resuelto
 * en UN solo round-trip (`get_tenant_access`, SECURITY INVOKER → RLS del
 * usuario). Antes eran 4–5 hops secuenciales por navegación.
 */
export type TenantAccess = {
  tenant: Tenant
  /**
   * Quién es: el rol de la base, salvo que un dueño esté usando «Ver como» (lib/tenant/view-as.ts): entonces, el rol que
   * está mirando. Con más de un rol es el de más peso. Dice la identidad (dueño, contadora, dónde arranca, la mesa del
   * mozo); lo que PUEDE hacer está en `permissions`.
   */
  role: TenantRole
  /**
   * Lo que puede hacer en este bar: la suma de sus roles, como los haya editado el dueño (lib/tenant/permissions.ts). El
   * dueño, todo; la contadora, nada de esto. Se pregunta con `can(access, 'menu')` y se exige con `requirePermission`.
   */
  permissions: ReadonlyArray<Permission>
  /** Cómo se llaman sus roles, si no es el de fábrica solo («Encargado», «Contenido»). Para mostrar. */
  roleNames: ReadonlyArray<string> | null
  /** El rol de verdad en este bar, el de la base. Solo difiere de `role` con «Ver como». */
  realRole: TenantRole
  /** «Ver como»: el rol que se está mirando, o null. */
  viewAs: ViewAsTarget | null
  /** Puede usar «Ver como» en este bar: es dueño. */
  canViewAs: boolean
  /**
   * Superadmin de la plataforma (platform_admins por email). Mirando otro rol es `false`, así
   * no se le abren los paneles que el bar tiene apagados.
   */
  isPlatformAdmin: boolean
  /** Superadmin de verdad, aunque esté mirando otro rol (para el menú de «Ver como»). No abre nada del bar. */
  isSuperAdmin: boolean
  /** Memberships del usuario, en orden de alta (para el switcher de bares). */
  memberships: MembershipWithTenant[]
  /** Administración para este usuario en este bar. Todo en `false` si la base no lo manda. */
  accounting: AccountingAccess
  /**
   * Las sucursales activas que esta persona ve en este bar (`my_branches`): un dueño o la contadora, todas; el resto,
   * las que tiene asignadas (sin asignar, la principal). La que se está mirando la resuelve `getBranchScope`.
   */
  branches: BranchRef[]
  user: CurrentUser
}

type RpcPayload = {
  tenant: Tenant
  role: TenantRole
  permissions: ReadonlyArray<Permission>
  role_names: ReadonlyArray<string> | null
  is_platform_admin: boolean
  memberships: MembershipWithTenant[]
  accounting: AccountingAccess
  branches: BranchRef[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Clave `accounting` de `get_tenant_access` → `AccountingAccess`.
 *
 * Falla cerrado: si la clave falta (el código puede salir antes que la
 * migración que la agrega), viene rara o trae algo que no es un `true`
 * literal, todo queda en `false` y Administración cerrada. Además no confía en
 * combinaciones que la base nunca arma: leer o escribir exige el módulo
 * prendido y configurado, escribir exige leer, y la puesta en marcha exige el
 * módulo prendido y sin configurar. `admin` va suelto a propósito: es gobierno
 * de accesos y la base lo respeta aunque el flag esté apagado.
 */
export function parseAccountingAccess(raw: unknown): AccountingAccess {
  if (!isRecord(raw)) {
    return {
      enabled: false,
      setUp: false,
      read: false,
      write: false,
      admin: false,
      canSetUp: false,
      buyRead: false,
      buyWrite: false,
      scope: null,
    }
  }
  const enabled = raw.enabled === true
  const setUp = raw.set_up === true
  const read = enabled && setUp && raw.read === true
  const write = read && raw.write === true
  // Quien ve todo también entra a Compras y pagos; el nivel «solo compras y pagos» entra ahí y a
  // nada más. Antes de la migración que lo agrega la clave no viene: queda igual que `read`.
  const buyRead = read || (enabled && setUp && raw.buy_read === true)
  return {
    enabled,
    setUp,
    read,
    write,
    admin: raw.admin === true,
    canSetUp: enabled && !setUp && raw.can_set_up === true,
    buyRead,
    buyWrite: write || (buyRead && raw.buy_write === true),
    scope: raw.scope === 'full' || raw.scope === 'purchases' ? raw.scope : null,
  }
}

function parseMemberships(raw: unknown): MembershipWithTenant[] {
  if (!Array.isArray(raw)) return []
  const out: MembershipWithTenant[] = []
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item.tenant)) continue
    const { role, tenant } = item
    if (!isTenantRole(role)) continue
    if (typeof tenant.id !== 'string' || typeof tenant.slug !== 'string') continue
    out.push({
      role,
      tenant: {
        id: tenant.id,
        name: typeof tenant.name === 'string' ? tenant.name : '',
        slug: tenant.slug,
        logo_url: typeof tenant.logo_url === 'string' ? tenant.logo_url : null,
      },
    })
  }
  return out
}

function parseNames(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const names = raw.filter((name): name is string => typeof name === 'string' && name !== '')
  return names.length > 0 ? names : null
}

function parseAccess(raw: unknown): RpcPayload | null {
  if (!isRecord(raw) || !isRecord(raw.tenant)) return null
  const { role } = raw
  if (!isTenantRole(role)) return null
  if (typeof raw.tenant.id !== 'string' || typeof raw.tenant.slug !== 'string') return null
  return {
    tenant: raw.tenant as unknown as Tenant,
    role,
    // Sin la clave (el código puede salir antes que la migración), lo de fábrica del rol.
    permissions: readPermissions(raw.permissions, role),
    role_names: parseNames(raw.role_names),
    is_platform_admin: raw.is_platform_admin === true,
    memberships: parseMemberships(raw.memberships),
    accounting: parseAccountingAccess(raw.accounting),
    branches: parseBranchRefs(raw.branches),
  }
}

// cache() por (slug): layout, page, shell y helpers del mismo request comparten
// una sola resolución. `getCurrentUser` es local (JWT verificado en proceso), así
// que el único hop de esta función es el RPC.
export const requireTenantAccess = cache(
  (slug: string): Promise<TenantAccess> =>
    oncePerActing(`access:${slug}`, () => resolveTenantAccess(slug)),
)

async function resolveTenantAccess(slug: string): Promise<TenantAccess> {
  // Claude entra al bar de su conexión y a ningún otro.
  const session = acting()
  if (session && session.slug !== slug) throw new TenantNotFoundError()

  const user = await getCurrentUser()
  if (!user) throw new UnauthenticatedError()

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_tenant_access', { p_slug: slug })

  if (error) {
    // PGRST301 = JWT inválido/vencido para PostgREST → tratar como sin sesión.
    if (error.code === 'PGRST301') throw new UnauthenticatedError()
    console.error('[tenant.requireTenantAccess]', error.code, error.message)
    throw new Error('tenant_access_failed')
  }

  const parsed = parseAccess(data)
  if (!parsed) throw new TenantNotFoundError()

  // «Ver como»: la cookie solo cuenta para un dueño de este bar.
  const view = resolveViewAs({
    realRole: parsed.role,
    permissions: parsed.permissions,
    isPlatformAdmin: parsed.is_platform_admin,
    accounting: parsed.accounting,
    cookie: session ? undefined : (await cookies()).get(VIEW_AS_COOKIE)?.value,
    userId: user.id,
  })

  return {
    tenant: parsed.tenant,
    role: view.role,
    permissions: view.permissions,
    roleNames: view.viewAs ? (view.viewAs.name ? [view.viewAs.name] : null) : parsed.role_names,
    realRole: view.realRole,
    viewAs: view.viewAs,
    canViewAs: view.canViewAs,
    isPlatformAdmin: view.isPlatformAdmin,
    isSuperAdmin: parsed.is_platform_admin,
    memberships: parsed.memberships,
    accounting: view.accounting,
    branches: parsed.branches,
    user,
  }
}

/**
 * Identidad: solo el dueño, solo la contadora. Para lo que se le puede dar a un rol va `requirePermission`.
 */
export function requireRole(currentRole: TenantRole, allowed: ReadonlyArray<TenantRole>): void {
  if (!allowed.includes(currentRole)) {
    throw new RoleRequiredError()
  }
}

/** ¿Puede alguno de estos? Si no, `RoleRequiredError`, igual que `requireRole`. El dueño siempre puede. */
export function requirePermission(
  viewer: PermissionViewer,
  ...anyOf: [Permission, ...Permission[]]
): void {
  if (!can(viewer, ...anyOf)) throw new RoleRequiredError()
}

/** Lo mismo para los `authorize` que reciben lo que piden: un permiso, alguno de varios, o «dueño». */
export function requireNeed(viewer: PermissionViewer, need: AccessNeed): void {
  if (!meetsNeed(viewer, need)) throw new RoleRequiredError()
}
