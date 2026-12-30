import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import type { BranchFilter } from '@/lib/branches/filter'
import type { FeatureKey, TenantFeatures } from '@/lib/platform/features'
import type { AccessNeed, Permission } from '@/lib/tenant/permissions'
import type { TenantRole } from '@/lib/tenant/types'
import type { TexEvent, TexMood, TexTicket, TexTicketResult, TexTicketWarning } from '../protocol'

/**
 * El contrato de lo que Tex sabe hacer. Hay tres clases de herramienta:
 *
 * - **Mirar**: leen con la sesión de la persona (la RLS y las RPC deciden qué puede ver) y le devuelven
 *   datos a Tex. Corren solas.
 * - **Mostrar**: mueven la pantalla de la persona (`events`). Corren solas y no tocan la base.
 * - **Preparar**: NO escriben nada. Validan con el motor de siempre y arman un tique (`prepared`). La
 *   escritura la hace un `TexExecutor` recién cuando la persona confirma ese tique, y siempre a través
 *   de la misma acción que usa el formulario: mismos permisos, mismas validaciones, misma auditoría.
 *
 * Por eso lo que venga en un dato (el nombre de un proveedor, una nota, una foto) no puede hacer que
 * Tex escriba: hace falta el toque de una persona.
 */

export type TexToolContext = {
  slug: string
  tenantId: string
  tenantName: string
  userId: string
  /** Quién es. Lo que puede hacer está en `permissions`. */
  role: TenantRole
  /** Cómo se llaman sus roles en este bar: «Encargado», «Encargado · Contenido». */
  roleLabel: string
  /** Lo que puede en el panel (lib/tenant/permissions.ts): decide las áreas, las pantallas y las herramientas. */
  permissions: ReadonlyArray<Permission>
  /** Lo que el bar tiene prendido. */
  features: TenantFeatures
  isAccountant: boolean
  /** Lo que puede hacer esta persona en Administración. */
  /** `purchasesOnly`: el nivel «solo compras y pagos» (no ve Administración desde Tex: carga en la pantalla). */
  access: { read: boolean; write: boolean; admin: boolean; purchasesOnly?: boolean }
  /** Hoy en Córdoba (`yyyy-MM-dd`). */
  today: string
  /** La sucursal que está mirando (o «Todas»): con ella se lee y se carga lo de cada local. */
  branch: TexBranchView
}

/** Una sucursal, como la nombra Tex. */
export type TexBranch = {
  id: string
  name: string
  /** Para donde no entra el nombre entero. Vacío = el nombre. */
  shortName: string | null
  /** Lo que va en los links (`?sucursal=cerro`). */
  slug: string
  /** La principal: a la que cae lo que no dice sucursal. */
  isDefault: boolean
  /** Su cupo general (sillas), si no tiene plantas. */
  seatCapacity: number | null
}

/**
 * La sucursal que mira la persona (`getBranchScope`, una vez por pedido), en datos planos. Reservas, Compras y pagos,
 * Gastos fijos, Sueldos, Caja, Ventas y el Resumen se leen y se cargan con ella (`lib/tex/branch.ts`); la
 * contabilidad y las fichas de los clientes son de todo el bar.
 */
export type TexBranchView = {
  /** ¿Mira «Todas»? */
  isAll: boolean
  /** La que mira; `null` en «Todas» (o si no tiene ninguna). */
  currentId: string | null
  /** Las que ve, la principal primero. */
  branches: readonly TexBranch[]
  /** Para leer las tablas (`applyBranchFilter`): `ids: null` es todo el bar, sin filtrar. */
  filter: BranchFilter
}

/** Quién puede usar la herramienta. La acción y la base lo vuelven a decidir al escribir. */
export type TexToolNeed =
  /** Cualquiera que vea Administración. */
  | 'read'
  /** Dueño con acceso de carga. */
  | 'write'
  /** Dueño con acceso de carga, o la contadora (asientos y reimputar). */
  | 'poster'
  /** Cualquiera que tenga a Tex: moverse por las pantallas que ya ve y leer el manual de sus áreas. */
  | 'anyone'
  /** Fuera de Administración: un permiso, alguno de varios o ser el dueño. El mismo que pide la pantalla. */
  | { can: AccessNeed; feature?: FeatureKey }

/** Lo que muestra el tique antes de confirmar: el resto lo completa el ciclo. */
export type TexTicketDraft = Omit<TexTicket, 'actionId' | 'status' | 'result' | 'error'>

export type TexPrepared = {
  /** Qué `TexExecutor` lo ejecuta. */
  executor: string
  /** Lo que recibe el ejecutor, tal cual. */
  payload: unknown
  ticket: TexTicketDraft
}

export type TexToolResult =
  | {
      kind: 'data'
      /** Lo que lee Tex. Plata en pesos con `money()`; fechas `dd/MM/yyyy`; ids para poder seguir. */
      data: unknown
      /** Eventos para la pantalla: llevar a otro lado, señalar algo. */
      events?: TexEvent[]
      /** Cuánto puede leer de esto, si es más que lo normal. */
      limit?: number
    }
  | { kind: 'error'; message: string }
  | { kind: 'prepared'; prepared: TexPrepared }

