/**
 * El cierre de caja, en papel — PURO.
 *
 * La planilla que se imprime en la comandera al cerrar el turno, para verificar con el cajón adelante
 * y dejarla firmada. Sale del mismo resumen que muestra la pantalla (`buildShiftReport`): dice lo
 * mismo que se copia o se manda por WhatsApp, y abajo deja lugar para firmar.
 *
 * El formato definitivo lo van a pasar los dueños (16/11): cuando llegue, se cambia acá y solo acá.
 */
import { type ShiftReport, shiftPlace } from '@/lib/pos/cash/report'
import { dayLabel } from '@/lib/pos/cash/screen'
import { methodWords, type ShiftTakings, takingsNote } from '@/lib/pos/cash/takings'
import type { Shift } from '@/lib/pos/cash/types'
import { type PrintDoc, type PrintLine, p, ticketDateTime, ticketMoney } from './doc'

export type ShiftPrintContext = {
  barName: string
  timeZone: string
  /** Cuándo se imprime. */
  printedAt: string | number | Date
  /** Quién la imprime. */
  printedBy?: string | null
  /** Un turno de práctica: lo dice en una franja (sale por la misma comandera que lo de verdad). */
  practice?: boolean
}

const PRACTICE = 'Práctica · no es un cierre de verdad'

export function shiftDoc(report: ShiftReport, context: ShiftPrintContext): PrintDoc {
  const lines: PrintLine[] = []
  lines.push(p.center(context.barName, { size: 'lg', bold: true, upper: true }))
  lines.push(
    p.center(report.closed ? 'Cierre de caja' : 'Caja · turno abierto', {
      size: 'xl',
      upper: true,
    }),
  )
  lines.push(p.center(report.meta, { size: 'sm' }))
  if (context.practice) lines.push(p.banner(PRACTICE))
  lines.push(p.rule('double'))

  lines.push(p.center(ticketMoney(report.hero.cents), { size: 'xl' }))
  lines.push(p.center(report.hero.sentence, { size: 'sm' }))
  if (report.difference) {
    lines.push(p.space())
    // Si el arqueo no cuadra, va en negativo: es lo primero que tiene que ver quien controla.
    lines.push(
      report.difference.kind === 'exact'
        ? p.center(`Arqueo: ${report.difference.text}`, { bold: true, upper: true })
        : p.banner(`Arqueo: ${report.difference.text}`),
    )
  }

  for (const section of report.sections) {
    lines.push(p.rule('solid'))
    lines.push(p.text(section.title, { bold: true, upper: true }))
    for (const line of section.lines) {
      const strong = line.tone === 'strong' || line.tone === 'bad'
      if (line.value) lines.push(p.row(line.label, line.value, { bold: strong, dots: true }))
      else lines.push(p.text(line.label, { bold: strong }))
      if (line.detail) lines.push(p.text(line.detail, { size: 'sm', indent: true }))
    }
    if (section.foot) lines.push(p.text(section.foot, { size: 'sm' }))
  }

  if (report.note) {
    lines.push(p.rule('solid'))
    lines.push(p.text('Nota de quien cerró', { bold: true, upper: true, size: 'sm' }))
    lines.push(p.text(`«${report.note}»`))
  }

  lines.push(p.rule('double'))
  lines.push(p.blank('Contó'))
  lines.push(p.blank('Controló'))
  lines.push(p.space())
  const stamp = [
    `Impreso ${ticketDateTime(context.printedAt, context.timeZone)}`,
    context.printedBy ? `por ${context.printedBy}` : null,
  ]
    .filter(Boolean)
    .join(' ')
  lines.push(p.center(stamp, { size: 'sm' }))
  return { title: report.closed ? 'Cierre de caja' : 'Caja', lines }
}

/**
 * El ticket del cierre: sale solo por la comandera, lo cierre quien lo cierre.
 *
 * Arriba, lo que se cobró por cada medio de pago (28/12/2026: «debe mostrar cobros en distintos medios de pago,
 * actualmente muestra el conteo»): es lo que se compara con el posnet. Abajo, lo que se contó, lo que queda de cambio y
 * lo que se retira, que es lo que se firma. Cuánto tenía que haber y cómo dio el arqueo NO van en este papel: quien
 * cierra a ciegas no lo sabe, y lo ven los socios en el resumen.
 */
