import type { MessageStatus } from '@/types/database'

export type MetaApiErrorPayload = {
  message?: string
  type?: string
  code?: number
  error_subcode?: number
  error_data?: { details?: string }
  /** Textos que Meta marca como mostrables al usuario final. */
  error_user_title?: string
  error_user_msg?: string
  fbtrace_id?: string
}

export class MetaApiError extends Error {
  readonly code: number | null
  readonly subcode: number | null
  readonly status: number
  readonly fbtraceId: string | null
  /**
   * `error_data.details` — la explicación en prosa que manda Meta. Es lo más
   * útil que devuelve la API (la doc recomienda ramificar por `code` + este
   * campo, no por el título, que está deprecado).
   */
  readonly details: string | null
  readonly userMessage: string | null

  constructor(status: number, payload: MetaApiErrorPayload) {
    super(payload.message ?? `Meta API error ${status}`)
    this.code = payload.code ?? null
    this.subcode = payload.error_subcode ?? null
    this.status = status
    this.fbtraceId = payload.fbtrace_id ?? null
    this.details = payload.error_data?.details ?? null
    this.userMessage = payload.error_user_msg ?? null
  }
}

/**
 * Los que vale la pena reintentar: Meta saturada o caída un rato. El resto no se arregla solo (el número no tiene
 * WhatsApp, la plantilla está pausada, los datos no coinciden): insistir es repetirle a Meta el mismo rechazo.
 * Tabla oficial: developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
 */
const RETRYABLE_CODES = new Set([
  1, 2, 4, 17, 613, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 133015, 134101,
])

export function isRetryableMetaError(err: MetaApiError): boolean {
  return err.status >= 500 || (err.code !== null && RETRYABLE_CODES.has(err.code))
}

/**
 * Los que son de esa persona: no tiene WhatsApp, bloqueó al bar, no quiere promos, Meta ya le mandó muchas. A la siguiente le
 * llega igual. 132005 va acá porque el texto se pasa de largo por lo que se completa, que es su nombre.
 */
const PERSON_CODES = new Set([
  130403, 130472, 131021, 131026, 131030, 131047, 131049, 131050, 131051, 131052, 131053, 131066,
  132005,
])

/** El pedido no salió de acá: no hubo conexión con Meta. Los demás cortes pueden ser de vuelta, con el mensaje ya mandado. */
const NEVER_LEFT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** Meta dijo que sí y no dijo cuál es el mensaje. */
export class MissingMessageIdError extends Error {
  constructor() {
    super('WhatsApp send: missing message id in response')
    this.name = 'MissingMessageIdError'
  }
}

/**
 * Qué pasó con un envío que dio error:
 *
 * - `later`: algo pasajero (Meta saturada, sin conexión). Se prueba de nuevo en un rato.
 * - `person`: es de esa persona. No se insiste y se sigue con las demás.
 * - `setup`: es de la cuenta o de la plantilla (se venció la conexión, falta el medio de pago, pausaron el mensaje): le pasa a
 *   todas hasta que el bar lo arregle.
 * - `unknown`: no contestaron, así que puede haber salido. No se repite.
 *
 * Un código que no está en la tabla cae en `setup`: se espera y se avisa, en vez de perder el mensaje de todas.
 */
export type SendFailure = { kind: 'later' | 'person' | 'setup' | 'unknown'; reason: string }

const NO_ANSWER: SendFailure = { kind: 'unknown', reason: 'WhatsApp no contestó a tiempo.' }

export function classifySendFailure(error: unknown): SendFailure {
  if (error instanceof MetaApiError) {
    // Sin código no contestó la API sino algo del camino: un 500, un 502 o un 504 pueden ser de vuelta, con el mensaje ya tomado. Un
    // 503 es «ahora no»: no lo tomó.
    if (error.code === null && [500, 502, 504].includes(error.status)) return NO_ANSWER
    if (error.code === null) {
      return {
        kind: isRetryableMetaError(error) || error.status === 429 ? 'later' : 'setup',
        reason: `WhatsApp no está contestando bien (${error.status}).`,
      }
    }
    const { reason } = mapMetaErrorToStatus(error)
    if (PERSON_CODES.has(error.code)) return { kind: 'person', reason }
    return { kind: isRetryableMetaError(error) ? 'later' : 'setup', reason }
  }
  if (error instanceof MissingMessageIdError) return NO_ANSWER
  const { name, message, cause } = (error ?? {}) as {
    name?: string
    message?: string
    cause?: { code?: unknown } | null
  }
  if (typeof cause?.code === 'string' && NEVER_LEFT.has(cause.code)) {
    return { kind: 'later', reason: 'No pudimos conectarnos con WhatsApp.' }
  }
  // `fetch` avisa así que se cortó la conexión («fetch failed», «terminated») o que se pasó del tope.
  const cut = error instanceof TypeError && /fetch|terminated|network/i.test(message ?? '')
  if (cut || name === 'TimeoutError' || name === 'AbortError') return NO_ANSWER
  // Antes de llamar a Meta: no se pudo leer la conexión del bar. El detalle es técnico y va al log, no a la pantalla.
  return { kind: 'later', reason: 'No pudimos preparar el envío.' }
}

