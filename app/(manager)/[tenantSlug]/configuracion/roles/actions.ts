'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { EDITABLE_BASES, PERMISSIONS } from '@/lib/tenant/permissions'
import { ROLE_PALETTE } from '@/lib/tenant/team-roles'

/**
 * Los roles del bar (docs/features/roles-y-permisos.md). Solo un dueño. Lo valida, lo guarda y lo audita la base
 * (`save_tenant_role`, `delete_tenant_role`); acá se corta antes y se dice en castellano qué pasó.
 */

export type RoleActionState =
  | { ok: true; id: string }
  | { ok: false; message: string; field?: 'name' }

const roleSchema = z.object({
  slug: z.string().trim().min(1).max(64),
  /** `null` = uno nuevo. */
  id: z.uuid().nullable(),
  base: z.enum(EDITABLE_BASES),
  name: z
    .string()
    .trim()
    .min(2, 'Ponele un nombre de al menos 2 letras.')
    .max(40, 'El nombre es muy largo: hasta 40 letras.'),
  description: z.string().trim().max(240).nullable(),
  color: z.enum(ROLE_PALETTE as [string, ...string[]]).nullable(),
  /** `null` = volver a como viene de fábrica (solo uno de fábrica). */
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).nullable(),
  /** Lo que tenía cuando se abrió: si otro dueño lo cambió mientras, no se lo pisa. */
  updatedAt: z.string().max(40).nullable(),
})

export type SaveRoleInput = z.input<typeof roleSchema>

const GENERIC = 'No pudimos guardar el rol. Probá de nuevo.'
const NO_ACCESS = 'Solo un dueño puede cambiar los roles.'
const PURCHASES_ADMIN_ONLY =
  '«Compras y pagos» abre una parte de Administración: solo quien administra los accesos puede dárselo o sacárselo a un rol.'

/** Los errores de la base, en palabras. */
function roleErrorMessage(message: string): { message: string; field?: 'name' } | null {
  if (message.includes('encargado_requires_acc_admin')) return { message: PURCHASES_ADMIN_ONLY }
  if (message.includes('role_name_taken')) {
    return { message: 'Ya hay un rol con ese nombre.', field: 'name' }
  }
  if (message.includes('role_without_permissions')) {
    return { message: 'Prendé al menos una cosa: un rol que no ve nada no sirve.' }
  }
  if (message.includes('stale_role')) {
    return { message: 'Alguien cambió este rol mientras lo editabas. Cerralo y abrilo de nuevo.' }
  }
  if (message.includes('role_in_use')) {
    return { message: 'Hay gente con este rol. Cambiales el rol primero y después borralo.' }
  }
  if (message.includes('role_not_found')) {
    return { message: 'Ese rol ya no existe. Recargá la página.' }
  }
  if (message.includes('too_many_roles')) {
    return { message: 'Llegaste al máximo de 30 roles propios. Borrá alguno que no uses.' }
  }
  if (message.includes('invalid_role')) return { message: 'Falta un dato del rol o está mal.' }
  if (message.includes('forbidden')) return { message: NO_ACCESS }
  return null
}

async function ownerAccess(slug: string): Promise<TenantAccess | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireRole(access.role, ['owner'])
    return access
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

export async function saveTeamRole(input: SaveRoleInput): Promise<RoleActionState> {
  const parsed = roleSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      message: issue?.path[0] === 'name' ? issue.message : 'Falta un dato del rol o está mal.',
      ...(issue?.path[0] === 'name' ? { field: 'name' as const } : {}),
    }
  }
  const { slug, id, base, name, description, color, permissions, updatedAt } = parsed.data
  const access = await ownerAccess(slug)
  if (!access) return { ok: false, message: NO_ACCESS }
  if (permissions && permissions.length === 0) {
    return { ok: false, message: 'Prendé al menos una cosa: un rol que no ve nada no sirve.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('save_tenant_role', {
    p_tenant_id: access.tenant.id,
    // Uno nuevo va sin id: la función lo distingue por `null`, que el tipo generado no contempla.
    p_role_id: id as string,
    p_payload: {
      base,
      name,
      description,
      color,
      ...(permissions ? { permissions } : {}),
      ...(id && updatedAt ? { expected_updated_at: updatedAt } : {}),
    },
  })
  if (error) {
    const known = roleErrorMessage(error.message ?? '')
    if (known) return { ok: false, ...known }
    console.error('[roles.save]', error.code, error.message)
    return { ok: false, message: GENERIC }
  }

  revalidatePath(`/${slug}/configuracion`, 'layout')
  const saved = data as { id?: string } | null
  return { ok: true, id: saved?.id ?? id ?? '' }
}

export async function deleteTeamRole(slug: string, roleId: string): Promise<RoleActionState> {
  const parsed = z.uuid().safeParse(roleId)
  if (!parsed.success) return { ok: false, message: 'Ese rol ya no existe. Recargá la página.' }
  const access = await ownerAccess(slug)
  if (!access) return { ok: false, message: NO_ACCESS }

  const supabase = await createClient()
  const { error } = await supabase.rpc('delete_tenant_role', {
    p_tenant_id: access.tenant.id,
    p_role_id: parsed.data,
  })
  if (error) {
    const known = roleErrorMessage(error.message ?? '')
    if (known) return { ok: false, ...known }
    console.error('[roles.delete]', error.code, error.message)
    return { ok: false, message: 'No pudimos borrar el rol. Probá de nuevo.' }
  }
  revalidatePath(`/${slug}/configuracion`, 'layout')
  return { ok: true, id: parsed.data }
}
