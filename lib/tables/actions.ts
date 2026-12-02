'use server'

import { revalidatePath } from 'next/cache'
import type { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { updateTableSchema } from './schemas'

export type TableActionState =
  | { ok: true; message?: string; tableId?: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string> }

async function authorize(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    // Número y lugares de una mesa: lo cambian los que editan el plano (el encargado, de fábrica). Nacho, 28/11: «que
    // Mili y Simón, que son los encargados, puedan sumar lugares a las mesas y cambiarles los números».
    requirePermission(access, 'floor_plan')
    return { tenant: access.tenant, role: access.role }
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

function flattenIssues(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_'
    if (!out[key]) out[key] = issue.message
  }
  return out
}

export async function updateTable(
  slug: string,
  _prev: TableActionState,
  formData: FormData,
): Promise<TableActionState> {
  const access = await authorize(slug)
  if (!access) return { ok: false, message: 'No tenés permiso.' }

  const parsed = updateTableSchema.safeParse({
    id: formData.get('id'),
    label: formData.get('label'),
    capacity: formData.get('capacity'),
  })
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Datos inválidos',
      fieldErrors: flattenIssues(parsed.error),
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false, message: 'No autenticado.' }

  const { error } = await supabase
    .from('physical_tables')
    .update({
      label: parsed.data.label,
      capacity: parsed.data.capacity,
    })
    .eq('id', parsed.data.id)
    .eq('tenant_id', access.tenant.id)

  if (error) {
    console.error('[tables.updateTable]', error.message)
    return { ok: false, message: 'No se pudo actualizar la mesa.' }
  }

  await logAudit({
    tenantId: access.tenant.id,
    userId: user.id,
    action: 'update',
    entity: 'physical_table',
    entityId: parsed.data.id,
    payload: { label: parsed.data.label, capacity: parsed.data.capacity },
  })

  revalidatePath(`/${slug}/local/mesas`)
  revalidatePath(`/${slug}/salon/plano`)
  return { ok: true, tableId: parsed.data.id }
}
