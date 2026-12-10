import { z } from 'zod'
import { availabilitySchema } from '@/lib/menu/availability'
import { PAY_METHODS } from '@/lib/pos/cash/types'
import { PROMO_KINDS, PROMO_PAYS } from './types'

/** Lo que llega del armador. La base vuelve a mirar que cada producto y cada sucursal sean de este bar (`save_promo`). */

const id = z.uuid()
const cents = z.number().int().min(100).max(100_000_000_000)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const scope = z.object({
  all: z.boolean(),
  categories: z.array(id).max(200),
  items: z.array(id).max(600),
  except: z.array(id).max(600),
})

export const savePromoSchema = z.object({
  id: id.nullable(),
  /** Guardarla y dejarla prendida (o apagada). */
  active: z.boolean(),
  /** Cuándo se leyó: si otra persona la cambió mientras tanto, no se pisa. */
  expectedUpdatedAt: z.string().min(1).max(60).nullish(),
  promo: z.object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(200).nullable(),
    kind: z.enum(PROMO_KINDS),
    price_cents: cents.nullable(),
    other_price_cents: cents.nullable(),
    take: z.number().int().min(2).max(12).nullable(),
    bp: z.number().int().min(1).max(10_000).nullable(),
    pays: z.enum(PROMO_PAYS),
    parts: z
      .array(
        z.object({
          label: z.string().trim().min(1).max(40),
          qty: z.number().int().min(1).max(6),
          scope,
          free: z.boolean(),
          free_max: z.number().int().min(1).max(50).nullable(),
        }),
      )
      .max(6),
    scope,
    needs: z.object({ scope, per: z.number().int().min(1).max(12) }).nullable(),
    methods: z
      .array(z.enum(PAY_METHODS as [string, ...string[]]))
      .min(1)
      .max(6)
      .nullable(),
    schedule: availabilitySchema,
    starts_on: day.nullable(),
    ends_on: day.nullable(),
    branch_ids: z.array(id).min(1).max(50).nullable(),
    loaded_by: z.enum(['floor', 'cash']),
    /** Una rebaja que se carga desde Promociones. Sin el dato (una pantalla de antes), la base no lo toca. */
    manual: z.boolean().optional(),
    /** Solo en la mesa de una reserva de quien ya vino. Sin el dato (una pantalla de antes), la base no lo toca. */
    returning_only: z.boolean().optional(),
    in_menu: z.boolean(),
  }),
})
export type SavePromoInput = z.input<typeof savePromoSchema>

export const promoIdSchema = id
export const orderPromosSchema = z.array(id).min(1).max(100)
