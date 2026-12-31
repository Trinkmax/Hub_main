'use server'

/**
 * Los movimientos de un proveedor, cuando se abre su fila en «Cuenta corriente». Se piden de a uno: los de todos juntos
 * pesan diez veces más que la pantalla y casi nunca se miran todos (para eso está el Excel).
 *
 * Es del acceso completo, como la pantalla: se vuelve a pedir acá y lo vuelve a decidir la base.
 */

import { z } from 'zod'
import { authorizeAccounting } from '@/lib/accounting/access'
import { isEmptyBranchFilter, rpcBranchIdOfFilter } from '@/lib/accounting/branch'
import { AccQueryError } from '@/lib/accounting/queries/shared'
import { getSupplierAccounts } from '@/lib/accounting/queries/supplier-accounts'
import type { SpotPurchase, SupplierMovement } from '@/lib/accounting/supplier-accounts'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { isRealIsoDay } from '@/lib/dates'
import type { SheetResult } from '../../_lib/sheet-types'

export type SupplierMovementsData = {
  /** Lo que se le debía antes de la fecha «desde». */
  startCents: number
  movements: readonly SupplierMovement[]
  /** Lo que se le compró y se pagó en el momento. */
  spot: readonly SpotPurchase[]
}

const LOAD_FAILED = 'No pudimos traer los movimientos. Probá de nuevo.'

const isoDay = z.string().refine(isRealIsoDay)
const inputSchema = z.object({
  slug: z.string().trim().min(1).max(80),
  supplierId: z.uuid(),
  to: isoDay,
  from: isoDay.nullable(),
  /** El filtro de sucursal con el que se dibujó la pantalla. */
  branch: z
    .object({ ids: z.array(z.uuid()).max(50).nullable() })
    .nullish()
    .catch(null),
})

export async function loadSupplierMovements(
  input: z.input<typeof inputSchema>,
): Promise<SheetResult<SupplierMovementsData>> {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: LOAD_FAILED }
  const { slug, supplierId, to, from } = parsed.data
  try {
    const auth = await authorizeAccounting(slug, 'read')
    if (!auth.ok) return { ok: false, message: auth.state.message }
    // Lo que pidió el navegador, recortado a las sucursales que la persona ve hoy.
    const branch = clampBranchFilter(parsed.data.branch, await getBranchScope(slug))
    if (isEmptyBranchFilter(branch)) {
      return { ok: true, data: { startCents: 0, movements: [], spot: [] } }
    }
    const accounts = await getSupplierAccounts(auth.tenantId, {
      to,
      from,
      branchId: rpcBranchIdOfFilter(branch),
      partyId: supplierId,
      movements: true,
    })
    const [supplier] = accounts.suppliers
    return {
      ok: true,
      data: {
        startCents: supplier?.startCents ?? 0,
        movements: supplier?.movements ?? [],
        spot: supplier?.spot ?? [],
      },
    }
  } catch (error) {
    if (error instanceof AccQueryError) return { ok: false, message: error.message }
    // Sin datos personales en el log: la operación y el tipo de error.
    console.error('[compras.cuenta-corriente]', error instanceof Error ? error.name : 'desconocido')
    return { ok: false, message: LOAD_FAILED }
  }
}
