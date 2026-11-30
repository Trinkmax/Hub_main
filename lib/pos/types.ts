/**
 * Formas de lo que devuelven las lecturas del punto de venta (RPC `pos_*`,
 * migración `pos_salon_en_vivo`). Son el contrato entre la base y las pantallas:
 * si cambia una RPC, cambia acá.
 */

export type PrepStatus = 'queued' | 'preparing' | 'ready' | 'served'
export type TicketStatus = 'pending' | 'accepted' | 'preparing' | 'ready' | 'served' | 'cancelled'

export type FloorKind =
  | 'table'
  | 'wall'
  | 'pillar'
  | 'island'
  | 'bar'
  | 'door'
  | 'text'
  | 'stage'
  | 'booth'
export type FloorShape = 'rect' | 'circle' | 'banquette'

export type PosBranch = {
  id: string
  name: string
  short_name: string | null
  slug: string
  color: string
  is_default: boolean
}

/** Minutos a partir de los cuales una mesa pide atención. */
export type PosThresholds = {
  order_warn_minutes: number
  kitchen_warn_minutes: number
  kitchen_late_minutes: number
  ready_warn_minutes: number
  bill_warn_minutes: number
}

export const DEFAULT_THRESHOLDS: PosThresholds = {
  order_warn_minutes: 6,
  kitchen_warn_minutes: 12,
  kitchen_late_minutes: 20,
  ready_warn_minutes: 2,
  bill_warn_minutes: 4,
}

export type FloorArea = {
  id: string
  name: string
  position: number
  width: number
  height: number
}

export type FloorElement = {
  id: string
  area_id: string
  kind: FloorKind
  shape: FloorShape
  x: number
  y: number
  w: number
  h: number
  rotation: number
  corner_radius: number
  z: number
  label: string | null
  color: string | null
  table_id: string | null
  table_label: string | null
  capacity: number | null
}

export type FloorCustomer = {
  id: string
  first_name: string
  last_name: string
  tier: string | null
  tier_color: string | null
}

/** Lo que una mesa espera de una estación: unidades en cola, en preparación y listas para retirar. */
export type StationPrep = {
  /** `null` = productos sin estación. */
  station_id: string | null
  queued: number
  preparing: number
  ready: number
}

export type FloorSession = {
  id: string
  table_id: string | null
  opened_at: string
  party_size: number | null
  alias: string | null
  reservation_id: string | null
  bill_requested_at: string | null
  total_cents: number
  is_practice: boolean
  kind: 'table' | 'quick' | 'delivery'
  customer: FloorCustomer | null
  /** Tandas cargadas que todavía no salieron a cocina («después»). */
  held_tickets: number
  items_queued: number
  items_preparing: number
  items_ready: number
  items_served: number
  /** Desde cuándo espera comida (la tanda más vieja sin terminar). */
  waiting_since: string | null
  /** Desde cuándo hay algo listo sin llevar. */
  ready_since: string | null
  last_served_at: string | null
  first_order_at: string | null
  /**
   * Quién atiende la mesa (el mozo que la abrió o quien le cargó el primer pedido) y cómo se llama.
   * Llegan desde la migración `pos_estaciones_mozos_avisos`; con la función anterior no vienen.
   */
  waiter_id?: string | null
  waiter?: string | null
  /** Qué espera la mesa de cada estación: de acá salen los dibujos de comida y bebida sobre la mesa. */
  prep?: StationPrep[]
}

export type FloorReservation = {
  id: string
  /** «21:00» */
  time: string
  name: string
  guests: number
  status: 'pending' | 'arrived'
  table_label: string | null
  deposit_cents: number
  kind: 'normal' | 'birthday' | 'special'
  comments: string | null
  alerts: string[]
  customer_id: string | null
  event: string | null
  /**
   * El sector del plano que eligió la reservista (sucursales sin plantas). Llega desde la migración
   * `reservas_sector`; antes no viene.
   */
  area_id?: string | null
}

export type FloorSnapshot = {
  now: string
  service_day: string
  branch: PosBranch
  settings: PosThresholds | null
  areas: FloorArea[]
  elements: FloorElement[]
  loose_tables: { id: string; label: string; capacity: number | null }[]
  sessions: FloorSession[]
  reservations: FloorReservation[]
  /** Las estaciones del bar (cocina, barra, pizzeros), con su tipo y su dibujo. */
  stations?: MenuStation[]
  /** Quién está mirando (para saber cuáles mesas son suyas). */
  me?: string | null
  /**
   * Hasta cuándo la sucursal está en modo práctica (`null` = no está). No viene de la RPC: lo suma la
   * capa de servidor (`getFloorSnapshot`) leyendo la sucursal.
   */
  practice_until?: string | null
}

export type ItemModifier = {
  id: string
  label: string
  group: string
  delta_cents: number
}

export type SessionItem = {
  id: string
  menu_item_id: string
  name: string
  quantity: number
  unit_price_cents: number
  line_total_cents: number
  notes: string | null
  modifiers: ItemModifier[]
  station_id: string | null
  prep_status: PrepStatus
  ready_at: string | null
  served_at: string | null
  cancelled_at: string | null
  cancellation_reason: string | null
}

export type SessionTicket = {
  id: string
  status: TicketStatus
  course: number
  held: boolean
  submitted_at: string
  fired_at: string | null
  kitchen_seen_at: string | null
  ready_at: string | null
  served_at: string | null
  total_cents: number
  items: SessionItem[]
}

