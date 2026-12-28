/**
 * Formas de «Hoy en vivo» (`/[bar]/local/hoy`): lo que el dueño mira desde el celular para saber
 * cómo va el día en cada sucursal. Todo sale de lo que el salón ya cargó (cobros, mesas, comandas,
 * turnos de caja): nadie escribe nada para que esta pantalla exista.
 *
 * La plata va siempre en CENTAVOS enteros; la pantalla muestra pesos.
 */

import type { PayMethod } from '@/lib/pos/cash/types'
import type { UnsoldBill, UnsoldDiscount, UnsoldLine } from '@/lib/pos/unsold/report'

export type TodayBranch = {
  id: string
  name: string
  shortName: string | null
  slug: string
  color: string
}

/** Un cobro del día. `amountCents` es lo que bajó de la cuenta; recargo y propina van aparte. */
export type TodayPayment = {
  id: string
  branchId: string
  sessionId: string
  shiftId: string | null
  method: PayMethod
  amountCents: number
  surchargeCents: number
  tipCents: number
  invoice: boolean
  status: 'ok' | 'voided'
  createdAt: string
  /** Cuántas veces se corrigió (el medio, la factura o el recargo). */
  edits: number
}

/** Una mesa cobrada: la cuenta como quedó al cerrar. */
export type TodayBill = {
  sessionId: string
  branchId: string
  partySize: number | null
  /** Es una venta de mostrador: no es una mesa ni tiene personas. */
  counter?: boolean
  subtotalCents: number
  discountCents: number
  depositCents: number
  dueCents: number
  closedAt: string
  hasCustomer: boolean
  pointsAwarded: number
}

export type TodayShift = {
  id: string
  branchId: string
  label: string | null
  status: 'open' | 'closed'
  openedAt: string
  openedByName: string
  closedAt: string | null
  closedByName: string | null
  /** Con el turno cerrado: lo contado menos lo que tenía que haber. */
  differenceCents: number | null
}

/** Una mesa que sigue abierta ahora. */
export type TodayOpenTable = {
  sessionId: string
  branchId: string
  /** «12», «Barra 3», «Mostrador 205», el alias de un pedido sin mesa. */
  label: string
  counter?: boolean
  partySize: number | null
  /** Lo comandado y vivo en la mesa, a precio de carta. */
  totalCents: number
  /** Lo que bajan los descuentos que tiene puestos ahora. */
  discountCents: number
  /** Lo que ya se cobró de esa mesa (una parte de la cuenta), sin recargo ni propina. */
  paidCents: number
  openedAt: string
  billRequestedAt: string | null
}

/**
 * De qué lado sale un producto: la estación de la cocina que lo prepara dice si es comida o bebida
 * (`kitchen_stations.kind`). Un renglón sin estación es `other`.
 */
export type LineKind = 'food' | 'drink' | 'other'

/** Un renglón de una comanda del día (vivo o dado de baja). */
export type TodayLine = {
  id: string
  branchId: string
  sessionId: string
  /** Se vendió en el mostrador. */
  counter?: boolean
  ticketId: string
  menuItemId: string
  name: string
  quantity: number
  /** A precio de carta. */
  totalCents: number
  /** Lo mismo, menos su parte de los descuentos de la cuenta (`net.ts`): es lo comandado. Cero si se dio de baja. */
  netCents: number
  cancelled: boolean
  /** Cuándo se mandó la comanda: decide la hora y el turno en que se vendió. */
  at: string
  /** Desde cuándo cuenta para la cocina: al mandarla, o al marcharla si estaba retenida. */
  firedAt: string
  kind: LineKind
  stationId: string | null
  /** Quién mandó la comanda. */
  byUserId: string | null
  /** `queued`, `started`, `ready`, `served`… (`null` si la estación no lo sigue). */
  prepStatus: string | null
  readyAt: string | null
}

/** Una estación de la cocina, para nombrarla. */
export type TodayStation = { id: string; name: string; kind: LineKind }

/** Alguien del equipo, para nombrarlo. */
export type TodayPerson = { id: string; name: string }

/** Un renglón vivo del día con el que se compara (el mismo día de la semana anterior), ya sin los descuentos. */
export type CompareLine = { branchId: string; at: string; cents: number }

