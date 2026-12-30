import type { Tenant } from '@/lib/tenant/types'

/**
 * Feature flags = "panel de visibilidad" controlado por superadmins.
 *
 * El servicio de mesa de 2026 (salón en vivo, QR por mesa con auto-pedido, auto-aceptación, pantalla de
 * cocina) se retiró el 18/11/2026: lo reemplazó el punto de venta (`pos`). Sus interruptores
 * (`table_service`, `floor_plan`, `table_qr`, `auto_accept`, `kitchen`) ya no existen; si quedaron
 * guardados en algún bar, se ignoran.
 *
 * Defaults viven ACÁ (no en DB). En `tenants.feature_flags` solo se guardan los
 * overrides → agregar una key nueva no requiere backfill: lo no guardado cae al
 * default del registry. Módulo PURO (sin I/O) para poder usarse en el render de
 * la nav sin round-trips extra (el tenant ya viene de requireTenantAccess).
 */
export type FeatureKey =
  | 'reviews' // panel de reseñas del manager (Fase 4)
  | 'accounting' // Administración: compras, pagos, sueldos, ventas y cajas /administracion (Sprint 1)
  | 'books' // Contabilidad: asientos, libros, IVA y plan de cuentas, adentro de Administración
  | 'ticket_door' // puerta: validar con QR las entradas compradas online /salon/puerta
  | 'purchasing' // compras: conteo de stock, pedidos a proveedores y recepción /compras + /salon/stock
  | 'costs' // costos: fichas técnicas, precio de los insumos y lo que deja cada plato /costos (docs/features/costos.md)
  | 'pos' // punto de venta: plano, mapa en vivo, comanda, cocina, cobro y caja (docs/features/pos.md)
  | 'carta_nueva' // la carta pública con el rediseño de noviembre de 2026 (docs/features/carta-rediseno.md)
  | 'claude' // HUB en Claude: el equipo le pregunta y le pide cosas desde su Claude /mcp + /claude (docs/features/claude.md)

export type FeatureGroup = 'Salón' | 'Fidelización' | 'Administración'

export type FeatureDef = {
  key: FeatureKey
  label: string
  description: string
  group: FeatureGroup
  /** Las features operativas arrancan OFF en el producto loyalty-first. */
  defaultEnabled: boolean
}

export const FEATURE_REGISTRY: Readonly<Record<FeatureKey, FeatureDef>> = {
  reviews: {
    key: 'reviews',
    label: 'Reseñas',
    description: 'Panel de reseñas y pedido de reseña al cliente.',
    group: 'Fidelización',
    defaultEnabled: false,
  },
  // La carta de la dirección del QR (`/carta/<bar>`). Viene prendida desde el 02/12/2026 (pedido de Nacho):
  // apagarla en un bar le devuelve la de siempre, con fotos, en el acto y sin publicar nada.
  carta_nueva: {
    key: 'carta_nueva',
    label: 'Carta nueva',
    description:
      'Los clientes ven la carta rediseñada, con dibujos en lugar de fotos. Apagado, ven la de siempre, con fotos.',
    group: 'Fidelización',
    defaultEnabled: true,
  },
  ticket_door: {
    key: 'ticket_door',
    label: 'Puerta (entradas con QR)',
    description: 'Pestaña del salón para validar con QR las entradas compradas online.',
    group: 'Salón',
    defaultEnabled: false,
  },
  purchasing: {
    key: 'purchasing',
    label: 'Compras',
    description:
      'La cocina cuenta el stock y recibe la mercadería; el dueño revisa los pedidos y los manda por WhatsApp.',
    group: 'Administración',
    defaultEnabled: false,
  },
  // Sección aparte y nueva (pedido de un socio, 17/12/2026): se prueba sin tocar Compras ni la Carta. Apagada no
  // se ve en ningún lado; los datos cargados quedan.
  costs: {
    key: 'costs',
    label: 'Costos',
    description:
      'Las fichas técnicas de la carta, el precio de compra de cada insumo y cuánto deja cada plato. Usa los insumos de Compras.',
    group: 'Administración',
    defaultEnabled: false,
  },
  pos: {
    key: 'pos',
    label: 'Punto de venta',
    description:
      'El salón en vivo: plano y mapa de mesas por sucursal, comanda del mozo, pantalla de cocina, cobro y caja por turno.',
    group: 'Salón',
    defaultEnabled: false,
  },
  // El interruptor de emergencia de todo el módulo: apagado, las RLS no
  // devuelven nada, las RPC dan `accounting_not_enabled` y /administracion da
  // 404. A diferencia del resto, prenderlo no le abre nada al superadmin por
  // serlo: además tiene que ser dueño con acceso (lo decide la base).
  accounting: {
    key: 'accounting',
    label: 'Administración',
    description: 'Compras, pagos, gastos fijos, sueldos, ventas y cajas.',
    group: 'Administración',
    defaultEnabled: false,
  },
  // La parte contable, apagada para todos desde el 18/12/2026 (pedido de los socios de HUB: «borremos la
  // parte de contabilidad, todo lo que nos pide para cargar una compra o un pago nos molesta»). Los asientos
  // se siguen haciendo solos por atrás: de ahí salen lo que se debe y la plata de cada caja. Prenderla
  // devuelve las pantallas y los datos contables de cada carga, sin perder nada.
  // Detalle en docs/features/administracion-sin-contabilidad.md.
  books: {
    key: 'books',
    label: 'Contabilidad (asientos y libros)',
    description:
      'Sumas y saldos, Mayor, Diario, IVA, plan de cuentas y cierre de mes, y en cada carga el asiento, el IVA y las percepciones. Apagada, cargar pide lo justo y los asientos se hacen solos.',
    group: 'Administración',
    defaultEnabled: false,
  },
  // Pedido de Nacho, 30/12/2026. Apagado, ninguna conexión contesta (`claude_session`), aunque esté hecha: es el
  // interruptor de emergencia. Quién lo usa, adentro del bar, lo dice el permiso `claude` de cada rol.
  claude: {
    key: 'claude',
    label: 'HUB en Claude',
    description:
      'El equipo conecta su Claude, le pregunta por el bar y le pide que cargue cosas. Cada uno ve lo suyo y nada se guarda sin que lo confirme.',
    group: 'Administración',
    defaultEnabled: false,
  },
} as const

