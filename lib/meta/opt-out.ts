/**
 * «BAJA»: la persona contesta un mensaje para que no le manden más promos.
 *
 * Los mensajes de marketing lo ofrecen (un pie que dice «Respondé BAJA» o el botón «No recibir promociones» de las
 * plantillas), pero hasta el 04/12/2026 nadie lo leía: la respuesta quedaba en la bandeja y a la persona le seguían
 * llegando. Ahora esa respuesta le saca el permiso de promociones a su ficha (`lib/meta/inbound.ts`).
 *
 * Tiene que ser TODO el mensaje. «¿Está dado de baja el jueves?» o «no quiero la promo, quiero reservar» son charlas y las
 * contesta una persona. Ante la duda no se da de baja a nadie: el mensaje queda en la bandeja igual.
 *
 * Hay dos clases:
 *
 * - **Clara** (`clear`): nombra lo que no quiere recibir («baja de las promos», «no me manden más mensajes», «detener
 *   promociones») o pide su propia baja («quiero darme de baja»). Vale siempre.
 * - **La palabra sola** (`word`): «baja», «dar de baja», «no quiero promo». En un bar con planta alta y planta baja, «baja» es
 *   también dónde quiere la mesa, y «dar de baja» puede ser la reserva. Vale si contesta a una promo (`answersPromo`).
 *
 * Puro: también lo usa el alta de plantillas, para que el botón diga algo que después se entienda.
 */

