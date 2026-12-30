import 'server-only'

import { z } from 'zod'
import { isMultiBranch } from '@/lib/tex/branch'
import { texScreenHref } from '@/lib/tex/screens'
import { realDay } from '@/lib/tex/tools/agenda/_words'
import { type TexToolContext, zodIssuesText } from '@/lib/tex/tools/types'
import { TODAY_CARD } from './cards/uris'
import { offersSales, SALES_TOOL } from './sales-tool'
import { readToday, serviceToday } from './today'
import { todayBoard, todayData } from './today-board'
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
import { panelTicketsUrl, viewedLink } from './url'

/**
 * «Hoy en el bar»: cómo va el día de un vistazo, en una pizarra. Es lo primero que pregunta un socio, y en el panel son
 * tres pantallas (En vivo, Operativo y el Resumen). Se puede abrir sola, sin pedírsela a Claude.
 */

export const TODAY_TOOL = 'hoy_en_el_bar'

const input = z.object({
  fecha: realDay('Un día anterior, yyyy-MM-dd. Sin nada, hoy.').optional(),
})

/** Ve las ventas del salón: los dueños de un bar con punto de venta (a cuáles, lo termina de decidir `readToday`). */
function mayAskSales(ctx: TexToolContext): boolean {
  return ctx.role === 'owner' && ctx.features.pos
}

function describe(ctx: TexToolContext): string {
  const longer = offersSales(ctx) ? ` Para varios días juntos está ${SALES_TOOL}.` : ''
  return mayAskSales(ctx)
    ? `Cómo va el día en el bar, en vivo: lo comandado y lo cobrado en el salón contra el mismo día de la semana anterior, las mesas abiertas, lo que más sale, los medios de pago, cada sucursal, las reservas, los eventos y lo cobrado en los últimos siete días. También un día que ya pasó. Usala para «¿cómo venimos hoy?», «¿cuánto vendimos ayer?» o «¿qué salió más el sábado?».${longer}`
    : 'Cómo viene el día en el bar: cuánta gente tiene reserva, cuántos llegaron, cuántos faltan y los eventos. También un día que ya pasó. Usala para «¿cómo viene hoy?».'
}

/** A quién se le ofrece: a quien ve las reservas o las ventas del salón. */
export function offersToday(ctx: TexToolContext): boolean {
  return ctx.permissions.includes('reservations') || mayAskSales(ctx)
}

export function todayTool(
  ctx: TexToolContext,
  call: ConnectorCall,
  cards: boolean,
): ConnectorTool[] {
  if (!offersToday(ctx)) return []
  const name = TODAY_TOOL
  return [
    {
      name,
      title: titleOf(name),
      description: describe(ctx),
      schema: connectorSchema(
        input,
        isMultiBranch(ctx.branch) ? { sucursal: branchField(ctx) } : {},
      ),
      annotations: READS,
      card: TODAY_CARD,
      entryPoint: true,
      run: async (args) => {
        const { input: own, extras } = takeExtras(args, ['sucursal'])
        const parsed = input.safeParse(own)
        if (!parsed.success) return errorResult(`Revisá los datos: ${zodIssuesText(parsed.error)}`)
        const day = parsed.data.fecha ?? serviceToday()
        if (day > serviceToday()) {
          return errorResult(
            'Ese día todavía no llegó: cómo viene se ve con ver_reservas y ver_eventos.',
          )
        }
        const read = await inBranch(extras.sucursal, ctx, async (branch) => {
          const facts = await readToday(branch, day, () => call.tickets.countWaiting())
          const screen = texScreenHref(
            ctx.slug,
            facts.live ? 'local.hoy' : 'operativo.tablero',
            // Hoy va sin fecha: abierto mañana, el link sigue siendo el de «hoy».
            day === facts.today ? {} : { fecha: day },
          )
          return { facts, link: screen.ok ? viewedLink(branch, call.origin, screen.href) : null }
        })
        if (!read.ok) return errorResult(read.message)

        const { facts, link } = read.value
        const text = textResult(
          JSON.stringify({ ...todayData(facts), ...(link ? { ver_en: link } : {}) }),
        )
        if (!cards) return text
        return {
          ...text,
          structuredContent: {
            hoy: todayBoard(facts),
            pedido: { ...parsed.data, ...extras },
            link,
            tiques: panelTicketsUrl(call.origin, call.slug),
          },
        }
      },
    },
  ]
}
