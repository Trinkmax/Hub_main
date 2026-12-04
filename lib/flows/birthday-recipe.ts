import { z } from 'zod'
import { patienceMinutes } from '@/lib/flows/hold'
import { reachableNodes } from '@/lib/flows/readiness'
import { addDays, DEFAULT_SEND_HOUR, FIRST_SEND_HOUR, QUIET_HOUR } from '@/lib/flows/send-window'
import { extractPositionalVars } from '@/lib/meta/template-components'
import type { CreateTemplateInput } from '@/lib/meta/template-schemas'
import { canonicalPhone, formatPhoneInternational } from '@/lib/phone'

/**
 * La receta «Cumpleaños: avisar antes» (Mensajería › Automatizaciones).
 *
 * Pedido de Nacho Badra, 02/12/2026: «toda la gente que se registra, que se le mande un mensaje un mes antes de su cumple:
 * sabemos que en un mes vas a estar cumpliendo años; si son más de 15 personas, en cualquiera de nuestras sucursales vas a
 * tener una torta y un champán; si te interesa, hablá a este número de reservas».
 *
 * Armarlo a mano son seis pasos en tres pantallas: escribir la plantilla con sus reglas, esperar a Meta, crear la
 * automatización, elegir el disparador, sumar el paso, prenderla. La receta los junta: el bar elige qué ofrece y cuándo
 * sale, ve el mensaje como lo va a leer el cliente y lo manda a revisar. La automatización queda apagada hasta que alguien
 * la prenda.
 *
 * Sirve para cualquier bar: lo propio (el número de reservas, cuántas sucursales, la página) sale de lo que tiene cargado.
 * Puro: lo usan la pantalla, las acciones y las pruebas.
 */

/** La marca que queda en el disparador: así su pantalla encuentra la automatización aunque le cambien el nombre. */
export const BIRTHDAY_RECIPE = 'cumple_antes'

/** El nombre técnico de la plantilla en Meta. Si está tomado, `cumple_antes_2`, `_3`… */
export const BIRTHDAY_TEMPLATE_NAME = 'cumple_antes'
export const BIRTHDAY_TEMPLATE_LANGUAGE = 'es_AR'

/**
 * La baja va en el pie y no en un botón: una plantilla que junta un botón de respuesta con uno que abre una página no se
 * puede ver en WhatsApp de la computadora (lo dice la doc de Meta sobre botones). La respuesta la lee `lib/meta/opt-out.ts`.
 */
export const BIRTHDAY_FOOTER = 'Respondé BAJA y no te mandamos más promos.'

export const DEFAULT_PAGE_LABEL = 'Ver cómo festejar'

/** Con cuánta anticipación se puede mandar, y cómo lo dice el mensaje. */
export const DAYS_BEFORE: ReadonlyArray<{ days: number; label: string; phrase: string }> = [
  { days: 60, label: '60 días antes', phrase: 'en dos meses' },
  { days: 45, label: '45 días antes', phrase: 'en un mes y medio' },
  { days: 30, label: '30 días antes', phrase: 'en un mes' },
  { days: 20, label: '20 días antes', phrase: 'en 20 días' },
  { days: 15, label: '15 días antes', phrase: 'en 15 días' },
  { days: 7, label: 'Una semana antes', phrase: 'en una semana' },
]

export function timeAheadPhrase(days: number): string {
  return DAYS_BEFORE.find((option) => option.days === days)?.phrase ?? `en ${days} días`
}

/**
 * El texto escrito a mano quedó diciendo otro plazo que el que se eligió («en un mes» con 15 días): la frase que sobra, o
 * `null`.
 */
export function stalePhrase(body: string, days: number): string | null {
  const text = body.toLowerCase()
  // De la más larga a la más corta: «en un mes y medio» también contiene «en un mes».
  const found = DAYS_BEFORE.map((option) => option.phrase)
    .sort((a, b) => b.length - a.length)
    .find((phrase) => text.includes(phrase))
  return found && found !== timeAheadPhrase(days) ? found : null
}

/** Cuánto se espera si algo frena el mensaje, en días: «4 días». Después ya no tiene sentido que llegue. */
export function waitingDays(daysBefore: number): number {
  return Math.max(
    1,
    Math.round(patienceMinutes('birthday', { offset_days: -daysBefore }) / (24 * 60)),
  )
}

export const RECIPE_DEFAULTS = {
  daysBefore: 30,
  sendHour: DEFAULT_SEND_HOUR,
  minPeople: 15,
  gift: 'una torta y un champán',
} as const

export type BirthdayOffer = {
  daysBefore: number
  /** Desde cuántas personas. */
  minPeople: number
  /** «una torta y un champán» */
  gift: string
  /** El número de reservas, normalizado. Va escrito: Meta no acepta links de WhatsApp en estos mensajes. */
  phone: string | null
  barName: string
  /** Con más de una sucursal, el mensaje dice que vale en todas. */
  branchCount: number
}

/** Lo que dice el mensaje mientras no hay número: así no se puede mandar sin querer. */
const MISSING_PHONE = '(falta el número)'