// Mapear errores Meta a estado interno + mensaje legible para el usuario.
// Códigos relevantes (de docs Cloud API): 131026 no se puede entregar (casi
// siempre, un número sin WhatsApp), 131047 pasaron más de 24 h, 131049 Meta no lo
// entregó para no saturar a la persona, 131050 la persona no quiere promos de este
// número, 131051 unsupported message type, 131056 pair rate limit, 190 token
// expirado. El código va en el texto: las pantallas lo traducen por ahí.
export function mapMetaErrorToStatus(err: MetaApiError): {
  status: MessageStatus
  reason: string
} {
  const code = err.code
  if (code === 131026) {
    return {
      status: 'failed',
      reason: 'No se pudo entregar: ese número puede no tener WhatsApp (131026).',
    }
  }
  if (code === 131047) {
    return {
      status: 'failed',
      reason: 'Pasaron más de 24 h desde que escribió: hacía falta un mensaje aprobado (131047).',
    }
  }
  if (code === 131049) {
    return {
      status: 'failed',
      reason: 'WhatsApp no lo entregó: esa persona ya recibió muchas promos estos días (131049).',
    }
  }
  if (code === 131050) {
    return {
      status: 'failed',
      reason: 'Esa persona eligió en WhatsApp no recibir promos de este número (131050).',
    }
  }
  if (code === 132000 || code === 132012) {
    return {
      status: 'failed',
      reason: `Los datos no coinciden con los que pide la plantilla (${code}).`,
    }
  }
  if (code === 132001) {
    return {
      status: 'failed',
      reason: 'La plantilla ya no existe o todavía no está aprobada (132001).',
    }
  }
  if (code === 132015 || code === 132016) {
    return { status: 'failed', reason: `WhatsApp pausó la plantilla (${code}).` }
  }
  if (code === 130403) {
    return { status: 'failed', reason: 'Esa persona bloqueó al bar en WhatsApp (130403).' }
  }
  if (code === 131042) {
    return {
      status: 'failed',
      reason: 'Falta el medio de pago en Meta, o lo rechazaron (131042).',
    }
  }
  if (code === 131037) {
    return {
      status: 'failed',
      reason: 'Meta todavía no aprobó el nombre del WhatsApp del bar (131037).',
    }
  }
  if (code === 131048 || code === 131064) {
    return {
      status: 'failed',
      reason: `WhatsApp le frenó los mensajes al bar por un tiempo (${code}).`,
    }
  }
  if (code === 368 || code === 131031 || code === 130497) {
    return { status: 'failed', reason: `Meta restringió la cuenta de WhatsApp del bar (${code}).` }
  }
  if (code === 133010 || code === 131045) {
    return {
      status: 'failed',
      reason: `El número del bar no está dado de alta en WhatsApp (${code}).`,
    }
  }
  if (code === 131051) {
    return { status: 'failed', reason: 'Tipo de mensaje no soportado por el destinatario.' }
  }
  if (code === 131056 || code === 80007) {
    return { status: 'failed', reason: 'Rate limit de Meta. Reintentá en unos minutos.' }
  }
  if (code === 190 || code === 102 || code === 463) {
    return { status: 'failed', reason: 'Token de acceso inválido o expirado. Reconectá el canal.' }
  }
  return { status: 'failed', reason: err.message || `Error Meta ${code ?? err.status}` }
}

/**
 * Traduce a criollo los errores de crear/borrar plantillas de WhatsApp.
 *
 * El alta de plantillas es de las pocas pantallas donde el dueño choca de
 * frente con la API de Meta: hasta ahora le llegaba el mensaje crudo
 * ("(#100) Invalid parameter") y la conclusión razonable era "esto no anda,
 * lo hago desde Meta". Los códigos salen de la doc oficial de errores de la
 * Business Management API; para los que no mapeamos, mostramos el
 * `error_data.details` de Meta, que suele explicar el problema.
 */
