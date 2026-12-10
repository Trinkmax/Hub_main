/**
 * Promos (docs/features/promos.md): las formas. Son el contrato entre la base (`promos`, migración `promos`) y las
 * pantallas: el armador del panel, la comanda del mozo, la cuenta y la carta pública.
 *
 * Hay dos familias:
 *   · con precio propio (`combo`): partes a un precio. La carga el mozo y cada parte es un renglón de verdad.
 *   · rebajas (`nxm`, `percent`, `price`): se aplican solas a lo que se pide mientras corren.
 *
 * Módulo PURO. Plata en centavos; porcentajes en puntos básicos (1000 = 10 %).
 */
import { z } from 'zod'
import { type Availability, parseAvailability } from '@/lib/menu/availability'
import { isPayMethod, PAY_METHODS, type PayMethod } from '@/lib/pos/cash/types'

export const PROMO_KINDS = ['combo', 'nxm', 'percent', 'price'] as const
export type PromoKind = (typeof PROMO_KINDS)[number]

/**
 * En un 2x1, si piden distintas (pedido de Nacho, 03/12/2026): se paga la más cara (así viene: la barata va gratis), la más
 * barata, o la promo vale solo con iguales.
 */
export const PROMO_PAYS = ['highest', 'lowest', 'same'] as const
export type PromoPays = (typeof PROMO_PAYS)[number]

/** A qué productos va: toda la carta, grupos enteros (con sus subgrupos), productos sueltos; menos los de `except`. */
export type PromoScope = {
  all: boolean
  categories: string[]
  items: string[]
  except: string[]
}

export const EMPTY_SCOPE: PromoScope = { all: false, categories: [], items: [], except: [] }

/** Una parte de una promo con precio propio: «Lomito» (a elección), «Fernet» (libre). */
export type PromoPart = {
  label: string
  /** Cuántas lleva cada promo. */
  qty: number
  scope: PromoScope
  /** Libre: después de la primera, cada vuelta se carga sin cargo. */
  free: boolean
  /** Hasta cuántas por promo, contando la primera. `null` = sin límite. */
  free_max: number | null
}

/** La regla con la que se puso un descuento de promo (`pos_discounts.promo_rule`). */
export type PromoRule = {
  kind: PromoKind
  take?: number
  bp?: number
  pays?: PromoPays
  price_cents?: number
  /** `combo`: cuántos renglones la forman y lo que baja si están todos. */
  lines?: number
  off_cents?: number
}

export type Promo = {
  id: string
  name: string
  description: string | null
  kind: PromoKind
  /** `combo`: lo que sale la promo. `price`: lo que sale cada producto. */
  price_cents: number | null
  /** `combo`: lo que sale con un medio que no es de la promo. `null` = la suma de la carta. */
  other_price_cents: number | null
  /** `nxm`: cada cuántas unidades. */
  take: number | null
  /** `nxm`: cuánto se le descuenta a una de cada grupo (10000 = gratis). `percent`: el porcentaje. */
  bp: number | null
  /** `nxm`: cuál se paga si piden distintas. */
  pays: PromoPays
  parts: PromoPart[]
  scope: PromoScope
  /** `percent` y `price`: solo con otra cosa en la mesa («una por cada 2 hamburguesas»). `null` = sin condición. */
  needs: { scope: PromoScope; per: number } | null
  /** Con qué medios vale. `null` = con cualquiera. */
  methods: PayMethod[] | null
  /** Cuándo corre. `null` = siempre. Los días son de servicio: la madrugada es de la noche anterior. */
  schedule: Availability
  starts_on: string | null
  ends_on: string | null
  /** `null` = en todas las sucursales. */
  branch_ids: string[] | null
  /** Quién carga una promo con precio propio. */
  loaded_by: 'floor' | 'cash'
  /**
   * Una rebaja que NO se aplica sola: la carga quien atiende desde Promociones (eligiendo lo que lleva) y vale solo para lo
   * que entró por ahí (pedido de los socios, 09/12/2026). En un combo, siempre `false`.
   */
  manual: boolean
  /**
   * Una rebaja que se aplica sola, pero solo en la mesa de una reserva de quien ya vino a una función: la reserva tiene el
   * precio de quien vuelve (`salon_reservations.guest_price_cents`, cine de HUB, 10/12/2026). En un combo o una rebaja manual,
   * siempre `false`.
   */
  returning_only: boolean
  /** La ve el cliente en la carta del QR. */
  in_menu: boolean
  active: boolean
  position: number
}

