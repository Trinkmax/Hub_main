'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { getBranchScope } from '@/lib/branches/scope'
import { todayInCordoba } from '@/lib/dates'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { itemsAt, supplierAtBranch } from './branch-reads'
import { nextDeliveryDate } from './dates'
import type { OrderResult } from './order-actions'
import { toItem, toSupplier } from './rows'
import {
  addDraftLineSchema,
  itemSupplierSchema,
  moveDraftLineSchema,
  saveDraftPacksSchema,
} from './schemas'

/**
 * La planilla de «Para revisar y mandar» se guarda sola: cuánto se pide de cada producto, a quién se lo pide y lo que se
 * suma. Cada paso vale solo si el pedido sigue para revisar (lo mira la base, con candado): si otro socio ya lo mandó, se
 * avisa en lugar de pisarlo. Mandarlo es `approveOrder` (order-actions.ts).
 */

const NO_ACCESS = 'Tu rol no maneja los pedidos.'
const GENERIC = 'No se guardó. Revisá la conexión y probá de nuevo.'
const MOVED = 'Este pedido cambió mientras lo mirabas. Actualizá la página.'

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

function revalidateOrders(slug: string) {
  revalidatePath(`/${slug}/compras`, 'layout')
  revalidatePath(`/${slug}/salon/stock`, 'layout')
}

/** Los errores de las funciones de la planilla, en palabras. */
function draftErrorMessage(error: { code?: string; message?: string }, where: string): string {
  const message = error.message ?? ''
  if (message.includes('order_moved') || message.includes('line_not_found')) return MOVED
  if (message.includes('supplier_not_found')) return 'Ese proveedor está apagado o ya no existe.'
  if (message.includes('branch_forbidden')) return 'Ese pedido es de una sucursal que no es tuya.'
  if (message.includes('forbidden')) return NO_ACCESS
  console.error(`[purchasing.${where}]`, { code: error.code, message })
  return GENERIC
}

/** Cuánto se pide de cada renglón tocado (`null` = a definir; 0 = no se pide). */
export async function saveDraftPacks(input: unknown): Promise<OrderResult> {
  const parsed = saveDraftPacksSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Revisá las cantidades.' }
  const auth = await authorize(parsed.data.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { error } = await db.rpc('pur_set_draft_packs', {
    p_tenant_id: auth.tenantId,
    p_lines: parsed.data.lines,
  })
  if (error) return { ok: false, message: draftErrorMessage(error, 'saveDraftPacks') }
  revalidateOrders(parsed.data.slug)
  return { ok: true }
}

/**
 * «Mejillones no tiene Barracuda: se lo pido a Facio». El renglón pasa al pedido para revisar de ese proveedor, en la
 * misma sucursal (si no tiene uno, se le arma). Vale por esta vez, salvo que se pida que quede (`remember`).
 */
export async function moveDraftLine(
  input: unknown,
): Promise<OrderResult<{ orderId: string; merged: boolean }>> {
  const parsed = moveDraftLineSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Elegí un proveedor de la lista.' }
  const { slug, lineId, supplierId, remember, packs } = parsed.data
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()

  let expected: string | null = null
  if (supplierId) {
    // El renglón sigue en su sucursal: la fecha sale de los días en que el proveedor nuevo le entrega a ella.
    const [supplierRes, lineRes] = await Promise.all([
      db
        .from('pur_suppliers')
        .select('*')
        .eq('tenant_id', auth.tenantId)
        .eq('id', supplierId)
        .maybeSingle(),
      db
        .from('pur_order_lines')
        .select('order_id')
        .eq('tenant_id', auth.tenantId)
        .eq('id', lineId)
        .maybeSingle(),
    ])
    const error = supplierRes.error ?? lineRes.error
    if (error) return { ok: false, message: draftErrorMessage(error, 'moveDraftLine') }
    if (supplierRes.data) {
      let branchId: string | null = null
      if (lineRes.data) {
        const orderRes = await db
          .from('pur_orders')
          .select('branch_id')
          .eq('tenant_id', auth.tenantId)
          .eq('id', lineRes.data.order_id)
          .maybeSingle()
        if (orderRes.error) {
          return { ok: false, message: draftErrorMessage(orderRes.error, 'moveDraftLine') }
        }
        branchId = orderRes.data?.branch_id ?? null
      }
      const supplier = await supplierAtBranch(
        db,
        auth.tenantId,
        toSupplier(supplierRes.data),
        branchId,
      )
      expected = nextDeliveryDate(todayInCordoba(), supplier.deliveryWeekdays, supplier.leadDays)
    }
  }
  // Lo que se venía escribiendo en ese renglón va primero: el pedido nuevo tiene que salir con esa cantidad.
  if (packs !== undefined) {
    const { error } = await db.rpc('pur_set_draft_packs', {
      p_tenant_id: auth.tenantId,
      p_lines: [{ id: lineId, packs }],
    })
    if (error) return { ok: false, message: draftErrorMessage(error, 'moveDraftLine') }
  }
  const { data, error } = await db.rpc('pur_move_draft_line', {
    p_tenant_id: auth.tenantId,
    p_line_id: lineId,
    // Sin proveedor y sin fecha son `null`: el tipo generado no los contempla, la función sí.
    p_supplier_id: supplierId as string,
    p_expected_date: expected as string,
    p_remember: remember,
  })
  if (error) return { ok: false, message: draftErrorMessage(error, 'moveDraftLine') }
  revalidateOrders(slug)
  const moved = data as { order_id?: string; merged?: boolean } | null
  return { ok: true, orderId: moved?.order_id ?? '', merged: moved?.merged === true }
}

/** «Que quede siempre»: de ahora en más, el conteo le pide ese insumo a ese proveedor. */
export async function setItemSupplier(input: unknown): Promise<OrderResult> {
  const parsed = itemSupplierSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Elegí un proveedor de la lista.' }
  const { slug, itemId, supplierId } = parsed.data
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await createClient()
  const { data, error } = await db
    .from('pur_items')
    .update({ supplier_id: supplierId, updated_by: auth.userId })
    .eq('tenant_id', auth.tenantId)
    .eq('id', itemId)
    .select('id')
  if (error) return { ok: false, message: draftErrorMessage(error, 'setItemSupplier') }
  if (!data.length) return { ok: false, message: 'Ese insumo ya no está en la lista.' }
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'purchasing.item_supplier_set',
    entity: 'pur_item',
    entityId: itemId,
    payload: { supplier_id: supplierId },
  })
  revalidateOrders(slug)
  return { ok: true }
}

