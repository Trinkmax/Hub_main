/**
 * «Pagar» (H.8), la cuenta del formulario: qué facturas cancela el monto, qué
 * saldos a favor se usan, qué queda a cuenta y qué queda pendiente. Puro y
 * en centavos enteros (lo prueba `administracion-compras.test.ts`).
 *
 * Es la misma ecuación que el motor (`buildPayment`, E.5.5): `M` = lo que sale
 * de las cajas, `C` = saldos a favor usados, `W` = diferencia dada por
 * cancelada, `A` = lo aplicado a las facturas. Siempre `C ≤ A ≤ M + W + C` y lo
 * que sobra (`M + W + C − A`) queda a cuenta.
 *
 * Las facturas se cancelan de la más vieja a la más nueva: por vencimiento, y la
 * que no tiene vencimiento (un saldo inicial, una compra de contado) por su
 * fecha. Los saldos a favor se consumen del más viejo al más nuevo: si el monto
 * no alcanza, la que queda con saldo es la que vence última.
 *
 * **Un pago a un proveedor nunca queda a favor mientras se le deba algo**
 * (pedido de Tomás del 01/12/2026): lo que se paga de más sobre lo tildado va
 * a las otras deudas (`others`), de la más vieja a la más nueva. Solo queda a
 * cuenta lo que pasa de TODO lo que se le debe.
 *
 * **Un pago paga primero lo de su sucursal** (pedido de Tomás del 10/12/2026:
 * «ese pago de 370.000 lo cargué a la sucursal Cerro, no sé por qué se asigna
 * un poco para cada sucursal»). Con la sucursal del pago (`branchId`), lo
 * tildado y lo que sobra van antes a las deudas de esa sucursal, después a las
 * de todo el bar y recién al final a las de la otra (`branchRank`); dentro de
 * cada grupo, de la más vieja a la más nueva. Los saldos iniciales son todos de
 * una sucursal y son lo más viejo: sin esto, un pago del Cerro se iba primero al
 * saldo inicial de Alta Córdoba.
 */

import { addDays } from '@/lib/dates'

/** Tope de «Dar por cancelado el resto» ($ 1.000, `MAX_WRITE_OFF_CENTS` del motor). */
export const WRITE_OFF_LIMIT_CENTS = 100_000

export type PlanDebt = {
  lineId: string
  label: string
  /** La cuenta de control de la partida: una imputación no cruza cuentas. */
  accountId?: string | null
  /** Lo pendiente de la partida hoy. */
  openCents: number
  /** Cuánto se quiere cancelar de esta partida (≤ pendiente; menos = pago parcial). */
  targetCents: number
  dueDate: string | null
  entryDate: string
  /** La sucursal del comprobante (`null`: de todo el bar). Sin dato, no cuenta. */
  branchId?: string | null
}

export type PlanCredit = {
  lineId: string
  label: string
  accountId?: string | null
  openCents: number
  entryDate: string
  /** La sucursal del saldo a favor: se usa primero contra las deudas de esa sucursal. */
  branchId?: string | null
}

export type PaymentPlanInput = {
  /** Las facturas tildadas. */
  debts: readonly PlanDebt[]
  /** Los saldos a favor tildados. */
  credits: readonly PlanCredit[]
  /** Lo que sale de las cajas; `null` = lo que hace falta para cancelar lo tildado. */
  amountCents: number | null
  /** «Dar por cancelado el resto» tildado. */
  writeOff: boolean
  /**
   * Las otras deudas de la misma cuenta, las que no se tildaron. Lo que el monto pasa de lo tildado
   * va a estas (y a lo que quedó sin tildar de una factura pagada en parte), de la más vieja a la más
   * nueva. Sin `others`, lo que sobra queda a cuenta.
   */
  others?: readonly PlanDebt[]
  /**
   * La sucursal del pago: lo tildado y lo que sobra van primero a las deudas de esa sucursal
   * (`compareDebtsFor`). Sin sucursal, de la más vieja a la más nueva sin mirar de dónde es.
   */
  branchId?: string | null
}