/** Sin mayúsculas, tildes, signos ni emojis, y con un solo espacio entre palabras. */
export function normalizeReply(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Lo que se puede decir antes y después sin que cambie el pedido. */
const HELLO =
  '(?:(?:hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|disculpen|disculpa|perdon|no gracias|gracias|ok|okey|oka|dale|listo|bueno|por favor|porfa|yo) )*'
const THANKS =
  '(?: (?:por favor|porfa|porfis|gracias|muchas gracias|desde ya gracias|desde ya|saludos|ya))*'

/** «quiero», «necesito que», «me gustaría», «me pueden»… */
const WANT =
  '(?:(?:quiero|quisiera|necesito|deseo|pido|solicito|gustaria|pueden|podrian|podes|podrias|que|me) )*'

/** Lo que no se quiere recibir, con lo que tenga adelante: «de las promos», «sus mensajes», «más publicidad de ustedes». */
const THE = '(?:(?:mas|de|del|la|las|el|los|su|sus|tu|tus|estas|estos|todas|todos|esos) )*'
const FROM_WHERE = '(?: (?:de ustedes|del bar|de este numero|por whatsapp|por aca))?'
const MANY =
  '(?:promociones|promos|mensajes|whatsapps|novedades|publicidad|publicidades|propaganda|propagandas|ofertas|notificaciones|avisos|difusiones|difusion|spam|newsletter|suscripcion|lista de (?:difusion|promos|promociones|mensajes|contactos))'
/** Con «no me manden» adelante, también vale en singular: «más promo», «más whatsapp». */
const ANY = `(?:${MANY}|promo|promocion|whatsapp|wasap|wsp|mensaje)`
const THINGS = `${THE}${MANY}${FROM_WHERE}`
const THING = `${THE}${ANY}${FROM_WHERE}`

const NOT =
  '(?:no|ya no|dejen de|deja de|basta de)(?: (?:quiero|deseo|quisiera|necesito))?(?: que)?'
const SEND =
  '(?:manden|mandes|mande|mandar|mandarme|mandarnos|envien|envies|envie|enviar|enviarme|lleguen|llegue|sigan mandando|sigan enviando)'
const WRITE =
  '(?:escriban|escribas|escriba|escribir|escribirme|molesten|molestes|contacten|contactes|sigan escribiendo)'
/** «dar de baja», «darme de baja», «de baja», «la baja». */
const GIVE_UP = '(?:(?:dar|darme|darnos|dan|den|denme|dame|doy|demen) de baja|de baja)'
const THE_WORD = '(?:(?:la|una) )?baja(?: baja)*'

const whole = (pattern: string) => new RegExp(`^${HELLO}${pattern}${THANKS}$`)

/** Nombran lo que no quieren recibir, o no pueden querer decir otra cosa. */
const CLEAR: readonly RegExp[] = [
  // «baja promos», «quiero darme de baja de las promociones», «la baja de la lista de difusión». En singular no: «¿baja la promo?» y
  // «quiero dar de baja la promo» hablan de una promo.
  whole(`${WANT}(?:${GIVE_UP}|${THE_WORD}) ${THINGS}`),
  // «quiero darme de baja», «me quiero dar de baja»
  whole(`${WANT}darme de baja`),
  whole('me (?:quiero|quisiera|voy a|gustaria) dar de baja'),
  // «no quiero recibir más promos», «no recibir promociones», «no quiero recibir más»
  whole(
    `no (?:(?:quiero|deseo|quisiera|me interesa) )?(?:recibir|seguir recibiendo)(?: ${THING}(?: mas)?| mas| nada mas| mas nada)`,
  ),
  // «no me manden más mensajes», «no quiero que me lleguen promos», «dejen de mandar publicidad»
  whole(`${NOT} (?:me |nos )?${SEND}(?: mas)? ${THING}(?: mas)?`),
  // «no me escriban más», «dejen de molestar»
  whole(`${NOT} (?:me |nos )?${WRITE}(?: mas| nunca mas)?`),
  whole('dejen de (?:molestar|escribir)'),
  // «no más publicidad», «no quiero más mensajes», «basta de promos»
  whole(`(?:no (?:quiero |deseo )?mas|basta de|basta con) ${THINGS}`),
  // «detener promociones», «dejar de recibir», «parar los mensajes», «cancelar la suscripción»
  whole(`${WANT}dejar de recibir(?: ${THING})?`),
  whole(
    `${WANT}(?:detener|parar|frenar|suspender|cancelar|anular) ${THE}(?:promociones|promos|mensajes|novedades|publicidad|notificaciones|suscripcion|ofertas)`,
  ),
  whole(
    `${WANT}(?:desuscribir|desuscribirme|desuscribanme|desuscribime|desuscribirse)(?: ${THINGS})?`,
  ),
  /^(?:stop|unsubscribe|opt out|stop (?:promotions|promos|messages))$/,
]

/**
 * Los que pueden querer decir otra cosa, con aquello a lo que podrían estar contestando: lo que, dicho a mano por el bar después de la
 * promo, hace que no sea un pedido de baja. Cada uno tiene el suyo: «BAJA» después de «¿te reservo una mesa para el cumple?» es la
 * baja; después de «¿dónde preferís?» es la planta. Sin acentos ni eñes, como queda el texto (`normalizeReply`).
 */
const WORD: ReadonlyArray<{ pattern: RegExp; unless: RegExp }> = [
  // «baja», «la baja», «BAJA BAJA», «ok, baja»
  {
    pattern: whole(`${WANT}${THE_WORD}`),
    unless:
      /\b(?:planta|plantas|piso|arriba|abajo|alta|baja|donde|ubic\w*|sent\w+|sector|sectores)\b/,
  },
  // «dar de baja», «me dan de baja por favor»
  {
    pattern: whole(`${WANT}${GIVE_UP}`),
    unless:
      /\b(?:reserv\w*|mesa|mesas|turno|cancel\w*|anul\w*|sena|senas|entrada|entradas|pedido|evento|cumple|cumpleanos|suspend\w*)\b/,
  },
  // «no quiero promos», «no promo»
  {
    pattern: whole(
      `no (?:quiero |deseo )?${THE}(?:promociones|promocion|promos|promo|publicidad|ofertas|novedades)`,
    ),
    unless:
      /\b(?:promo|promos|promocion|promociones|carta|menu|combo|combos|oferta|ofertas|descuento|2x1)\b/,
  },
  // «no me manden más», «no manden nada más»
  {
    pattern: whole(`${NOT} (?:me |nos )?${SEND} (?:mas|nada mas|mas nada)`),
    unless: /\b(?:mand\w*|envi\w*|pas\w+|foto|fotos|carta|menu)\b/,
  },
  // «sacame de esto», «borrame», «sáquenme de la lista», «me pueden borrar de la lista», «borren mi número»
  {
    pattern: whole(
      `${WANT}(?:saquenme|sacame|saqueme|borrenme|borrame|borreme|eliminenme|eliminame|quitenme|quitame)(?: de (?:esto|aca|aqui|ahi|(?:la|esta|su|tu|sus) (?:lista|base|base de datos|agenda)))?`,
    ),
    unless: /\b(?:lista|anot\w*|reserv\w*|evento)\b/,
  },
  {
    pattern: whole(
      `${WANT}(?:sacar|sacarme|borrar|borrarme|eliminar|eliminarme|quitar|quitarme) de (?:la|esta|su|tu|sus) (?:lista|base|base de datos|agenda)`,
    ),
    unless: /\b(?:lista|anot\w*|reserv\w*|evento)\b/,
  },
  {
    pattern: whole(
      `${WANT}(?:borren|borra|borrar|eliminen|elimina|eliminar|saquen|saca|sacar) mi (?:numero|telefono|contacto)`,
    ),
    unless: /\b(?:numero|telefono|contacto|anot\w*|reserv\w*)\b/,
  },
]

/** Un pedido de baja es corto: un párrafo que termina en «baja» es otra cosa. */
const MAX_LENGTH = 80

function replyOf(text: string | null | undefined): string | null {
  const reply = text ? normalizeReply(text) : ''
  return reply && reply.length <= MAX_LENGTH ? reply : null
}

/** ¿El mensaje entero es un pedido de baja, y de qué clase? */
export function optOutReply(text: string | null | undefined): 'clear' | 'word' | null {
  const reply = replyOf(text)
  if (!reply) return null
  if (CLEAR.some((pattern) => pattern.test(reply))) return 'clear'
  return WORD.some(({ pattern }) => pattern.test(reply)) ? 'word' : null
}

/** ¿Se entiende como un pedido de baja, en el lugar donde se ofrece? (el botón o el pie de una promo) */
export function isOptOutReply(text: string | null | undefined): boolean {
  return optOutReply(text) !== null
}

export type SentMessage = {
  content: string | null
  /** Una promo: salió de una difusión, de una automatización o de una plantilla. Un aviso («te recordamos tu reserva»), no. */
  automatic: boolean
  sentAt: string
}

/** Cuánto vale la oferta de «respondé BAJA»: pasado un mes, «baja» ya no contesta a eso. */
const PROMO_DAYS = 30

/**
 * ¿Esa palabra sola contesta a una promo? Se mira lo que el bar le mandó, de lo último a lo primero: si aparece una promo del último
 * mes, sí; si antes aparece algo escrito a mano a lo que la palabra podría estar contestando, la respuesta es a eso. Un «¡De nada!» en
 * el medio no cambia nada.
 */
export function answersPromo(
  text: string | null | undefined,
  sent: ReadonlyArray<SentMessage>,
  now: Date,
): boolean {
  const reply = replyOf(text)
  const word = reply ? WORD.find(({ pattern }) => pattern.test(reply)) : undefined
  if (!word) return false
  const since = now.getTime() - PROMO_DAYS * 24 * 60 * 60_000
  const latestFirst = [...sent].sort((a, b) => b.sentAt.localeCompare(a.sentAt))
  for (const message of latestFirst) {
    if (new Date(message.sentAt).getTime() < since) return false
    if (message.automatic) return true
    if (word.unless.test(normalizeReply(message.content ?? ''))) return false
  }
  return false
}
