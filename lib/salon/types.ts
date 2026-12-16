/**
 * Tipos manuales de la feature reservas de salón.
 *
 * Estos espejan exactamente las tablas creadas en
 * `supabase/migrations/20260520010000_salon_reservations_core.sql`.
 *
 * Permiten compilar el resto del código antes de que el usuario corra
 * `npm run db:types`. Cuando los types se regeneren, podemos reemplazar
 * estos por `Database['public']['Tables']['*']['Row']` y borrar este file.
 */

import type { ServiceAlert } from './alerts'
import type { DepositMethod } from './deposit-method'
import type { ReservationArea } from './sectors'

export type ReservationKind = 'normal' | 'birthday' | 'special'

export type MealType = 'breakfast' | 'lunch' | 'tea_time' | 'dinner' | 'hub_event'

export type ReservationOrigin =
  | 'whatsapp'
  | 'instagram'
  | 'messenger'
  | 'in_person'
  | 'partner_referral'
  /** Entró sola: la pagaron online con Mercado Pago (entradas online). */
  | 'web'

export type SalonZone = 'planta_alta' | 'planta_baja' | 'event_floating'

export type SalonReservationStatus =
  | 'pending'
  | 'arrived'
  | 'seated'
  | 'closed'
  | 'no_show'
  | 'cancelled'

export type ReservationManagerRow = {
  id: string
  tenant_id: string
  user_id: string | null
  display_name: string
  phone: string | null
  email: string | null
  commission_eligible: boolean
  active: boolean
  notes: string | null
  created_at: string
  updated_at: string
}

export type ScheduledEventTemplateRow = {
  id: string
  tenant_id: string
  name: string
  slug: string
  consume_special_reservations: boolean
  default_capacity: number | null
  default_meal_type: MealType
  color_hex: string
  active: boolean
  /** «Se usa para grupos privados»: las fechas NUEVAS nacen privadas. No toca las existentes. */
  default_private_group: boolean
  /**
   * El menú a elegir del formato (Navidad, Año Nuevo): se lee con `parseEventMenu` (lib/salon/event-menu.ts). `null` =
   * no tiene. Opcional en el tipo porque una fila leída antes de que la base tuviera la columna no lo trae.
   */
  menu?: unknown
  created_at: string
  updated_at: string
}

export type ScheduledEventRow = {
  id: string
  tenant_id: string
  /** La sucursal de la fecha. Los formatos (`scheduled_event_templates`) son de todo el bar. */
  branch_id: string
  template_id: string
  name_override: string | null
  event_date: string // YYYY-MM-DD
  starts_at_local: string // HH:MM:SS
  ends_at_local: string | null
  capacity: number
  meal_type: MealType
  full_bonus_active: boolean
  attendance_points: number
  notes: string | null
  /** Grupo privado: ocupa cupo, pero no es un evento para «Cómo nos fue». */
  private_group: boolean
  created_at: string
  updated_at: string
}

/**
 * Una torta del menú del bar. Cada opción es un bizcochuelo con sus rellenos
 * (dos, en el HUB). Vive por tenant y la edita el dueño desde Configuración —
 * la cocina necesita saber CUÁL torta, no solo que hay una.
 */
export type CakeOptionRow = {
  id: string
  tenant_id: string
  /** Cómo la nombra el bar: "Opción 1", "La clásica"… */
  name: string
  /** La masa: "Bizcochuelo de vainilla". */
  base: string
  /** Los rellenos, en orden. */
  fillings: string[]
  position: number
  active: boolean
  created_at: string
  updated_at: string
}

/** Lo mínimo que necesita una pantalla para mostrar qué torta va. */
export type CakeOptionSummary = Pick<CakeOptionRow, 'id' | 'name' | 'base' | 'fillings'>

/** "Opción 2 · chocolate con mousse de chocolate y crema y frutillas" */
export function describeCake(option: CakeOptionSummary): string {
  return `${option.name} · ${option.base}${
    option.fillings.length > 0 ? ` con ${option.fillings.join(' y ')}` : ''
  }`
}

export type SalonZoneCapacityOverrideRow = {
  id: string
  tenant_id: string
  zone: SalonZone
  override_date: string
  capacity: number
  reason: string | null
  created_at: string
}

/** Largo máximo de la mesa asignada ("12+13+14" entra; un párrafo no). */
export const TABLE_LABEL_MAX = 24