export type PlannedItem = { lineId: string; amountCents: number }

export type PaymentPlan = {
  /** Σ lo que se quiere cancelar de las facturas tildadas. */
  debtCents: number
  /** Σ los saldos a favor tildados (lo disponible, no lo usado). */
  creditAvailableCents: number
  /** Lo que habría que pagar con plata para cancelar lo tildado. */
  suggestedCents: number
  /** `M`: lo que sale de las cajas. */
  amountCents: number
  applications: PlannedItem[]
  /** De `applications`, lo que fue a deudas que no se tildaron (lo que pasaba de lo tildado). */
  spilled: PlannedItem[]
  /** Σ `spilled`. */
  spilledCents: number
  creditsUsed: PlannedItem[]
  appliedCents: number
  creditUsedCents: number
  writeOffCents: number
  /** Lo que sobra y queda como pago a cuenta. */
  onAccountCents: number
  /** De lo tildado, lo que queda sin cancelar (sin contar la diferencia dada por cancelada). */
  restCents: number
  /** Hay una diferencia chica que se puede dar por cancelada. */
  canWriteOff: boolean
  /**
   * Las facturas tildadas que quedan con algo pendiente después del pago, y las no tildadas que el
   * pago tocó sin terminar de pagar.
   */
  partials: Array<{ lineId: string; label: string; pendingCents: number }>
}

