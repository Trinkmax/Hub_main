import { z } from 'zod'
import { RECIPE_KINDS, UNITS } from './types'

/**
 * Bordes de Costos. Las actions reciben objetos (no FormData) desde componentes de cliente, siempre con todas las
 * claves: los opcionales viajan como `null` (misma regla que Compras).
 */

const slug = z.string().min(1).max(80)
const id = z.uuid()
const unit = z.enum(UNITS)
const text = (max: number) =>
  z.string().trim().min(1, 'Falta completar').max(max, `Hasta ${max} caracteres`)
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Hasta ${max} caracteres`)
    .nullable()
    .transform((v) => (v ? v : null))
const positive = (max: number, message: string) =>
  z.number({ error: message }).finite(message).positive(message).max(max, message)
const equiv = positive(1_000_000, 'La equivalencia tiene que ser mayor que cero').nullable()

export const recipeLineSchema = z
  .object({
    itemId: id.nullable(),
    subRecipeId: id.nullable(),
    label: text(120),
    qty: z.number().finite().min(0, 'La cantidad no puede ser negativa').max(1_000_000).nullable(),
    unit: unit.nullable(),
    qtyText: optionalText(80),
    note: optionalText(300),
    noCost: z.boolean(),
  })
  .refine(
    (line) => !(line.itemId && line.subRecipeId),
    'Un ingrediente es un insumo o una preparación, no los dos',
  )

export const recipeSchema = z
  .object({
    slug,
    id: id.nullable(),
    /** La marca de la versión que se estaba editando: si otra persona guardó en el medio, no se pisa. */
    expectedUpdatedAt: z.string().max(40).nullable(),
    kind: z.enum(RECIPE_KINDS),
    name: text(100),
    category: optionalText(60),
    description: optionalText(600),
    yieldQty: positive(100_000, 'Decí cuánto rinde (mayor que cero)'),
    yieldUnit: unit,
    yieldLabel: optionalText(60),
    gPerU: equiv,
    mlPerU: equiv,
    kgPerL: equiv,
    steps: z
      .array(z.string().trim().max(800, 'Un paso de hasta 800 caracteres'))
      .max(60, 'Hasta 60 pasos'),
    notes: optionalText(2000),
    lines: z.array(recipeLineSchema).max(120, 'Hasta 120 ingredientes'),
    products: z
      .array(
        z.object({
          menuItemId: id,
          portions: positive(100, 'Las porciones tienen que ser mayores que cero'),
        }),
      )
      .max(60),
  })
  .refine(
    (r) => r.kind === 'prep' || r.yieldUnit === 'u',
    'Un plato rinde en porciones y un evento, en personas',
  )

export const recipeRefSchema = z.object({ slug, id })

export const recipeReviewedSchema = z.object({ slug, id, reviewed: z.boolean() })

/** Un producto de la carta que es un insumo tal cual (se compra y se vende sin tocarlo). */
export const resaleSchema = z.object({ slug, menuItemId: id, itemId: id })

export const itemCostRowSchema = z.object({
  itemId: id,
  /** Lo que se paga por la presentación, en centavos. `null` = sin precio (se guardan la presentación y las equivalencias). */
  priceCents: z
    .number()
    .int()
    .positive('El precio tiene que ser mayor que cero')
    .max(100_000_000_000)
    .nullable(),
  packQty: positive(100_000, 'Los envases tienen que ser más de cero'),
  contentQty: positive(1_000_000, 'El contenido tiene que ser más de cero'),
  contentUnit: unit,
  yieldPct: z
    .number()
    .finite()
    .gt(0, 'Lo que se aprovecha va de 1 a 100')
    .max(100, 'Lo que se aprovecha va de 1 a 100'),
  gPerU: equiv,
  mlPerU: equiv,
  kgPerL: equiv,
})

export const itemCostsSchema = z.object({
  slug,
  rows: z.array(itemCostRowSchema).min(1).max(400),
})

export const raisePricesSchema = z.object({
  slug,
  itemIds: z.array(id).min(1).max(400),
  /** Cuánto aumentan: 8 = 8 %. Negativo para una baja. */
  percent: z
    .number()
    .finite()
    .min(-90, 'Como mucho una baja del 90 %')
    .max(500, 'Como mucho un aumento del 500 %'),
})

export const linkLinesSchema = z.object({
  slug,
  lineIds: z.array(id).min(1).max(400),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('item'), id }),
    z.object({ kind: z.literal('recipe'), id }),
    /** No suma costo (agua, sal a gusto). */
    z.object({ kind: z.literal('free') }),
  ]),
})

export const equivSchema = z.object({
  slug,
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('item'), id }),
    z.object({ kind: z.literal('recipe'), id }),
  ]),
  field: z.enum(['gPerU', 'mlPerU', 'kgPerL']),
  value: positive(1_000_000, 'Tiene que ser mayor que cero'),
})

export const settingsSchema = z.object({
  slug,
  targetCostPct: z.number().finite().min(5, 'Entre 5 y 90').max(90, 'Entre 5 y 90'),
  priceStaleDays: z.number().int().min(7, 'Entre 7 y 365 días').max(365, 'Entre 7 y 365 días'),
})

export type RecipeInput = z.input<typeof recipeSchema>
export type RecipeLineInput = z.input<typeof recipeLineSchema>
export type ItemCostRowInput = z.input<typeof itemCostRowSchema>
