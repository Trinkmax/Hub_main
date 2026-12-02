import 'server-only'

import { createClient } from '@/lib/supabase/server'
import { factoryRoles, type TeamRole, toTeamRole } from './team-roles'
import { isTenantRole, type TenantRole } from './types'

/** Los roles del bar, los de fábrica primero. Si no se pueden leer, los de fábrica (sin editar). */
export async function listTeamRoles(tenantId: string): Promise<{ roles: TeamRole[]; ok: boolean }> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tenant_roles')
    .select('id, base, is_builtin, name, description, color, permissions, updated_at')
    .eq('tenant_id', tenantId)
    .order('position', { ascending: true })
    .order('name', { ascending: true })
  if (error) {
    console.error('[team-roles.list]', error.code, error.message)
    return { roles: factoryRoles(), ok: false }
  }
  const roles = (data ?? []).map(toTeamRole).filter((role): role is TeamRole => role !== null)
  return roles.length > 0 ? { roles, ok: true } : { roles: factoryRoles(), ok: false }
}

type RpcMember = {
  id: string
  user_id: string
  email: string
  full_name: string | null
  role: string
}

export type TeamMember = {
  /** El id de la membership. */
  id: string
  userId: string
  email: string
  /** Su nombre o, si no lo cargó, lo que va antes de la arroba. */
  name: string
  fullName: string | null
  role: TenantRole
  roleIds: string[] | null
}

/** El equipo con sus roles. Solo para un dueño (`get_tenant_members`). */
export async function listTeamMembers(tenantId: string): Promise<{
  members: TeamMember[]
  ok: boolean
}> {
  const supabase = await createClient()
  const [people, ids] = await Promise.all([
    supabase.rpc('get_tenant_members', { p_tenant: tenantId }),
    supabase.from('memberships').select('user_id, role_ids').eq('tenant_id', tenantId),
  ])
  if (people.error) {
    console.error('[team-roles.members]', people.error.code, people.error.message)
    return { members: [], ok: false }
  }
  if (ids.error) console.error('[team-roles.members.roles]', ids.error.code, ids.error.message)
  const roleIds = new Map(
    (ids.data ?? []).map((row): [string, string[] | null] => [row.user_id, row.role_ids]),
  )
  const members = (people.data ?? []).flatMap((row: RpcMember): TeamMember[] => {
    if (!isTenantRole(row.role)) return []
    const fullName = row.full_name?.trim() || null
    return [
      {
        id: row.id,
        userId: row.user_id,
        email: row.email,
        name: fullName ?? row.email.split('@')[0] ?? row.email,
        fullName,
        role: row.role,
        roleIds: roleIds.get(row.user_id) ?? null,
      },
    ]
  })
  return { members, ok: ids.error === null }
}
