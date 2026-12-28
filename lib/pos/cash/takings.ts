/**
 * Lo que entró en un turno por cada medio de pago — PURO y testeado (`tests/lib/pos-cash-takings.test.ts`).
 *
 * Es lo que encabeza el ticket del cierre desde el 28/12/2026 («debe mostrar cobros en distintos medios de pago»): con
 * el papel en la mano se compara con el cierre del posnet y con lo que llegó por QR. Sale de la foto que quedó al cerrar
 * (`pos_shifts.summary`), la misma del resumen de los socios, y cada medio va con todo lo que entró por ahí: el consumo,
 * el recargo y la propina, que es lo que dice el posnet.
 *
 * Lo que NO lleva es cuánto tenía que haber en el cajón ni cómo dio el arqueo: eso sigue siendo de los socios.
 */
import { isPayMethod, METHOD_LABEL, type PayMethod, type ShiftSummary } from './types'

export type MethodTakings = { method: PayMethod; count: number; cents: number }

export type ShiftTakings = {
  /** Solo los medios con algún cobro, en el orden de la caja. */
  methods: MethodTakings[]
  /** La suma de los renglones. */
  totalCents: number
  /** De ese total, lo que no es consumo. */
  tipCents: number
  surchargeCents: number
}

/** `null` si ese turno no guardó su foto (o la que guardó no trae los medios). */
export function shiftTakings(
  summary:
    | Partial<Pick<ShiftSummary, 'by_method' | 'tip_cents' | 'surcharge_cents'>>
    | null
    | undefined,
): ShiftTakings | null {
  if (!Array.isArray(summary?.by_method)) return null
  const methods = summary.by_method
    .filter((row) => isPayMethod(row.method))
    .map((row) => ({
      method: row.method,
      count: Number(row.count) || 0,
      cents: Number(row.total_cents) || 0,
    }))
  return {
    methods,
    totalCents: methods.reduce((total, row) => total + row.cents, 0),
    tipCents: Number(summary.tip_cents) || 0,
    surchargeCents: Number(summary.surcharge_cents) || 0,
  }
}

/** «Efectivo» y «11 cobros»: el renglón de un medio, para el papel y para la pantalla. */
export function methodWords(row: MethodTakings): { label: string; count: string } {
  return {
    label: METHOD_LABEL[row.method],
    count: `${row.count} ${row.count === 1 ? 'cobro' : 'cobros'}`,
  }
}

/** «Incluye $ 3.000 de propinas y $ 4.500 de recargo de crédito.» `null` si es todo consumo. */
export function takingsNote(
  takings: Pick<ShiftTakings, 'tipCents' | 'surchargeCents'>,
  money: (cents: number) => string,
): string | null {
  const parts = [
    takings.tipCents > 0 ? `${money(takings.tipCents)} de propinas` : null,
    takings.surchargeCents > 0 ? `${money(takings.surchargeCents)} de recargo de crédito` : null,
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? `Incluye ${parts.join(' y ')}.` : null
}
