/**
 * Compras: los tipos del dominio, ya en camelCase (las consultas traducen las filas `pur_*`).
 * Ver docs/features/compras.md.
 *
 * Cantidades: lo que se cuenta va en la UNIDAD del insumo (kg, L, unidad…). Lo que se pide va en
 * PRESENTACIONES («3» = tres «Caja x 150 u»); `packSize` dice cuántas unidades trae cada una.
 */

export type Frequency = 'frequent' | 'secondary' | 'occasional'
export const FREQUENCIES: readonly Frequency[] = ['frequent', 'secondary', 'occasional']
export const FREQUENCY_LABELS: Record<Frequency, string> = {
  frequent: 'Frecuente',
  secondary: 'Secundario',
  occasional: 'Eventual',
}
export const FREQUENCY_HINTS: Record<Frequency, string> = {
  frequent: 'Aparece en todos los conteos.',
  secondary: 'Se cuenta una vez por mes.',
  occasional: 'Solo cuando un evento lo pide.',
}

/** Alcanza · Poco (número opcional) · No hay · el número exacto (lo que pide un evento). */
export type CountState = 'enough' | 'low' | 'none' | 'exact'
export const COUNT_STATES: readonly CountState[] = ['enough', 'low', 'none', 'exact']

export type CountKind = 'order' | 'top_up'
export const COUNT_KINDS: readonly CountKind[] = ['order', 'top_up']
export const COUNT_KIND_LABELS: Record<CountKind, string> = { order: 'Pedido', top_up: 'Refuerzo' }

export type CountStatus = 'open' | 'sent' | 'discarded'

export type OrderStatus =
  | 'draft'
  | 'sent'
  | 'confirmed'
  | 'with_differences'
  | 'completed'
  | 'discarded'
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Para revisar',
  sent: 'Enviado',
  confirmed: 'Confirmado',
  with_differences: 'Con diferencias',
  completed: 'Completado',
  discarded: 'Descartado',
}

export type ReceivedState = 'ok' | 'partial' | 'missing'

export type PurSettings = {
  /** 0 = domingo … 6 = sábado. */
  countWeekdays: number[]
  /**
   * Por día de conteo, cuántos días después termina su ventana de eventos: domingo → 4 (hasta el jueves).
   * Un día sin ventana fijada cubre hasta que el próximo conteo llegue a tiempo (`defaultEventsUntil`).
   */
  countWindows: Record<number, number>
  /** La mercadería tiene que llegar estos días antes del evento (HUB: 1 desde el 18/11/2026; antes, 2). */
  arriveDaysBefore: number
  recipeBaseGuests: number
  reviewerName: string | null
  senderName: string | null
  /** «Poco» sin número = esta fracción del objetivo. */
  lowFraction: number
}

export const DEFAULT_SETTINGS: PurSettings = {
  countWeekdays: [1, 3],
  countWindows: {},
  arriveDaysBefore: 2,
  recipeBaseGuests: 60,
  reviewerName: null,
  senderName: null,
  lowFraction: 0.5,
}

/** Los días de la ventana de un conteo: de 0 (solo ese día) a 13. */
export const MAX_COUNT_WINDOW_DAYS = 13
/** Cuántos días antes del evento puede pedirse que llegue la mercadería, como mucho. */
export const MAX_ARRIVE_DAYS_BEFORE = 7

export type PurZone = {
  id: string
  name: string
  area: string | null
  sortOrder: number
  active: boolean
  /**
   * La sucursal de la zona: cada una tiene su recorrido (06/12/2026). `null` solo antes de la migración
   * `compras_zonas_por_sucursal`: entonces las zonas eran del bar.
   */
  branchId: string | null
}

export type PurSupplier = {
  id: string
  name: string
  contactName: string | null
  /** Dígitos con el país, para wa.me: 5493511234567. */
  whatsapp: string | null
  /**
   * Los días del proveedor (los mismos que en Administración). En un catálogo visto desde una sucursal
   * (`catalogAt`), los de esa sucursal.
   */
  deliveryWeekdays: number[]
  /** Por sucursal, los días de entrega si no son los del proveedor (`pur_supplier_branches`). */
  branchWeekdays: Record<string, number[]>
  leadDays: number
  notes: string | null
  active: boolean
}

