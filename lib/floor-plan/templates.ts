'use server'

import type { SupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { createClient } from '@/lib/supabase/server'
import {
  FLOOR_PLAN_EDIT_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { canUseFloorPlan } from './access'
import {
  type ApplyResult,
  type PlanTemplate,
  TEMPLATE_NAME_MAX,
  templateErrorMessage,
} from './templates-model'

/**
 * Plantillas del plano (29/11/2026): guardar cómo está dibujado un sector o toda la sucursal, y volver a eso.
 * Las usan los que editan el plano (dueño y caja); la base lo controla otra vez en cada función `fp_*`.
 */

type Result<T> = { ok: true; data: T } | { ok: false; message: string }

const NO_ACCESS = { ok: false as const, message: 'Las plantillas las usan el dueño y la caja.' }
const INVALID = { ok: false as const, message: 'Revisá los datos.' }
const id = z.string().uuid()
const name = z.string().trim().min(1, 'Ponele un nombre a la plantilla.').max(TEMPLATE_NAME_MAX)

async function authorize(slug: string): Promise<{ tenantId: string; userId: string } | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireRole(access.role, FLOOR_PLAN_EDIT_ROLES)
    if (!canUseFloorPlan(access.tenant, access.isPlatformAdmin)) return null
    return { tenantId: access.tenant.id, userId: access.user.id }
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

async function db(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

function refresh(slug: string) {
  revalidatePath(`/${slug}/local/mesas`)
  revalidatePath(`/${slug}/salon/plano`)
  revalidatePath(`/${slug}/salon/mapa`)
}

/** Las plantillas de una sucursal (las guardadas y las automáticas para volver atrás). */
export async function listTemplates(
  slug: string,
  branchId: string,
): Promise<Result<PlanTemplate[]>> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  if (!id.safeParse(branchId).success) return INVALID
  const { data, error } = await (await db())
    .from('floor_plan_templates')
    .select(
      'id, name, kind, area_id, tables_count, seats_count, created_by_name, created_at, updated_at',
    )
    .eq('tenant_id', access.tenantId)
    .eq('branch_id', branchId)
    .order('updated_at', { ascending: false })
    .limit(60)
  if (error) {
    console.error('[floor-plan.templates.list]', error.message)
    return { ok: false, message: 'No pude leer las plantillas. Probá de nuevo.' }
  }
  return { ok: true, data: (data ?? []) as PlanTemplate[] }
}

const saveSchema = z.object({
  branchId: id,
  /** `null` = toda la sucursal. */
  areaId: id.nullable(),
  name,
  /** Pisar esa plantilla con lo de ahora (en vez de crear otra). */
  replaceId: id.nullish(),
})

export async function saveTemplate(
  slug: string,
  input: z.input<typeof saveSchema>,
): Promise<Result<{ id: string; tables: number; seats: number }>> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  const parsed = saveSchema.safeParse(input)
  if (!parsed.success)
    return { ok: false, message: parsed.error.issues[0]?.message ?? INVALID.message }
  const { data, error } = await (await db()).rpc('fp_save_template', {
    p_branch_id: parsed.data.branchId,
    p_area_id: parsed.data.areaId,
    p_name: parsed.data.name,
    p_replace: parsed.data.replaceId ?? null,
  })
  if (error) {
    console.error('[floor-plan.templates.save]', error.message)
    return { ok: false, message: templateErrorMessage(error.message) }
  }
  const saved = data as { id: string; tables: number; seats: number }
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: parsed.data.replaceId ? 'floor.template_updated' : 'floor.template_saved',
    entity: 'floor_plan_template',
    entityId: saved.id,
    payload: { name: parsed.data.name, scope: parsed.data.areaId ? 'area' : 'branch' },
  })
  return { ok: true, data: saved }
}

export async function applyTemplate(
  slug: string,
  templateId: string,
): Promise<Result<ApplyResult>> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  if (!id.safeParse(templateId).success) return INVALID
  const { data, error } = await (await db()).rpc('fp_apply_template', { p_template_id: templateId })
  if (error) {
    console.error('[floor-plan.templates.apply]', error.message)
    return { ok: false, message: templateErrorMessage(error.message) }
  }
  const result = data as ApplyResult & { applied: boolean }
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: 'floor.template_applied',
    entity: 'floor_plan_template',
    entityId: templateId,
    payload: {
      tables: result.tables,
      created: result.created,
      turned_off: result.turned_off,
      kept_busy: result.kept_busy,
      undo_id: result.undo_id,
    },
  })
  refresh(slug)
  return {
    ok: true,
    data: {
      tables: result.tables,
      seats: result.seats,
      created: result.created,
      turned_off: result.turned_off,
      kept_busy: result.kept_busy ?? [],
      undo_id: result.undo_id ?? null,
    },
  }
}

export async function renameTemplate(
  slug: string,
  templateId: string,
  newName: string,
): Promise<Result<{ name: string }>> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  const parsedName = name.safeParse(newName)
  if (!id.safeParse(templateId).success || !parsedName.success) return INVALID
  const { error } = await (await db()).rpc('fp_rename_template', {
    p_template_id: templateId,
    p_name: parsedName.data,
  })
  if (error) {
    console.error('[floor-plan.templates.rename]', error.message)
    return { ok: false, message: templateErrorMessage(error.message) }
  }
  return { ok: true, data: { name: parsedName.data } }
}

export async function deleteTemplate(slug: string, templateId: string): Promise<Result<null>> {
  const access = await authorize(slug)
  if (!access) return NO_ACCESS
  if (!id.safeParse(templateId).success) return INVALID
  const { error } = await (await db()).rpc('fp_delete_template', { p_template_id: templateId })
  if (error) {
    console.error('[floor-plan.templates.delete]', error.message)
    return { ok: false, message: templateErrorMessage(error.message) }
  }
  await logAudit({
    tenantId: access.tenantId,
    userId: access.userId,
    action: 'floor.template_deleted',
    entity: 'floor_plan_template',
    entityId: templateId,
  })
  return { ok: true, data: null }
}
