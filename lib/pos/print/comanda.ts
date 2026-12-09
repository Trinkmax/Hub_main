/**
 * La comanda de cocina en papel — PURO.
 *
 * Sale de la misma comanda que muestra la tele (`KitchenCard`): una tanda de una mesa, con los
 * productos iguales juntos («x2 Cheese Burger») y debajo cómo va cada uno. Arriba, lo que el mozo
 * busca con la vista: el número de mesa, enorme. Los avisos de salud van en negativo.
 */
import { type CardLine, cardName, type KitchenCard, PLAIN_VARIANT } from '@/lib/pos/kitchen/cards'
import { type PrintDoc, type PrintLine, p, ticketTime } from './doc'

export type ComandaContext = {
  /** «Cerro», «Alta Córdoba». */
  branch: string
  timeZone: string
  /** Qué estaciones imprime esta comandera, para el encabezado («PLANCHA»). `null` = todo. */
  stationLabel: string | null
  /** Es una copia pedida a mano, no la primera impresión. */
  reprint?: boolean
}

function marksOf(modifiers: readonly string[], notes: string | null): string[] {
  return [...modifiers, ...(notes ? [`«${notes}»`] : [])]
}

function itemLine(line: CardLine): PrintLine {
  return {
    kind: 'item',
    qty: `x${line.quantity}`,
    name: line.name,
    marks: marksOf(line.modifiers, line.notes),
    variants: line.variants.map((variant) => {
      const marks = marksOf(variant.modifiers, variant.notes)
      return { qty: `x${variant.quantity}`, marks: marks.length > 0 ? marks : [PLAIN_VARIANT] }
    }),
    done: line.status === 'served',
  }
}

/** El sector de la mesa, si no lo dice ya el título (una mesa que se llama como su sector). */
function sectorOf(card: KitchenCard): string | null {
  const sector = card.counter ? null : card.sector?.trim()
  if (!sector) return null
  return sector.toLocaleLowerCase('es-AR') === card.title.trim().toLocaleLowerCase('es-AR')
    ? null
    : sector
}

/**
 * El tique de cada comanda (pedido de Nacho, 27/11/2026): «debe tener el logo de HUB y ser bien
 * vistosa la info, solo lo necesario, porque es para que el mozo identifique a qué mesa pertenece el
 * pedido». Va con el plato: de arriba a abajo, el logo, de qué estación sale, la MESA enorme con su
 * sector debajo (pedido del 09/12/2026: «el SECTOR, patio, terraza…, además del número de mesa»), quién
 * la atiende y qué es. Los avisos de salud siguen en negativo: eso no se puede perder.
 */
export function comandaDoc(card: KitchenCard, context: ComandaContext): PrintDoc {
  const lines: PrintLine[] = [{ kind: 'logo' }]
  if (context.stationLabel) lines.push(p.banner(context.stationLabel))
  if (context.reprint) lines.push(p.center('Reimpresión', { size: 'sm', bold: true, upper: true }))

  const numbered = card.titleFit !== 'small'
  // El número de una venta de mostrador no es de una mesa: se dice arriba, para que no salga a buscarla.
  const caption = card.counter ? 'Mostrador' : 'Mesa'
  lines.push({ kind: 'hero', caption: numbered ? caption : null, text: card.title })
  // A dónde lleva el plato el mozo: grande, en mayúsculas y pegado al número («MESA 52 · PATIO»).
  const sector = sectorOf(card)
  if (sector) lines.push(p.center(sector, { size: 'xl', bold: true, upper: true }))
  if (card.counter && numbered && card.alias) {
    lines.push(p.center(card.alias, { size: 'xl', bold: true }))
  }
  // En el mostrador no la lleva nadie: la buscan por el número.
  if (card.waiter && !card.counter) {
    lines.push(p.center(`Mozo: ${card.waiter}`, { size: 'lg', bold: true }))
  }

  const meta = [
    ticketTime(card.firedAt, context.timeZone),
    card.course > 1 ? `Tanda ${card.course}` : null,
    // El nombre de la mesa ayuda cuando hay mesas juntas; sin número, ya es el título (y el del mostrador va grande).
    numbered && !card.counter ? card.alias : null,
  ].filter((part): part is string => Boolean(part))
  lines.push(p.center(meta.join(' · '), { bold: true }))
  if (card.event) lines.push(p.center(card.event, { bold: true, upper: true }))

  if (card.isPractice) lines.push(p.banner('Práctica · no cocinar'))
  const critical = card.alerts.filter((alert) => alert.critical)
  const diet = card.alerts.filter((alert) => !alert.critical)
  if (critical.length > 0) lines.push(p.banner(critical.map((alert) => alert.label).join(' · ')))
  if (diet.length > 0) {
    lines.push(p.center(diet.map((alert) => alert.label).join(' · '), { bold: true, upper: true }))
  }

  lines.push(p.rule('double'))
  for (const group of card.groups) {
    for (const line of group.lines) lines.push(itemLine(line))
  }
  lines.push(p.rule('solid'))
  return { title: `Comanda ${cardName(card)}`, lines }
}