/**
 * Sumar un producto a la planilla: va al pedido para revisar de su proveedor de siempre, en esa sucursal. Si no tiene
 * uno, se le arma; si el insumo no tiene proveedor, queda arriba de todo para elegirle uno.
 */
export async function addDraftLine(
  input: unknown,
): Promise<OrderResult<{ supplierName: string | null }>> {
  const parsed = addDraftLineSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Elegí un producto y una cantidad.',
    }
  }
  const { slug, branchId, itemId, packs } = parsed.data
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const scope = await getBranchScope(slug)
  if (scope.branches.length > 0 && !scope.branches.some((branch) => branch.id === branchId)) {
    return { ok: false, message: 'Esa sucursal no es tuya.' }
  }
  const db = await createClient()

  const [itemRes, draftsRes] = await Promise.all([
    db.from('pur_items').select('*').eq('tenant_id', auth.tenantId).eq('id', itemId).maybeSingle(),
    db
      .from('pur_orders')
      .select('id, supplier_id, created_at, pur_order_lines(item_id, sort_order)')
      .eq('tenant_id', auth.tenantId)
      .eq('branch_id', branchId)
      .eq('status', 'draft')
      .order('created_at', { ascending: false }),
  ])
  if (itemRes.error || draftsRes.error) {
    const error = itemRes.error ?? draftsRes.error
    return { ok: false, message: draftErrorMessage(error ?? {}, 'addDraftLine') }
  }
  if (!itemRes.data) return { ok: false, message: 'Ese producto ya no está en la lista.' }
  // El objetivo que se guarda en el renglón es el de esta sucursal.
  const [item] = await itemsAt(db, auth.tenantId, [toItem(itemRes.data)], branchId)
  if (!item) return { ok: false, message: 'Ese producto ya no está en la lista.' }
  if (!item.active) return { ok: false, message: `${item.name} está apagado en Insumos.` }
  if (draftsRes.data.some((o) => o.pur_order_lines.some((l) => l.item_id === item.id))) {
    return { ok: false, message: `${item.name} ya está en la planilla.` }
  }

  let supplier: ReturnType<typeof toSupplier> | null = null
  if (item.supplierId) {
    const { data, error } = await db
      .from('pur_suppliers')
      .select('*')
      .eq('tenant_id', auth.tenantId)
      .eq('id', item.supplierId)
      .maybeSingle()
    if (error) return { ok: false, message: draftErrorMessage(error, 'addDraftLine') }
    // Con los días en que le entrega a esta sucursal.
    supplier = data?.active
      ? await supplierAtBranch(db, auth.tenantId, toSupplier(data), branchId)
      : null
  }

  const draft = draftsRes.data.find((o) => o.supplier_id === (supplier?.id ?? null))
  let orderId = draft?.id ?? null
  if (!orderId) {
    const created = await db
      .from('pur_orders')
      .insert({
        tenant_id: auth.tenantId,
        branch_id: branchId,
        supplier_id: supplier?.id ?? null,
        status: 'draft',
        expected_date: supplier
          ? nextDeliveryDate(todayInCordoba(), supplier.deliveryWeekdays, supplier.leadDays)
          : null,
        created_by: auth.userId,
      })
      .select('id')
      .single()
    if (created.error)
      return { ok: false, message: draftErrorMessage(created.error, 'addDraftLine') }
    orderId = created.data.id
  }
  const { error } = await db.from('pur_order_lines').insert({
    tenant_id: auth.tenantId,
    order_id: orderId,
    item_id: item.id,
    name: item.name,
    unit: item.unit,
    pack_label: item.packLabel,
    pack_size: item.packSize,
    target_qty: item.targetQty,
    ordered_packs: packs,
    added_by_hand: true,
    sort_order: Math.max(0, ...(draft?.pur_order_lines ?? []).map((l) => l.sort_order)) + 1,
  })
  if (error) {
    // Un pedido sin renglones no le sirve a nadie.
    if (!draft) {
      await db.from('pur_orders').delete().eq('tenant_id', auth.tenantId).eq('id', orderId)
    }
    return { ok: false, message: draftErrorMessage(error, 'addDraftLine') }
  }
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'purchasing.line_added',
    entity: 'pur_order',
    entityId: orderId,
    payload: { item_id: item.id, created: !draft, branch_id: branchId },
  })
  revalidateOrders(slug)
  return { ok: true, supplierName: supplier?.name ?? null }
}
