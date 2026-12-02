import 'server-only'
import { type AccountingScope, compareAccessRows, scopeOf } from '@/lib/accounting/access-levels'
import { joinRoleNames, rolesOf, sumPermissions } from '@/lib/tenant/team-roles'
import { listTeamMembers, listTeamRoles } from '@/lib/tenant/team-roles-queries'
import { bool, callRpcRows, isRecord, queryError, readerClient, str, strOrNull } from './shared'

/**
 * Accesos a Administración (H.17 «Accesos», H.18 «Administración es
 * privada»). Las filas de `acc_access` las ven los lectores (dueños con acceso
 * y la contadora); la lista de dueños sin acceso sale de `get_tenant_members`,
 * que solo puede llamar un dueño (la contadora no la ve).
 */

export type AccessSource = 'setup' | 'grant' | 'platform' | 'claim'

export type AccessPersonRow = {
  /** Fila de `acc_access`. */
  id: string
  userId: string
  displayName: string
  isAdmin: boolean
  /** El nivel: todo Administración, o solo compras y pagos. */
  scope: AccountingScope
  source: AccessSource
  grantedByName: string | null
  grantedAt: string
  revokedAt: string | null
  revokedByName: string | null
  revokeReason: string | null
  updatedAt: string
}

export type MemberName = {
  userId: string
  /** Nombre del perfil; si no hay, la parte local del email (nunca el email entero). */
  name: string
}

export type AccessOverview = {
  /** Con acceso vigente: primero quienes ven todo, después «solo compras y pagos»; por nombre. */
  active: AccessPersonRow[]
  /** Accesos quitados (historial), el más reciente primero. */
  revoked: AccessPersonRow[]
  /** Dueños del bar sin acceso vigente (solo si lo pide un dueño). */
  ownersWithoutAccess: MemberName[]
  /** Personas con el rol Contabilidad (solo si lo pide un dueño). */
  accountants: MemberName[]
  /**
   * Quienes entran a Compras y pagos porque su rol lo tiene (el Encargado, de fábrica; Equipo › Roles), con el nombre de
   * ese rol (solo si lo pide un dueño). No tienen fila en `acc_access`: el rol es la llave.
   */
  byRole: Array<MemberName & { roleLabel: string }>
  adminCount: number
}

function sourceOf(value: unknown): AccessSource {
  return value === 'setup' || value === 'platform' || value === 'claim' ? value : 'grant'
}

/** `user_id` → nombre visible en Administración (para «Cargado por», historia). */
export async function getMemberLabels(tenantId: string): Promise<Map<string, string>> {
  const raw = await callRpcRows('acc_member_labels', { p_tenant_id: tenantId })
  const out = new Map<string, string>()
  for (const row of raw) {
    const id = str(row.user_id)
    const label = str(row.label).trim()
    if (id && label) out.set(id, label)
  }
  return out
}

/** Quiénes dan accesos (para «Administración es privada»): solo nombres, sin repetir. */
export async function listAdminNames(tenantId: string): Promise<string[]> {
  const raw = await callRpcRows('acc_admin_names', { p_tenant_id: tenantId })
  const names: string[] = []
  for (const row of raw) {
    const name = str(row.display_name).trim()
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

/**
 * La pestaña «Accesos» de Ajustes: quién ve Administración, quién da accesos,
 * el historial y (para un dueño) los dueños sin acceso y las contadoras.
 * `includeMembers` solo para dueños: `get_tenant_members` es de dueños.
 */
export async function getAccessOverview(
  tenantId: string,
  opts: { includeMembers: boolean },
): Promise<AccessOverview> {
  const supabase = await readerClient()
  const [accessResult, labels, team, teamRoles] = await Promise.all([
    // Todas las columnas a propósito: `scope` (el nivel) llega con la migración de los accesos por
    // nivel, y pedirla por nombre rompería esta lectura si la app sale un rato antes que la base.
    supabase
      .from('acc_access')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('granted_at', { ascending: true })
      .limit(500),
    getMemberLabels(tenantId),
    opts.includeMembers ? listTeamMembers(tenantId) : Promise.resolve(null),
    opts.includeMembers ? listTeamRoles(tenantId) : Promise.resolve(null),
  ])
  if (accessResult.error) throw queryError('acc_access', accessResult.error)

  const rows: AccessPersonRow[] = ((accessResult.data ?? []) as unknown[])
    .filter(isRecord)
    .map((row) => {
      const revokedBy = strOrNull(row.revoked_by)
      return {
        id: str(row.id),
        userId: str(row.user_id),
        displayName: str(row.display_name),
        isAdmin: bool(row.is_admin),
        scope: scopeOf(row.scope),
        source: sourceOf(row.source),
        grantedByName: strOrNull(row.granted_by_name),
        grantedAt: str(row.granted_at),
        revokedAt: strOrNull(row.revoked_at),
        revokedByName: revokedBy ? (labels.get(revokedBy) ?? null) : null,
        revokeReason: strOrNull(row.revoke_reason),
        updatedAt: str(row.updated_at),
      }
    })

  const active = rows.filter((r) => r.revokedAt === null).sort(compareAccessRows)
  const revoked = rows
    .filter((r) => r.revokedAt !== null)
    .sort((a, b) => (b.revokedAt ?? '').localeCompare(a.revokedAt ?? ''))

  const ownersWithoutAccess: MemberName[] = []
  const accountants: MemberName[] = []
  const byRole: AccessOverview['byRole'] = []
  if (team && teamRoles) {
    if (!team.ok) throw new Error('get_tenant_members')
    const withAccess = new Set(active.map((r) => r.userId))
    for (const member of team.members) {
      const person: MemberName = { userId: member.userId, name: member.name || 'Sin nombre' }
      if (member.role === 'owner') {
        if (!withAccess.has(member.userId)) ownersWithoutAccess.push(person)
      } else if (member.role === 'accountant') {
        accountants.push(person)
      } else {
        // De sus roles, los que abren Compras y pagos.
        const doors = rolesOf(member, teamRoles.roles).filter((role) =>
          sumPermissions([role]).includes('accounting_purchases'),
        )
        if (doors.length > 0) {
          byRole.push({ ...person, roleLabel: joinRoleNames(doors.map((role) => role.name)) })
        }
      }
    }
    for (const list of [ownersWithoutAccess, accountants, byRole]) {
      list.sort((a, b) => a.name.localeCompare(b.name, 'es'))
    }
  }

  return {
    active,
    revoked,
    ownersWithoutAccess,
    accountants,
    byRole,
    adminCount: active.filter((r) => r.isAdmin).length,
  }
}
