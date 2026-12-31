/**
 * Cuentas de proveedores de mentira para las pruebas de «Cuenta corriente» (la lógica, la pantalla, el Excel y Tex). Se
 * escriben los movimientos y los totales salen de sumarlos, como en la base: una prueba no puede traer una cuenta que no
 * cierra. Los nombres son inventados.
 */

import type {
  DebtPoint,
  SpotPurchase,
  SupplierAccount,
  SupplierAccounts,
  SupplierMovement,
  SupplierMovementKind,
} from '@/lib/accounting/supplier-accounts'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const ALTA_ID = uuid(901)
export const CERRO_ID = uuid(902)
export const BRANCH_NAMES: ReadonlyMap<string, string> = new Map([
  [ALTA_ID, 'Alta Córdoba'],
  [CERRO_ID, 'Cerro'],
])

export type DraftMovement = Omit<SupplierMovement, 'runningCents'>

let made = 0

/** `cents` con su signo: lo que sube la deuda va en positivo; un pago, en negativo. */
export function movement(
  kind: SupplierMovementKind,
  date: string,
  cents: number,
  extra: Partial<DraftMovement> = {},
): DraftMovement {
  made += 1
  return {
    lineId: uuid(10_000 + made),
    documentId: uuid(20_000 + made),
    seq: made,
    kind,
    date,
    label: kind === 'purchase' ? 'Factura A 0003-00001234' : 'Pago',
    hasVoucher: kind !== 'payment' && kind !== 'opening',
    dueDate: null,
    deltaCents: cents,
    openCents: 0,
    branchId: ALTA_ID,
    share: null,
    fullCents: null,
    otherBranchIds: [],
    categories: kind === 'purchase' ? ['Compras: Bebidas'] : [],
    boxes: kind === 'payment' ? ['Mercado Pago'] : [],
    notes: null,
    ...extra,
  }
}

export function spot(date: string, cents: number, extra: Partial<SpotPurchase> = {}): SpotPurchase {
  made += 1
  return {
    documentId: uuid(20_000 + made),
    seq: made,
    date,
    label: 'Tique',
    hasVoucher: true,
    totalCents: cents,
    branchId: CERRO_ID,
    categories: ['Compras: Verdulería'],
    boxes: ['Caja Bar'],
    notes: null,
    ...extra,
  }
}

/** Una cuenta con sus movimientos. Con `from`, lo de antes queda en `startCents`, como lo da la base. */
export function supplier(
  name: string,
  drafts: readonly DraftMovement[],
  extra: Partial<SupplierAccount> & { from?: string } = {},
): SupplierAccount {
  const { from, ...over } = extra
  made += 1
  let running = 0
  const all = drafts.map((draft) => {
    running += draft.deltaCents
    return { ...draft, runningCents: running }
  })
  const seen = all.filter((m) => from === undefined || m.date >= from)
  const sum = (kinds: readonly SupplierMovementKind[]) =>
    seen.filter((m) => kinds.includes(m.kind)).reduce((total, m) => total + m.deltaCents, 0)
  const purchases = extra.spot ?? []
  // `0 - x`: así un cero no queda en «−0».
  return {
    id: uuid(made),
    name,
    tradeName: null,
    taxId: null,
    active: true,
    startCents: all.filter((m) => !seen.includes(m)).reduce((total, m) => total + m.deltaCents, 0),
    openingCents: sum(['opening']),
    openingOn: seen.find((m) => m.kind === 'opening')?.date ?? null,
    purchasesCents: sum(['purchase', 'debit_note']),
    paymentsCents: 0 - sum(['payment']),
    creditNotesCents: 0 - sum(['credit_note']),
    otherCents: sum(['other']),
    balanceCents: running,
    movementCount: seen.length,
    lastOn: all[all.length - 1]?.date ?? null,
    spotCount: purchases.length,
    spotCents: purchases.reduce((total, p) => total + p.totalCents, 0),
    movements: seen,
    spot: purchases,
    ...over,
  }
}

/** La deuda de todos, día por día, de sumar los movimientos. */
export function debtDays(suppliers: readonly SupplierAccount[]): DebtPoint[] {
  const byDay = new Map<string, number>()
  for (const row of suppliers) {
    for (const m of row.movements) byDay.set(m.date, (byDay.get(m.date) ?? 0) + m.deltaCents)
  }
  let cents = 0
  return [...byDay.keys()].sort().map((day) => {
    cents += byDay.get(day) ?? 0
    return [day, cents] as const
  })
}

export function accountsOf(
  suppliers: readonly SupplierAccount[],
  over: Partial<SupplierAccounts> = {},
): SupplierAccounts {
  const days = debtDays(suppliers)
  return {
    to: '2026-12-31',
    from: null,
    firstOn: days[0]?.[0] ?? null,
    days,
    suppliers,
    ...over,
  }
}

/** Un bar chico con un caso de cada cosa. `from`: los mismos, mirados desde esa fecha. */
export function sampleSuppliers(from?: string): SupplierAccount[] {
  made = 0
  return [
    supplier(
      'Distribuidora Norte SRL',
      [
        movement('opening', '2026-10-12', 1_000_000_00, { openCents: 200_000_00 }),
        movement('purchase', '2026-11-15', 500_000_50, { branchId: CERRO_ID }),
        movement('payment', '2026-11-20', -800_000_00, { notes: 'transferencia' }),
        movement('credit_note', '2026-12-03', -50_000_00, {
          label: 'Nota de crédito A 0003-00000009',
          branchId: CERRO_ID,
          categories: ['Compras: Bebidas'],
        }),
        movement('purchase', '2026-12-10', 120_000_00, {
          hasVoucher: false,
          label: 'Sin comprobante',
          openCents: 120_000_00,
          notes: 'hielo del finde',
        }),
      ],
      { tradeName: 'Norte', taxId: '30718765435', ...(from ? { from } : {}) },
    ),
    supplier('Bebidas López', [movement('opening', '2026-10-12', -200, { openCents: 200 })], {
      ...(from ? { from } : {}),
    }),
    supplier(
      'Panadería Güemes',
      [
        movement('purchase', '2026-12-05', 300_000_00),
        movement('payment', '2026-12-06', -300_000_00),
      ],
      {
        spot: [spot('2026-12-07', 15_000_00), spot('2026-12-08', 5_500_00, { hasVoucher: false })],
        ...(from ? { from } : {}),
      },
    ),
    supplier('Taxi del Centro', [], { spot: [spot('2026-12-20', 8_000_00)] }),
  ]
}
