'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { createClient } from '@/lib/supabase/server'
import {
  type AccessNeed,
  RoleRequiredError,
  requireNeed,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { type HistoryEntry, shapeHistory } from './history'
import { applyErrorKind, parseApplyResult, toRpcChanges } from './plan'
import {
  readBranchNames,
  readItemNames,
  readPriceChanges,
  readTeamNames,
  untypedClient,
} from './queries'
import { applyPriceChangesSchema, priceHistorySchema, setAvailabilitySchema } from './schemas'
import type { ApplyPricesResult, SetAvailabilityResult } from './types'

/**
 * Lo que «Precios» escribe. Cada acción vuelve a comprobar quién es y qué rol tiene, valida
 * con zod, confirma que cada producto y cada sucursal sean de este bar y deja su renglón en la
 * auditoría (sin datos de personas: ids, importes y cantidades).
 *
 * Los precios se cambian con una sola operación en la base (`menu_apply_price_changes`): entra
 * entera o no entra, y un aumento queda marcado como una tanda. El historial de precios
 * (`menu_price_changes`) no se escribe desde acá: lo anota la base sola, con un trigger, cada vez
 * que cambia `price_cents`.
 */

const NOT_ALLOWED = 'No tenés permiso para cambiar precios. Pedile al dueño que te dé acceso.'
const NOT_ALLOWED_AVAILABILITY =
  'No tenés permiso para prender y apagar productos. Pedíselo a un dueño.'
const ACCESS_FAILED = 'No pudimos comprobar tu acceso. Probá de nuevo en un momento.'
const INVALID = 'No pudimos leer lo que mandó la pantalla. Recargá la página y probá de nuevo.'
const BRANCH_GONE = 'Esa sucursal ya no existe. Recargá la página.'
/** La base no aplicó nada: se dice así, para que nadie se quede pensando que quedó a medias. */
const NOT_SAVED = 'No se cambió ningún precio. Revisá la conexión y probá de nuevo.'
/** La base contestó algo que no se entiende: puede haber escrito. Que se vea la verdad. */
const UNKNOWN_RESULT =
  'No pudimos confirmar si los precios se guardaron. Recargá la página para ver cómo quedaron.'

type Authorized =
  | { ok: true; tenantId: string; userId: string; timezone: string }
  | { ok: false; message: string }

async function authorize(
  slug: unknown,
  need: AccessNeed = 'menu',
  denied = NOT_ALLOWED,
): Promise<Authorized> {
  if (typeof slug !== 'string' || slug === '') return { ok: false, message: INVALID }
  try {
    const access = await requireTenantAccess(slug)
    requireNeed(access, need)
    return {
      ok: true,
      tenantId: access.tenant.id,
      userId: access.user.id,
      timezone: access.tenant.timezone || 'America/Argentina/Cordoba',
    }
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return { ok: false, message: denied }
    }
    console.error('[menu.prices.authorize]', error instanceof Error ? error.message : 'unknown')
    return { ok: false, message: ACCESS_FAILED }
  }
}

/**
 * Cambia precios: uno (tipeado en la lista), varios (un aumento) o los devuelve (deshacer).
 *
 * Todo el pedido viaja a la base en una sola operación (`menu_apply_price_changes`): si algo falla
 * no queda nada escrito. Cada precio se cambia solo si sigue valiendo lo que la persona veía; los
 * que alguien cambió en el medio, o que ya no están, vuelven en `failed`, uno por uno, para decirlo
 * sin vueltas. Un aumento y su deshacer quedan marcados como una tanda en el historial.
 */
export async function applyPriceChanges(slug: string, input: unknown): Promise<ApplyPricesResult> {
  const auth = await authorize(slug)
  if (!auth.ok) return { ok: false, message: auth.message }
  const parsed = applyPriceChangesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: INVALID }
  const { changes, reason, bulk } = parsed.data
  const { tenantId, userId } = auth

  const supabase = await untypedClient()
  const { data, error } = await supabase.rpc('menu_apply_price_changes', {
    p_tenant_id: tenantId,
    p_changes: toRpcChanges(changes),
    p_batch: reason === 'bulk' || reason === 'bulk_undo',
  })
  if (error) {
    console.error('[menu.prices.apply]', error.code, error.message)
    const kind = applyErrorKind(error)
    return {
      ok: false,
      message:
        kind === 'forbidden'
          ? NOT_ALLOWED
          : kind === 'branch'
            ? BRANCH_GONE
            : kind === 'invalid'
              ? INVALID
              : NOT_SAVED,
    }
  }
  const outcome = parseApplyResult(data)
  if (!outcome) {
    console.error('[menu.prices.apply] respuesta inesperada de menu_apply_price_changes')
    revalidatePath(`/${slug}/menu`)
    revalidatePath(`/${slug}/menu/precios`)
    return { ok: false, message: UNKNOWN_RESULT }
  }
  const { applied, failed, batchId } = outcome
  const savedAt = Date.now()
  const branchIds = [
    ...new Set(changes.flatMap((change) => (change.branchId === null ? [] : [change.branchId]))),
  ]

  if (applied.length > 0) {
    const only = changes.length === 1 ? applied[0] : undefined
    if (only && reason !== 'bulk' && reason !== 'bulk_undo') {
      await logAudit({
        tenantId,
        userId,
        action: 'menu.price_changed',
        entity: 'menu_item',
        entityId: only.itemId,
        payload: {
          reason,
          branch_id: only.branchId,
          from_cents: only.fromCents,
          to_cents: only.toCents,
        },
      })
    } else {
      await logAudit({
        tenantId,
        userId,
        action: 'menu.prices_bulk_changed',
        entity: 'menu',
        payload: {
          reason,
          requested: changes.length,
          applied: applied.length,
          failed: failed.length,
          branch_ids: branchIds,
          batch_id: batchId,
          percent_bp: bulk?.percentBp ?? null,
          rounding_cents: bulk?.roundingCents ?? null,
          scope: bulk?.scope ?? null,
          category_count: bulk?.categoryCount ?? null,
        },
      })
    }
  }

  // La carta, la pantalla de precios y cualquier otra que ya se haya visitado se vuelven a
  // pedir: nadie se queda mirando un precio viejo.
  revalidatePath(`/${slug}/menu`)
  revalidatePath(`/${slug}/menu/precios`)
  return { ok: true, savedAt, applied, failed }
}

