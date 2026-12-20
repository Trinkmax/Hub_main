'use client'

import { ChevronDown, CircleAlert, CircleCheck } from 'lucide-react'
import { useId, useState } from 'react'
import { balanceStatus, sumSides } from '@/lib/accounting/balance'
import { formatIsoDay } from '@/lib/dates'
import { formatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useBooks } from './accounting-provider'

/** Una línea del asiento. Compatible con `EntryPreviewLine` de `@/lib/accounting`. */
export type EntryPreviewLineData = {
  id: string
  accountCode: string
  accountName: string
  partyName?: string | null
  debitCents: number | null
  creditCents: number | null
  note?: string | null
}

/** Un asiento. Compatible con `EntryPreview` de `@/lib/accounting` (`toEntryPreview(bundle, ctx)`). */
export type EntryPreviewData = {
  /** Clave estable (`documentRef` del motor, o el id del asiento guardado). */
  documentRef: string
  description?: string | null
  /** `yyyy-MM-dd`. */
  date?: string | null
  lines: readonly EntryPreviewLineData[]
}

export type EntryPreviewProps = {
  /** Uno o más asientos (un bundle puede generar varios: compra + pago). */
  entries: readonly EntryPreviewData[]
  /**
   * Texto del botón cuando está plegado. Default «Ver asiento» (la palabra de la
   * contadora); en lo que carga el dueño va «Ver cómo queda en los libros».
   * Abierto, el botón dice «Ocultar» y lo que oculta («Ocultar cómo queda en los libros»).
   */
  label?: string
  /** Desplegado de entrada (compu, asiento manual). Default `false`: plata primero. */
  defaultOpen?: boolean
  /** Sin botón: siempre desplegado (detalle de un comprobante ya guardado). */
  alwaysOpen?: boolean
  /** Lo que se ve si todavía no se puede armar. Default: sale de `label`. */
  emptyText?: string
  className?: string
}

const NUMBER = { currency: false } as const
const DEFAULT_LABEL = 'Ver asiento'

/** «Ver cómo queda en los libros» → «Completá lo que falta para ver cómo queda en los libros.» */
function defaultEmptyText(label: string): string {
  if (label === DEFAULT_LABEL || !label.startsWith('Ver ')) {
    return 'Completá los importes para ver el asiento.'
  }
  return `Completá lo que falta para ver ${label.slice(4)}.`
}

/**
 * El asiento de lo que se está cargando, solo en un bar que lleva la contabilidad en el sistema (interruptor
 * `books`). Sin ella no se dibuja en ninguna carga: los asientos se hacen igual, por atrás.
 */
export function EntryPreview(props: EntryPreviewProps) {
  return useBooks() ? <EntryPreviewPanel {...props} /> : null
}

/**
 * «Ver asiento»: Cuenta · Debe · Haber, con el sello «Cuadra» o «No cuadra ·
 * diferencia $ X» siempre a la vista. El sello vive en un `role="status"`
 * estable que solo cambia de texto al pasar de cuadra a no cuadra (no habla en
 * cada tecla); la diferencia va aparte, sin anunciar. Las sumas son en BigInt
 * (`sumSides`): lo que se ve es lo que la base va a aceptar.
 *
 * Mientras no hay asiento que mostrar, el sello dice «Falta algo» (y no «Sin
 * importes»: muchas veces el importe ya está y lo que falta es otra cosa, como
 * el número de la factura). Qué falta lo dice `emptyText`.
 */
