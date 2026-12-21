'use server'

import { z } from 'zod'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { salesTotals } from './profit'
import { getCostCatalog, getMenuProducts, getSalesByDay } from './queries'
import type { CostItem, ItemCost, MenuProduct, Recipe, RecipeProduct, SalesRow } from './types'

const schema = z.object({
  slug: z.string().min(1).max(80),
  branchId: z.uuid().nullable(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})

export type SimulatorData = {
  items: Array<Pick<CostItem, 'id' | 'unit' | 'name' | 'supplierId' | 'supplierName'>>
  costs: ItemCost[]
  recipes: Recipe[]
  products: RecipeProduct[]
  menu: MenuProduct[]
  sales: SalesRow[]
}

/**
 * Lo que necesita «¿Y si aumenta…?» para hacer la cuenta en el navegador, sin ir y volver con cada número: el
 * fichero entero, la carta de la sucursal que se mira y lo vendido. Se pide recién al abrir el simulador.
 */
export async function loadSimulatorData(
  input: unknown,
): Promise<({ ok: true } & SimulatorData) | { ok: false; message: string }> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'No se pudo abrir el simulador.' }
  const v = parsed.data
  let tenantId: string
  try {
    const access = await requireTenantAccess(v.slug)
    requirePermission(access, 'costs')
    tenantId = access.tenant.id
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return { ok: false, message: 'Tu rol no ve Costos.' }
    }
    throw error
  }
  const [catalog, menu, sales] = await Promise.all([
    getCostCatalog(tenantId),
    getMenuProducts(tenantId, v.branchId),
    getSalesByDay(tenantId, v.from, v.to, v.branchId),
  ])
  return {
    ok: true,
    items: catalog.items.map((i) => ({
      id: i.id,
      unit: i.unit,
      name: i.name,
      supplierId: i.supplierId,
      supplierName: i.supplierName,
    })),
    costs: catalog.costs,
    recipes: catalog.recipes,
    products: catalog.products,
    // También los rubros que solo se cobran (los «E-…»): los eventos tienen su ficha.
    menu: menu.filter((m) => m.active),
    // Sin ventas a la vista (quien no es socio, o sin punto de venta) el simulador igual muestra cuánto sube cada plato.
    sales: sales.ok ? salesTotals(sales.sales) : [],
  }
}