export type SalonReservationRow = {
  id: string
  tenant_id: string
  customer_id: string | null
  guest_name: string
  guest_phone: string | null
  guest_email: string | null
  /**
   * Usuario de Instagram, sin arroba y en minúsculas. El contacto cuando la
   * reserva se cerró por Instagram y no pasó el teléfono.
   */
  guest_instagram: string | null
  kind: ReservationKind
  meal_type: MealType
  reservation_date: string
  reservation_time_local: string
  /**
   * Hora de fin, opcional (`null` en la enorme mayoría de las reservas: nadie
   * sabe a qué hora se va a ir la gente). Si es <= `reservation_time_local`,
   * cruza la medianoche. Informativa: no toca cupos ni comisiones.
   */
  reservation_end_time_local: string | null
  /**
   * La planta. En una sucursal sin plantas (el Cerro) la base la guarda vacía: el tipo todavía dice `SalonZone`
   * porque Tex (lib/tex) la lee como planta y no es de esta tanda; lo de acá que la muestra o la cuenta ya tolera
   * `null` (ver `placeLabel`, `floorLabel`, `computeDaySegments`). TODO(sucursales): pasar a `SalonZone | null`
   * cuando Tex aprenda las sucursales.
   */
  zone: SalonZone
  /**
   * El sector del plano donde se sienta (Terraza, Patio, Cava…), en una sucursal sin plantas (el Cerro): uno de los
   * `floor_plan_areas` de SU sucursal (lo garantiza la base). `null` = sin ubicar. Opcional en el tipo porque una
   * fila leída antes de que la base tuviera la columna no lo trae. Ver `lib/salon/sectors.ts`.
   */
  area_id?: string | null
  /** La sucursal de la reserva. Con evento, la del evento (lo asegura el disparador `salon_reservations_branch`). */
  branch_id: string
  scheduled_event_id: string | null
  estimated_guests: number
  actual_guests: number | null
  cake_count: number
  /**
   * Qué torta del catálogo del bar le toca a esta mesa. `null` es legítimo:
   * "traen torta" se carga apenas entra la reserva y el sabor se elige después.
   */
  cake_option_id: string | null
  champagne_count: number
  deposit_cents: number
  /**
   * Con qué se cobró la seña (los medios del punto de venta). `null` = no se anotó: las señas de antes
   * y las de una compra online. Opcional en el tipo porque una fila leída antes de que la base tuviera
   * la columna no lo trae.
   */
  deposit_method?: DepositMethod | null
  /**
   * Precio por persona pactado al cargarla, cuando no es el de siempre (el cine con el descuento de quien vuelve, ver
   * `lib/salon/guest-price.ts`). `null` = el de siempre. Opcional en el tipo porque una fila leída antes de que la
   * base tuviera la columna no lo trae.
   */
  guest_price_cents?: number | null
  /**
   * Qué come la mesa, paso por paso, cuando su evento tiene menú a elegir (Navidad, Año Nuevo): se lee con
   * `parseMenuChoices` (lib/salon/event-menu.ts). `null` = sin elegir. Opcional en el tipo por las filas de antes.
   */
  menu_choices?: unknown
  origin: ReservationOrigin
  primary_manager_id: string
  assistant_manager_id: string | null
  comments: string | null
  /** Avisos de ESTA reserva. Lo que se muestra es la unión con los del cliente. */
  service_alerts: ServiceAlert[]
  /** El comentario libre es importante: se muestra abierto, no detrás del ícono. */
  highlight_comment: boolean
  /**
   * Mesa asignada en el servicio ("12", "12+13", "Barra"). Se carga cuando la
   * gente llega; `null` hasta entonces. Informativa: no toca cupos ni comisiones.
   */
  table_label: string | null
  status: SalonReservationStatus
  arrived_at: string | null
  seated_at: string | null
  closed_at: string | null
  cancelled_at: string | null
  cancelled_reason: string | null
  arrived_by: string | null
  seated_by: string | null
  closed_by: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type CommissionRateTierRow = {
  id: string
  tenant_id: string
  meal_type: MealType
  min_guests: number
  max_guests: number | null
  rate_per_guest_cents: number
  active: boolean
  created_at: string
  updated_at: string
}

export type CommissionBonusRuleRow = {
  id: string
  tenant_id: string
  scope: 'scheduled_event_full'
  bonus_per_guest_cents: number
  active: boolean
  /** En lo que se vende online, el extra es solo para las fechas con pauta (02/12/2026). */
  online_requires_ads: boolean
  /** …y solo si compró sola por la web menos de este porcentaje. null = no se mira. */
  online_max_direct_pct: number | null
  /** Desde qué fecha de función valen esas condiciones (YYYY-MM-DD). null = no valen. */
  online_from: string | null
  created_at: string
  updated_at: string
}

export type CommissionLedgerRow = {
  id: string
  tenant_id: string
  reservation_id: string
  manager_id: string
  meal_type: MealType
  guests_billed: number
  base_rate_per_guest_cents: number
  base_total_cents: number
  bonus_per_guest_cents: number
  bonus_total_cents: number
  split_factor_numerator: number
  split_factor_denominator: number
  payable_cents: number
  calculation_version: number
  calculated_at: string
  paid_at: string | null
  paid_payout_id: string | null
}

// ──────────────────────────────────────────────────────────
// Vistas compuestas que devuelven los queries del panel operativo / listas.
// ──────────────────────────────────────────────────────────

export type DayCapacityBucket = {
  /**
   * `zone:planta_alta` | `zone:planta_baja` | `zone:event_floating` | `event:<uuid>`
   *
   * Los `zone:*` son una PARTICIÓN de las reservas activas del día (cada reserva
   * tiene exactamente una zona) — sumar los TRES da los cubiertos del día sin
   * doble conteo. Los `event:<uuid>` son el otro eje (a qué evento vino): una
   * reserva de planta atada a un evento aparece en los dos, así que **nunca**
   * sumes `zone:*` + `event:*`.
   *
   * Hoy solo se leen los `event:*` (operativo y salón). El cupo del día NO sale
   * de acá: se cuenta por servicio (almuerzo/merienda/cena) contra el cupo de
   * cada uno con `computeDaySegments` (lib/salon/segments.ts). El total del día
   * contra PA + PB mezclaba servicios y se retiró.
   */
  bucket: string
  used: number
  /**
   * Tope del bucket. Ojo: `zone:event_floating` viene con `capacity = 0` a
   * propósito (no tiene tope propio), y los topes de `zone:planta_*` son del
   * día entero, así que no sirven como cupo de un servicio. No los pintes
   * crudos como "22/0" ni como "x/60".
   */
  capacity: number
  available: number
}

export type ReservationWithJoins = SalonReservationRow & {
  primary_manager: Pick<ReservationManagerRow, 'id' | 'display_name'> | null
  assistant_manager: Pick<ReservationManagerRow, 'id' | 'display_name'> | null
  scheduled_event:
    | (Pick<ScheduledEventRow, 'id' | 'capacity' | 'starts_at_local' | 'meal_type'> & {
        template: Pick<
          ScheduledEventTemplateRow,
          'id' | 'name' | 'slug' | 'color_hex' | 'consume_special_reservations' | 'menu'
        > | null
      })
    | null
  customer: {
    id: string
    first_name: string
    last_name: string
    phone: string
    /** Avisos permanentes de la persona: viajan a toda reserva suya. */
    service_alerts: ServiceAlert[]
    /** Saldo del club: la pantalla operativa lo muestra y acredita desde ahí. */
    points_balance: number
    /** Nivel vigente del socio (Classic/Gold/…), para saludarlo como corresponde. */
    tier: { name: string; color: string | null } | null
  } | null
  /** La torta elegida, resuelta. `null` si no eligieron (o si no lleva torta). */
  cake_option: CakeOptionSummary | null
  /** El sector del plano, resuelto con su nombre (`null` sin sector). Opcional: no todas las lecturas lo piden. */
  area?: ReservationArea | null
}

export type ZoneCapacityLabels = Record<Exclude<SalonZone, 'event_floating'>, string>

export const ZONE_LABELS: ZoneCapacityLabels = {
  planta_alta: 'Planta Alta',
  planta_baja: 'Planta Baja',
}

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: 'Desayuno',
  lunch: 'Almuerzo',
  tea_time: 'Merienda',
  dinner: 'Cena',
  hub_event: 'Evento HUB',
}

export const RESERVATION_KIND_LABELS: Record<ReservationKind, string> = {
  normal: 'Normal',
  birthday: 'Cumpleaños',
  special: 'Reserva especial',
}

export const ORIGIN_LABELS: Record<ReservationOrigin, string> = {
  whatsapp: 'WhatsApp Hub',
  instagram: 'Instagram Hub',
  messenger: 'Messenger Hub',
  in_person: 'Presencial Hub',
  partner_referral: 'Amigo/Conocido de socio',
  web: 'Web · Mercado Pago',
}

export const STATUS_LABELS: Record<SalonReservationStatus, string> = {
  pending: 'Pendiente',
  arrived: 'Llegó',
  seated: 'Sentada',
  closed: 'Cerrada',
  no_show: 'No vino',
  cancelled: 'Cancelada',
}
