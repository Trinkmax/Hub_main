/**
 * El tono de cada plato de un menú a elegir (`lib/salon/event-menu.ts`): los del gráfico de la casa, sin el ámbar (el
 * ámbar es «falta»). El mismo plato tiene el mismo tono en el formulario, en los chips y en el total de la cocina.
 * Módulo plano (ni cliente ni servidor): lo usan los dos.
 */
export const DISH_TONES = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-4)',
  'var(--chart-5)',
] as const

export function dishTone(index: number): string {
  return DISH_TONES[index % DISH_TONES.length] ?? 'var(--primary)'
}