/** El mensaje, con `{{1}}` donde va el nombre de cada persona. */
export function birthdayMessage(offer: BirthdayOffer): string {
  const where =
    offer.branchCount > 1 ? 'en cualquiera de nuestras sucursales' : `en ${offer.barName.trim()}`
  const gift = offer.gift.trim().replace(/[.\s]+$/, '') || RECIPE_DEFAULTS.gift
  const phone = offer.phone ? formatPhoneInternational(offer.phone) : MISSING_PHONE
  return [
    `¡Hola {{1}}! Sabemos que ${timeAheadPhrase(offer.daysBefore)} cumplís años 🎂`,
    `Si lo festejás con nosotros y son más de ${offer.minPeople} personas, ${where} vas a tener *${gift}*.`,
    `Si te interesa, escribinos a nuestro número de reservas: ${phone}. ¡Te esperamos!`,
  ].join('\n\n')
}

/** Los links de WhatsApp que Meta rechaza adentro de una plantilla, en el texto o en el botón. */
const WHATSAPP_LINK = /(?:\b|\/\/)(?:wa\.me|(?:api|web|chat)\.whatsapp\.com|whatsapp:\/\/)/i

export function hasWhatsAppLink(text: string): boolean {
  return WHATSAPP_LINK.test(text)
}

/** Un mensaje escrito a mano queda prolijo: sin espacios al final y con un solo renglón vacío entre párrafos. */
export function tidyBody(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Lo que tiene mal el texto, o `null`. Son las reglas de Meta que se pueden mirar antes de mandarlo: si no, rechaza horas
 * después y en inglés.
 */
export function bodyProblem(text: string): string | null {
  const body = tidyBody(text)
  if (body.includes(MISSING_PHONE)) return 'Falta el número de reservas.'
  if (body.length < 30) return 'El mensaje es muy corto: Meta lo rechazaría.'
  if (body.length > 1024) return `Te pasaste por ${body.length - 1024} letras: el máximo es 1.024.`
  if (hasWhatsAppLink(body)) {
    return 'Meta no acepta links de WhatsApp en estos mensajes. Escribí el número: al tocarlo se abre el chat.'
  }
  const variables = extractPositionalVars(body)
  if (variables.some((number) => number !== 1)) {
    return 'El único dato que se completa solo es el nombre. Escribilo como {{1}}.'
  }
  if (/\{\{(?!1\}\})/.test(body) || (body.match(/\{\{1\}\}/g) ?? []).length > 1) {
    return 'El nombre va una sola vez, como {{1}}.'
  }
  if (/^\{\{1\}\}/.test(body) || /\{\{1\}\}\W*$/.test(body)) {
    return 'El mensaje no puede empezar ni terminar con el nombre.'
  }
  return null
}

const optional = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? null : (value ?? null)

export const birthdayRecipeSchema = z
  .object({
    daysBefore: z.coerce
      .number()
      .refine(
        (days) => DAYS_BEFORE.some((option) => option.days === days),
        'Elegí cuántos días antes.',
      ),
    sendHour: z.coerce
      .number()
      .int()
      .min(FIRST_SEND_HOUR, 'De 9 a 20: antes y después no se molesta a nadie.')
      .max(QUIET_HOUR - 1, 'De 9 a 20: antes y después no se molesta a nadie.'),
    body: z
      .string()
      .transform(tidyBody)
      .superRefine((body, ctx) => {
        const problem = bodyProblem(body)
        if (problem) ctx.addIssue({ code: 'custom', message: problem })
      }),
    pageUrl: z.preprocess(
      optional,
      z
        .string()
        .trim()
        .url('Esa dirección no es válida. Pegala completa, con https://.')
        .max(2000, 'Esa dirección es demasiado larga.')
        .refine((url) => url.startsWith('https://'), 'La dirección tiene que empezar con https://.')
        .refine(
          (url) => !hasWhatsAppLink(url),
          'El botón no puede abrir WhatsApp: Meta no lo acepta. El número ya va en el mensaje.',
        )
        .nullable(),
    ),
    pageLabel: z.preprocess(
      optional,
      z.string().trim().max(25, 'El botón puede tener hasta 25 letras.').nullable(),
    ),
  })
  .transform((data) => ({
    ...data,
    pageLabel: data.pageUrl ? (data.pageLabel ?? DEFAULT_PAGE_LABEL) : null,
  }))

export type BirthdayRecipeInput = z.infer<typeof birthdayRecipeSchema>

/** Lo que se le manda a Meta para revisar. Siempre como promoción, que es lo que es. */
export function birthdayTemplate(input: BirthdayRecipeInput, name: string): CreateTemplateInput {
  const named = extractPositionalVars(input.body).length > 0
  return {
    name,
    language: BIRTHDAY_TEMPLATE_LANGUAGE,
    category: 'MARKETING',
    bodyText: input.body,
    bodyExamples: named ? ['Juan'] : [],
    variableHints: named ? { '1': 'first_name' } : {},
    footerText: BIRTHDAY_FOOTER,
    optOut: false,
    optOutLabel: 'No recibir promociones',
    ...(input.pageUrl && input.pageLabel
      ? { urlButtonText: input.pageLabel, urlButtonUrl: input.pageUrl }
      : {}),
  }
}

/** `cumple_antes`, y si ya hay una con ese nombre, `cumple_antes_2`… */
export function nextTemplateName(taken: ReadonlyArray<string>, skip = 0): string {
  const used = new Set(taken)
  let free = skip
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? BIRTHDAY_TEMPLATE_NAME : `${BIRTHDAY_TEMPLATE_NAME}_${index}`
    if (used.has(name)) continue
    if (free === 0) return name
    free -= 1
  }
}