export type TexTool<S extends z.ZodType = z.ZodType> = {
  /** En español y con guion bajo: `ver_cajas`, `preparar_compra`. */
  name: string
  /** Para Tex: cuándo usarla y qué devuelve. Una o dos oraciones. */
  description: string
  input: S
  need: TexToolNeed
  /** Solo si el bar tiene prendida esta función (los libros, con `books`). */
  feature?: FeatureKey
  /**
   * Lee lo de la sucursal que se mira (`ctx.branch`). Tex usa la de la pantalla; desde Claude, que no tiene pantalla,
   * se le puede pedir una (lib/mcp/tools.ts).
   */
  byBranch?: boolean
  /** Lo que se ve mientras corre: «Mirando la caja». */
  doing: (input: z.output<S>) => string
  /** Lo que queda después: «Miré la caja». */
  done: (input: z.output<S>) => string
  /** Cómo se pone Tex mientras tanto. Por defecto, `reading`. */
  mood?: TexMood
  /**
   * Siempre cargada. El resto Tex las busca cuando las necesita (`tool_search_tool_regex`): con más de
   * cien herramientas, cargarlas todas en cada mensaje sería lento y caro.
   */
  core?: boolean
  run: (input: z.output<S>, ctx: TexToolContext) => Promise<TexToolResult>
}

/** Conserva el tipo de la entrada adentro de la herramienta y la deja guardarse en una lista común. */
export function defineTool<S extends z.ZodType>(tool: TexTool<S>): TexTool {
  return tool as unknown as TexTool
}

/** Cómo terminó la ejecución de un tique confirmado. */
export type TexExecution =
  | ({ ok: true; documentId?: string | null; data?: unknown } & TexTicketResult)
  /**
   * La acción pide que la persona vea algo antes de seguir (un aviso que solo ve la base, o el asiento
   * que cambió mientras tanto). El tique queda pendiente con esto a la vista y el payload nuevo.
   */
  | {
      ok: false
      kind: 'review'
      payload: unknown
      warnings: TexTicketWarning[]
      entry?: TexTicket['entry']
      /** Lo que cambió en el tique: el botón no puede seguir prometiendo el número viejo. */
      ticket?: Partial<Pick<TexTicket, 'confirmLabel' | 'total' | 'rows'>>
      message: string
    }
  | { ok: false; kind: 'failed'; message: string }

export type TexExecutor = {
  run: (payload: unknown, ctx: TexToolContext) => Promise<TexExecution>
}

// ─── Lo que comparten las herramientas ───────────────────────────────────────

const JSON_SCHEMA_KEYS_TO_DROP = ['$schema'] as const

/** El esquema que lee la API, generado de la misma validación que corre después. */
export function toInputSchema(schema: z.ZodType): { type: 'object'; [key: string]: unknown } {
  const json = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  for (const key of JSON_SCHEMA_KEYS_TO_DROP) delete json[key]
  return { ...json, type: 'object' }
}

/** Una entrada vacía. */
export const noInput = z.object({})

/** Lo que Tex manda en pesos, como lo dice la gente. Es la única puerta de pesos a centavos. */
export const pesosField = (description?: string) => {
  const field = z.number().positive().max(100_000_000_000)
  return description ? field.describe(description) : field
}

export function pesosToCents(pesos: number): number {
  return Math.round(pesos * 100)
}

export const dayField = (description = 'Fecha yyyy-MM-dd.') =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe(description)

export const monthField = (description = 'Mes yyyy-MM.') =>
  z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .describe(description)

const AR_WHOLE = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })
const AR_CENTS = new Intl.NumberFormat('es-AR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** Plata para que la lea Tex: `$ 12.100,50`. Con espacio común: un NBSP solo gasta tokens. */
export function money(cents: number | bigint | null | undefined): string {
  if (cents === null || cents === undefined) return '—'
  const whole = Number(cents) % 100 === 0
  const value = Number(cents) / 100
  const sign = value < 0 ? '-' : ''
  return `${sign}$ ${(whole ? AR_WHOLE : AR_CENTS).format(Math.abs(value))}`
}

/** `2026-11-05` → `05/11/2026`. */
export function dayText(iso: string | null | undefined): string | null {
  if (!iso) return null
  const [y, m, d] = iso.slice(0, 10).split('-')
  return y && m && d ? `${d}/${m}/${y}` : iso
}

/** Los campos que no vinieron bien, en una oración, para que Tex corrija o pregunte. */
export function zodIssuesText(error: z.ZodError): string {
  return error.issues
    .slice(0, 6)
    .map((issue) => {
      const path = issue.path.join('.')
      return path ? `${path}: ${issue.message}` : issue.message
    })
    .join('; ')
}

/** Lista corta: Tex lee lo que hace falta y sabe si hay más. */
export function capped<T>(rows: readonly T[], max: number): { filas: T[]; hay_mas: boolean } {
  return { filas: rows.slice(0, max), hay_mas: rows.length > max }
}

/**
 * Las herramientas como las lee la API, en el mismo orden: el caché depende de eso. La búsqueda va
 * primera; las que no son `core` viajan en el pedido pero no entran al contexto hasta que Tex las busca.
 */
export function texApiTools(tools: readonly TexTool[]): Anthropic.ToolUnion[] {
  return [
    { type: 'tool_search_tool_regex_20251119', name: 'tool_search_tool_regex' },
    ...tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: toInputSchema(tool.input) as Anthropic.Tool.InputSchema,
      eager_input_streaming: true,
      ...(tool.core ? {} : { defer_loading: true }),
    })),
  ]
}
