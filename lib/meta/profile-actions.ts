'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { createServiceClient } from '@/lib/supabase/service'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import {
  fetchWhatsAppProfile,
  humanizeProfileError,
  updateBusinessProfile,
  updateProfilePhoto,
} from './business-profile'
import { profilePatch, type WhatsAppProfileField, whatsappProfileSchema } from './profile-form'
import { inspectPhoto, PHOTO_MAX_BYTES, photoProblem } from './profile-photo'

/**
 * Cambiar el perfil del WhatsApp del bar desde Mensajería › Canales. Es del dueño, como toda esa pantalla: es la cara del bar
 * para cada cliente que recibe un mensaje.
 */

export type ProfileActionState =
  | { ok: true; message: string }
  | { ok: false; message: string; field?: WhatsAppProfileField }

const NO_ACCESS: ProfileActionState = { ok: false, message: 'Esto lo cambia el dueño.' }

async function authorizeOwner(slug: string) {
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

/** El WhatsApp conectado de ESTE bar, o nada. */
async function connectedChannel(tenantId: string) {
  const service = createServiceClient()
  const { data, error } = await service
    .from('channels')
    .select('id, external_account_id, external_phone_number_id, encrypted_access_token, status')
    .eq('tenant_id', tenantId)
    .eq('type', 'whatsapp')
    .maybeSingle()
  if (error) {
    console.error('[whatsapp-profile.channel]', { tenantId, code: error.code })
    return null
  }
  if (data?.status !== 'connected' || !data.encrypted_access_token) return null
  return data
}

const NOT_CONNECTED: ProfileActionState = {
  ok: false,
  message: 'WhatsApp no está conectado. Conectalo acá arriba y probá de nuevo.',
}

/** Los textos de la ficha. Se compara con lo que hay en WhatsApp AHORA: solo viaja lo que cambió. */
export async function saveWhatsAppProfile(slug: string, raw: unknown): Promise<ProfileActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = whatsappProfileSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      message: issue?.message ?? 'Revisá los datos.',
      field: issue?.path[0] as WhatsAppProfileField | undefined,
    }
  }
  const tenantId = access.tenant.id
  const channel = await connectedChannel(tenantId)
  if (!channel) return NOT_CONNECTED

  try {
    const { profile } = await fetchWhatsAppProfile(channel)
    const patch = profilePatch(profile, parsed.data)
    const changed = Object.keys(patch)
    if (changed.length === 0) return { ok: true, message: 'No había nada para cambiar.' }
    if (patch.about === '') {
      return {
        ok: false,
        message: 'WhatsApp no deja el texto corto vacío. Poné aunque sea el nombre del bar.',
        field: 'about',
      }
    }
    await updateBusinessProfile(channel, patch)
    await logAudit({
      tenantId,
      userId: access.user.id,
      action: 'whatsapp_profile.updated',
      entity: 'channels',
      entityId: channel.id,
      payload: { changed },
    })
    revalidatePath(`/${slug}/mensajeria/canales`)
    return { ok: true, message: 'Guardado. Así lo ven tus clientes.' }
  } catch (error) {
    console.error('[whatsapp-profile.save]', { tenantId, error: (error as Error).message })
    return { ok: false, message: humanizeProfileError(error) }
  }
}

/** La foto, ya recortada. Se mira el archivo de verdad, no lo que dice ser. */
export async function saveWhatsAppPhoto(
  slug: string,
  formData: FormData,
): Promise<ProfileActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS

  const file = formData.get('photo')
  if (!(file instanceof Blob)) return { ok: false, message: 'No llegó ninguna foto.' }
  // Antes de leerla entera a memoria.
  if (file.size > PHOTO_MAX_BYTES) {
    return { ok: false, message: 'La foto pesa demasiado. Elegí otra.' }
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const problem = photoProblem(bytes)
  const info = inspectPhoto(bytes)
  if (problem || !info) {
    return { ok: false, message: problem ?? 'Tiene que ser una foto JPG o PNG.' }
  }

  const tenantId = access.tenant.id
  const channel = await connectedChannel(tenantId)
  if (!channel) return NOT_CONNECTED
  try {
    await updateProfilePhoto(channel, { bytes, type: info.type })
    await logAudit({
      tenantId,
      userId: access.user.id,
      action: 'whatsapp_profile.photo_updated',
      entity: 'channels',
      entityId: channel.id,
      payload: { size: info.width, bytes: bytes.length },
    })
    revalidatePath(`/${slug}/mensajeria/canales`)
    revalidatePath(`/${slug}/mensajeria/flows/cumpleanos`)
    return {
      ok: true,
      message: 'Foto cambiada. A cada cliente le aparece cuando WhatsApp se le actualiza.',
    }
  } catch (error) {
    console.error('[whatsapp-profile.photo]', { tenantId, error: (error as Error).message })
    return { ok: false, message: humanizeProfileError(error) }
  }
}
