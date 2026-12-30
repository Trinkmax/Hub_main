import 'server-only'

import { getEffectiveFeatures } from '@/lib/platform/features'
import { getManagerForUser } from '@/lib/salon/queries'
import { requireTenantAccess } from '@/lib/tenant'
import type { SummaryLine } from '@/lib/tenant/permissions'
import { ROLE_COLORS, roleNamesLabel } from '@/lib/tenant/roles'
import { opensInClaude } from './opens'
import { nameFromEmail } from './words'

/** De quién es la credencial y qué abre: lo que muestran la pantalla de permiso y «Claude» en el panel. */
export type CredentialHolder = {
  name: string
  email: string
  roleLabel: string
  color: string
  barName: string
  /** Las sucursales que ve, si hay más de una. */
  branches: string[]
  opens: SummaryLine[]
}

/** El nombre con el que la conocen en el bar; sin uno, el de su mail. */
async function personName(tenantId: string, userId: string, email: string): Promise<string> {
  try {
    const manager = await getManagerForUser({ tenantId, userId })
    if (manager?.display_name.trim()) return manager.display_name.trim()
  } catch (error) {
    console.error('[mcp.holder]', error instanceof Error ? error.name : 'desconocido')
  }
  return nameFromEmail(email)
}

export async function credentialHolder(slug: string): Promise<CredentialHolder> {
  const access = await requireTenantAccess(slug)
  const email = access.user.email ?? ''
  return {
    name: await personName(access.tenant.id, access.user.id, email),
    email,
    roleLabel: roleNamesLabel(access.role, access.roleNames),
    color: ROLE_COLORS[access.role],
    barName: access.tenant.name,
    branches: access.branches.length > 1 ? access.branches.map((branch) => branch.name) : [],
    opens: opensInClaude({
      permissions: access.permissions,
      features: getEffectiveFeatures(access.tenant),
      accounting: access.accounting,
    }),
  }
}
