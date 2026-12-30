import 'server-only'

import { z } from 'zod'
import { evaluate } from '@/lib/costs/engine'
import {
  buildProfit,
  MAX_PROFIT_DAYS,
  type ProfitPeriod,
  profitSearch,
  resolveProfitPeriod,
} from '@/lib/costs/profit'
import {
  getCostCatalog,
  getMenuProducts,
  getSalesByDay,
  type SalesIssue,
} from '@/lib/costs/queries'
import type { SalesByDay } from '@/lib/costs/types'
import { addDays, daysBetween } from '@/lib/dates'
import { seesSalonNumbers } from '@/lib/pos/cash/blind'
import { requireTenantAccess } from '@/lib/tenant'
import { branchReadId, isAllBranches, isMultiBranch, viewedBranchLabel } from '@/lib/tex/branch'
import { realDay } from '@/lib/tex/tools/agenda/_words'
import { type TexToolContext, zodIssuesText } from '@/lib/tex/tools/types'
import { type SalesFacts, salesData } from './sales-words'
import { serviceToday } from './today'
import { connectorSchema, takeExtras } from './tool-schema'
import {
  branchField,
  type ConnectorCall,
  type ConnectorTool,
  errorResult,
  inBranch,
  READS,
  textResult,
  titleOf,
} from './tools'
import { viewedLink } from './url'

/**
 * Lo que se vendió entre dos días y lo que dejó: Resumen › Ganancia, para preguntarle. «¿Qué es lo que más sale este
 * mes?» se contesta en una lectura en vez de una por día.
 */

export const SALES_TOOL = 'ver_ventas_y_ganancia'

/** Sin decir desde cuándo: un mes, para que un día raro no cambie el ranking. */
const DEFAULT_DAYS = 30

const input = z.object({
  desde: realDay(
    `El primer día, yyyy-MM-dd. Sin nada, los últimos ${DEFAULT_DAYS} días.`,
  ).optional(),
  hasta: realDay('El último día, yyyy-MM-dd. Sin nada, hoy.').optional(),
  buscar: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe(
      'Solo un producto o una categoría, con una parte de su nombre: «quilmes», «hamburguesas». Dice cuántos salieron por día.',
    ),
  todos: z
    .boolean()
    .optional()
    .describe('Todos los productos que se vendieron, no solo los que más salen.'),
})

/** Los mismos que abren Resumen › Ganancia. Quién es socio lo termina de decidir `readSales`. */
export function offersSales(ctx: TexToolContext): boolean {
  return (
    ctx.role === 'owner' &&
    ctx.features.pos &&
    ctx.features.costs &&
    ctx.permissions.includes('costs')
  )
}

type Read<T> = { ok: true; value: T } | { ok: false; message: string }

function periodOf(asked: { desde?: string; hasta?: string }, today: string): Read<ProfitPeriod> {
  const to = asked.hasta && asked.hasta < today ? asked.hasta : today
  const from = asked.desde ?? addDays(to, -(DEFAULT_DAYS - 1))
  if (from > today) return { ok: false, message: 'Ese período todavía no llegó.' }
  if (from > to) return { ok: false, message: 'El primer día es posterior al último.' }
  if (daysBetween(from, to) >= MAX_PROFIT_DAYS) {
    return {
      ok: false,
      message: `Se miran hasta ${MAX_PROFIT_DAYS} días por vez: pedilo en partes.`,
    }
  }
  return { ok: true, value: resolveProfitPeriod({ desde: from, hasta: to }, today) }
}

const ISSUES: Readonly<Record<SalesIssue, string>> = {
  no_pos: 'Lo vendido sale del punto de venta, que en este bar está apagado.',
  forbidden: 'Cuánto se vendió lo ven los socios.',
  failed: 'No se pudo leer lo vendido. Puede ser algo del momento: probá de nuevo.',
}

/** Con la sucursal del contexto. Mirando todas, además cada una por separado. */
async function readSales(ctx: TexToolContext, period: ProfitPeriod): Promise<Read<SalesFacts>> {
  if (!seesSalonNumbers(await requireTenantAccess(ctx.slug))) {
    return {
      ok: false,
      message:
        'Cuánto se vendió y cuánto dejó lo ven los socios con acceso completo a Administración. Lo da un socio en Administración › Ajustes › Accesos.',
    }
  }
  const { tenantId, branch } = ctx
  const { from, to } = period
  const split = isAllBranches(branch) ? branch.branches : []
  const [catalog, menu, ...read] = await Promise.all([
    getCostCatalog(tenantId),
    getMenuProducts(tenantId, null),
    ...[branchReadId(branch), ...split.map(({ id }) => id)].map((id) =>
      getSalesByDay(tenantId, from, to, id),
    ),
  ])
  const failed = read.find((sales) => !sales.ok)
  if (failed && !failed.ok) return { ok: false, message: ISSUES[failed.issue] }

  const evaluation = evaluate(catalog)
  const [whole = { rows: [], discounts: [] }, ...each] = read.flatMap((sales) =>
    sales.ok ? [sales.sales] : [],
  )
  const report = (sales: SalesByDay) =>
    buildProfit({
      sales,
      menu,
      products: catalog.products,
      recipes: catalog.recipes,
      evaluation,
      from,
      to,
    })
  return {
    ok: true,
    value: {
      period,
      branch: viewedBranchLabel(branch),
      report: report(whole),
      sales: whole,
      branches: each.map((sales, index) => ({
        name: split[index]?.name ?? '',
        report: report(sales),
      })),
    },
  }
}

export function salesTool(ctx: TexToolContext, call: ConnectorCall): ConnectorTool[] {
  if (!offersSales(ctx)) return []
  const name = SALES_TOOL
  return [
    {
      name,
      title: titleOf(name),
      description:
        'Lo que vendió el salón entre dos días y lo que dejó: el total, la mercadería, la ganancia, cada día, cada sucursal y los productos que más salen, con el margen de cada uno. Usala para «¿qué es lo que más sale este mes?», «¿qué día se vendió más?», «¿cuánto estamos ganando?» o, con buscar, «¿cuántas pintas salieron el finde?».',
      schema: connectorSchema(
        input,
        isMultiBranch(ctx.branch) ? { sucursal: branchField(ctx) } : {},
      ),
      annotations: READS,
      run: async (args) => {
        const { input: own, extras } = takeExtras(args, ['sucursal', 'buscar'])
        const parsed = input.safeParse({ ...own, buscar: extras.buscar })
        if (!parsed.success) return errorResult(`Revisá los datos: ${zodIssuesText(parsed.error)}`)
        const period = periodOf(parsed.data, serviceToday())
        if (!period.ok) return errorResult(period.message)

        const { from, to, single } = period.value
        const path = `/${ctx.slug}/ganancia?${profitSearch(single ? { dia: from } : { desde: from, hasta: to })}`
        const read = await inBranch(extras.sucursal, ctx, async (branch) => ({
          facts: await readSales(branch, period.value),
          link: viewedLink(branch, call.origin, path),
        }))
        if (!read.ok) return errorResult(read.message)
        const { facts, link } = read.value
        if (!facts.ok) return errorResult(facts.message)
        const { buscar, todos } = parsed.data
        return textResult(
          JSON.stringify({
            ...salesData(facts.value, { search: buscar, all: todos }),
            ver_en: link,
          }),
        )
      },
    },
  ]
}
