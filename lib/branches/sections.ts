/**
 * Qué pantallas del panel se miran por sucursal y cuáles son de todo el bar.
 *
 * En una pantalla de todo el bar (Mensajería, Club, la configuración general) el selector de arriba no filtra nada:
 * se atenúa y dice «Todo el bar», y lo elegido se guarda para cuando se vuelve a una pantalla por sucursal. La lista
 * crece a medida que cada sección aprende a mirar por sucursal (docs/features/sucursales.md › Qué se separa).
 *
 * Módulo puro: lo usan el selector (en el navegador) y las pruebas.
 */

/** Partes de la ruta, después de `/<bar>/`, que se miran por sucursal. Coinciden por segmentos enteros. */
const PER_BRANCH: ReadonlyArray<string> = [
  'reservas',
  'operativo',
  'eventos',
  'ventas-online',
  'entradas',
  // La carta: qué se vende en cada sucursal (y su precio propio, en Precios). Nombre, foto y orden son del bar.
  'menu',
  // Compras: los conteos, los pedidos y lo que llega son de cada sucursal; en Insumos, las zonas del recorrido y el
  // objetivo de cada insumo (entrega 2, 06/12/2026); en Proveedores, los días de entrega (07/12). El recetario es del
  // bar (BAR_INSIDE).
  'compras',
  // Ganancia (Resumen › Ganancia): lo vendido de cada sucursal contra lo que costó. En Compras › Fichas técnicas, el
  // precio de venta es el de la carta de la sucursal; las preparaciones y los precios de los insumos son del bar
  // (BAR_INSIDE).
  'ganancia',
  'mis-numeros',
  'estadisticas/comisiones',
  'estadisticas/como-nos-fue',
  'estadisticas/senas',
  'configuracion/salon',
  'local/hoy',
  'local/mesas',
  'menu/precios',
  'salon',
  // Administración: lo de cada local (un solo libro). Compras, gastos fijos, caja y comprobantes desde la entrega 1;
  // Ventas (cierre del día, planilla, objetivos, cobros) y el Resumen desde la entrega 2; Sueldos desde el 30/11
  // (con su devengamiento: uno por mes y por sucursal); los saldos iniciales de la puesta en marcha desde el 01/12
  // (uno por sucursal). Contabilidad, Ajustes, la guía e Importar siguen siendo de todo el bar.
  'administracion/compras',
  'administracion/gastos-fijos',
  'administracion/cajas',
  'administracion/comprobantes',
  'administracion/ventas',
  'administracion/sueldos',
  // Las horas extra se cargan y se controlan por sucursal (audios de un socio, 14/12/2026).
  'administracion/horas-extra',
  'administracion/configurar',
]

/** Pantallas por sucursal que se nombran solas (la ruta entera, no un prefijo): el Resumen de Administración. */
const PER_BRANCH_EXACT: ReadonlyArray<string> = ['administracion']

export type BranchSectionScope = 'branch' | 'bar'

/** Adentro de una sección por sucursal, lo que igual es de todo el bar. */
const BAR_INSIDE: ReadonlyArray<string> = [
  'eventos/templates',
  'menu/cocina',
  'compras/recetas',
  'compras/preparaciones',
  'compras/precios',
]

function startsWithSegments(rest: ReadonlyArray<string>, prefix: string): boolean {
  const parts = prefix.split('/')
  return parts.every((part, index) => rest[index] === part)
}

/** ¿La pantalla de esta ruta se mira por sucursal? `pathname` es la ruta entera (`/hub/reservas/nuevo`). */
export function branchScopeForPath(pathname: string, slug: string): BranchSectionScope {
  const segments = pathname.split('?')[0]?.split('/').filter(Boolean) ?? []
  if (segments[0] !== slug) return 'bar'
  const rest = segments.slice(1)
  // El Resumen: lo de la noche es de la sucursal (los clientes y el club dicen «de todo el bar»).
  if (rest.length === 0) return 'branch'
  if (PER_BRANCH_EXACT.includes(rest.join('/'))) return 'branch'
  if (BAR_INSIDE.some((prefix) => startsWithSegments(rest, prefix))) return 'bar'
  return PER_BRANCH.some((prefix) => startsWithSegments(rest, prefix)) ? 'branch' : 'bar'
}

/** El nombre de la sección de todo el bar, para explicar por qué el selector no filtra («Mensajería es…»). */
const BAR_SECTION_NAMES: ReadonlyArray<[string, string]> = [
  ['mensajeria', 'Mensajería'],
  ['tutoriales', 'La lista de tutoriales'],
  ['club', 'El club'],
  ['clientes', 'Clientes'],
  ['menu/cocina', 'Cocina y aclaraciones'],
  ['tareas', 'El tablero de tareas'],
  ['enlaces', 'Marketing'],
  ['paginas', 'Marketing'],
  ['configuracion', 'La configuración'],
  ['local/sucursales', 'Sucursales'],
  // Lo de Administración que es de todo el bar, con el nombre de su sección.
  ['administracion/libros', 'La contabilidad'],
  ['administracion/asientos', 'La contabilidad'],
  ['administracion/plan-de-cuentas', 'La contabilidad'],
  ['administracion/ajustes', 'Los ajustes de Administración'],
  ['administracion', 'Administración'],
  // «… es de todo el bar»: en singular, para que la frase del selector cierre.
  ['compras/recetas', 'El recetario'],
  ['compras/preparaciones', 'El fichero de preparaciones'],
  ['compras/precios', 'La lista de precios de los insumos'],
  ['estadisticas', 'Estadísticas'],
  ['docs', 'La guía'],
]

export function barSectionName(pathname: string, slug: string): string {
  const segments = pathname.split('?')[0]?.split('/').filter(Boolean) ?? []
  if (segments[0] !== slug) return 'Esta pantalla'
  const rest = segments.slice(1)
  if (rest.length === 0) return 'El resumen'
  const match = BAR_SECTION_NAMES.find(([prefix]) => startsWithSegments(rest, prefix))
  return match ? match[1] : 'Esta pantalla'
}