/**
 * Una razón social de Administración unida a un proveedor de Compras (`pur_supplier_parties`). Un proveedor
 * puede facturar con más de una (Vittis); cada razón social va con un solo proveedor.
 */
export type SupplierParty = {
  supplierId: string
  partyId: string
  /** La razón social. */
  name: string
  /** El nombre de fantasía, si tiene. */
  tradeName: string | null
  /** El CUIT tal como está guardado (11 dígitos), o null. */
  taxId: string | null
  active: boolean
}

/** Dónde se guarda un insumo en una sucursal y cuánto tiene que haber ahí (`pur_item_branches`). */
export type PurItemPlace = {
  zoneId: string | null
  targetQty: number | null
}

export type PurItem = {
  id: string
  code: string | null
  name: string
  brand: string | null
  /**
   * La zona y el objetivo: los de la principal (`pur_items`) o, en un catálogo visto desde una sucursal
   * (`catalogAt`), los de esa sucursal.
   */
  zoneId: string | null
  unit: string
  frequency: Frequency
  targetQty: number | null
  /** En cada sucursal (por id): dónde se guarda y cuánto tiene que haber. Vacío antes de la migración. */
  places: Record<string, PurItemPlace>
  packLabel: string | null
  packSize: number | null
  supplierId: string | null
  notes: string | null
  active: boolean
}

/**
 * El catálogo de Compras (`getCatalog`): ajustes, zonas, proveedores, insumos y recetas. Tal como está guardado, o visto
 * desde una sucursal (`catalogAt`): sus zonas y, de cada insumo y proveedor, lo de ella.
 */
export type Catalog = {
  settings: PurSettings
  zones: PurZone[]
  suppliers: PurSupplier[]
  items: PurItem[]
  recipes: PurRecipe[]
}

export type PurRecipeLine = {
  id: string
  itemId: string | null
  name: string
  quantity: number | null
  unit: string | null
  inHouse: boolean
  note: string | null
  sortOrder: number
}

export type PurRecipe = {
  id: string
  templateId: string | null
  name: string
  variant: string
  baseGuests: number
  notes: string | null
  active: boolean
  lines: PurRecipeLine[]
}

export type PurEventPlan = {
  scheduledEventId: string
  recipeId: string | null
  guests: number | null
  skip: boolean
}

/** Una fecha del calendario, como la devuelve `pur_events_between`. */
export type CalendarEvent = {
  id: string
  /** La sucursal de la fecha: sus recetas se piden para esa sucursal. */
  branchId: string | null
  date: string
  startsAt: string | null
  name: string
  templateId: string | null
  capacity: number | null
  reservedGuests: number
}

export type PurCount = {
  id: string
  /** Dónde se contó: sus pedidos son de la misma sucursal. */
  branchId: string
  kind: CountKind
  countDate: string
  eventsUntil: string
  countedByName: string
  status: CountStatus
  sentAt: string | null
  createdAt: string
}

export type PurCountLine = {
  itemId: string
  state: CountState
  quantity: number | null
}

export type PurOrderLine = {
  id: string
  itemId: string | null
  name: string
  unit: string
  packLabel: string | null
  packSize: number | null
  countedQty: number | null
  countState: CountState | null
  targetQty: number | null
  eventQty: number
  eventNames: string[]
  inTransitQty: number
  suggestedPacks: number | null
  orderedPacks: number | null
  confirmedPacks: number | null
  receivedState: ReceivedState | null
  receivedPacks: number | null
  addedByHand: boolean
  sortOrder: number
}

export type PurOrder = {
  id: string
  /** A qué sucursal va: un borrador por proveedor y sucursal. */
  branchId: string
  countId: string | null
  supplierId: string | null
  status: OrderStatus
  expectedDate: string | null
  supplierNote: string | null
  kitchenNote: string | null
  message: string | null
  sentAt: string | null
  confirmedAt: string | null
  confirmedWithChanges: boolean
  receivedAt: string | null
  receivedByName: string | null
  closedAt: string | null
  discardedAt: string | null
  discardReason: 'skipped' | 'superseded' | null
  createdAt: string
  lines: PurOrderLine[]
}

/** Lo que trae cada pedido en camino: lo confirmado o, si no hubo confirmación, lo pedido. */
export function expectedPacks(line: Pick<PurOrderLine, 'confirmedPacks' | 'orderedPacks'>): number {
  return line.confirmedPacks ?? line.orderedPacks ?? 0
}
