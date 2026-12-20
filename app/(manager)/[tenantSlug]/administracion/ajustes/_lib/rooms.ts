/**
 * Las habitaciones de Ajustes: una pantalla por cosa, y una portada (una lista,
 * con una fila por habitación) cuando no se pide ninguna. Puro: lo prueba
 * `administracion-ajustes-rooms.test.ts`.
 *
 * Unos cien textos de la app mandan a «Ajustes › …» con estas claves de `?tab=`,
 * y todos siguen cayendo en lo que nombran: acá solo se suman claves, nunca se
 * cambian. `medios` y `participes` abren la misma habitación («Medios de
 * cobro»), y sin `?tab=` —o con una clave que no existe— se ve la portada.
 */

/** Las claves que puede traer `?tab=`. */
export const TAB_VALUES = [
  'sas',
  'arca',
  'ejercicio',
  'accesos',
  'medios',
  'cajas',
  'participes',
  'puntos-de-venta',
  'integridad',
  'impuestos',
] as const
export type TabValue = (typeof TAB_VALUES)[number]

/** Las nueve habitaciones, en el orden de la portada. */
export const ROOM_KEYS = [
  'sas',
  'cajas',
  'medios',
  'impuestos',
  'accesos',
  'arca',
  'puntos-de-venta',
  'ejercicio',
  'integridad',
] as const
export type RoomKey = (typeof ROOM_KEYS)[number]

export type RoomInfo = {
  /** El `h1`: el nombre con el que el resto de la app manda acá («Ajustes › Medios de cobro»). */
  title: string
  /** Su fila en la portada, si ahí se la nombra distinto. Sin esto, `title`. */
  shortTitle?: string
  /** Una oración: para qué sirve la habitación, dicho como lo diría un dueño. */
  description: string
  /** La clave de `?tab=` que la abre. */
  tab: TabValue
}

export const ROOMS: Readonly<Record<RoomKey, RoomInfo>> = {
  sas: {
    title: 'Datos de la SAS',
    description:
      'Así figura el bar en ARCA. Copialo tal cual está en la constancia de inscripción.',
    tab: 'sas',
  },
  cajas: {
    title: 'Cajas y cuentas',
    shortTitle: 'Cuentas',
    description:
      'Las cajas, los bancos y las billeteras del bar. Acá se agregan y se les cargan los datos; la plata y los movimientos se miran en Caja.',
    tab: 'cajas',
  },
  medios: {
    title: 'Medios de cobro',
    description:
      'Cómo te pagan, en el orden de tu cierre del día: a dónde va cada cobro, cuándo llega y cuánto te descuentan.',
    tab: 'medios',
  },
  impuestos: {
    title: 'Impuestos',
    description:
      'Los porcentajes con los que se calculan solos Ingresos Brutos, Comercio e Industria y el impuesto al cheque.',
    tab: 'impuestos',
  },
  accesos: {
    title: 'Accesos',
    description:
      'Administración es privada: entra solo quien habilites, y cada persona ve lo que le toca. Los socios, todo; un empleado, solo compras y pagos.',
    tab: 'accesos',
  },
  arca: {
    title: 'ARCA',
    description:
      'La conexión con ARCA (la ex AFIP), para completar datos con la CUIT y facturar desde acá.',
    tab: 'arca',
  },
  'puntos-de-venta': {
    title: 'Puntos de venta',
    description:
      'El número con el que salen tus facturas. No es la caja registradora ni el posnet.',
    tab: 'puntos-de-venta',
  },
  ejercicio: {
    title: 'Ejercicio',
    description:
      'Los meses del año contable, los días en que vencen los impuestos y las reglas que define la contadora.',
    tab: 'ejercicio',
  },
  integridad: {
    title: 'Integridad',
    description: 'Una revisión de que los libros cierran. Es para la contadora y para soporte.',
    tab: 'integridad',
  },
}

/** Qué habitación abre cada clave. `participes` es la lista de CUIT de «Medios de cobro». */
const ROOM_OF_TAB: Readonly<Record<TabValue, RoomKey>> = {
  sas: 'sas',
  arca: 'arca',
  ejercicio: 'ejercicio',
  accesos: 'accesos',
  medios: 'medios',
  cajas: 'cajas',
  participes: 'medios',
  'puntos-de-venta': 'puntos-de-venta',
  integridad: 'integridad',
  impuestos: 'impuestos',
}

/** `?tab=` tal como llega (puede venir repetido) → una clave válida, o `null`. */
export function readTab(value: string | readonly string[] | undefined | null): TabValue | null {
  const first = typeof value === 'string' ? value : (value?.[0] ?? null)
  return (TAB_VALUES as readonly string[]).includes(first ?? '') ? (first as TabValue) : null
}

/** La habitación que pide `?tab=`. `null` = la portada (sin clave, o una que no existe). */
export function roomOfTab(value: string | readonly string[] | undefined | null): RoomKey | null {
  const tab = readTab(value)
  return tab ? ROOM_OF_TAB[tab] : null
}

/**
 * El link a una habitación. `base` es `/<bar>/administracion`. `tab` deja pedir
 * la otra clave de la misma habitación (`participes`, que abre la lista de
 * CUIT) y `hash` un ancla de adentro (`reglas`, `cuit`, `homologacion`).
 */
export function roomHref(
  base: string,
  room: RoomKey,
  opts: { tab?: TabValue; hash?: string } = {},
): string {
  const tab = opts.tab && ROOM_OF_TAB[opts.tab] === room ? opts.tab : ROOMS[room].tab
  return `${base}/ajustes?tab=${tab}${opts.hash ? `#${opts.hash}` : ''}`
}

/** Las que solo le sirven a quien lleva la contabilidad en el sistema (interruptor `books`). */
export const BOOKS_ROOMS: ReadonlySet<RoomKey> = new Set<RoomKey>(['ejercicio', 'integridad'])

/** Las habitaciones de este bar, en el orden de la portada. */
export function roomKeys(books: boolean): RoomKey[] {
  return ROOM_KEYS.filter((key) => books || !BOOKS_ROOMS.has(key))
}

/** «Otros ajustes»: todas menos la que se está viendo, en el orden de la portada. */
export function otherRooms(current: RoomKey, books = true): RoomKey[] {
  return roomKeys(books).filter((key) => key !== current)
}