/** Todo lo leído, de una vez. */
export type TodayData = {
  /** El día de servicio que se mira (`2026-11-13`). */
  day: string
  /** Es el día de servicio en curso. */
  isToday: boolean
  /** Reloj del servidor al leer (ms). */
  loadedAt: number
  branches: TodayBranch[]
  payments: TodayPayment[]
  bills: TodayBill[]
  shifts: TodayShift[]
  /** Las mesas que siguen abiertas ahora, de cualquier día. */
  openTables: TodayOpenTable[]
  lines: TodayLine[]
  stations: TodayStation[]
  team: TodayPerson[]
  /** La mesa de cada cuenta del día (`sessionId` → «12»), para contar lo último que pasó. */
  tableLabels: Record<string, string>
  /**
   * El mismo día de la semana anterior, para ver si el ritmo va arriba o abajo. `null` si no se pudo
   * leer; con `lines` vacío si ese día el salón no cargó nada.
   */
  compare: { day: string; lines: CompareLine[] } | null
  /** Con qué se arma «Salió sin venderse» (`lib/pos/unsold/report.ts`). */
  unsold: {
    bills: UnsoldBill[]
    discounts: UnsoldDiscount[]
    lines: UnsoldLine[]
  }
}

export type MethodTotal = {
  method: PayMethod
  count: number
  /** Venta + recargo: lo que se cobró por ese medio, sin propinas. */
  cents: number
  /** De 0 a 100, sobre lo cobrado sin propinas. */
  share: number
}

export type ProductTotal = { menuItemId: string; name: string; quantity: number; cents: number }

/** Los números de una sucursal (o de todas juntas) en un día. */
export type TodaySummary = {
  /** Lo que bajó de las cuentas: la venta. */
  salesCents: number
  surchargeCents: number
  tipCents: number
  /** Venta + recargo + propinas: la plata que entró. */
  collectedCents: number
  payments: number
  byMethod: MethodTotal[]
  /** Venta + recargo que se factura, y la que no. */
  invoicedCents: number
  notInvoicedCents: number
  /** Mesas cobradas. */
  tables: number
  people: number
  /** Consumo de las mesas cobradas, menos descuentos. */
  consumptionCents: number
  /** Lo vendido en el mostrador, aparte: cuántas ventas y cuánto. No entra en las mesas ni en el promedio por persona. */
  counterSales: number
  counterCents: number
  /** Consumo por persona, redondeado al peso. `null` si no hay personas anotadas. */
  perPersonCents: number | null
  discountCents: number
  /** Cuántas mesas cobradas tuvieron descuento. */
  discountedTables: number
  /** Señas que se descontaron: plata que no pasó por la caja hoy. */
  depositCents: number
  /** Mesas con socio, y los puntos que sumaron. */
  memberTables: number
  pointsAwarded: number
  openTables: number
  /** Del mostrador, las que faltan cobrar. */
  openSales: number
  openCents: number
  /** De las abiertas, las que ya pidieron la cuenta. */
  waitingBill: number
  /** Renglones dados de baja y lo que sumaban. */
  voidedLines: number
  voidedCents: number
  /** Cobros anulados y cobros corregidos. */
  voidedPayments: number
  correctedPayments: number
  /** Turnos que cerraron con diferencia, y cuánto en total (con signo). */
  shiftsOff: number
  shiftDifferenceCents: number
  openShifts: number
  closedShifts: number
  topProducts: ProductTotal[]
}

/** Lo vendido en un día de servicio (de `pos_sales_days`). */
export type SalesDay = {
  /** `2026-11-13`. */
  day: string
  salesCents: number
  surchargeCents: number
  tipCents: number
  payments: number
  tables: number
  people: number
  /** Consumo de las mesas cerradas, menos descuentos. */
  consumptionCents: number
  /** De eso, lo del mostrador: cuántas ventas y cuánto (no entra en el promedio por persona). */
  counterSales?: number
  counterCents?: number
  discountCents: number
  depositCents: number
}

/** Un tramo de días, con sus cuentas. */
export type SalesPeriod = {
  days: SalesDay[]
  salesCents: number
  /** Días con al menos un cobro. */
  activeDays: number
  /** Venta promedio de los días con cobros. `null` si no hubo ninguno. */
  averageCents: number | null
  /** El mejor día del tramo. `null` si no hubo ventas. */
  best: SalesDay | null
  /** Consumo por persona de todo el tramo, al peso. `null` sin personas anotadas. */
  perPersonCents: number | null
}