export function closeSlipDoc(
  input: {
    /** «Cerro, noche». */
    place: string
    /** «Jueves 12/11». */
    day: string
    closedBy: string | null
    closedAt: string | null
    /** Lo que entró por cada medio. `null` en un turno que no guardó sus números: el ticket sale sin esa parte. */
    takings: ShiftTakings | null
    countedCents: number
    leaveFloatCents: number
  },
  context: ShiftPrintContext,
): PrintDoc {
  const lines: PrintLine[] = []
  lines.push(p.center(context.barName, { size: 'lg', bold: true, upper: true }))
  lines.push(p.center('Cierre de caja', { size: 'xl', upper: true }))
  lines.push(p.center(input.place, { bold: true, upper: true }))
  lines.push(
    p.center(
      [
        input.day,
        input.closedAt ? `cerrado ${ticketDateTime(input.closedAt, context.timeZone)}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      { size: 'sm' },
    ),
  )
  // El nombre va en su renglón: junto con la fecha no entra en el ancho del rollo y se partía.
  if (input.closedBy) lines.push(p.center(`Cerró ${input.closedBy}`, { size: 'sm' }))
  if (context.practice) lines.push(p.banner(PRACTICE))
  lines.push(p.rule('double'))
  if (input.takings) {
    lines.push(...takingsLines(input.takings))
    lines.push(p.rule('solid'))
    lines.push(p.text('El cajón', { bold: true, upper: true }))
  }
  lines.push(p.row('Se contó', ticketMoney(input.countedCents), { bold: true, dots: true }))
  lines.push(p.row('Queda de cambio', ticketMoney(input.leaveFloatCents), { dots: true }))
  lines.push(
    p.row('Se retira', ticketMoney(Math.max(0, input.countedCents - input.leaveFloatCents)), {
      bold: true,
      dots: true,
    }),
  )
  lines.push(p.rule('double'))
  lines.push(p.blank('Contó'))
  lines.push(p.blank('Recibió'))
  lines.push(p.space())
  lines.push(
    p.center('El resumen completo lo ven los socios.', { size: 'sm' }),
    p.center(`Impreso ${ticketDateTime(context.printedAt, context.timeZone)}`, { size: 'sm' }),
  )
  return { title: 'Cierre de caja', lines }
}

/** Lo que se cobró por cada medio, con el total en grande. */
function takingsLines(takings: ShiftTakings): PrintLine[] {
  const lines: PrintLine[] = [p.text('Cobros por medio de pago', { bold: true, upper: true })]
  if (takings.methods.length === 0) {
    lines.push(p.text('No hubo cobros en este turno.'))
    return lines
  }
  for (const row of takings.methods) {
    const words = methodWords(row)
    lines.push(p.row(`${words.label} · ${words.count}`, ticketMoney(row.cents), { dots: true }))
  }
  lines.push(p.rule('dashed'))
  lines.push(p.row('Total cobrado', ticketMoney(takings.totalCents), { bold: true, size: 'lg' }))
  const note = takingsNote(takings, ticketMoney)
  if (note) lines.push(p.text(note, { size: 'sm' }))
  return lines
}

/** Lo que hace falta de un turno cerrado para su ticket. */
export type ClosedShift = Pick<
  Shift,
  'register' | 'label' | 'service_day' | 'closed_by_name' | 'closed_at'
> & { takings: ShiftTakings | null; countedCents: number; leaveFloatCents: number }

/**
 * El ticket de ese turno (`closeSlipDoc`). Es el ÚNICO papel del cierre que viaja por el canal de las comanderas, y ese
 * canal lo tienen abierto todas las pantallas del salón: desde el 28/12/2026 lleva lo cobrado por cada medio, porque lo
 * pidieron los socios, pero por ahí no va nunca cuánto tenía que haber en el cajón ni la diferencia. La nota del cierre
 * tampoco: es para los socios, y con una diferencia grande dice cuánto faltó. Lo arma igual la pantalla (para el cuadro
 * de imprimir) que el servidor (para la comandera).
 */
export function closedShiftSlip(
  shift: ClosedShift,
  context: ShiftPrintContext & { branchName: string; registersCount: number },
): PrintDoc {
  const day = dayLabel(shift.service_day, 'long')
  return closeSlipDoc(
    {
      place: shiftPlace(context.branchName, shift, context.registersCount),
      day: day.charAt(0).toUpperCase() + day.slice(1),
      closedBy: shift.closed_by_name,
      closedAt: shift.closed_at,
      takings: shift.takings,
      countedCents: shift.countedCents,
      leaveFloatCents: shift.leaveFloatCents,
    },
    context,
  )
}