function nonNegative(n: number): number {
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

/**
 * Cuándo se debe pagar una deuda: su vencimiento, o su fecha si no tiene (un saldo inicial es lo
 * más viejo que hay; una compra sin vencimiento se paga al recibirla).
 */
export function debtAgeDate(d: { dueDate: string | null; entryDate: string }): string {
  return d.dueDate ?? d.entryDate
}

type DebtOrder = {
  dueDate: string | null
  entryDate: string
  label: string
  branchId?: string | null
}

/** De la más vieja a la más nueva (`debtAgeDate`) → fecha → etiqueta. */
export function compareDebts(a: DebtOrder, b: DebtOrder): number {
  const da = debtAgeDate(a)
  const db = debtAgeDate(b)
  if (da !== db) return da < db ? -1 : 1
  if (a.entryDate !== b.entryDate) return a.entryDate < b.entryDate ? -1 : 1
  return a.label.localeCompare(b.label, 'es')
}

/**
 * Qué tan «de acá» es una partida para un pago (o un saldo a favor) de la sucursal `own`: 0 de esa
 * sucursal, 1 de todo el bar (o sin dato), 2 de otra sucursal. Sin `own`, todas son 0.
 */
export function branchRank(
  item: string | null | undefined,
  own: string | null | undefined,
): 0 | 1 | 2 {
  if (!own || item === own) return 0
  return item ? 2 : 1
}

/** Las deudas que son de la sucursal `own` (o de todo el bar). Sin `own`, todas. */
export function debtsOfBranch<T extends { branchId?: string | null }>(
  debts: readonly T[],
  own: string | null | undefined,
): T[] {
  return debts.filter((d) => branchRank(d.branchId, own) < 2)
}

/** `compareDebts`, con las de la sucursal `own` primero (`branchRank`). */
export function compareDebtsFor(
  own: string | null | undefined,
): (a: DebtOrder, b: DebtOrder) => number {
  return (a, b) => branchRank(a.branchId, own) - branchRank(b.branchId, own) || compareDebts(a, b)
}

function compareCredits(a: PlanCredit, b: PlanCredit): number {
  if (a.entryDate !== b.entryDate) return a.entryDate < b.entryDate ? -1 : 1
  return a.label.localeCompare(b.label, 'es')
}

/** Reparte `budget` en orden, cada uno hasta su tope. */
function fill<T extends { lineId: string }>(
  items: readonly T[],
  capOf: (item: T) => number,
  budget: number,
): PlannedItem[] {
  let left = budget
  const out: PlannedItem[] = []
  for (const item of items) {
    if (left <= 0) break
    const take = Math.min(capOf(item), left)
    if (take > 0) {
      out.push({ lineId: item.lineId, amountCents: take })
      left -= take
    }
  }
  return out
}

export function planPayment(input: PaymentPlanInput): PaymentPlan {
  // Lo de la sucursal del pago primero; dentro, de la más vieja a la más nueva.
  const order = compareDebtsFor(input.branchId)
  const debts = [...input.debts]
    .map((d) => ({
      ...d,
      openCents: nonNegative(d.openCents),
      targetCents: Math.min(nonNegative(d.targetCents), nonNegative(d.openCents)),
    }))
    .sort(order)
  const credits = [...input.credits]
    .map((c) => ({ ...c, openCents: nonNegative(c.openCents) }))
    .sort(compareCredits)

  const D = debts.reduce((sum, d) => sum + d.targetCents, 0)
  const Cr = credits.reduce((sum, c) => sum + c.openCents, 0)
  const suggested = Math.max(0, D - Cr)
  const M = input.amountCents === null ? suggested : nonNegative(input.amountCents)

  // Lo que se puede aplicar sin la diferencia: la plata más los saldos a favor, hasta lo tildado.
  const appliedWithoutWriteOff = Math.min(D, M + Cr)
  const rest = D - appliedWithoutWriteOff
  const canWriteOff = rest > 0 && rest <= WRITE_OFF_LIMIT_CENTS && M > 0
  const W = input.writeOff && canWriteOff ? rest : 0
  const A = appliedWithoutWriteOff + W
  const ticked = fill(debts, (d) => d.targetCents, A)

  // Lo que pasa de lo tildado: a las otras deudas, las de la sucursal del pago primero y de la más vieja
  // a la más nueva (lo que no se tildó de una factura pagada en parte también cuenta). Solo lo que pasa
  // de todo queda a cuenta.
  const tickedIds = new Set(debts.map((d) => d.lineId))
  const pool = [
    ...debts.map((d) => ({ ...d, capCents: d.openCents - d.targetCents })),
    ...(input.others ?? [])
      .filter((d) => !tickedIds.has(d.lineId))
      .map((d) => ({
        ...d,
        openCents: nonNegative(d.openCents),
        capCents: nonNegative(d.openCents),
      })),
  ]
    .filter((d) => d.capCents > 0)
    .sort(order)
  const spilled = fill(pool, (d) => d.capCents, Math.max(0, M + Cr - D))
  const S = spilled.reduce((sum, s) => sum + s.amountCents, 0)

  const applied = A + S
  const C = Math.min(Cr, applied)
  const applications = mergeItems([...ticked, ...spilled])
  const creditsUsed = fill(credits, (c) => c.openCents, C)
  const appliedByLine = new Map(applications.map((a) => [a.lineId, a.amountCents]))
  const touchedOthers = pool.filter((d) => !tickedIds.has(d.lineId) && appliedByLine.has(d.lineId))
  const partials = [...debts, ...touchedOthers]
    .map((d) => ({
      lineId: d.lineId,
      label: d.label,
      pendingCents: d.openCents - (appliedByLine.get(d.lineId) ?? 0),
    }))
    .filter((p) => p.pendingCents > 0)

  return {
    debtCents: D,
    creditAvailableCents: Cr,
    suggestedCents: suggested,
    amountCents: M,
    applications,
    spilled,
    spilledCents: S,
    creditsUsed,
    appliedCents: applied,
    creditUsedCents: C,
    writeOffCents: W,
    onAccountCents: M + W + C - applied,
    restCents: rest,
    canWriteOff,
    partials,
  }
}

/** Una partida por renglón: si una factura recibe lo tildado y además lo que sobra, se suman. */
function mergeItems(items: readonly PlannedItem[]): PlannedItem[] {
  const out = new Map<string, number>()
  for (const item of items) out.set(item.lineId, (out.get(item.lineId) ?? 0) + item.amountCents)
  return [...out.entries()].map(([lineId, amountCents]) => ({ lineId, amountCents }))
}

/**
 * «Aplicar el saldo a favor» sin pagar nada (`allocateItems`): cada saldo a
 * favor, del más viejo al más nuevo, contra las facturas tildadas de la más
 * vieja a la más nueva y, si sobra, contra las otras (`others`), igual que un
 * pago. Dentro de cada grupo, las de la sucursal del saldo a favor primero. En
 * proveedores la factura es la partida del Haber y el saldo a favor la del Debe.
 */
export function creditPairs(
  debts: readonly PlanDebt[],
  credits: readonly PlanCredit[],
  others: readonly PlanDebt[] = [],
): Array<{ debitLineId: string; creditLineId: string; amountCents: number }> {
  const tickedIds = new Set(debts.map((d) => d.lineId))
  const debtLeft = [
    ...[...debts].sort(compareDebts).map((d) => ({
      lineId: d.lineId,
      accountId: d.accountId ?? null,
      branchId: d.branchId,
      group: 0,
      left: Math.min(nonNegative(d.targetCents), nonNegative(d.openCents)),
    })),
    ...[...others]
      .filter((d) => !tickedIds.has(d.lineId))
      .sort(compareDebts)
      .map((d) => ({
        lineId: d.lineId,
        accountId: d.accountId ?? null,
        branchId: d.branchId,
        group: 1,
        left: nonNegative(d.openCents),
      })),
  ]
  const pairs: Array<{ debitLineId: string; creditLineId: string; amountCents: number }> = []
  for (const credit of [...credits].sort(compareCredits)) {
    let available = nonNegative(credit.openCents)
    const account = credit.accountId ?? null
    // Lo tildado antes que lo otro; dentro de cada uno, lo de la sucursal del saldo a favor primero (el
    // orden de `sort` es estable: lo demás queda de la más vieja a la más nueva).
    const order = [...debtLeft].sort(
      (a, b) =>
        a.group - b.group ||
        branchRank(a.branchId, credit.branchId) - branchRank(b.branchId, credit.branchId),
    )
    for (const debt of order) {
      if (available <= 0) break
      if (debt.left <= 0) continue
      if (account !== null && debt.accountId !== null && account !== debt.accountId) continue
      const take = Math.min(available, debt.left)
      pairs.push({ debitLineId: credit.lineId, creditLineId: debt.lineId, amountCents: take })
      debt.left -= take
      available -= take
    }
  }
  return pairs
}

/**
 * Lo que se imputa solo después de guardar un comprobante de un proveedor: lo que tenga a favor
 * (pagos a cuenta, notas de crédito sueltas, saldos iniciales a favor) contra lo que se le debe, en
 * la misma cuenta, el saldo a favor más viejo contra la deuda más vieja, y las deudas de la sucursal
 * del saldo a favor antes que las de la otra (`branchRank`). Cada par va con la fecha del más nuevo
 * de los dos (nunca después de `today`). Puro: lo usa `settleSupplierCredits`.
 */
export function settlementPairs(
  items: ReadonlyArray<{
    lineId: string
    accountId: string
    side: 'debit' | 'credit'
    openCents: number
    entryDate: string
    dueDate: string | null
    label: string
    branchId?: string | null
  }>,
  today: string,
): Array<{ debitLineId: string; creditLineId: string; amountCents: number; date: string }> {
  const out: Array<{
    debitLineId: string
    creditLineId: string
    amountCents: number
    date: string
  }> = []
  const accounts = [...new Set(items.map((i) => i.accountId))]
  for (const accountId of accounts) {
    const open = items.filter((i) => i.accountId === accountId && nonNegative(i.openCents) > 0)
    const debts = open
      .filter((i) => i.side === 'credit')
      .map((d) => ({ ...d, targetCents: d.openCents, left: nonNegative(d.openCents) }))
      .sort(compareDebts)
    const credits = open
      .filter((i) => i.side === 'debit')
      .map((c) => ({ ...c, left: nonNegative(c.openCents) }))
      .sort(compareCredits)
    for (const credit of credits) {
      // Las de la sucursal del saldo a favor primero (`sort` es estable: lo demás sigue por antigüedad).
      const order = [...debts].sort(
        (a, b) => branchRank(a.branchId, credit.branchId) - branchRank(b.branchId, credit.branchId),
      )
      for (const debt of order) {
        if (credit.left <= 0) break
        if (debt.left <= 0) continue
        const take = Math.min(credit.left, debt.left)
        const newer = credit.entryDate > debt.entryDate ? credit.entryDate : debt.entryDate
        out.push({
          debitLineId: credit.lineId,
          creditLineId: debt.lineId,
          amountCents: take,
          date: newer > today ? today : newer,
        })
        credit.left -= take
        debt.left -= take
      }
    }
  }
  return out
}

/** Σ de los importes de los medios (las filas sin importe no suman). */
export function sumMethods(methods: ReadonlyArray<{ amountCents: number | null }>): number {
  return methods.reduce((sum, m) => sum + nonNegative(m.amountCents ?? 0), 0)
}

/**
 * Lo que se tilda solo al abrir «Pagar» (H.8): lo vencido, lo que vence en
 * los próximos `soonDays` días y la factura que vino en `?partida=`. Las sin
 * vencimiento no se tildan solas. Con la sucursal del pago (`branchId`), solo
 * lo de esa sucursal (y lo de todo el bar): lo de la otra se tilda a mano.
 *
 * Si con eso no queda nada y se le debe una sola cosa, se tilda esa, venza cuando
 * venza: no hay nada que elegir, y el importe ya viene puesto (18/12/2026).
 */
export function defaultDebtSelection(
  debts: ReadonlyArray<{ lineId: string; dueDate: string | null; branchId?: string | null }>,
  today: string,
  opts: { soonDays?: number; extra?: string | null; branchId?: string | null } = {},
): string[] {
  const soonDays = opts.soonDays ?? 7
  const limit = addDays(today, soonDays)
  const urgent = debts.filter(
    (d) =>
      d.lineId === opts.extra ||
      (d.dueDate !== null && d.dueDate <= limit && branchRank(d.branchId, opts.branchId) < 2),
  )
  if (urgent.length > 0) return urgent.map((d) => d.lineId)
  const own = debtsOfBranch(debts, opts.branchId)
  return own.length === 1 ? own.map((d) => d.lineId) : []
}

export type MethodRow = {
  key: string
  treasuryId: string | null
  amountCents: number | null
  reference: string
}

/**
 * Los medios de pago listos para el esquema (los que tienen caja e importe) y
 * cuánto falta asignar: con un solo medio, ese medio paga todo el monto; con
 * varios, tienen que sumar el monto.
 */
export function resolveMethods(
  rows: readonly MethodRow[],
  amountCents: number,
): {
  methods: Array<{
    type: 'treasury'
    treasuryAccountId: string
    amountCents: number
    reference: string | null
  }>
  /** Monto − Σ medios (positivo: falta asignar; negativo: sobra). */
  unassignedCents: number
  missingTreasury: boolean
} {
  if (rows.length === 1) {
    const only = rows[0]
    if (!only) return { methods: [], unassignedCents: amountCents, missingTreasury: true }
    if (!only.treasuryId)
      return { methods: [], unassignedCents: 0, missingTreasury: amountCents > 0 }
    return {
      methods:
        amountCents > 0
          ? [
              {
                type: 'treasury',
                treasuryAccountId: only.treasuryId,
                amountCents,
                reference: only.reference.trim() === '' ? null : only.reference.trim(),
              },
            ]
          : [],
      unassignedCents: 0,
      missingTreasury: false,
    }
  }
  const usable = rows.filter((r) => r.amountCents !== null && r.amountCents > 0)
  const missingTreasury = usable.some((r) => !r.treasuryId)
  const methods = usable.flatMap((r) =>
    r.treasuryId && r.amountCents
      ? [
          {
            type: 'treasury' as const,
            treasuryAccountId: r.treasuryId,
            amountCents: r.amountCents,
            reference: r.reference.trim() === '' ? null : r.reference.trim(),
          },
        ]
      : [],
  )
  return { methods, unassignedCents: amountCents - sumMethods(usable), missingTreasury }
}
