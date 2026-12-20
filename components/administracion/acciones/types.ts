/**
 * Acciones rápidas de Administración (H.0): hojas que se abren sobre la
 * pantalla actual con `?accion=…` y se cierran sacando ese parámetro.
 * Puro (sin React): lo usan el provider, ⌘K y los tests.
 */

export const ACCOUNTING_ACTIONS = [
  'gasto',
  'pagar',
  'cobrar',
  'mover',
  'ajustar',
  'movimiento',
] as const
export type AccountingAction = (typeof ACCOUNTING_ACTIONS)[number]

/**
 * Lo que puede acompañar a `?accion=`: ids que la hoja usa para precargar.
 * `gasto-fijo` abre «Nuevo gasto» con ese gasto fijo ya elegido (su proveedor o
 * su categoría, el monto y la caja habituales): lo usa la pantalla de Gastos
 * fijos. En «Pago», ese gasto queda pagado (Rentas y Municipalidad se devengan en
 * cada cierre: no se cargan de nuevo). Va al final para que los links que ya
 * existen no cambien de orden.
 *
 * `retiro` es un retiro de la caja del salón que espera su comprobante (la bandeja «De la caja del
 * salón»): «Nuevo gasto» y «Pagar» abren con su monto, su fecha y la caja de efectivo de esa sucursal,
 * y al guardar ese retiro queda atado al comprobante.
 */
export const ACTION_PARAM_KEYS = [
  'proveedor',
  'cliente',
  'caja',
  'partida',
  'gasto-fijo',
  'retiro',
] as const
export type ActionParamKey = (typeof ACTION_PARAM_KEYS)[number]
export type ActionParams = Partial<Record<ActionParamKey, string>>

export const ACTION_PARAM = 'accion'

/** Título de cada hoja (y de su botón, ⌘K y la barra del celular). */
export const ACTION_TITLES: Readonly<Record<AccountingAction, string>> = {
  gasto: 'Nuevo gasto',
  pagar: 'Pagar',
  cobrar: 'Registrar un cobro',
  mover: 'Transferir a otra cuenta',
  ajustar: 'Contar la caja',
  movimiento: 'Otra entrada o salida',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isAccountingAction(value: unknown): value is AccountingAction {
  return typeof value === 'string' && (ACCOUNTING_ACTIONS as readonly string[]).includes(value)
}

/**
 * Las hojas de Compras y pagos: las únicas que abre quien tiene el nivel «solo compras y pagos»
 * (cargar un gasto o una compra, y pagarle a un proveedor). Las demás mueven cajas, ventas o socios.
 */
export const PURCHASE_ACTIONS: readonly AccountingAction[] = ['gasto', 'pagar']

/**
 * ¿Esta persona puede abrir esa hoja? Quien carga todo (`write`), cualquiera; quien solo carga
 * compras y pagos (`buyWrite`), las dos de compras; la contadora, ninguna. Puro: lo usan el
 * provider, los botones y los tests. La acción del servidor y la base vuelven a decidir.
 */
export function canOpenAction(
  action: AccountingAction,
  access: { write: boolean; buyWrite?: boolean },
): boolean {
  if (access.write) return true
  return access.buyWrite === true && PURCHASE_ACTIONS.includes(action)
}

type SearchLike = Pick<URLSearchParams, 'get'>

/**
 * `?accion=pagar&proveedor=<uuid>` → `{ action: 'pagar', params: { proveedor } }`;
 * `?accion=gasto&gasto-fijo=<uuid>` → `{ action: 'gasto', params: { 'gasto-fijo': … } }`.
 * Un parámetro que no es un UUID se descarta (la hoja igual valida con zod).
 */
export function readAction(
  search: SearchLike,
): { action: AccountingAction; params: ActionParams } | null {
  const action = search.get(ACTION_PARAM)
  if (!isAccountingAction(action)) return null
  const params: ActionParams = {}
  for (const key of ACTION_PARAM_KEYS) {
    const value = search.get(key)
    if (value && UUID_RE.test(value)) params[key] = value
  }
  return { action, params }
}

function withoutAction(search: string | URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(search)
  next.delete(ACTION_PARAM)
  for (const key of ACTION_PARAM_KEYS) next.delete(key)
  return next
}

function join(pathname: string, search: URLSearchParams): string {
  const query = search.toString()
  return query ? `${pathname}?${query}` : pathname
}

/**
 * La URL actual con la hoja abierta: conserva los demás parámetros de la
 * pantalla (`?tab=`, `?mes=`) y reemplaza los de una acción anterior.
 */
export function actionHref(
  pathname: string,
  search: string | URLSearchParams,
  action: AccountingAction,
  params: ActionParams = {},
): string {
  const next = withoutAction(search)
  next.set(ACTION_PARAM, action)
  for (const key of ACTION_PARAM_KEYS) {
    const value = params[key]
    if (value) next.set(key, value)
  }
  return join(pathname, next)
}

/**
 * «Nuevo gasto» en un bar sin contabilidad: la misma pantalla de cargar una compra, ya marcada como pagada. Eran dos
 * lugares para lo mismo; la hoja queda para quien lleva la contabilidad en el sistema. Conserva el gasto fijo, el
 * proveedor o el retiro que traía, y vuelve a la pantalla desde donde se abrió.
 */
export function quickExpenseHref(
  tenantSlug: string,
  params: ActionParams,
  from: { pathname: string; search?: string },
): string {
  const base = `/${tenantSlug}/administracion`
  const query = new URLSearchParams({ modo: 'pago' })
  for (const key of ['proveedor', 'gasto-fijo', 'retiro'] as const) {
    const value = params[key]
    if (value) query.set(key, value)
  }
  const back = join(from.pathname, withoutAction(from.search ?? ''))
  const ownScreen = from.pathname === `${base}/compras/nueva`
  if (back.startsWith(base) && !ownScreen) query.set('volver', back)
  return `${base}/compras/nueva?${query.toString()}`
}

/** La URL actual sin la hoja. */
export function clearActionHref(pathname: string, search: string | URLSearchParams): string {
  return join(pathname, withoutAction(search))
}

/**
 * La acción desde cualquier lado del panel: sobre la pantalla actual si ya se
 * está en Administración, o sobre el Resumen si no (⌘K desde Reservas).
 */
export function actionHrefFrom(
  tenantSlug: string,
  pathname: string,
  search: string | URLSearchParams,
  action: AccountingAction,
  params: ActionParams = {},
): string {
  const base = `/${tenantSlug}/administracion`
  const inside = pathname === base || pathname.startsWith(`${base}/`)
  return inside
    ? actionHref(pathname, search, action, params)
    : actionHref(base, '', action, params)
}

/** Lo que recibe el cuerpo de cada hoja (`acciones/<accion>-sheet.tsx`). */
export type ActionSheetProps = {
  tenantSlug: string
  /** Hoy en Córdoba (`acc_today`), `yyyy-MM-dd`. */
  today: string
  /** Lo que vino en la URL para precargar (ids validados como UUID). */
  params: ActionParams
  /**
   * Cierra la hoja SIN preguntar (después de guardar). Cerrar con Esc, la X o
   * tocando afuera pregunta «¿Descartás lo que cargaste?» si `setDirty(true)`.
   */
  close: () => void
  /** Avisá si hay algo cargado, para no perderlo con un Esc. */
  setDirty: (dirty: boolean) => void
}
