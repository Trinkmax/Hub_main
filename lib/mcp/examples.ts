/**
 * Qué se le puede preguntar a HUB desde Claude, en las palabras del bar: lo que se ofrece en el panel para arrancar. Puro.
 *
 * Cada una pide una herramienta: nadie ve una pregunta que después no le van a contestar. Van primero las que en Claude
 * rinden más que en el panel (comparar, armar una tabla, cargar desde una foto).
 */
const QUESTIONS: ReadonlyArray<{ tool: string; text: string }> = [
  { tool: 'hoy_en_el_bar', text: '¿Cómo venimos hoy?' },
  { tool: 'ver_ventas_y_ganancia', text: '¿Qué es lo que más sale este mes, y cuánto deja?' },
  { tool: 'preparar_compra', text: 'Cargá esta factura' },
  { tool: 'preparar_reserva', text: 'Reservá para Sofi, 6 personas, el sábado a las 21:30' },
  { tool: 'ver_plan_semana', text: '¿Qué tengo que pagar esta semana?' },
  { tool: 'preparar_disponibilidad', text: 'Se terminó el pastrami, sacalo de la carta' },
  { tool: 'ver_flujo', text: 'Armame una tabla con lo que entró y salió cada día de esta semana' },
  { tool: 'ver_reservas', text: '¿Cuánta gente viene el viernes a la noche?' },
  {
    tool: 'ver_como_nos_fue',
    text: 'Compará los eventos de este mes y decime cuál conviene repetir',
  },
  { tool: 'preparar_precios', text: 'Subí 10% las hamburguesas' },
  { tool: 'ver_resenas', text: '¿De qué se quejan en las últimas reseñas?' },
  { tool: 'ver_bandeja', text: '¿Qué chats están sin contestar?' },
  { tool: 'ver_pedidos', text: '¿Qué pedidos faltan mandar?' },
  { tool: 'ver_cumpleanos', text: '¿Quién cumple años esta semana?' },
  { tool: 'ver_tareas', text: '¿Qué tareas quedan para esta semana?' },
  { tool: 'ver_mis_numeros', text: '¿Cuánta comisión llevo este mes?' },
  { tool: 'ver_eventos', text: '¿Qué eventos vienen?' },
  { tool: 'buscar_producto', text: '¿Cuánto sale la pinta de rubia?' },
]

/** La que va con una foto se dice al lado: escrita sola no alcanza. */
export const WITH_PHOTO = 'Cargá esta factura'

export function exampleQuestions(tools: ReadonlySet<string>, limit = 5): string[] {
  return QUESTIONS.filter((question) => tools.has(question.tool))
    .slice(0, limit)
    .map((question) => question.text)
}