function EntryPreviewPanel({
  entries,
  label = DEFAULT_LABEL,
  defaultOpen = false,
  alwaysOpen = false,
  emptyText = defaultEmptyText(label),
  className,
}: EntryPreviewProps) {
  const [open, setOpen] = useState(defaultOpen)
  const panelId = useId()
  const expanded = alwaysOpen || open

  // Cada asiento tiene que cuadrar solo: dos descuadres opuestos no se compensan.
  const perEntry = entries.map((e) => ({
    diff: sumSides(e.lines).diff,
    status: balanceStatus(e.lines),
  }))
  const status = perEntry.some((p) => p.status === 'unbalanced')
    ? 'unbalanced'
    : perEntry.some((p) => p.status === 'balanced')
      ? 'balanced'
      : 'empty'
  const unbalanced = perEntry.reduce((acc, p) => acc + (p.diff < 0n ? -p.diff : p.diff), 0n)

  return (
    <section
      aria-label="Asiento contable"
      className={cn('card-hairline rounded-xl border border-border/70 bg-card', className)}
    >
      {/* En un renglón: el rótulo se corta antes de que el sello caiga solo a un segundo renglón
          (a 390 px «Ver cómo queda en los libros» y el sello entran justo). El único sello largo
          es «No cuadra · diferencia $ X»: ese sí puede bajar. */}
      <div
        className={cn(
          'flex min-h-11 items-center justify-between gap-x-3 gap-y-1.5 px-4 py-2',
          status === 'unbalanced' && 'flex-wrap',
        )}
      >
        {alwaysOpen ? (
          <h3 className="font-display text-sm font-semibold tracking-tight">Asiento</h3>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            className="-ml-2 inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-sm font-medium text-foreground outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--duration-fast)]',
                !open && '-rotate-90',
              )}
            />
            {/* Abierto conserva el nombre: «Ver cómo queda en los libros» → «Ocultar cómo queda
                en los libros». Un «Ocultar» solo no decía qué se oculta. */}
            <span className="truncate">{open ? hideLabel(label) : label}</span>
          </button>
        )}
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium',
            status === 'balanced' && 'border-success/30 bg-success/10 text-success',
            status === 'unbalanced' && 'border-destructive/30 bg-destructive/10 text-destructive',
            status === 'empty' && 'border-border bg-secondary/50 text-muted-foreground',
          )}
        >
          {status === 'balanced' ? (
            <CircleCheck aria-hidden="true" className="size-3.5" />
          ) : status === 'unbalanced' ? (
            <CircleAlert aria-hidden="true" className="size-3.5" />
          ) : null}
          {/* Región estable: su texto cambia solo cuando cambia el estado. */}
          <span role="status" aria-live="polite">
            {status === 'balanced'
              ? 'Cuadra'
              : status === 'unbalanced'
                ? 'No cuadra'
                : 'Falta algo'}
          </span>
          {status === 'unbalanced' ? (
            <span className="tabular-nums">· diferencia {formatCents(unbalanced)}</span>
          ) : null}
        </span>
      </div>

      <div id={panelId} hidden={!expanded} className="border-t border-border/60">
        {status === 'empty' ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          entries.map((entry) => (
            <EntryTable key={entry.documentRef} entry={entry} multiple={entries.length > 1} />
          ))
        )}
      </div>
    </section>
  )
}

function EntryTable({ entry, multiple }: { entry: EntryPreviewData; multiple: boolean }) {
  const sums = sumSides(entry.lines)
  // Como en el libro diario: primero el Debe, después el Haber (con sangría y «a»).
  const debits = entry.lines.filter((l) => (l.debitCents ?? 0) !== 0)
  const credits = entry.lines.filter((l) => (l.debitCents ?? 0) === 0 && (l.creditCents ?? 0) !== 0)
  const caption = [entry.description, entry.date ? formatIsoDay(entry.date) : null]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className={cn(multiple && 'border-b border-border/60 last:border-b-0')}>
      {multiple && caption ? (
        <p className="px-3 pt-3 text-xs font-medium text-muted-foreground sm:px-4">{caption}</p>
      ) : null}
      <table className="w-full text-sm">
        <caption className="sr-only">{caption || 'Asiento'}</caption>
        <thead className="text-left text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 pt-3 pb-1.5 font-semibold sm:px-4">
              Cuenta
            </th>
            <th scope="col" className="w-24 px-2 pt-3 pb-1.5 text-right font-semibold sm:w-32">
              Debe
            </th>
            <th
              scope="col"
              className="w-24 pt-3 pr-3 pb-1.5 pl-2 text-right font-semibold sm:w-32 sm:px-4"
            >
              Haber
            </th>
          </tr>
        </thead>
        <tbody>
          {[...debits, ...credits].map((line) => {
            const isCredit = (line.debitCents ?? 0) === 0
            return (
              <tr key={line.id} className="align-top">
                <td className={cn('px-3 py-1.5 sm:px-4', isCredit && 'pl-6 sm:pl-8')}>
                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                    {isCredit ? <span className="text-muted-foreground">a</span> : null}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {line.accountCode}
                    </span>
                    <span>{line.accountName}</span>
                  </span>
                  {line.partyName || line.note ? (
                    <span className="block text-xs text-muted-foreground">
                      {[line.partyName, line.note].filter(Boolean).join(' · ')}
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">
                  {isCredit ? '' : formatCents(line.debitCents, NUMBER)}
                  {isCredit ? null : <span className="sr-only"> en el Debe</span>}
                </td>
                <td className="py-1.5 pr-3 pl-2 text-right tabular-nums whitespace-nowrap sm:px-4">
                  {isCredit ? formatCents(line.creditCents, NUMBER) : ''}
                  {isCredit ? <span className="sr-only"> en el Haber</span> : null}
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot className="font-semibold">
          <tr className="border-t border-border/80">
            <td className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              {sums.diff === 0n ? 'Debe = Haber' : 'Totales'}
            </td>
            <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
              {formatCents(sums.debit, NUMBER)}
            </td>
            <td className="py-2 pr-3 pl-2 text-right tabular-nums whitespace-nowrap sm:px-4">
              {formatCents(sums.credit, NUMBER)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** «Ver asiento» → «Ocultar asiento»; un rótulo que no empieza con «Ver» queda en «Ocultar». */
function hideLabel(label: string): string {
  return label.startsWith('Ver ') ? `Ocultar ${label.slice(4)}` : 'Ocultar'
}
