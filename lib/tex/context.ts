import 'server-only'

import { getBranchScope } from '@/lib/branches/scope'
import { todayInCordoba } from '@/lib/dates'
import { getEffectiveFeatures } from '@/lib/platform/features'
import {
  RoleRequiredError,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { roleNamesLabel } from '@/lib/tenant/roles'
import { texBranchView } from './branch'
import { usesTex } from './enabled'
import type { TexToolContext } from './tools/types'

export type TexContextResult =
  | { ok: true; ctx: TexToolContext }
  | { ok: false; status: number; message: string }

export async function texContext(slug: string): Promise<TexContextResult> {
  try {
    const access = await requireTenantAccess(slug)
    if (!usesTex(access)) {
      return { ok: false, status: 403, message: 'Tex no está disponible para tu rol.' }
    }
    const { accounting } = access
    // La sucursal que mira este dispositivo (la misma de las pantallas): con ella lee y prepara lo de cada local.
    const scope = await getBranchScope(slug)
    return {
      ok: true,
      ctx: {
        slug,
        tenantId: access.tenant.id,
        tenantName: access.tenant.name,
        userId: access.user.id,
        role: access.role,
        roleLabel: roleNamesLabel(access.role, access.roleNames),
        permissions: access.permissions,
        features: getEffectiveFeatures(access.tenant),
        isAccountant: access.role === 'accountant',
        access: {
          read: accounting.enabled && accounting.read,
          write: accounting.enabled && accounting.write,
          admin: accounting.enabled && accounting.admin,
          purchasesOnly: accounting.enabled && !accounting.read && accounting.buyRead === true,
        },
        today: todayInCordoba(),
        branch: texBranchView(scope),
      },
    }
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return { ok: false, status: 401, message: 'Tu sesión venció. Volvé a entrar.' }
    }
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) {
      return { ok: false, status: 403, message: 'No tenés acceso a este bar.' }
    }
    console.error('[tex.context]', error instanceof Error ? error.name : 'desconocido')
    return { ok: false, status: 500, message: 'Se me trabó algo. Probá de nuevo.' }
  }
}
