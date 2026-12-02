import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { getEffectiveFeatures } from '@/lib/platform/features'
import {
  canManagePurchasesAccess,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { rolesOf } from '@/lib/tenant/team-roles'
import { listTeamMembers, listTeamRoles } from '@/lib/tenant/team-roles-queries'
import { RolesBoard } from './_components/roles-board'

export const metadata = { title: 'Roles' }

/**
 * Qué ve cada rol (docs/features/roles-y-permisos.md). Los socios ven de un vistazo qué puede hacer cada uno y quién lo
 * tiene, lo cambian, y arman roles nuevos. Solo el dueño.
 */
export default async function RolesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ rol?: string }>
}) {
  const { tenantSlug } = await params
  const { rol } = await searchParams

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, ['owner'])
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const [{ roles, ok }, team] = await Promise.all([
    listTeamRoles(access.tenant.id),
    listTeamMembers(access.tenant.id),
  ])

  const people: Record<string, string[]> = {}
  for (const member of team.members) {
    const keys =
      member.role === 'owner' || member.role === 'accountant'
        ? [member.role]
        : rolesOf(member, roles).map((role) => role.id)
    for (const key of keys) people[key] = [...(people[key] ?? []), member.name]
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Equipo"
        title="Roles"
        description="Qué ve cada uno. Tocá un rol para cambiarle lo que puede, o armá uno nuevo. Quien tiene dos ve lo de los dos."
      />
      <RolesBoard
        tenantSlug={tenantSlug}
        barName={access.tenant.name}
        roles={roles}
        people={people}
        features={getEffectiveFeatures(access.tenant)}
        accounting={access.accounting.enabled && access.accounting.setUp}
        canGrantPurchases={canManagePurchasesAccess(access.accounting)}
        editable={ok}
        openRoleId={rol ?? null}
      />
    </div>
  )
}