export type SessionDetail = {
  now: string
  session: {
    id: string
    status: 'open' | 'paid' | 'merged' | 'abandoned'
    branch_id: string
    table_id: string | null
    opened_at: string
    party_size: number | null
    alias: string | null
    note: string | null
    bill_requested_at: string | null
    total_cents: number
    is_practice: boolean
    kind: 'table' | 'quick' | 'delivery'
    paid_at: string | null
    /** Quién atiende la mesa (ver `FloorSession.waiter_id`). */
    waiter_id?: string | null
    waiter?: string | null
  }
  table: { id: string; label: string; capacity: number | null; area: string | null } | null
  reservation: {
    id: string
    name: string
    time: string
    guests: number
    deposit_cents: number
    kind: 'normal' | 'birthday' | 'special'
    comments: string | null
    alerts: string[]
    cake_count: number
    champagne_count: number
    event: string | null
  } | null
  customer: {
    id: string
    first_name: string
    last_name: string
    points_balance: number
    tier: string | null
    tier_color: string | null
    total_visits: number
    alerts: string[]
  } | null
  tickets: SessionTicket[]
}

export type MenuCategory = {
  id: string
  name: string
  parent_id: string | null
  position: number
  station_id: string | null
  /**
   * Cuándo se muestra el rubro en la carta (`menu_categories.availability`, tal cual viene de
   * `pos_menu`; se lee con `lib/menu/availability.ts`). Vacío = siempre. Lo heredan sus subcategorías.
   */
  availability?: unknown
  /** Lo de este rubro sale primero en cocina (`menu_categories.kitchen_first`). */
  kitchen_first?: boolean
}

export type MenuItem = {
  id: string
  name: string
  category_id: string
  position: number
  price_cents: number
  description: string | null
  station_id: string | null
  sold_out: boolean
}

export type MenuStation = {
  id: string
  name: string
  color: string
  /** De qué es: `food` (comida) o `drink` (bebida). Ver `lib/pos/kitchen/station-kind.ts`. */
  kind?: string | null
  /** El dibujo (un emoji) con el que se la reconoce. */
  icon?: string | null
  /**
   * Lo de esta estación espera el aviso de cocina cuando la tanda trae comida de otra (la pizza que sale con
   * el resto). Migración `pase_preparar_pizza_cafe`; sin ella no viene y nada espera.
   */
  waits_for_kitchen?: boolean | null
}

export type ModifierGroup = {
  id: string
  name: string
  selection: 'single' | 'multi'
  required: boolean
  options: { id: string; label: string; delta_cents: number }[]
  category_ids: string[]
  item_ids: string[]
}

export type PosMenu = {
  service_day: string
  categories: MenuCategory[]
  items: MenuItem[]
  stations: MenuStation[]
  modifier_groups: ModifierGroup[]
  /** Lo que más sale a esta hora, de más a menos. */
  popular_now: string[]
}

export type KitchenItem = {
  id: string
  menu_item_id: string
  name: string
  quantity: number
  notes: string | null
  modifiers: ItemModifier[]
  station_id: string | null
  prep_status: PrepStatus
  started_at: string | null
  ready_at: string | null
  /**
   * El rubro de la carta al que pertenece (su categoría directa: «Pizza», «Tablas y milanesas») y su
   * lugar en la carta: la comanda junta «pizzas con pizzas». Llegan desde la migración
   * `pos_revisiones_socios`; con la función anterior no vienen y la comanda se arma sin rubros.
   */
  category_id?: string | null
  category?: string | null
  category_order?: number | null
  /** «Sale primero» (una entrada): lo marcó el bar en Carta › Cocina y aclaraciones. */
  priority?: boolean | null
  /**
   * Es la parte que esta estación prepara para un renglón de otra (el café de un combo, en la barra): el id
   * de ese renglón. No es un renglón de la cuenta y se mueve con `pos_kitchen_companion_move`.
   */
  companion_of?: string | null
  /** Cuándo la cocina avisó que arranque (lo que esperaba su aviso). */
  called_at?: string | null
}

export type KitchenTicket = {
  id: string
  session_id: string
  status: TicketStatus
  course: number
  fired_at: string
  ready_at: string | null
  kitchen_seen_at: string | null
  is_practice: boolean
  table_label: string | null
  area: string | null
  alias: string | null
  party_size: number | null
  kind: 'table' | 'quick' | 'delivery'
  /** Nombre del evento, si la mesa vino por una reserva de evento. */
  event: string | null
  alerts: string[] | null
  /** Quién atiende la mesa (o quién cargó la tanda): a quién llamar cuando sale. */
  waiter?: string | null
  waiter_id?: string | null
  items: KitchenItem[]
  /**
   * Lo que espera el aviso de cocina («Preparar pizza», «Preparar café»): todavía no está en `items` (ni en
   * la pantalla de su estación ni en su comandera). Sin la migración `pase_preparar_pizza_cafe` no viene.
   */
  waiting?: KitchenItem[]
}

export type KitchenQueue = {
  now: string
  branch: { id: string; name: string; color: string }
  settings: { kitchen_warn_minutes: number; kitchen_late_minutes: number } | null
  stations: MenuStation[]
  tickets: KitchenTicket[]
}

/** Un renglón del pedido que el mozo está armando. */
export type OrderLineInput = {
  menu_item_id: string
  quantity: number
  option_ids: string[]
  notes: string | null
}

export type PosActionResult<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true; data: T })
  | { ok: false; message: string; code?: string }
