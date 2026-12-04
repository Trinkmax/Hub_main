import {
  resolveTemplateVariables,
  templateBodyParamCount,
  VARIABLE_SOURCES,
  type VariableSourceKey,
} from './variables'

/**
 * Con qué se completa una plantilla cuando la manda el sistema solo.
 *
 * La difusión tiene un paso en el que una persona elige el dato de cada hueco. Una automatización no: hasta el 04/12/2026
 * mandaba siempre el nombre, aunque la plantilla no tuviera ningún hueco, y Meta rechaza el envío si la cantidad no es
 * exacta (error 132000). Acá se lee qué huecos tiene la plantilla de verdad y qué dato lleva cada uno: lo que se escribió
 * en el editor y, si no, lo que la plantilla recuerda (`variable_hints`).
 *
 * Puro: lo usan el motor, el editor de automatizaciones y las pruebas.
 */

export type TemplateSlot = {
  /** 1 es `{{1}}`. */
  position: number
  source: VariableSourceKey
}

function hintsOf(raw: unknown): Record<string, VariableSourceKey> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const known = new Set<string>(VARIABLE_SOURCES)
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, VariableSourceKey] =>
        typeof entry[1] === 'string' && known.has(entry[1]),
    ),
  )
}

/** Los huecos del cuerpo, en orden. Uno sin dato anotado es el nombre, como en la difusión. */
export function templateSlots(components: unknown, hints: unknown): TemplateSlot[] {
  const known = hintsOf(hints)
  return Array.from({ length: templateBodyParamCount(components) }, (_, index) => ({
    position: index + 1,
    source: known[String(index + 1)] ?? 'first_name',
  }))
}

export type TemplateBlocker =
  | 'header_media'
  | 'header_variable'
  | 'button_variable'
  | 'named_variable'

/** Qué decirle a quien eligió una plantilla que no se puede mandar sola. */
export const TEMPLATE_BLOCKER_TEXT: Record<TemplateBlocker, string> = {
  header_media:
    'Esta plantilla lleva una foto, un video o un archivo arriba, y una automatización no lo sabe mandar. Usá una de solo texto.',
  header_variable:
    'El título de esta plantilla lleva un dato, y una automatización solo completa los del mensaje. Usá una con el título fijo.',
  button_variable:
    'Un botón de esta plantilla lleva un dato distinto en cada envío, y una automatización no lo sabe completar. Usá una con el botón fijo.',
  named_variable:
    'Esta plantilla se hizo en Meta con datos con nombre, que acá no se completan. Creala de nuevo desde Plantillas.',
}

type Component = { type?: unknown; format?: unknown; text?: unknown; buttons?: unknown }

/** `{{1}}` o `{{nombre}}`. */
const ANY_VARIABLE = /\{\{\s*[^}\s]+\s*\}\}/
const NAMED_VARIABLE = /\{\{\s*[a-z_][a-z0-9_]*\s*\}\}/i

/**
 * Lo que tiene la plantilla además de los huecos del cuerpo y que acá no se sabe completar. Mandarla igual es un rechazo
 * seguro de Meta, persona por persona.
 */
export function templateBlocker(components: unknown): TemplateBlocker | null {
  if (!Array.isArray(components)) return null
  for (const raw of components as Component[]) {
    if (!raw || typeof raw !== 'object') continue
    const type = String(raw.type ?? '').toUpperCase()
    const text = typeof raw.text === 'string' ? raw.text : ''
    if (type === 'HEADER') {
      const format = String(raw.format ?? 'TEXT').toUpperCase()
      if (format !== 'TEXT') return 'header_media'
      if (ANY_VARIABLE.test(text)) return 'header_variable'
    }
    if (type === 'BODY' && NAMED_VARIABLE.test(text)) return 'named_variable'
    if (type === 'BUTTONS' && Array.isArray(raw.buttons)) {
      const dynamic = raw.buttons.some((button) => {
        const url = (button as { url?: unknown } | null)?.url
        return typeof url === 'string' && ANY_VARIABLE.test(url)
      })
      if (dynamic) return 'button_variable'
    }
  }
  return null
}

export type FillCustomer = {
  first_name: string
  last_name: string
  phone: string
  birthdate?: string | null
  points_balance?: number | null
}

/**
 * Lo escrito a mano en el editor para un hueco. `{{first_name}}`, `{{last_name}}` y `{{phone}}` siguen andando: así se
 * guardaban los datos antes de que la plantilla supiera cuál va en cada uno.
 */
export function resolveWrittenValue(text: string, customer: FillCustomer): string {
  return text
    .replace(/\{\{first_name\}\}/g, customer.first_name)
    .replace(/\{\{last_name\}\}/g, customer.last_name)
    .replace(/\{\{phone\}\}/g, customer.phone)
}

/** Meta no acepta saltos de línea, tabulaciones ni más de cuatro espacios seguidos adentro de un dato. */
const clean = (value: string) => value.replace(/\s+/g, ' ').trim()

export type FilledTemplate =
  | { ok: true; values: string[] }
  /** Falta un dato: no se manda a medias («¡Hola !»). */
  | { ok: false; missing: TemplateSlot }

/** Los datos del cuerpo, uno por hueco, ni más ni menos. Sin huecos, ninguno. */
export function fillTemplate(input: {
  components: unknown
  hints: unknown
  /** Lo escrito en el editor, por posición. Vacío = el dato que recuerda la plantilla. */
  written: ReadonlyArray<string>
  customer: FillCustomer
}): FilledTemplate {
  const values: string[] = []
  for (const slot of templateSlots(input.components, input.hints)) {
    const written = input.written[slot.position - 1]?.trim()
    const value = clean(
      written
        ? resolveWrittenValue(written, input.customer)
        : (resolveTemplateVariables({ '1': { source: slot.source } }, input.customer, 1)[0] ?? ''),
    )
    if (!value) return { ok: false, missing: slot }
    values.push(value)
  }
  return { ok: true, values }
}