const TEMPLATE_ERROR_BY_CODE: Record<number, string> = {
  // Límite de plantillas de la cuenta.
  2388019: 'Llegaste al máximo de plantillas de tu cuenta de WhatsApp. Borrá alguna que no uses.',
  // Plantilla en revisión: no se puede tocar.
  2388039: 'Esta plantilla está en revisión de WhatsApp: hasta que resuelvan no se puede cambiar.',
  2388040: 'Te pasaste del largo permitido en alguno de los textos. Acortalo y probá de nuevo.',
  2388047: 'El encabezado tiene un formato que WhatsApp no acepta (revisá negritas y variables).',
  2388072: 'El cuerpo tiene un formato que WhatsApp no acepta (revisá negritas y variables).',
  2388073:
    'El pie tiene un formato que WhatsApp no acepta. Dejalo como texto simple, sin variables.',
  2388293:
    'Hay demasiadas variables para lo corto que es el mensaje. Escribí más texto fijo o sacá alguna variable.',
  2388299:
    'El mensaje no puede empezar ni terminar con una variable. Poné texto antes y después de {{1}}.',
}

export function humanizeTemplateError(error: unknown): string {
  if (!(error instanceof MetaApiError)) {
    const message = error instanceof Error ? error.message : ''
    return message || 'No pudimos crear la plantilla. Probá de nuevo en un rato.'
  }

  // Los de plantillas suelen venir en el subcódigo (el código es un 100 genérico).
  const mapped =
    TEMPLATE_ERROR_BY_CODE[error.code ?? 0] ?? TEMPLATE_ERROR_BY_CODE[error.subcode ?? 0]
  if (mapped) return mapped

  if (error.code === 190 || error.code === 102 || error.code === 463) {
    return 'Se venció la conexión con WhatsApp. Reconectá el canal en Mensajería → Canales.'
  }
  if (error.code === 4 || error.code === 80007 || error.code === 613) {
    return 'WhatsApp está limitando los pedidos. Esperá unos minutos y probá de nuevo.'
  }
  if (error.code === 200 || error.code === 10 || error.code === 803) {
    return 'Tu cuenta de WhatsApp no tiene permiso para administrar plantillas. Revisá los permisos en Canales.'
  }
  if (/already exists|duplicate/i.test(error.details ?? error.message)) {
    return 'Ya existe una plantilla con ese nombre. Poné otro nombre (por ejemplo, agregale _v2).'
  }

  // Sin mapa: lo que diga Meta, que casi siempre explica el problema.
  const fromMeta = error.userMessage ?? error.details
  if (fromMeta) return `WhatsApp rechazó la plantilla: ${fromMeta}`
  return `WhatsApp rechazó la plantilla${error.code !== null ? ` (error ${error.code})` : ''}. Revisá los textos y probá de nuevo.`
}

/** Los motivos con los que Meta rechaza una plantilla, en palabras. */
const REJECTION_TEXT: Record<string, string> = {
  ABUSIVE_CONTENT: 'le pareció amenazante o abusivo',
  CATEGORY_NOT_AVAILABLE: 'ese tipo de mensaje no está disponible para tu cuenta',
  INCORRECT_CATEGORY: 'el tipo de mensaje no coincide con lo que dice',
  INVALID_FORMAT: 'el formato no le gustó (revisá el nombre, las negritas y los espacios)',
  PROMOTIONAL: 'le pareció demasiado promocional',
  SCAM: 'le pareció un engaño',
  TAG_CONTENT_MISMATCH: 'el idioma o el tipo no coinciden con lo que dice',
}

export function rejectionText(reason: string | null): string {
  return (reason && REJECTION_TEXT[reason]) || 'no dijo el motivo'
}

/**
 * ¿El nombre de la plantilla ya está usado? También si se borró hace poco: Meta no deja repetir el nombre de una aprobada
 * por 30 días. Con otro nombre, el mismo mensaje entra.
 */
export function isTemplateNameTaken(error: unknown): boolean {
  if (!(error instanceof MetaApiError)) return false
  if (error.subcode === 2388023 || error.subcode === 2388024) return true
  if (error.code === 2388023 || error.code === 2388024) return true
  const text = [error.userMessage, error.details, error.message].filter(Boolean).join(' ')
  return /already exists|being deleted|ya existe|se está eliminando/i.test(text)
}
