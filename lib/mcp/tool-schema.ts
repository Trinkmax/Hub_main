import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server'
import type { z } from 'zod'
import { toInputSchema } from '@/lib/tex/tools/types'

/**
 * Las herramientas de Tex, con la forma que lee Claude. Puro.
 *
 * El esquema sale de la misma validación de siempre, y la validación la corre `lib/mcp/tools.ts`: así un dato mal
 * escrito vuelve con el mensaje en español de siempre y no con un error del protocolo.
 */

export type JsonSchema = {
  type: 'object'
  properties?: Record<string, unknown>
  required?: string[]
  [key: string]: unknown
}

export type ExtraField = { type: 'string'; description: string; [key: string]: unknown }

const known = new WeakMap<z.ZodType, JsonSchema>()

/** Pasar un esquema de zod a JSON cuesta: se hace una vez por herramienta, no una por pedido. */
function jsonOf(schema: z.ZodType): JsonSchema {
  const cached = known.get(schema)
  if (cached) return cached
  const fresh = toInputSchema(schema) as JsonSchema
  known.set(schema, fresh)
  return fresh
}

/** El esquema de la herramienta, con lo que suma el conector (la sucursal, el tique que corrige). */
export function connectorSchema(
  schema: z.ZodType,
  extra: Readonly<Record<string, ExtraField>> = {},
): JsonSchema {
  const json = jsonOf(schema)
  return Object.keys(extra).length > 0
    ? { ...json, properties: { ...json.properties, ...extra } }
    : json
}

export type ToolArgs = Record<string, unknown>

/** Deja pasar cualquier objeto: lo valida la herramienta. */
export function looseInput(json: JsonSchema): StandardSchemaWithJSON<ToolArgs, ToolArgs> {
  return {
    '~standard': {
      version: 1,
      vendor: 'hub',
      validate: (value) =>
        value === undefined || value === null
          ? { value: {} }
          : typeof value === 'object' && !Array.isArray(value)
            ? { value: value as ToolArgs }
            : { issues: [{ message: 'Los datos van en un objeto.' }] },
      jsonSchema: { input: () => json, output: () => json },
    },
  }
}

/** Separa lo que sumó el conector de lo que espera la herramienta. Un texto vacío es «no lo dijo». */
export function takeExtras<K extends string>(
  args: ToolArgs,
  keys: readonly K[],
): { input: ToolArgs; extras: Partial<Record<K, string>> } {
  const input = { ...args }
  const extras: Partial<Record<K, string>> = {}
  for (const key of keys) {
    const value = input[key]
    delete input[key]
    if (typeof value === 'string' && value.trim()) extras[key] = value.trim()
  }
  return { input, extras }
}

/**
 * Las pantallas del bar, con su dirección entera: en Claude un `/hub/reservas` no lleva a ningún lado. Solo lo que
 * empieza con el bar: un mensaje rápido que se llama «/hola» no es un link.
 */
export function withFullLinks(data: unknown, slug: string, origin: string): unknown {
  if (typeof data === 'string') {
    return data === `/${slug}` || data.startsWith(`/${slug}/`) || data.startsWith(`/${slug}?`)
      ? `${origin}${data}`
      : data
  }
  if (Array.isArray(data)) return data.map((item) => withFullLinks(item, slug, origin))
  if (
    data !== null &&
    typeof data === 'object' &&
    Object.getPrototypeOf(data) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, withFullLinks(value, slug, origin)]),
    )
  }
  return data
}
