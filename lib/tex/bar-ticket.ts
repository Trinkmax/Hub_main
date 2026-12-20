import { BOOKS_ONLY_WARNINGS } from '@/lib/accounting/books'
import type { TexTicket } from './protocol'

const QUIET: ReadonlySet<string> = new Set(BOOKS_ONLY_WARNINGS)

/**
 * El tique como se ve en este bar. Sin contabilidad en el sistema (interruptor `books`) no lleva el asiento, ni los
 * avisos que solo le sirven a una contadora: los mismos que el formulario ya no pregunta (`quietWarnings`). Es un
 * solo lugar, por donde pasan todos los tiques, para que ninguna herramienta nueva se lo olvide. Puro.
 */
export function ticketForBar<T extends Pick<TexTicket, 'entry' | 'warnings'>>(
  ticket: T,
  books: boolean,
): T {
  if (books) return ticket
  return {
    ...ticket,
    entry: [],
    warnings: ticket.warnings.filter((warning) => !QUIET.has(warning.key)),
  }
}
