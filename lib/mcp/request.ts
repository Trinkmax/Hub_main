/**
 * Lo que se puede saber de un pedido de Claude antes de armar el servidor. Puro.
 *
 * El servidor se arma de nuevo en cada pedido (no guarda sesiones), así que conviene mirar primero qué pide: para usar
 * una herramienta no hace falta describir las otras ciento y pico.
 */

export const UI_EXTENSION = 'io.modelcontextprotocol/ui'
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'

export type PeekedRequest = {
  /** `null`: no se entendió o vinieron varios juntos. */
  method: string | null
  /** La herramienta que se pide, en `tools/call`. */
  tool: string | null
  /** ¿Puede mostrar tarjetas? `null`: con el protocolo anterior, solo lo dice al conectarse. */
  cards: boolean | null
  /** ¿Puede preguntarle algo a la persona con un formulario? */
  forms: boolean
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Un `elicitation: {}` a secas es «formularios sí» (así lo define la especificación). */
function takesForms(capabilities: Record<string, unknown>): boolean {
  const elicitation = record(capabilities.elicitation)
  if (!elicitation) return false
  return 'form' in elicitation || !('url' in elicitation)
}

export function peekRequest(body: unknown): PeekedRequest {
  const message = record(body)
  const params = record(message?.params)
  const method = text(message?.method)
  const declared =
    record(record(params?._meta)?.[CAPABILITIES_KEY]) ??
    (method === 'initialize' ? record(params?.capabilities) : null)
  return {
    method,
    tool: method === 'tools/call' ? text(params?.name) : null,
    cards: declared ? UI_EXTENSION in (record(declared.extensions) ?? {}) : null,
    forms: declared ? takesForms(declared) : false,
  }
}

/**
 * ¿Se le ofrecen las herramientas de la tarjeta? Son para el botón, no para Claude: un programa sin tarjetas se las
 * mostraría al asistente. Con el protocolo anterior no se sabe, y ahí decide si es Claude Code, que no tiene tarjetas.
 */
export function offersCards(peeked: PeekedRequest, userAgent: string | null): boolean {
  return peeked.cards ?? !/^claude-code\b/i.test(userAgent ?? '')
}
