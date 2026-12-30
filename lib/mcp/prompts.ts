import type { McpServer } from '@modelcontextprotocol/server'

/**
 * Los atajos que aparecen en Claude al tocar «+». Puro.
 *
 * Son preguntas de todos los días, escritas como las haría la persona: cada uno puede cambiarlas antes de mandarlas.
 * `tool`: la que hace falta para contestarla. A quien no la tiene no se le ofrece.
 */
export const CONNECTOR_PROMPTS = [
  {
    name: 'como_viene_hoy',
    tool: 'hoy_en_el_bar',
    title: '¿Cómo viene hoy?',
    description: 'Las reservas de esta noche, lo vendido y lo que hay para resolver.',
    text: '¿Cómo viene hoy en el bar? Decime lo importante primero y qué tengo que resolver.',
  },
  {
    name: 'resumen_de_la_semana',
    tool: 'ver_como_nos_fue',
    title: 'Resumen de la semana',
    description: 'Cómo nos fue y qué cambió contra la semana anterior.',
    text: 'Armame un resumen de los últimos 7 días del bar: cómo nos fue, qué cambió contra la semana anterior y qué harías distinto. Corto, con los números que importan.',
  },
  {
    name: 'preparar_el_finde',
    tool: 'ver_reservas',
    title: 'Prepará el finde',
    description: 'Las reservas, el cupo y lo que falta para el viernes y el sábado.',
    text: 'Ayudame a preparar el finde: cómo vienen las reservas del viernes y del sábado, dónde queda lugar y qué falta resolver antes.',
  },
  {
    name: 'cargar_una_factura',
    tool: 'preparar_compra',
    title: 'Cargar una factura',
    description: 'Con una foto o un PDF de la compra.',
    text: 'Te paso la foto de una factura de compra: leela y prepará la carga. Si algo no se lee bien, preguntame solo eso.',
  },
] as const

export function registerPrompts(server: McpServer, tools: ReadonlySet<string>): void {
  for (const { name, tool, title, description, text } of CONNECTOR_PROMPTS) {
    if (!tools.has(tool)) continue
    server.registerPrompt(name, { title, description }, () => ({
      messages: [{ role: 'user', content: { type: 'text', text } }],
    }))
  }
}