export const FEATURE_KEYS = Object.keys(FEATURE_REGISTRY) as FeatureKey[]

/**
 * Los interruptores que valen también para el superadmin: mirando un bar, ve lo mismo que sus dueños. El de
 * Administración lo decide la base; el de Contabilidad es qué se le pide a quien carga, y tiene que verse igual.
 */
export const STRICT_FEATURES: ReadonlySet<FeatureKey> = new Set<FeatureKey>(['accounting', 'books'])

export type TenantFeatures = Record<FeatureKey, boolean>

/** Merge de overrides guardados sobre los defaults de código. Puro y síncrono. */
export function getTenantFeatures(tenant: Pick<Tenant, 'feature_flags'>): TenantFeatures {
  const stored = (tenant.feature_flags ?? {}) as Partial<Record<FeatureKey, boolean>>
  const out = {} as TenantFeatures
  for (const key of FEATURE_KEYS) {
    out[key] =
      typeof stored[key] === 'boolean'
        ? (stored[key] as boolean)
        : FEATURE_REGISTRY[key].defaultEnabled
  }
  return out
}

/**
 * Lo que el bar tiene de verdad. Es lo que miran los menús, el buscador y las guardas. Hoy coincide con
 * `getTenantFeatures` (ningún interruptor trae a otro: el plano del salón dejó de ser uno aparte y es
 * parte del punto de venta), pero se llama por este nombre donde se decide qué se muestra, así un
 * interruptor compuesto futuro se resuelve en un solo lugar.
 */
export function getEffectiveFeatures(tenant: Pick<Tenant, 'feature_flags'>): TenantFeatures {
  return getTenantFeatures(tenant)
}

export function isFeatureEnabled(tenant: Pick<Tenant, 'feature_flags'>, key: FeatureKey): boolean {
  return getEffectiveFeatures(tenant)[key]
}

/** Agrupa el registry para la grilla de toggles del panel /admin. */
export function featuresByGroup(): Record<FeatureGroup, FeatureDef[]> {
  const groups = {} as Record<FeatureGroup, FeatureDef[]>
  for (const key of FEATURE_KEYS) {
    const def = FEATURE_REGISTRY[key]
    const list = groups[def.group] ?? []
    list.push(def)
    groups[def.group] = list
  }
  return groups
}
