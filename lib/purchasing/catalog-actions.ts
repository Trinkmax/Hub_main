'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { getBranchScope } from '@/lib/branches/scope'
import { canonicalPhone, formatPhoneForDisplay } from '@/lib/phone'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import {
  eventPlanSchema,
  itemSchema,
  recipeDeleteSchema,
  recipeLinesSchema,
  recipeSchema,
  settingsSchema,
  supplierPartySchema,
  supplierSchema,
  zoneDeleteSchema,
  zoneOrderSchema,
  zoneSchema,
} from './schemas'

/**
 * Lo que antes se editaba en la planilla (INSUMOS, PROVEEDORES, RECETAS, SECTORES, CONFIG) y ahora se edita
 * en el panel. Es de quien maneja Compras (permiso `purchasing`; policies `pur_*_owner_write`).
 */

export type CatalogResult<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; message: string }

const NO_ACCESS = 'Tu rol no edita Compras.'
const GENERIC = 'No se pudo guardar. Probá de nuevo en un momento.'

async function authorize(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'purchasing')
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

function revalidateAll(slug: string) {
  revalidatePath(`/${slug}/compras`, 'layout')
  revalidatePath(`/${slug}/salon/stock`, 'layout')
}

/** La tabla todavía no existe (la migración `compras_zonas_por_sucursal` no se aplicó). */
function missingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

/**
 * La sucursal que se pidió, si es una que esta persona ve (docs/features/compras.md › Por sucursal). `null` = no vino:
 * como antes de las sucursales, lo de la principal.
 */
async function visibleBranch(
  slug: string,
  branchId: string | null | undefined,
): Promise<{ ok: true; id: string | null } | { ok: false; message: string }> {
  if (!branchId) return { ok: true, id: null }
  const scope = await getBranchScope(slug)
  return scope.branches.some((branch) => branch.id === branchId)
    ? { ok: true, id: branchId }
    : { ok: false, message: 'Esa sucursal no es tuya.' }
}

function firstIssue(error: { issues: Array<{ message: string }> }): string {
  return error.issues[0]?.message ?? 'Revisá los datos.'
}

function dbError(
  where: string,
  error: { code?: string },
  duplicate?: string,
): { ok: false; message: string } {
  console.error(`[purchasing.${where}]`, { code: error.code })
  if (error.code === '23505' && duplicate) return { ok: false, message: duplicate }
  return { ok: false, message: GENERIC }
}

// ─── Insumos ──────────────────────────────────────────────────────────────────

export async function saveItem(input: unknown): Promise<CatalogResult<{ id: string }>> {
  const parsed = itemSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const branch = await visibleBranch(v.slug, v.branchId)
  if (!branch.ok) return branch
  const db = await createClient()
  // Lo del insumo, que es de todo el bar.
  const shared = {
    code: v.code,
    name: v.name,
    brand: v.brand,
    unit: v.unit,
    frequency: v.frequency,
    pack_label: v.packLabel,
    pack_size: v.packSize,
    supplier_id: v.supplierId,
    notes: v.notes,
    active: v.active,
    updated_by: auth.userId,
  }
  // La zona y el objetivo en el insumo: los de la principal (sin sucursal, como antes).
  const legacy = { zone_id: v.zoneId, target_qty: v.targetQty }
  const res = v.id
    ? await db
        .from('pur_items')
        .update(branch.id ? shared : { ...shared, ...legacy })
        .eq('tenant_id', auth.tenantId)
        .eq('id', v.id)
        .select('id')
        .single()
    : await db
        .from('pur_items')
        .insert({
          ...shared,
          // Uno nuevo: la zona y el objetivo, solo en la sucursal donde se carga (abajo). Las otras lo deciden (sin
          // objetivo no se pide solo en una sucursal que no lo usa).
          ...(branch.id ? {} : legacy),
          tenant_id: auth.tenantId,
          created_by: auth.userId,
        })
        .select('id')
        .single()
  if (res.error) return dbError('saveItem', res.error, 'Ya hay un insumo con ese código.')
  if (branch.id) {
    // Dónde se guarda y cuánto tiene que haber en la sucursal que se mira.
    const place = await db.from('pur_item_branches').upsert(
      {
        item_id: res.data.id,
        branch_id: branch.id,
        tenant_id: auth.tenantId,
        zone_id: v.zoneId,
        target_qty: v.targetQty,
        updated_by: auth.userId,
      },
      { onConflict: 'item_id,branch_id' },
    )
    if (place.error && !missingTable(place.error)) {
      // Uno nuevo no queda a medias: si su lugar no entra, se saca (si no, otro intento lo duplicaría).
      if (!v.id) {
        await db.from('pur_items').delete().eq('tenant_id', auth.tenantId).eq('id', res.data.id)
      }
      if (place.error.code === '23503') {
        return {
          ok: false,
          message: 'Esa zona ya no está en el recorrido de esta sucursal: elegí otra.',
        }
      }
      return dbError('saveItem', place.error)
    }
    if (place.error) {
      // Sin la migración, la zona y el objetivo van en el insumo, como antes.
      const fallback = await db
        .from('pur_items')
        .update(legacy)
        .eq('tenant_id', auth.tenantId)
        .eq('id', res.data.id)
      if (fallback.error) return dbError('saveItem', fallback.error)
    }
  }
  revalidateAll(v.slug)
  return { ok: true, id: res.data.id }
}

