import { IdCard, ShieldCheck, UsersRound } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { getEffectiveFeatures } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import {
  canManageAccountant,
  canManagePurchasesAccess,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { permissionsForFeatures } from '@/lib/tenant/permissions'
import { listTeamMembers, listTeamRoles } from '@/lib/tenant/team-roles-queries'
import { CreateMemberForm } from './_create-member-form'
import { MemberBranches } from './_member-branches'
import { MemberRow } from './_member-row'

export const metadata = { title: 'Equipo' }

export default async function EquipoPage({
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

  const supabase = await createClient()
  const user = access.user

  const [{ roles }, { members }] = await Promise.all([
    listTeamRoles(access.tenant.id),
    listTeamMembers(access.tenant.id),
  ])
  const available = permissionsForFeatures(getEffectiveFeatures(access.tenant))
  const canAddAccountant = canManageAccountant(access.accounting)
  const canGrantPurchases = canManagePurchasesAccess(access.accounting)

  // Dónde trabaja cada uno (docs/features/sucursales.md). Un dueño lee las asignaciones de todo su bar.
  const branches = access.branches
  const assigned = new Map<string, string[]>()
  if (branches.length > 1) {
    const { data: rowsBranches, error: branchesError } = await supabase
      .from('membership_branches')
      .select('user_id, branch_id')
      .eq('tenant_id', access.tenant.id)
    if (branchesError) {
      console.error('[equipo] membership_branches', branchesError.code, branchesError.message)
    }
    for (const row of rowsBranches ?? []) {
      assigned.set(row.user_id, [...(assigned.get(row.user_id) ?? []), row.branch_id])
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Configuración"
        title="Equipo"
        description="Sumá a tu staff con email y contraseña. Cada rol ve solo lo que necesita y cada persona, solo sus sucursales."
      />

      <div className="card-hairline relative overflow-hidden rounded-xl border bg-card">
        <div className="border-b border-border/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            <h2 className="font-serif text-lg font-semibold tracking-tight">Sumar miembro</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Crear cuenta con email + contraseña. Si el email ya existe en HUB, le damos acceso al
            bar sin tocarle la contraseña actual.
          </p>
        </div>
        <div className="p-5">
          <CreateMemberForm
            tenantSlug={tenantSlug}
            roles={roles}
            available={available}
            canAddAccountant={canAddAccountant}
            canGrantPurchases={canGrantPurchases}
            initialRoles={rol === 'accountant' && canAddAccountant ? ['accountant'] : []}
          />
        </div>
      </div>

      <section className="space-y-3">
        <header className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-serif text-lg font-semibold tracking-tight">
            <UsersRound className="size-4 text-muted-foreground" />
            Miembros{' '}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              {members.length}
            </span>
          </h2>
          <Button asChild variant="outline" size="sm">
            <Link href={`/${tenantSlug}/configuracion/roles`}>
              <IdCard className="size-4" aria-hidden />
              Qué ve cada rol
            </Link>
          </Button>
        </header>
        <div className="card-hairline divide-y divide-border/60 overflow-hidden rounded-xl border bg-card">
          {members.map((m) => (
            <MemberRow
              key={m.id}
              member={m}
              tenantSlug={tenantSlug}
              isCurrentUser={user.id === m.userId}
              roles={roles}
              available={available}
              canAddAccountant={canAddAccountant}
              canGrantPurchases={canGrantPurchases}
              branches={
                branches.length > 1 ? (
                  <MemberBranches
                    tenantSlug={tenantSlug}
                    userId={m.userId}
                    role={m.role}
                    branches={branches}
                    assigned={assigned.get(m.userId) ?? []}
                  />
                ) : null
              }
            />
          ))}
        </div>
      </section>
    </div>
  )
}
