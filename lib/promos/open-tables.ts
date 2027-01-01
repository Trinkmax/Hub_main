/**
 * Llevar una promo a las mesas que ya están abiertas — PURO y testeado (`tests/lib/promo-open-tables.test.ts`).
 *
 * Una mesa se queda con la promo como estaba cuando pidió: corregirla no cambia lo que ya se le prometió. Pero si la promo
 * estaba mal, las mesas sentadas tienen que poder tomar la corrección, y eso lo decide una persona mirando cuánto cambia
 * (Año Nuevo, 31/12/2026). La cuenta la hace la base (`promo_open_tables`); acá, cómo se dice.
 */
import { z } from 'zod'
import { joinNames } from '@/lib/menu/prices/batch'
import { formatCentsShort } from '@/lib/money/format'
import type { Promo } from './types'
import { methodsWords } from './words'

/** Una mesa abierta que cambiaría. */
export type OpenTable = {
  /** «12», o «Mostrador 4» si es una venta del mostrador. */
  label: string
  quick: boolean
  /** Cuánto cambia su cuenta: negativo = paga menos. 0 = lo mismo, pero con otros medios. */
  cents: number
  /** Ya pidió la cuenta: el papel que tiene dice lo de antes. */
  asked: boolean
  /** Alguien le bajó algo a mano a toda la mesa: puede haber sido por esto. */
  hand: boolean
  /** Ya tiene un cobro: no se toca. */
  paid: boolean
}

const tablesSchema = z.object({
  tables: z.array(
    z.object({
      label: z.string(),
      quick: z.boolean(),
      cents: z.number().int(),
      asked: z.boolean(),
      hand: z.boolean(),
      paid: z.boolean(),
    }),
  ),
})

/** Lo que contesta la base, de la mesa 1 en adelante. `null` = no se entendió. */
export function parseOpenTables(raw: unknown): OpenTable[] | null {
  const parsed = tablesSchema.safeParse(raw)
  if (!parsed.success) return null
  return parsed.data.tables.sort(
    (a, b) =>
      Number(a.quick) - Number(b.quick) || a.label.localeCompare(b.label, 'es', { numeric: true }),
  )
}

/** Las que cambian si se dice que sí: las que ya tienen un cobro quedan como están. */
export function willChange(tables: ReadonlyArray<OpenTable>): OpenTable[] {
  return tables.filter((table) => !table.paid)
}

/** «Mesa 12», «Mesas 12, 30 y 58», «Mostrador 4», «Mesa 12 y Mostrador 4». */
export function tableNames(tables: ReadonlyArray<OpenTable>, max = 8): string {
  const seated = tables.filter((table) => !table.quick).map((table) => table.label)
  const counter = tables.filter((table) => table.quick).map((table) => table.label)
  return [
    seated.length > 0
      ? `${seated.length === 1 ? 'Mesa' : 'Mesas'} ${joinNames(seated, max)}`
      : null,
    counter.length > 0 ? joinNames(counter, max) : null,
  ]
    .filter(Boolean)
    .join(' y ')
}

export type OpenTablesQuestion = {
  title: string
  /** Por qué se pregunta. */
  why: string
  /** Lo que cambia, en grande: «$ 1.050.000». `null` = nadie paga distinto: cambia con qué vale. */
  amount: string | null
  /** Al lado del número: «menos entre las 42, pagando en efectivo». */
  words: string
  /** Lo que hay que mirar en alguna mesa. */
  notes: { who: string; what: string }[]
  yes: string
  no: string
}

/** La pregunta, con sus números. `null` = no hay ninguna mesa que cambie. */
export function openTablesQuestion(
  promo: Pick<Promo, 'methods'>,
  tables: ReadonlyArray<OpenTable>,
): OpenTablesQuestion | null {
  const change = willChange(tables)
  const first = change[0]
  if (!first) return null
  const one = change.length === 1
  const less = change.filter((table) => table.cents < 0)
  const more = change.filter((table) => table.cents > 0)
  const sum = (list: ReadonlyArray<OpenTable>) =>
    Math.abs(list.reduce((total, table) => total + table.cents, 0))
  const among = (list: ReadonlyArray<OpenTable>) =>
    list.length === 1 ? (one ? '' : ' en una') : ` entre las ${list.length}`
  const paying = promo.methods ? `, pagando ${methodsWords(promo.methods)}` : ''

  const notes: OpenTablesQuestion['notes'] = []
  const note = (list: OpenTable[], singular: string, plural: string) => {
    if (list.length > 0) {
      notes.push({ who: tableNames(list), what: list.length === 1 ? singular : plural })
    }
  }
  note(
    change.filter((table) => table.asked),
    'ya pidió la cuenta. Volvé a imprimirla.',
    'ya pidieron la cuenta. Volvé a imprimirlas.',
  )
  note(
    change.filter((table) => table.hand),
    'tiene además un descuento puesto a mano. Fijate que no quede doble.',
    'tienen además un descuento puesto a mano. Fijate que no quede doble.',
  )
  note(
    tables.filter((table) => table.paid),
    'ya tiene un cobro: sigue como está.',
    'ya tienen un cobro: siguen como están.',
  )

  return {
    title: one
      ? `¿También en ${first.quick ? first.label : `la mesa ${first.label}`}, que ya pidió?`
      : `¿También en las ${change.length} mesas que ya pidieron?`,
    why: `Las mesas nuevas ya la toman así. ${
      one
        ? 'Esta pidió antes y sigue con la cuenta de antes.'
        : 'Estas pidieron antes y siguen con la cuenta de antes.'
    }`,
    amount:
      less.length > 0
        ? formatCentsShort(sum(less))
        : more.length > 0
          ? formatCentsShort(sum(more))
          : null,
    words:
      less.length > 0
        ? `menos${among(less)}${paying}.${
            more.length > 0
              ? ` ${more.length === 1 ? 'Otra paga' : `Otras ${more.length} pagan`} ${formatCentsShort(sum(more))} más.`
              : ''
          }`
        : more.length > 0
          ? `más${among(more)}: dejan de tener la promo, o la tienen más cara.`
          : `${one ? 'Paga' : 'Pagan'} lo mismo. Cambia con qué vale: ${methodsWords(promo.methods)}.`,
    notes,
    yes: one ? 'Sí, también' : `Sí, en las ${change.length}`,
    no: one ? 'No, dejarla así' : 'No, dejarlas así',
  }
}

/** Lo que se hizo, con las mesas que de verdad cambiaron: entre la pregunta y el «sí» alguna se pudo cobrar. */
export function appliedWords(tables: ReadonlyArray<OpenTable>): {
  title: string
  description: string | null
} {
  const first = tables[0]
  if (!first) return { title: 'Las mesas abiertas ya están al día.', description: null }
  const asked = tables.filter((table) => table.asked)
  return {
    title:
      tables.length === 1 ? `${tableNames([first])}: al día.` : `${tables.length} mesas al día.`,
    description:
      asked.length === 0
        ? null
        : `${asked.length === 1 ? 'Volvé a imprimir la cuenta' : 'Volvé a imprimir las cuentas'}: ${tableNames(asked)}.`,
  }
}