// ─── Zonas ────────────────────────────────────────────────────────────────────

export async function saveZone(input: unknown): Promise<CatalogResult<{ id: string }>> {
  const parsed = zoneSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const branch = await visibleBranch(v.slug, v.branchId)
  if (!branch.ok) return branch
  const db = await createClient()
  // Una zona nueva va al final del recorrido de su sucursal.
  const lastQuery = db
    .from('pur_zones')
    .select('sort_order')
    .eq('tenant_id', auth.tenantId)
    .order('sort_order', { ascending: false })
    .limit(1)
  const last = v.id
    ? null
    : await (branch.id ? lastQuery.eq('branch_id', branch.id) : lastQuery).maybeSingle()
  const res = v.id
    ? await db
        .from('pur_zones')
        .update({ name: v.name, area: v.area })
        .eq('tenant_id', auth.tenantId)
        .eq('id', v.id)
        .select('id')
        .single()
    : await db
        .from('pur_zones')
        .insert({
          tenant_id: auth.tenantId,
          // Sin sucursal, la base pone la principal.
          ...(branch.id ? { branch_id: branch.id } : {}),
          name: v.name,
          area: v.area,
          sort_order: (last?.data?.sort_order ?? 0) + 10,
        })
        .select('id')
        .single()
  if (res.error) {
    return dbError(
      'saveZone',
      res.error,
      branch.id
        ? 'Esta sucursal ya tiene una zona con ese nombre.'
        : 'Ya hay una zona con ese nombre.',
    )
  }
  revalidateAll(v.slug)
  return { ok: true, id: res.data.id }
}

