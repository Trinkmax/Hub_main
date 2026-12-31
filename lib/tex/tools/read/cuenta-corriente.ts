import 'server-only'

import { z } from 'zod'
import { getSupplierAccounts } from '@/lib/accounting/queries/supplier-accounts'
import {
  type AccountColumn,
  accountName,
  accountShortName,
  commonOpeningDate,
  groupAccounts,
  movementAmount,
  movementBranchNote,
  movementColumn,
  movementDetail,
  movementTitle,
  type SpotPurchase,
  type SupplierAccount,
  type SupplierAccounts,
  type SupplierMovement,
  spotDetail,
  spotPaidWith,
  sumAccounts,
} from '@/lib/accounting/supplier-accounts'
import { isRealIsoDay } from '@/lib/dates'
import { formatCuit } from '@/lib/fiscal'
import { branchById, branchReadId, rowBranchTag, withViewedBranch } from '../../branch'
import { resolveParty } from '../../resolve'
import { dayField, dayText, defineTool, money } from '../types'
import { cappedBySize, compact, moneyIf, newestFirst, shortText } from './common'

/**
 * La cuenta corriente de los proveedores a una fecha, para Tex y para Claude: los mismos números que Compras y pagos ›
 * Cuenta corriente y su Excel. Nació de un pedido del bar (31/12/2026): la IA daba los saldos, pero no cómo se llegaba.
 */

/** Los que se piden son todos: un bar con cien proveedores entra entero. */
const SUPPLIERS_MAX = 150
const SUPPLIERS_MAX_CHARS = 26_000
const MOVEMENTS_MAX = 120
const MOVEMENTS_MAX_CHARS = 20_000
const SPOT_MAX = 30
const SPOT_MAX_CHARS = 5_000
/** Lo que se puede leer de una respuesta: más que lo normal, porque una lista cortada no cierra con su total. */
const ANSWER_LIMIT = 30_000

const EXCEL_HINT =
  'Los movimientos de todos juntos se bajan en Excel, en Compras y pagos › Cuenta corriente (ir_a compras.cuenta_corriente, con la fecha).'

/** Los términos de la cuenta, como se le dicen a Tex. */
const AMOUNT_KEY = {
  start: 'saldo_inicial',
  purchases: 'compra',
  payments: 'pago',
  credit_notes: 'nota_de_credito',
  other: 'ajuste',
} as const satisfies Record<AccountColumn, string>

/** «saldo inicial + compras − pagos − notas de crédito = saldo», sin lo que no hubo. */
function terms(
  account: Pick<
    SupplierAccount,
    | 'startCents'
    | 'openingCents'
    | 'purchasesCents'
    | 'paymentsCents'
    | 'creditNotesCents'
    | 'otherCents'
  >,
) {
  return {
    // Mirando desde una fecha: lo que se le debía el día anterior.
    saldo_de_antes: moneyIf(account.startCents),
    saldo_inicial: moneyIf(account.openingCents),
    compras: moneyIf(account.purchasesCents),
    pagos: moneyIf(account.paymentsCents),
    notas_de_credito: moneyIf(account.creditNotesCents),
    ajustes: moneyIf(account.otherCents),
  }
}

/** En negativo, la plata es a favor del bar: se dice, para que nadie lo lea como deuda. */
function balance(cents: number) {
  return { saldo: money(cents), a_favor_del_bar: cents < 0 ? true : null }
}

export function supplierAccountRow(row: SupplierAccount, openingDate: string | null) {
  return compact({
    id: row.id,
    nombre: accountShortName(row),
    ...terms(row),
    // Si es la misma para todos, va una sola vez, arriba.
    saldo_inicial_del: openingDate === null ? dayText(row.openingOn) : null,
    ...balance(row.balanceCents),
  })
}

/** La cuenta de todos: el total escrito como se llega a él, y un renglón por proveedor. */
export function supplierAccountsData(accounts: SupplierAccounts) {
  const groups = groupAccounts(accounts.suppliers)
  const live = [...groups.owed, ...groups.credit, ...groups.settled]
  const totals = sumAccounts(accounts.suppliers)
  const openingDate = commonOpeningDate(accounts.suppliers)
  const { filas, hay_mas } = cappedBySize(
    live.map((row) => supplierAccountRow(row, openingDate)),
    SUPPLIERS_MAX,
    SUPPLIERS_MAX_CHARS,
  )
  const empty = live.length === 0
  return compact({
    al: dayText(accounts.to),
    desde: dayText(accounts.from),
    ...terms(totals),
    saldo_inicial_del: dayText(openingDate),
    ...balance(totals.balanceCents),
    con_deuda: groups.owed.length,
    a_favor: groups.credit.length || null,
    en_cero: groups.settled.length || null,
    pagado_en_el_momento:
      totals.spotCount > 0 ? { compras: totals.spotCount, total: money(totals.spotCents) } : null,
    nota: empty
      ? accounts.firstOn
        ? `A esa fecha no había nada a cuenta: el primer movimiento es del ${dayText(accounts.firstOn)}.`
        : 'Todavía no hay nada a cuenta con los proveedores.'
      : null,
    filas,
    hay_mas: hay_mas || null,
    excel: empty ? null : EXCEL_HINT,
  })
}