const ids = z
  .array(z.string())
  .catch([])
  .transform((list) => [...new Set(list)])

const scopeSchema = z
  .object({
    all: z.boolean().catch(false),
    categories: ids.default([]),
    items: ids.default([]),
    except: ids.default([]),
  })
  .catch(EMPTY_SCOPE)

const partSchema = z.object({
  label: z.string(),
  qty: z.number().int().min(1).catch(1).default(1),
  scope: scopeSchema.default(EMPTY_SCOPE),
  free: z.boolean().catch(false).default(false),
  free_max: z.number().int().min(1).nullable().catch(null).default(null),
})

/** Los medios en el orden de siempre, sin repetir. Vacío o todos = con cualquiera. */
export function cleanMethods(list: unknown): PayMethod[] | null {
  if (!Array.isArray(list)) return null
  const set = new Set(list.filter(isPayMethod))
  if (set.size === 0 || set.size === PAY_METHODS.length) return null
  return PAY_METHODS.filter((method) => set.has(method))
}

const promoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().default(null),
  kind: z.enum(PROMO_KINDS),
  price_cents: z.number().nullable().default(null),
  other_price_cents: z.number().nullable().default(null),
  take: z.number().nullable().default(null),
  bp: z.number().nullable().default(null),
  pays: z.enum(PROMO_PAYS).catch('highest').default('highest'),
  parts: z.array(partSchema).catch([]).default([]),
  scope: scopeSchema.default(EMPTY_SCOPE),
  needs: z
    .object({ scope: scopeSchema, per: z.number().int().min(1).catch(1).default(1) })
    .nullable()
    .catch(null)
    .default(null),
  methods: z.unknown().optional().transform(cleanMethods),
  schedule: z.unknown().optional().transform(parseAvailability),
  starts_on: z.string().nullable().default(null),
  ends_on: z.string().nullable().default(null),
  branch_ids: z.array(z.string()).nullable().default(null),
  loaded_by: z.enum(['floor', 'cash']).catch('floor').default('floor'),
  manual: z.boolean().catch(false).default(false),
  returning_only: z.boolean().catch(false).default(false),
  in_menu: z.boolean().default(false),
  active: z.boolean().default(true),
  position: z.number().default(0),
})

/**
 * Lo que se lee de cada promo para la lista y el armador: TODO lo que tiene una `Promo`. Si falta uno, la promo se abre con el
 * valor de fábrica y al guardarla se pisa (el 09/12/2026 faltaba `manual`: abrir el 2x1 «Desde Promociones» y guardarlo lo
 * volvía a aplicar solo). `tests/lib/promo-running.test.ts` lo compara con `parsePromo`.
 */
export const PROMO_COLUMNS =
  'id, name, description, kind, price_cents, other_price_cents, take, bp, pays, parts, scope, needs, methods, schedule, starts_on, ends_on, branch_ids, loaded_by, manual, returning_only, in_menu, active, position'

/** Una promo como llega de la base. Lo que no se entiende se ignora: no puede romper una comanda. */
export function parsePromo(raw: unknown): Promo | null {
  const parsed = promoSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parsePromos(raw: unknown): Promo[] {
  return Array.isArray(raw) ? raw.flatMap((item) => parsePromo(item) ?? []) : []
}

/** ¿Es con precio propio (la carga el mozo) o una rebaja que se aplica sola? */
export function isCombo(promo: Pick<Promo, 'kind'>): boolean {
  return promo.kind === 'combo'
}

/** ¿Se carga desde Promociones (un combo, o una rebaja manual) en vez de aplicarse sola a lo que se pide? */
export function loadsFromPromos(promo: Pick<Promo, 'kind' | 'manual'>): boolean {
  return promo.kind === 'combo' || promo.manual
}