/** El orden del recorrido: el de la lista que manda el panel. */
export async function reorderZones(input: unknown): Promise<CatalogResult> {
  const parsed = zoneOrderSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const auth = await authorize(parsed.data.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const results = await Promise.all(
    parsed.data.ids.map((id, i) =>
      db
        .from('pur_zones')
        .update({ sort_order: (i + 1) * 10 })
        .eq('tenant_id', auth.tenantId)
        .eq('id', id),
    ),
  )
  const failed = results.find((r) => r.error)
  if (failed?.error) return dbError('reorderZones', failed.error)
  revalidateAll(parsed.data.slug)
  return { ok: true }
}

/** Una zona se borra; sus insumos quedan «sin zona» (la base los suelta, no los borra). */
export async function deleteZone(input: unknown): Promise<CatalogResult> {
  const parsed = zoneDeleteSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const auth = await authorize(parsed.data.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { error } = await db
    .from('pur_zones')
    .delete()
    .eq('tenant_id', auth.tenantId)
    .eq('id', parsed.data.id)
  if (error) return dbError('deleteZone', error)
  revalidateAll(parsed.data.slug)
  return { ok: true }
}

// ─── Proveedores ─────────────────────────────────────────────────────────────

export async function saveSupplier(input: unknown): Promise<CatalogResult<{ id: string }>> {
  const parsed = supplierSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  let whatsapp: string | null = null
  if (v.whatsapp) {
    const e164 = canonicalPhone(v.whatsapp)
    if (!e164)
      return {
        ok: false,
        message: 'El WhatsApp no parece un número: escribilo con la característica (351…).',
      }
    whatsapp = e164.replace(/\D/g, '')
  }
  const db = await createClient()
  const row = {
    name: v.name,
    contact_name: v.contactName,
    whatsapp,
    delivery_weekdays: [...new Set(v.deliveryWeekdays)].sort(),
    lead_days: v.leadDays,
    notes: v.notes,
    active: v.active,
    updated_by: auth.userId,
  }
  const res = v.id
    ? await db
        .from('pur_suppliers')
        .update(row)
        .eq('tenant_id', auth.tenantId)
        .eq('id', v.id)
        .select('id')
        .single()
    : await db
        .from('pur_suppliers')
        .insert({ ...row, tenant_id: auth.tenantId, created_by: auth.userId })
        .select('id')
        .single()
  if (res.error) return dbError('saveSupplier', res.error, 'Ya hay un proveedor con ese nombre.')
  // Los días en que le entrega a cada sucursal, si no son los suyos (`null` = los del proveedor).
  for (const entry of v.branchWeekdays ?? []) {
    const branch = await visibleBranch(v.slug, entry.branchId)
    if (!branch.ok || !branch.id) return { ok: false, message: 'Esa sucursal no es tuya.' }
    const own =
      entry.weekdays === null
        ? await db
            .from('pur_supplier_branches')
            .delete()
            .eq('tenant_id', auth.tenantId)
            .eq('supplier_id', res.data.id)
            .eq('branch_id', branch.id)
        : await db.from('pur_supplier_branches').upsert(
            {
              supplier_id: res.data.id,
              branch_id: branch.id,
              tenant_id: auth.tenantId,
              delivery_weekdays: [...new Set(entry.weekdays)].sort(),
              updated_by: auth.userId,
            },
            { onConflict: 'supplier_id,branch_id' },
          )
    if (own.error) {
      if (missingTable(own.error) && entry.weekdays === null) continue
      return dbError('saveSupplier', own.error)
    }
  }
  revalidateAll(v.slug)
  return { ok: true, id: res.data.id }
}

/** Lo que queda en la ficha después de unir: los días, la anticipación y el WhatsApp pueden venir de allá. */
export type SupplierSynced = {
  deliveryWeekdays: number[]
  leadDays: number
  whatsappDisplay: string | null
}

/**
 * Une una razón social de Administración al proveedor (Vittis factura con dos). Al unir, la base completa lo
 * que falte de cada lado (trigger `pur_supplier_parties_linked`) y desde ahí los días de entrega, la
 * anticipación y el teléfono quedan iguales. Hace falta poder editar Administración (policy de la tabla).
 */
export async function linkSupplierParty(
  input: unknown,
): Promise<CatalogResult<{ supplier: SupplierSynced; partyName: string }>> {
  const parsed = supplierPartySchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const party = await db
    .from('acc_parties')
    .select('id, name')
    .eq('tenant_id', auth.tenantId)
    .eq('id', v.partyId)
    .maybeSingle()
  if (party.error) return dbError('linkSupplierParty', party.error)
  if (!party.data) {
    return {
      ok: false,
      message: 'No encontramos ese proveedor en Administración (o no tenés acceso).',
    }
  }
  const ins = await db.from('pur_supplier_parties').insert({
    tenant_id: auth.tenantId,
    supplier_id: v.supplierId,
    acc_party_id: v.partyId,
    created_by: auth.userId,
  })
  if (ins.error) {
    if (ins.error.code === '42501') {
      return { ok: false, message: 'Para unirlo tenés que poder cargar en Administración.' }
    }
    return dbError(
      'linkSupplierParty',
      ins.error,
      'Esa razón social ya está unida a otro proveedor de Compras: soltala de ese primero.',
    )
  }
  const row = await db
    .from('pur_suppliers')
    .select('delivery_weekdays, lead_days, whatsapp')
    .eq('tenant_id', auth.tenantId)
    .eq('id', v.supplierId)
    .single()
  if (row.error) return dbError('linkSupplierParty', row.error)
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'purchasing.supplier_party_linked',
    entity: 'pur_supplier',
    entityId: v.supplierId,
    payload: { acc_party_id: v.partyId },
  })
  revalidateAll(v.slug)
  revalidatePath(`/${v.slug}/administracion`, 'layout')
  return {
    ok: true,
    partyName: party.data.name,
    supplier: {
      deliveryWeekdays: (row.data.delivery_weekdays ?? []).map(Number),
      leadDays: row.data.lead_days,
      whatsappDisplay: row.data.whatsapp ? formatPhoneForDisplay(`+${row.data.whatsapp}`) : null,
    },
  }
}

/** Suelta una razón social: los datos quedan como están, de los dos lados; solo dejan de seguirse. */
export async function unlinkSupplierParty(input: unknown): Promise<CatalogResult> {
  const parsed = supplierPartySchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { data, error } = await db
    .from('pur_supplier_parties')
    .delete()
    .eq('tenant_id', auth.tenantId)
    .eq('supplier_id', v.supplierId)
    .eq('acc_party_id', v.partyId)
    .select('id')
  if (error) return dbError('unlinkSupplierParty', error)
  if (!data.length) return { ok: false, message: 'Esa razón social ya no estaba unida.' }
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'purchasing.supplier_party_unlinked',
    entity: 'pur_supplier',
    entityId: v.supplierId,
    payload: { acc_party_id: v.partyId },
  })
  revalidateAll(v.slug)
  revalidatePath(`/${v.slug}/administracion`, 'layout')
  return { ok: true }
}

// ─── Recetas ─────────────────────────────────────────────────────────────────