/** Los errores de `menu_set_availability`, en palabras. */
function availabilityError(message: string): string | null {
  if (message.includes('branch_forbidden')) {
    return 'Esa sucursal no es tuya: solo podés prender y apagar en la tuya.'
  }
  if (message.includes('forbidden')) return NOT_ALLOWED_AVAILABILITY
  if (message.includes('invalid_items')) return INVALID
  return null
}

/**
 * Prende o apaga productos: en una sucursal (`branchId`) o, en un bar de una sola, en toda la carta (`branchId: null`).
 *
 * Alcanza con el permiso de prender y apagar (`menu_availability`): el encargado que se quedó sin pastrami no puede
 * cambiar precios ni textos, y la base tampoco lo deja (`menu_set_availability` escribe solo eso, y solo en una sucursal
 * suya). Se ve al instante en la carta, en el salón y en la caja.
 */
export async function setBranchAvailability(
  slug: string,
  input: unknown,
): Promise<SetAvailabilityResult> {
  const auth = await authorize(slug, 'menu_availability', NOT_ALLOWED_AVAILABILITY)
  if (!auth.ok) return { ok: false, message: auth.message }
  const parsed = setAvailabilitySchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: INVALID }
  const { branchId, available } = parsed.data
  const { tenantId, userId } = auth
  const requested = [...new Set(parsed.data.itemIds)]

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('menu_set_availability', {
    p_tenant_id: tenantId,
    // Sin sucursal, todo el bar: el tipo generado no contempla `null`, la función sí.
    p_branch_id: branchId as string,
    p_item_ids: requested,
    p_available: available,
  })
  if (error) {
    const known = availabilityError(error.message ?? '')
    if (!known) console.error('[menu.prices.availability]', error.code, error.message)
    return { ok: false, message: known ?? 'No se guardó. Revisá la conexión y probá de nuevo.' }
  }
  const itemIds = data ?? []
  if (itemIds.length === 0) {
    return { ok: false, message: 'Ese producto ya no está en la carta. Recargá la página.' }
  }
  const savedAt = Date.now()

  await logAudit({
    tenantId,
    userId,
    action: 'menu.branch_availability_changed',
    entity: itemIds.length === 1 ? 'menu_item' : 'menu',
    entityId: itemIds.length === 1 ? itemIds[0] : null,
    payload: { branch_id: branchId, available, items: itemIds.length },
  })

  revalidatePath(`/${slug}/menu`)
  revalidatePath(`/${slug}/menu/precios`)
  return { ok: true, savedAt, itemIds }
}

export type PriceHistoryResult =
  | { ok: true; entries: HistoryEntry[] }
  | { ok: false; message: string }

/** Cuántas filas se leen: de toda la carta, de más, para poder plegar un aumento entero. */
const ITEM_HISTORY_ROWS = 80
const MENU_HISTORY_ROWS = 600
/** Cuántos renglones se muestran. */
const ITEM_HISTORY_ENTRIES = 80
const MENU_HISTORY_ENTRIES = 50

/**
 * El historial de precios para leer: de un producto, o los últimos cambios de toda la carta
 * (con los aumentos plegados en un renglón). Se pide recién cuando se abre.
 */
export async function loadPriceHistory(slug: string, input: unknown): Promise<PriceHistoryResult> {
  const auth = await authorize(slug)
  if (!auth.ok) return { ok: false, message: auth.message }
  const parsed = priceHistorySchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: INVALID }
  const { itemId } = parsed.data
  const { tenantId, userId, timezone } = auth

  try {
    const [rows, teamNames, itemNames, branchNames] = await Promise.all([
      readPriceChanges(tenantId, {
        itemId,
        limit: itemId === null ? MENU_HISTORY_ROWS : ITEM_HISTORY_ROWS,
      }),
      readTeamNames(tenantId),
      readItemNames(tenantId, itemId),
      readBranchNames(tenantId),
    ])
    const entries = shapeHistory(
      rows,
      { itemNames, branchNames, teamNames, selfId: userId, timezone, now: new Date() },
      {
        collapse: itemId === null,
        limit: itemId === null ? MENU_HISTORY_ENTRIES : ITEM_HISTORY_ENTRIES,
      },
    )
    return { ok: true, entries }
  } catch (error) {
    console.error('[menu.prices.history]', error instanceof Error ? error.message : 'unknown')
    return { ok: false, message: 'No pudimos leer el historial. Probá de nuevo en un momento.' }
  }
}
