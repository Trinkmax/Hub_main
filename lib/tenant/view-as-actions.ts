'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess } from './access'
import { TenantNotFoundError, UnauthenticatedError } from './errors'
import { DEFAULT_PERMISSIONS, homePathFor, readPermissions } from './permissions'
import { ROLE_LABELS } from './roles'
import { isTenantRole } from './types'
import { encodeViewAs, VIEW_AS_COOKIE, VIEW_AS_MAX_AGE_SECONDS, type ViewAsTarget } from './view-as'

export type ViewAsActionResult = { ok: false; error: string }

const inputSchema = z.object({
  slug: z.string().trim().min(1).max(64),
  /** Un rol de fábrica (`waiter`), uno del bar (su id) o `owner` para volver. */
  target: z.string().max(64),
})

/**
 * El rol como está HOY en el bar: con lo que el dueño le haya cambiado. Un rol propio va por su id; uno de fábrica, por su
 * nombre de siempre. La contadora no se edita. `null` = ese rol no existe (o se borró).
 */
async function loadTarget(tenantId: string, target: string): Promise<ViewAsTarget | null> {
  if (target === 'accountant') {
    return {
      role: 'accountant',
      key: 'accountant',
      name: ROLE_LABELS.accountant,
      permissions: [],
    }
  }
  const byBase = isTenantRole(target) ? target : null
  if (!byBase && !z.uuid().safeParse(target).success) return null
  const supabase = await createClient()
  const query = supabase
    .from('tenant_roles')
    .select('base, name, permissions')
    .eq('tenant_id', tenantId)
  const { data, error } = await (byBase
    ? query.eq('base', byBase).eq('is_builtin', true)
    : query.eq('id', target)
  ).maybeSingle()
  if (error) console.error('[view-as.role]', error.code, error.message)
  if (data && isTenantRole(data.base)) {
    return {
      role: data.base,
      key: target,
      name: data.name,
      permissions: readPermissions(data.permissions, data.base),
    }
  }
  return byBase
    ? {
        role: byBase,
        key: byBase,
        name: ROLE_LABELS[byBase],
        permissions: DEFAULT_PERMISSIONS[byBase],
      }
    : null
}

/**
 * «Ver como» (lib/tenant/view-as.ts): mirar el panel con otro rol, o volver a dueño con `target = 'owner'`. Solo un dueño
 * del bar. No toca la base: escribe o borra una cookie y lleva al inicio de ese rol.
 *
 * Si sale bien no vuelve (redirige); si no, devuelve el error para un toast.
 */
export async function setViewAs(slug: string, target: string): Promise<ViewAsActionResult> {
  const parsed = inputSchema.safeParse({ slug, target })
  if (!parsed.success) return { ok: false, error: 'Ese rol no existe.' }

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(parsed.data.slug)
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return { ok: false, error: 'Se cerró tu sesión. Volvé a entrar y probá de nuevo.' }
    }
    if (error instanceof TenantNotFoundError) {
      return { ok: false, error: 'No encontramos ese bar.' }
    }
    console.error('[view-as.set]', error instanceof Error ? error.message : 'unknown')
    return { ok: false, error: 'No pudimos cambiar de rol. Probá de nuevo.' }
  }

  if (!access.canViewAs) {
    return { ok: false, error: 'Solo un dueño del bar puede mirar el panel con otro rol.' }
  }

  const store = await cookies()
  if (parsed.data.target === 'owner') {
    store.delete(VIEW_AS_COOKIE)
    redirect(`/${access.tenant.slug}`)
  }

  const role = await loadTarget(access.tenant.id, parsed.data.target)
  if (!role) return { ok: false, error: 'Ese rol ya no existe. Recargá la página.' }
  store.set(VIEW_AS_COOKIE, encodeViewAs(access.user.id, role), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: VIEW_AS_MAX_AGE_SECONDS,
  })
  redirect(homePathFor(role, access.tenant.slug))
}
