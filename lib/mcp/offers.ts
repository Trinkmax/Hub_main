import 'server-only'

import { texToolsFor } from '@/lib/tex/registry'
import type { TexToolContext } from '@/lib/tex/tools/types'
import { offersSales, SALES_TOOL } from './sales-tool'
import { offersToday, TODAY_TOOL } from './today-tool'

/** Las herramientas que tiene esta persona, por nombre: de acá salen las preguntas de ejemplo y la guía de Claude. */
export function offeredTools(ctx: TexToolContext): ReadonlySet<string> {
  return new Set([
    ...(offersToday(ctx) ? [TODAY_TOOL] : []),
    ...(offersSales(ctx) ? [SALES_TOOL] : []),
    ...texToolsFor(ctx).map((tool) => tool.name),
  ])
}
