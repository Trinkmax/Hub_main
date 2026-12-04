import { z } from 'zod'

/**
 * El perfil del WhatsApp del bar: lo que ve quien toca el nombre o la foto en un chat.
 *
 * Hasta el 04/12/2026 se cambiaba solo desde Meta, con el Facebook de un socio: el número que manda los códigos del club
 * no tenía ni foto. Meta deja hacerlo por la API con el mismo permiso con el que se conectó WhatsApp, así que se edita en
 * Mensajería › Canales (`lib/meta/business-profile.ts` es el que habla con Meta).
 *
 * Puro: los límites, el formulario y cómo se explica el estado del nombre. Los límites son los de la doc oficial:
 * developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/business-profiles
 */

export const PROFILE_LIMITS = {
  about: 139,
  description: 512,
  address: 256,
  email: 128,
  website: 256,
} as const

export type WhatsAppProfile = {
  /** «Info.»: el texto corto de abajo de todo. */
  about: string
  description: string
  address: string
  email: string
  /** Hasta dos. */
  websites: string[]
  /** Link de Meta a la foto: vence, no se guarda. */
  photoUrl: string | null
}

export type WhatsAppNumber = {
  /** Como lo escribe Meta: «+54 9 351 555-1234». */
  displayPhone: string | null
  /** El nombre que el bar pidió mostrar. No dice si Meta lo aprobó: eso es `nameStatus`. */
  verifiedName: string | null
  nameStatus: string | null
  /** Un nombre nuevo que se pidió y todavía no reemplazó al otro. */
  newName: string | null
  newNameStatus: string | null
}

/** Vacío se puede borrar todo menos el texto corto: WhatsApp no lo acepta vacío. */
const blank = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** «hubbar.com.ar» → «https://hubbar.com.ar»: WhatsApp exige el principio y nadie lo escribe. */
export function tidyWebsite(raw: string): string {
  const url = raw.trim()
  if (!url) return ''
  return /^https?:\/\//i.test(url) ? url : `https://${url.replace(/^\/+/, '')}`
}

const website = z.preprocess(
  (value) => tidyWebsite(blank(value)),
  z
    .string()
    .max(PROFILE_LIMITS.website, `La web puede tener hasta ${PROFILE_LIMITS.website} letras.`)
    .refine((url) => {
      if (!url) return true
      try {
        const { hostname } = new URL(url)
        return hostname.includes('.') && !/\s/.test(url)
      } catch {
        return false
      }
    }, 'Esa web no es válida. Por ejemplo: instagram.com/tubar'),
)

const text = (max: number, what: string) =>
  z.preprocess(blank, z.string().max(max, `${what} puede tener hasta ${max} letras.`))

export const whatsappProfileSchema = z.object({
  about: text(PROFILE_LIMITS.about, 'El texto corto'),
  description: text(PROFILE_LIMITS.description, 'La descripción'),
  address: text(PROFILE_LIMITS.address, 'La dirección'),
  email: z.preprocess(
    blank,
    z
      .string()
      .max(PROFILE_LIMITS.email, `El mail puede tener hasta ${PROFILE_LIMITS.email} letras.`)
      .refine(
        (value) => !value || z.string().email().safeParse(value).success,
        'Ese mail no es válido.',
      ),
  ),
  website1: website,
  website2: website,
})

export type WhatsAppProfileForm = z.infer<typeof whatsappProfileSchema>
export type WhatsAppProfileField = keyof WhatsAppProfileForm

export function profileToForm(profile: WhatsAppProfile): WhatsAppProfileForm {
  return {
    about: profile.about,
    description: profile.description,
    address: profile.address,
    email: profile.email,
    website1: profile.websites[0] ?? '',
    website2: profile.websites[1] ?? '',
  }
}

/** Lo que se le manda a Meta: solo lo que cambió. `websites` va entero porque Meta lo reemplaza entero. */
export type WhatsAppProfilePatch = {
  about?: string
  description?: string
  address?: string
  email?: string
  websites?: string[]
}

export function profilePatch(
  before: WhatsAppProfile,
  after: WhatsAppProfileForm,
): WhatsAppProfilePatch {
  const patch: WhatsAppProfilePatch = {}
  for (const key of ['about', 'description', 'address', 'email'] as const) {
    if (after[key] !== before[key].trim()) patch[key] = after[key]
  }
  const websites = [...new Set([after.website1, after.website2].filter(Boolean))]
  if (websites.join('\n') !== before.websites.join('\n')) patch.websites = websites
  return patch
}

export type NameStatusInfo = {
  /** `ok`: todos ven el nombre. `wait`: lo mira Meta. `action`: hay que hacer algo. */
  tone: 'ok' | 'wait' | 'action'
  text: string
  /** Se resuelve en el administrador de Meta. */
  managerLink: boolean
}

/**
 * Qué pasa con el nombre, en una línea. Sale de lo que dice Meta de cada estado, sin adivinar:
 * developers.facebook.com/documentation/business-messaging/whatsapp/display-names
 *
 * `null` si el número no devolvió un estado conocido: se muestra el nombre y nada más.
 */
export function nameStatusInfo(number: WhatsAppNumber): NameStatusInfo | null {
  if (number.newName && number.newName !== number.verifiedName) {
    if (number.newNameStatus === 'PENDING_REVIEW') {
      return {
        tone: 'wait',
        text: `Meta está revisando el nombre nuevo: «${number.newName}». Hasta que lo apruebe se ve el de siempre.`,
        managerLink: false,
      }
    }
    if (number.newNameStatus === 'DECLINED') {
      return {
        tone: 'action',
        text: `Meta no aceptó el nombre nuevo («${number.newName}»). Se pide otro en el administrador de Meta.`,
        managerLink: true,
      }
    }
  }
  switch (number.nameStatus) {
    case 'APPROVED':
      return {
        tone: 'ok',
        text: 'Meta aprobó el nombre: es el que aparece en los chats.',
        managerLink: false,
      }
    case 'PENDING_REVIEW':
      return {
        tone: 'wait',
        text: 'Meta está revisando el nombre. Mientras tanto, en los chats puede salir el número.',
        managerLink: false,
      }
    case 'AVAILABLE_WITHOUT_REVIEW':
    case 'NONE':
      return {
        tone: 'wait',
        text: 'Meta todavía no revisó el nombre: se ve al abrir el perfil, pero en los chats puede salir el número. Lo revisa sola cuando el número empieza a mandar más mensajes.',
        managerLink: false,
      }
    case 'DECLINED':
      return {
        tone: 'action',
        text: 'Meta no aceptó el nombre: en los chats sale el número. Se pide otro en el administrador de Meta, en la pestaña Perfil del número.',
        managerLink: true,
      }
    case 'EXPIRED':
      return {
        tone: 'action',
        text: 'La aprobación del nombre venció. Se vuelve a pedir en el administrador de Meta, en la pestaña Perfil del número.',
        managerLink: true,
      }
    default:
      return null
  }
}

/** Con el nombre aprobado, los chats muestran el nombre; si no, el número. */
export function chatTitle(number: WhatsAppNumber): string {
  const approved = number.nameStatus === 'APPROVED'
  return (
    (approved ? number.verifiedName : null) ??
    number.displayPhone ??
    number.verifiedName ??
    'Tu WhatsApp'
  )
}