export async function saveRecipe(input: unknown): Promise<CatalogResult<{ id: string }>> {
  const parsed = recipeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const row = {
    template_id: v.templateId,
    name: v.name,
    variant: v.variant,
    base_guests: v.baseGuests,
    notes: v.notes,
    active: v.active,
    updated_by: auth.userId,
  }
  const res = v.id
    ? await db
        .from('pur_recipes')
        .update(row)
        .eq('tenant_id', auth.tenantId)
        .eq('id', v.id)
        .select('id')
        .single()
    : await db
        .from('pur_recipes')
        .insert({ ...row, tenant_id: auth.tenantId, created_by: auth.userId })
        .select('id')
        .single()
  if (res.error)
    return dbError('saveRecipe', res.error, 'Ese formato ya tiene una variante con ese nombre.')
  revalidateAll(v.slug)
  return { ok: true, id: res.data.id }
}

/** Reemplaza las líneas de la receta por las que manda el editor (es una lista corta). */
export async function saveRecipeLines(input: unknown): Promise<CatalogResult> {
  const parsed = recipeLinesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { slug, recipeId, lines } = parsed.data
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const recipe = await db
    .from('pur_recipes')
    .select('id')
    .eq('tenant_id', auth.tenantId)
    .eq('id', recipeId)
    .maybeSingle()
  if (recipe.error) return dbError('saveRecipeLines', recipe.error)
  if (!recipe.data) return { ok: false, message: 'No encontramos esa receta.' }

  const del = await db
    .from('pur_recipe_lines')
    .delete()
    .eq('tenant_id', auth.tenantId)
    .eq('recipe_id', recipeId)
  if (del.error) return dbError('saveRecipeLines.delete', del.error)
  if (lines.length) {
    const ins = await db.from('pur_recipe_lines').insert(
      lines.map((l, i) => ({
        tenant_id: auth.tenantId,
        recipe_id: recipeId,
        item_id: l.itemId,
        name: l.name,
        quantity: l.quantity,
        unit: l.unit,
        in_house: l.inHouse,
        note: l.note,
        sort_order: i + 1,
      })),
    )
    if (ins.error) return dbError('saveRecipeLines.insert', ins.error)
  }
  revalidateAll(slug)
  return { ok: true }
}

export async function deleteRecipe(input: unknown): Promise<CatalogResult> {
  const parsed = recipeDeleteSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const auth = await authorize(parsed.data.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { error } = await db
    .from('pur_recipes')
    .delete()
    .eq('tenant_id', auth.tenantId)
    .eq('id', parsed.data.id)
  if (error) return dbError('deleteRecipe', error)
  revalidateAll(parsed.data.slug)
  return { ok: true }
}

// ─── Fechas del calendario ───────────────────────────────────────────────────

/** Qué variante va y para cuántas personas se compra una fecha; o que no sume. */
export async function saveEventPlan(input: unknown): Promise<CatalogResult> {
  const parsed = eventPlanSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const event = await db
    .from('scheduled_events')
    .select('id')
    .eq('tenant_id', auth.tenantId)
    .eq('id', v.scheduledEventId)
    .maybeSingle()
  if (event.error) return dbError('saveEventPlan.event', event.error)
  if (!event.data) return { ok: false, message: 'Esa fecha ya no está en el calendario.' }
  const { error } = await db.from('pur_event_plans').upsert(
    {
      tenant_id: auth.tenantId,
      scheduled_event_id: v.scheduledEventId,
      recipe_id: v.recipeId,
      guests: v.guests,
      skip: v.skip,
      updated_by: auth.userId,
    },
    { onConflict: 'scheduled_event_id' },
  )
  if (error) return dbError('saveEventPlan', error)
  revalidateAll(v.slug)
  return { ok: true }
}

// ─── Ajustes ─────────────────────────────────────────────────────────────────

export async function saveSettings(input: unknown): Promise<CatalogResult> {
  const parsed = settingsSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { error } = await db.from('pur_settings').upsert(
    {
      tenant_id: auth.tenantId,
      count_weekdays: [...new Set(v.countWeekdays)].sort(),
      // Solo los días que se cuentan: el resto vuelve a la ventana calculada si algún día se prende.
      count_windows: Object.fromEntries(
        v.countWindows
          .filter((w) => v.countWeekdays.includes(w.weekday))
          .map((w) => [String(w.weekday), w.days]),
      ),
      arrive_days_before: v.arriveDaysBefore,
      recipe_base_guests: v.recipeBaseGuests,
      reviewer_name: v.reviewerName,
      sender_name: v.senderName,
      updated_by: auth.userId,
    },
    { onConflict: 'tenant_id' },
  )
  if (error) return dbError('saveSettings', error)
  revalidateAll(v.slug)
  return { ok: true }
}
