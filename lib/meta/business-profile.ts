import 'server-only'
import { decryptToken } from './crypto'
import { graphUrl } from './env'
import { MetaApiError } from './errors'
import { metaFetch } from './http'
import type { WhatsAppNumber, WhatsAppProfile, WhatsAppProfilePatch } from './profile-form'
import type { PhotoInfo } from './profile-photo'
import { uploadToMeta } from './resumable-upload'
import type { WhatsAppChannelLike } from './whatsapp'

/**
 * El perfil del WhatsApp del bar, hablando con Meta: leerlo, cambiarle los datos y ponerle la foto.
 *
 * Con el token del canal, que es del bar: no hace falta entrar a Meta ni el Facebook de nadie. Nada de esto se guarda acá:
 * la fuente es WhatsApp, y el link de la foto vence.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/business-profiles
 */

/** La pantalla espera por esto: más que esto, se dice que Meta no contestó. */
const READ_TIMEOUT_MS = 8_000
const WRITE_TIMEOUT_MS = 20_000

const PROFILE_FIELDS = 'about,address,description,email,profile_picture_url,websites'
const NUMBER_FIELDS = 'display_phone_number,verified_name,name_status'
const NEW_NAME_FIELDS = 'new_display_name,new_name_status'

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

/** `{ data: [{ … }] }` → el perfil. Lo que Meta no manda es que está vacío. */
export function parseBusinessProfile(payload: unknown): WhatsAppProfile {
  const data = (payload as { data?: unknown } | null)?.data
  const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null
  const websites = Array.isArray(row?.websites) ? row.websites : []
  return {
    about: text(row?.about),
    description: text(row?.description),
    address: text(row?.address),
    email: text(row?.email),
    websites: websites
      .filter((url): url is string => typeof url === 'string' && url.trim() !== '')
      .slice(0, 2),
    photoUrl: textOrNull(row?.profile_picture_url),
  }
}

export function parsePhoneNumber(payload: unknown): WhatsAppNumber {
  const row = (payload ?? {}) as Record<string, unknown>
  return {
    displayPhone: textOrNull(row.display_phone_number),
    verifiedName: textOrNull(row.verified_name),
    nameStatus: textOrNull(row.name_status),
    newName: textOrNull(row.new_display_name),
    newNameStatus: textOrNull(row.new_name_status),
  }
}

async function credentials(channel: WhatsAppChannelLike) {
  if (!channel.encrypted_access_token || !channel.external_phone_number_id) {
    throw new Error('El canal no está conectado.')
  }
  return {
    accessToken: await decryptToken(channel.encrypted_access_token),
    phoneId: channel.external_phone_number_id,
  }
}

async function readNumber(phoneId: string, accessToken: string): Promise<WhatsAppNumber> {
  const read = (fields: string) =>
    metaFetch(graphUrl(`${phoneId}?fields=${fields}`), { accessToken, timeoutMs: READ_TIMEOUT_MS })
  try {
    return parsePhoneNumber(await read(`${NUMBER_FIELDS},${NEW_NAME_FIELDS}`))
  } catch (error) {
    // El nombre nuevo es un dato de más: si esta cuenta no lo tiene, no se pierde el resto.
    if (error instanceof MetaApiError && error.code === 100) {
      return parsePhoneNumber(await read(NUMBER_FIELDS))
    }
    throw error
  }
}

/** Cómo se ve hoy el WhatsApp del bar: la ficha y el nombre, en un solo viaje. */
export async function fetchWhatsAppProfile(
  channel: WhatsAppChannelLike,
): Promise<{ profile: WhatsAppProfile; number: WhatsAppNumber }> {
  const { accessToken, phoneId } = await credentials(channel)
  const [profile, number] = await Promise.all([
    metaFetch(graphUrl(`${phoneId}/whatsapp_business_profile?fields=${PROFILE_FIELDS}`), {
      accessToken,
      timeoutMs: READ_TIMEOUT_MS,
    }),
    readNumber(phoneId, accessToken),
  ])
  return { profile: parseBusinessProfile(profile), number }
}

async function postProfile(
  channel: WhatsAppChannelLike,
  changes: WhatsAppProfilePatch & { profile_picture_handle?: string },
): Promise<void> {
  const { accessToken, phoneId } = await credentials(channel)
  const res = await metaFetch<{ success?: boolean } | null>(
    graphUrl(`${phoneId}/whatsapp_business_profile`),
    {
      accessToken,
      timeoutMs: WRITE_TIMEOUT_MS,
      body: { messaging_product: 'whatsapp', ...changes },
    },
  )
  if (res?.success !== true) throw new Error('WhatsApp no confirmó el cambio.')
}

/** Cambia solo lo que viene en `patch`; lo demás queda como está. */
export async function updateBusinessProfile(
  channel: WhatsAppChannelLike,
  patch: WhatsAppProfilePatch,
): Promise<void> {
  await postProfile(channel, patch)
}

/** Sube la foto y la pone. Quien llama ya la revisó (`photoProblem`). */
export async function updateProfilePhoto(
  channel: WhatsAppChannelLike,
  photo: { bytes: Uint8Array<ArrayBuffer>; type: PhotoInfo['type'] },
): Promise<void> {
  const { accessToken } = await credentials(channel)
  const handle = await uploadToMeta({
    accessToken,
    bytes: photo.bytes,
    type: photo.type,
    name: photo.type === 'image/png' ? 'perfil.png' : 'perfil.jpg',
  })
  await postProfile(channel, { profile_picture_handle: handle })
}

/** El error de Meta en palabras, para quien está cambiando el perfil. */
export function humanizeProfileError(error: unknown): string {
  if (error instanceof MetaApiError) {
    if (error.code === 190 || error.code === 102 || error.code === 463) {
      return 'Se venció la conexión con WhatsApp. Tocá «Reconectar» y probá de nuevo.'
    }
    if (error.code === 200 || error.code === 10 || error.code === 803 || error.code === 131005) {
      return 'Con los permisos que se dieron al conectar no se puede cambiar el perfil. Tocá «Reconectar» y aceptá todos.'
    }
    if (error.code === 4 || error.code === 17 || error.code === 613 || error.code === 80007) {
      return 'WhatsApp está limitando los cambios. Esperá unos minutos y probá de nuevo.'
    }
    if (error.status >= 500) return 'WhatsApp no contestó. Probá en un rato.'
    const detail = error.userMessage ?? error.details
    return detail
      ? `WhatsApp no aceptó el cambio: ${detail}`
      : 'WhatsApp no aceptó el cambio. Revisá los datos y probá de nuevo.'
  }
  return 'WhatsApp no contestó. Probá en un rato.'
}