/** Un movimiento: el importe con el nombre de lo que es, y lo que se le debía después. */
export function supplierMovementRow(
  movement: SupplierMovement,
  branchOf: (branchId: string | null) => string | null = () => null,
  branchNameOf: (branchId: string) => string | null | undefined = () => null,
) {
  const opening = movement.kind === 'opening'
  return compact({
    comprobante_id: movement.documentId,
    fecha: dayText(movement.date),
    que: movementTitle(movement),
    detalle: opening ? null : shortText(movementDetail(movement), 80),
    sucursal: branchOf(movement.branchId),
    [AMOUNT_KEY[movementColumn(movement.kind)]]: money(movementAmount(movement)),
    falta_pagar:
      movement.deltaCents > 0 && movement.openCents > 0 ? money(movement.openCents) : null,
    sin_usar:
      movement.deltaCents < 0 && movement.openCents > 0 && movement.share === null
        ? money(movement.openCents)
        : null,
    nota: movementBranchNote(movement, branchNameOf),
    saldo: money(movement.runningCents),
  })
}

function spotRow(
  purchase: SpotPurchase,
  branchOf: (branchId: string | null) => string | null = () => null,
) {
  return compact({
    comprobante_id: purchase.documentId,
    fecha: dayText(purchase.date),
    que: purchase.hasVoucher ? purchase.label : 'Compra sin factura',
    detalle: shortText(spotDetail(purchase), 60),
    sucursal: branchOf(purchase.branchId),
    total: money(purchase.totalCents),
    con: spotPaidWith(purchase) || null,
  })
}

/** La cuenta de uno: de más viejo a más nuevo, como se lee una cuenta. Si no entran todos, quedan los últimos. */
export function supplierAccountData(
  accounts: SupplierAccounts,
  supplier: SupplierAccount,
  branchOf?: (branchId: string | null) => string | null,
  branchNameOf?: (branchId: string) => string | null | undefined,
) {
  const movements = newestFirst(
    supplier.movements.map((movement) => supplierMovementRow(movement, branchOf, branchNameOf)),
    MOVEMENTS_MAX,
    MOVEMENTS_MAX_CHARS,
  )
  const spot = newestFirst(
    supplier.spot.map((purchase) => spotRow(purchase, branchOf)),
    SPOT_MAX,
    SPOT_MAX_CHARS,
  )
  return compact({
    proveedor: accountName(supplier),
    proveedor_id: supplier.id,
    cuit: supplier.taxId ? formatCuit(supplier.taxId) : null,
    al: dayText(accounts.to),
    desde: dayText(accounts.from),
    ...terms(supplier),
    saldo_inicial_del: dayText(supplier.openingOn),
    ...balance(supplier.balanceCents),
    movimientos: movements.filas.reverse(),
    movimientos_nota: movements.hay_mas
      ? 'Faltan los más viejos: pedí hasta una fecha anterior para verlos.'
      : null,
    pagadas_en_el_momento:
      supplier.spotCount > 0
        ? compact({
            nota: 'Se pagaron el mismo día: no cambian el saldo.',
            compras: supplier.spotCount,
            total: money(supplier.spotCents),
            filas: spot.filas.reverse(),
            hay_mas: spot.hay_mas || null,
          })
        : null,
  })
}

export const cuentaCorrienteReadTools = [
  defineTool({
    name: 'ver_cuenta_corriente',
    description:
      'La cuenta corriente de los proveedores a una fecha: cuánto se le debía a cada uno ese día y cómo se llega (saldo inicial, compras, pagos). Con un proveedor, sus movimientos uno por uno.',
    input: z.object({
      fecha: dayField('El día que se mira, yyyy-MM-dd. Sin fecha, hoy.').optional(),
      desde: dayField(
        'Solo los movimientos desde ese día, yyyy-MM-dd. Sin esto, desde el principio.',
      ).optional(),
      proveedor: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('El nombre, el CUIT o el id. Sin esto, todos.'),
    }),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando la cuenta corriente',
    done: () => 'Miré la cuenta corriente',
    run: async (input, ctx) => {
      const to = input.fecha ?? ctx.today
      const from = input.desde ?? null
      if (!isRealIsoDay(to) || (from !== null && !isRealIsoDay(from))) {
        return { kind: 'error', message: 'Esa fecha no existe. Elegila de nuevo.' }
      }
      if (to > ctx.today) {
        return { kind: 'error', message: 'Esa fecha todavía no llegó: la cuenta es hasta hoy.' }
      }
      if (from !== null && from > to) {
        return { kind: 'error', message: 'El «desde» es posterior a la fecha.' }
      }

      let partyId: string | null = null
      if (input.proveedor) {
        const found = await resolveParty(ctx, input.proveedor, ['supplier'], {
          includeInactive: true,
        })
        if (!found.ok) return { kind: 'error', message: found.message }
        partyId = found.value.id
      }
      const accounts = await getSupplierAccounts(ctx.tenantId, {
        to,
        from,
        branchId: branchReadId(ctx.branch),
        partyId,
        movements: partyId !== null,
      })
      if (partyId === null) {
        return {
          kind: 'data',
          data: withViewedBranch(supplierAccountsData(accounts), ctx.branch),
          limit: ANSWER_LIMIT,
        }
      }
      const [supplier] = accounts.suppliers
      if (!supplier) {
        return {
          kind: 'data',
          data: withViewedBranch(
            {
              al: dayText(to),
              saldo: money(0),
              nota: 'No tuvo compras ni pagos hasta esa fecha.',
            },
            ctx.branch,
          ),
        }
      }
      return {
        kind: 'data',
        data: withViewedBranch(
          supplierAccountData(
            accounts,
            supplier,
            rowBranchTag(ctx.branch, branchReadId(ctx.branch) === null),
            (id) => branchById(ctx.branch, id)?.name,
          ),
          ctx.branch,
        ),
        limit: ANSWER_LIMIT,
      }
    },
  }),
]