type ButtonLike = { type?: unknown; text?: unknown; url?: unknown }

/** El mensaje de una plantilla ya mandada: el texto, el pie y el botón que abre una página. */
export function templateMessage(components: unknown): {
  body: string
  footer: string | null
  button: { text: string; url: string } | null
} {
  const list = Array.isArray(components) ? components : []
  const find = (type: string) =>
    list.find(
      (item) => String((item as { type?: unknown } | null)?.type ?? '').toUpperCase() === type,
    ) as { text?: unknown; buttons?: unknown } | undefined
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const buttons = find('BUTTONS')?.buttons
  const link = (Array.isArray(buttons) ? (buttons as ButtonLike[]) : []).find(
    (button) => String(button?.type ?? '').toUpperCase() === 'URL',
  )
  return {
    body: text(find('BODY')?.text),
    footer: text(find('FOOTER')?.text) || null,
    button: link ? { text: text(link.text), url: text(link.url) } : null,
  }
}

/**
 * El paso que manda el mensaje de la receta: el primero que se encuentra siguiendo los pasos desde el disparador. Si el bar le
 * sumó otro mensaje en el editor (un segundo aviso a la semana), cambiar el texto desde acá no le toca ese.
 */
export function firstMessageNode<T extends { id: string; kind: string }>(
  nodes: ReadonlyArray<T>,
  edges: ReadonlyArray<{ source_node_id: string; target_node_id: string }>,
): T | null {
  const isMessage = (node: T) => node.kind === 'send_template'
  // Suelto, sin unir al disparador, igual es el suyo.
  return reachableNodes(nodes, edges).find(isMessage) ?? nodes.find(isMessage) ?? null
}

/** Las mismas palabras: lo que Meta mira para decir que dos plantillas son iguales (el texto y el pie, sin el botón). */
export function sameWords(components: unknown, input: Pick<BirthdayRecipeInput, 'body'>): boolean {
  const message = templateMessage(components)
  return tidyBody(message.body) === input.body && message.footer === BIRTHDAY_FOOTER
}

/** ¿Es el mismo mensaje, con el mismo botón? Si ya hay uno se usa ese, en vez de mandarlo de nuevo. */
export function sameMessage(components: unknown, input: BirthdayRecipeInput): boolean {
  const { button } = templateMessage(components)
  return (
    sameWords(components, input) &&
    (button?.url ?? null) === input.pageUrl &&
    (button?.text ?? null) === input.pageLabel
  )
}

/**
 * Por qué Meta no aceptaría mandar estas palabras de nuevo, si el bar ya tiene una plantilla igual. «If a template is submitted
 * with the same wording in the body and footer of an existing template, the duplicate template will be rejected»: cambiar solo el
 * botón no alcanza.
 */
export function repeatedWords(status: string): string {
  switch (status) {
    case 'rejected':
      return 'Meta ya rechazó este texto. Cambiale las palabras y mandalo de nuevo.'
    case 'disabled':
      return 'WhatsApp ya pausó este texto. Cambiale las palabras y mandalo de nuevo.'
    default:
      return 'Ya tenés un mensaje con este mismo texto y otro botón, y Meta no acepta dos iguales. Cambiale alguna palabra y mandalo.'
  }
}

/**
 * A cuántas personas les tocaría en los próximos `span` días, por sus cumpleaños (`YYYY-MM-DD`). La misma cuenta que
 * `customers_for_birthday_flow` en la base, con su regla del 29 de febrero.
 */
export function countUpcoming(
  birthdates: ReadonlyArray<string>,
  today: string,
  daysBefore: number,
  span = 30,
): number {
  const days = new Set<string>()
  for (let index = 0; index < span; index += 1) {
    const target = addDays(today, daysBefore + index)
    days.add(target.slice(5))
    if (target.slice(5) === '02-28' && addDays(target, 1).slice(5) === '03-01') days.add('02-29')
  }
  return birthdates.filter((birthdate) => days.has(birthdate.slice(5, 10))).length
}

/** El número que ya tiene cargado el bar, listo para escribir en el mensaje. */
export function reservationsPhone(...candidates: ReadonlyArray<string | null | undefined>) {
  for (const candidate of candidates) {
    const phone = candidate ? canonicalPhone(candidate) : null
    if (phone) return phone
  }
  return null
}
