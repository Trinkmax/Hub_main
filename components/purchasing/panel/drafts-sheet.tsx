'use client'

import { Check, Loader2, RotateCcw, X } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { QtyStepper } from '@/components/purchasing/qty-stepper'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { effectiveDeliveryDate, relativeDayLabel } from '@/lib/purchasing/dates'
import {
  addDraftLine,
  moveDraftLine,
  saveDraftPacks,
  setItemSupplier,
} from '@/lib/purchasing/draft-actions'
import {
  type DraftGroup,
  type DraftRow,
  draftGroups,
  hayText,
  okProblem,
} from '@/lib/purchasing/draft-groups'
import { skipOrder } from '@/lib/purchasing/order-actions'
import type { PurItem, PurOrder, PurSupplier, PurZone } from '@/lib/purchasing/types'
import { formatQty, packsText, parseQty } from '@/lib/purchasing/units'
import { cn } from '@/lib/utils'
import { ItemPicker } from './item-picker'
import { type EventRow, OrderOkDialog } from './order-ok-dialog'
import { SupplierSelect } from './supplier-select'

/** Las columnas, iguales en el encabezado y en cada renglón: así queda todo alineado. */
const COLUMNS =
  'md:grid-cols-[minmax(0,1fr)_4.25rem_3.75rem_3.75rem_4.25rem_10rem_10rem] md:gap-x-3'

/** Cuánto se espera después del último toque para guardar. */
const SAVE_AFTER_MS = 700
const LOST = 'Se cortó la conexión: lo último no se guardó. Probá de nuevo.'

type PackEdit = { value: number | null; state: 'dirty' | 'sending' | 'saved' }
type MoveEdit = { to: string | null; settled: boolean }

/**
 * La planilla de «Para revisar y mandar» (pedido de Tomás, 02/12/2026): todos los productos de una sucursal, uno por
 * renglón y ordenados por proveedor. Se corrige cuánto pedir y a quién, se guarda solo, y con el OK de cada proveedor
 * aparece su pedido entero para mandárselo. Al cambiarle el proveedor, el renglón se va con los de ese proveedor.
 */
export function DraftsSheet({
  slug,
  today,
  branchId,
  label,
  orders,
  suppliers,
  items,
  zones,
  senderName,
  deliverTo,
  eventRows,
}: {
  slug: string
  today: string
  /** De qué sucursal son los pedidos: lo que se suma va a esa. */
  branchId: string | null
  /** Para lectores de pantalla: «Pedidos para revisar de Alta Córdoba». */
  label: string
  orders: readonly PurOrder[]
  suppliers: readonly PurSupplier[]
  items: readonly PurItem[]
  zones: readonly PurZone[]
  senderName: string
  deliverTo: string | null
  /** Los eventos que lleva cada pedido, con su plazo (por id del pedido). */
  eventRows: Readonly<Record<string, EventRow[]>>
}) {
  const still = useReducedMotion()
  const [packs, setPacks] = useState<ReadonlyMap<string, PackEdit>>(() => new Map())
  const [moves, setMoves] = useState<ReadonlyMap<string, MoveEdit>>(() => new Map())
  const [busy, setBusy] = useState(0)
  const [saved, setSaved] = useState(false)
  const [approving, setApproving] = useState<string | null>(null)
  const [skipping, setSkipping] = useState<DraftGroup | null>(null)

  // Llegó lo que quedó guardado: lo que ya está en la base deja de ir encima.
  const [seen, setSeen] = useState(orders)
  if (orders !== seen) {
    setSeen(orders)
    if ([...packs.values()].some((edit) => edit.state === 'saved')) {
      setPacks(new Map([...packs].filter(([, edit]) => edit.state !== 'saved')))
    }
    if ([...moves.values()].some((move) => move.settled)) {
      setMoves(new Map([...moves].filter(([, move]) => !move.settled)))
    }
  }

  const groups = useMemo(
    () =>
      draftGroups({
        orders,
        suppliers,
        items,
        zones,
        touched: {
          packs: new Map([...packs].map(([id, edit]) => [id, edit.value])),
          moves: new Map([...moves].map(([id, move]) => [id, move.to])),
        },
      }),
    [orders, suppliers, items, zones, packs, moves],
  )
  const inUse = useMemo(
    () => new Set(groups.flatMap((group) => (group.supplier ? [group.supplier.id] : []))),
    [groups],
  )

  // ── Las cantidades se guardan solas ──────────────────────────────────────
  const packsRef = useRef(packs)
  packsRef.current = packs
  const flush = useCallback(async () => {
    const sending = [...packsRef.current].filter(([, edit]) => edit.state === 'dirty')
    if (sending.length === 0) return
    const mark = (next: (edit: PackEdit, sent: number | null) => PackEdit | null) =>
      setPacks((current) => {
        const out = new Map(current)
        for (const [id, edit] of sending) {
          const now = out.get(id)
          if (!now) continue
          const after = next(now, edit.value)
          if (after) out.set(id, after)
          else out.delete(id)
        }
        return out
      })
    mark((edit) => ({ ...edit, state: 'sending' }))
    setBusy((count) => count + 1)
    let res: Awaited<ReturnType<typeof saveDraftPacks>>
    try {
      res = await saveDraftPacks({
        slug,
        lines: sending.map(([id, edit]) => ({ id, packs: edit.value })),
      })
    } catch {
      res = { ok: false, message: LOST }
    }
    setBusy((count) => count - 1)
    if (!res.ok) {
      // Vuelve a lo que hay guardado; lo que se tocó mientras tanto queda.
      mark((edit, sent) => (edit.value === sent ? null : { ...edit, state: 'dirty' }))
      toast.error(res.message)
      return
    }
    mark((edit, sent) => ({ ...edit, state: edit.value === sent ? 'saved' : 'dirty' }))
    setSaved(true)
  }, [slug])

  useEffect(() => {
    if (![...packs.values()].some((edit) => edit.state === 'dirty')) return
    const timer = setTimeout(() => void flush(), SAVE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [packs, flush])
  useEffect(() => {
    // Si se va de la pantalla con algo recién escrito, no se pierde.
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      void flush()
    }
  }, [flush])

  const setRowPacks = useCallback((row: DraftRow, value: number | null) => {
    if (row.packs === value) return
    setPacks((current) => new Map(current).set(row.line.id, { value, state: 'dirty' }))
  }, [])

  // ── A quién se le pide ───────────────────────────────────────────────────
  const move = useCallback(
    async (row: DraftRow, to: string | null, opts: { remember: boolean; undo?: boolean }) => {
      const from = row.supplierId
      const name = suppliers.find((supplier) => supplier.id === to)?.name ?? 'Sin proveedor'
      const edit = packsRef.current.get(row.line.id)
      setMoves((current) => new Map(current).set(row.line.id, { to, settled: false }))
      setBusy((count) => count + 1)
      let res: Awaited<ReturnType<typeof moveDraftLine>>
      try {
        res = await moveDraftLine({
          slug,
          lineId: row.line.id,
          supplierId: to,
          remember: opts.remember,
          ...(edit && edit.state !== 'saved' ? { packs: edit.value } : {}),
        })
      } catch {
        res = { ok: false, message: LOST }
      }
      setBusy((count) => count - 1)
      if (!res.ok) {
        setMoves((current) => new Map([...current].filter(([id]) => id !== row.line.id)))
        toast.error(`${row.line.name}: ${res.message}`)
        return
      }
      setMoves((current) => new Map(current).set(row.line.id, { to, settled: true }))
      setSaved(true)
      if (opts.undo) return
      const { itemId } = row.line
      const isUsual = to !== null && to === row.usualSupplierId
      toast(`${row.line.name} pasó a ${name}`, {
        description: res.merged
          ? 'Ya le estabas pidiendo: se sumó la cantidad.'
          : opts.remember
            ? 'Queda con ese proveedor de ahora en más.'
            : isUsual
              ? 'El de siempre.'
              : 'Solo por esta vez.',
        duration: 8_000,
        ...(res.merged
          ? {}
          : {
              action: {
                label: 'Deshacer',
                onClick: () =>
                  void move({ ...row, supplierId: to }, from, {
                    remember: opts.remember,
                    undo: true,
                  }),
              },
            }),
        ...(opts.remember || isUsual || !itemId || !to
          ? {}
          : {
              cancel: {
                label: 'Que quede siempre',
                onClick: () =>
                  void setItemSupplier({ slug, itemId, supplierId: to }).then((result) =>
                    result.ok
                      ? toast.success(`${row.line.name}: de ahora en más, a ${name}.`)
                      : toast.error(result.message),
                  ),
              },
            }),
      })
    },
    [slug, suppliers],
  )
  const onSupplier = useCallback(
    (row: DraftRow, to: string) =>
      // Al que no tenía proveedor se le elige uno para siempre; al que tenía, solo por esta vez.
      void move(row, to, { remember: row.usualSupplierId === null }),
    [move],
  )

  const okGroup = approving ? (groups.find((group) => group.key === approving) ?? null) : null
  // Recién mandado, el pedido sale de la planilla: el diálogo se queda con lo que mostró.
  const okShown = useRef<DraftGroup | null>(null)
  if (okGroup) okShown.current = okGroup
  const dialogGroup = approving ? (okGroup ?? okShown.current) : null

  return (
    <div className="space-y-2">
      {/* Es una tabla de verdad; el `grid` de cada renglón es para que en el celular se acomode en dos líneas. */}
      <div className="overflow-clip rounded-2xl border border-border/70 bg-card shadow-xs">
        <table className="block" aria-label={label}>
          <thead className="hidden md:sticky md:top-14 md:z-10 md:block">
            <tr
              className={cn(
                'grid items-center border-b border-border/70 bg-card px-4 py-2.5 text-xs font-semibold text-muted-foreground',
                COLUMNS,
              )}
            >
              <th className="text-left font-semibold">Producto</th>
              <th className="text-right font-semibold">Hay</th>
              <th className="text-right font-semibold">Objetivo</th>
              <th className="text-right font-semibold">Eventos</th>
              <th className="text-right font-semibold">En camino</th>
              <th className="pl-3 text-left font-semibold">A pedir</th>
              <th className="text-left font-semibold">Proveedor</th>
            </tr>
          </thead>

          <LayoutGroup id={`planilla-${branchId ?? 'bar'}`}>
            {groups.map((group) => (
              <tbody key={group.key} className="block">
                <GroupHeader
                  group={group}
                  today={today}
                  events={group.order ? (eventRows[group.order.id] ?? []) : []}
                  onOk={() => {
                    const problem = okProblem(group)
                    if (problem) {
                      toast.error(problem)
                      return
                    }
                    // Lo recién escrito se guarda ya, para que no llegue después de mandarlo.
                    void flush()
                    setApproving(group.key)
                  }}
                  onSkip={() => setSkipping(group)}
                />
                {group.rows.map((row) => (
                  <motion.tr
                    key={row.line.id}
                    layout={still ? false : 'position'}
                    layoutId={still ? undefined : row.line.id}
                    layoutDependency={row.supplierId}
                    transition={{ type: 'spring', stiffness: 420, damping: 38, mass: 0.8 }}
                    className={cn(
                      'relative grid grid-cols-[9rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-t border-border/50 bg-card px-4 py-2.5 md:items-center',
                      row.moving && 'z-10 shadow-md',
                      COLUMNS,
                    )}
                  >
                    <RowCells
                      slug={slug}
                      today={today}
                      row={row}
                      supplier={group.supplier}
                      suppliers={suppliers}
                      inUse={inUse}
                      onPacks={setRowPacks}
                      onSupplier={onSupplier}
                    />
                  </motion.tr>
                ))}
              </tbody>
            ))}
          </LayoutGroup>
        </table>

        <AddRow
          slug={slug}
          branchId={branchId}
          items={items}
          suppliers={suppliers}
          used={groups.flatMap((group) => group.rows.map((row) => row.line.itemId))}
        />
      </div>

      <p className="px-1 text-right text-xs text-muted-foreground" aria-live="polite">
        {busy > 0 ? 'Guardando…' : saved ? 'Guardado' : 'Se guarda solo'}
      </p>

      {dialogGroup?.order && dialogGroup.supplier ? (
        <OrderOkDialog
          key={dialogGroup.key}
          slug={slug}
          today={today}
          order={dialogGroup.order}
          supplier={dialogGroup.supplier}
          rows={dialogGroup.rows}
          senderName={senderName}
          deliverTo={deliverTo}
          {...deadlinesOf(dialogGroup, eventRows[dialogGroup.order.id] ?? [], today)}
          onSent={() => {
            // Ya viajó con el pedido: que no se vuelva a guardar suelto.
            const gone = new Set(dialogGroup.rows.map((row) => row.line.id))
            setPacks((current) => new Map([...current].filter(([id]) => !gone.has(id))))
          }}
          onClose={() => {
            setApproving(null)
            okShown.current = null
          }}
        />
      ) : null}
      {skipping ? (
        <SkipDialog slug={slug} group={skipping} onClose={() => setSkipping(null)} />
      ) : null}
    </div>
  )
}

/** Con la entrega de este pedido: ¿llega tarde para algún evento? ¿Hay que mandarlo hoy? */
function deadlinesOf(
  group: DraftGroup,
  events: readonly EventRow[],
  today: string,
): { expected: string | null; lateFor: EventRow[]; sendToday: EventRow[] } {
  const expected = effectiveDeliveryDate(group.order?.expectedDate ?? null, group.supplier, today)
  const lateFor = events.filter((e) => expected != null && expected > e.row.mustArriveBy)
  const sendToday = events.filter(
    (e) => !lateFor.includes(e) && e.row.orderBy != null && e.row.orderBy <= today,
  )
  return { expected, lateFor, sendToday }
}

const names = (events: readonly EventRow[]) => events.map((e) => e.event.event.name).join(', ')

/** El renglón de cada proveedor: cuánto lleva, cuándo entrega y su OK. */
function GroupHeader({
  group,
  today,
  events,
  onOk,
  onSkip,
}: {
  group: DraftGroup
  today: string
  events: readonly EventRow[]
  onOk: () => void
  onSkip: () => void
}) {
  const { supplier, rows } = group
  const { expected, lateFor, sendToday } = deadlinesOf(group, events, today)
  const asked = rows.filter((row) => row.packs !== 0).length
  // Con un renglón todavía viajando, el pedido guardado no es el que se ve.
  const settling = group.order === null || rows.some((row) => row.moving)
  return (
    <tr
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/70 px-4 py-2.5',
        supplier ? 'bg-(--cream-tint)' : 'bg-warning/12',
      )}
    >
      <th scope="rowgroup" className="min-w-0 flex-1 basis-56 text-left font-normal">
        <p className="truncate font-semibold">{supplier?.name ?? 'Sin proveedor'}</p>
        <p className="text-xs text-muted-foreground">
          {supplier ? (
            <>
              {asked} {asked === 1 ? 'producto' : 'productos'}
              {expected
                ? ` · entrega ${relativeDayLabel(expected, today)}`
                : ' · sin día de entrega'}
              {supplier.whatsapp ? '' : ' · sin WhatsApp'}
            </>
          ) : (
            'Elegile uno a cada producto: queda para las próximas.'
          )}
        </p>
        {lateFor.length ? (
          <p className="text-xs font-semibold text-destructive">
            Llega tarde para {names(lateFor)}
          </p>
        ) : sendToday.length ? (
          <p className="text-xs font-semibold text-warning-text">
            Mandalo hoy: lleva lo de {names(sendToday)}
          </p>
        ) : null}
      </th>
      {group.order ? (
        <td className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={onSkip}
            disabled={settling}
          >
            Hoy no pido
          </Button>
          {supplier ? (
            <Button type="button" size="sm" onClick={onOk} disabled={settling}>
              {settling ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <Check className="size-4" aria-hidden />
              )}
              Dar el OK
            </Button>
          ) : null}
        </td>
      ) : (
        <td>
          <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
        </td>
      )}
    </tr>
  )
}

/** Las columnas del medio, en un renglón: lo que entra en un celular. */
function phoneFacts(line: DraftRow['line']): string {
  const counted =
    line.countState === 'enough'
      ? 'Alcanza'
      : line.countState != null
        ? `Hay ${hayText(line)}`
        : line.addedByHand
          ? null
          : 'No se contó'
  return [
    counted,
    line.targetQty != null ? `objetivo ${formatQty(line.targetQty)}` : null,
    line.eventQty > 0 ? `eventos +${formatQty(line.eventQty)}` : null,
    line.inTransitQty > 0 ? `en camino ${formatQty(line.inTransitQty)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Un producto: lo que hay, lo que hace falta, cuánto se pide y a quién. */
function RowCells({
  slug,
  today,
  row,
  supplier,
  suppliers,
  inUse,
  onPacks,
  onSupplier,
}: {
  slug: string
  today: string
  row: DraftRow
  supplier: PurSupplier | null
  suppliers: readonly PurSupplier[]
  inUse: ReadonlySet<string>
  onPacks: (row: DraftRow, value: number | null) => void
  onSupplier: (row: DraftRow, supplierId: string) => void
}) {
  const { line, packs, zone } = row
  const out = packs === 0
  const usual =
    row.usualSupplierId && row.usualSupplierId !== row.supplierId
      ? (suppliers.find((item) => item.id === row.usualSupplierId)?.name ?? null)
      : null
  const changed = line.suggestedPacks != null && packs != null && packs !== line.suggestedPacks
  const hay = hayText(line)
  return (
    <>
      <td className="col-span-2 min-w-0 md:col-span-1">
        <div className="flex items-start justify-between gap-2">
          <p
            className={cn(
              'min-w-0 font-medium leading-snug text-pretty',
              out && 'text-muted-foreground line-through',
            )}
          >
            {line.name}
          </p>
          <SkipRow row={row} out={out} onPacks={onPacks} className="-my-1 md:hidden" />
        </div>
        {zone || line.addedByHand || line.eventNames.length ? (
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pt-0.5 text-xs text-muted-foreground">
            {zone ?? (line.addedByHand ? 'Agregado a mano' : null)}
            {line.eventNames.map((event) => (
              <span
                key={event}
                className="rounded-md bg-pur-event-soft px-1.5 py-px text-[0.7rem] font-semibold text-pur-event"
              >
                {event}
              </span>
            ))}
          </p>
        ) : null}
        <p className="mt-1 text-xs text-muted-foreground md:hidden">{phoneFacts(line)}</p>
      </td>
      <td
        className={cn(
          'hidden text-right text-sm leading-tight tabular-nums md:block',
          line.countState === 'none' && 'font-semibold text-destructive',
          line.countState == null && 'text-xs text-muted-foreground',
        )}
      >
        {hay}
      </td>
      <td className="hidden text-right text-sm tabular-nums md:block">
        {formatQty(line.targetQty)}
      </td>
      <td
        className={cn(
          'hidden text-right text-sm tabular-nums md:block',
          line.eventQty > 0 ? 'font-semibold text-pur-event' : 'text-muted-foreground',
        )}
      >
        {line.eventQty > 0 ? `+${formatQty(line.eventQty)}` : '–'}
      </td>
      <td
        className={cn(
          'hidden text-right text-sm tabular-nums md:block',
          line.inTransitQty > 0 ? '' : 'text-muted-foreground',
        )}
      >
        {line.inTransitQty > 0 ? formatQty(line.inTransitQty) : '–'}
      </td>

      <td className="md:pl-3">
        <span className="flex items-center gap-0.5">
          <QtyStepper
            size="xs"
            value={packs}
            missing={packs == null}
            placeholder="¿?"
            label={`Cuánto pedir de ${line.name}`}
            onChange={(value) => onPacks(row, value)}
          />
          <SkipRow row={row} out={out} onPacks={onPacks} className="hidden md:grid" />
        </span>
        <span
          className={cn(
            'block pt-0.5 text-xs',
            packs == null ? 'font-semibold text-warning-text' : 'text-muted-foreground',
          )}
        >
          {packs == null
            ? 'Poné cuánto'
            : out
              ? 'No se pide'
              : packsText({
                  packs,
                  packLabel: line.packLabel,
                  packSize: line.packSize,
                  unit: line.unit,
                })}
          {changed && !out ? ` · sugerido ${formatQty(line.suggestedPacks)}` : ''}
        </span>
      </td>

      <td className="min-w-0">
        <SupplierSelect
          slug={slug}
          today={today}
          productName={line.name}
          suppliers={suppliers}
          value={supplier}
          usualId={row.usualSupplierId}
          inUse={inUse}
          onChange={(supplierId) => onSupplier(row, supplierId)}
          disabled={row.moving}
        />
        {usual ? (
          <span className="block truncate pt-0.5 text-xs text-muted-foreground" title={usual}>
            Siempre: {usual}
          </span>
        ) : null}
      </td>
    </>
  )
}

/** «No pedirlo», o volver a pedirlo si ya se sacó. En el celular va arriba, al lado del nombre. */
function SkipRow({
  row,
  out,
  onPacks,
  className,
}: {
  row: DraftRow
  out: boolean
  onPacks: (row: DraftRow, value: number | null) => void
  className?: string
}) {
  const { line } = row
  const Icon = out ? RotateCcw : X
  return (
    <button
      type="button"
      onClick={() => onPacks(row, out ? line.suggestedPacks || 1 : 0)}
      aria-label={out ? `Volver a pedir ${line.name}` : `No pedir ${line.name}`}
      title={out ? 'Volver a pedirlo' : 'No pedirlo'}
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:size-10',
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden />
    </button>
  )
}

/** El pie de la planilla: sumar un producto que no salió del conteo. */
function AddRow({
  slug,
  branchId,
  items,
  suppliers,
  used,
}: {
  slug: string
  branchId: string | null
  items: readonly PurItem[]
  suppliers: readonly PurSupplier[]
  /** Los insumos que ya están. */
  used: ReadonlyArray<string | null>
}) {
  const [itemId, setItemId] = useState<string | null>(null)
  const [qty, setQty] = useState('')
  const [pending, start] = useTransition()
  const supplierNames = useMemo(() => new Map(suppliers.map((s) => [s.id, s.name])), [suppliers])
  const exclude = useMemo(
    () => new Set(used.filter((id): id is string => typeof id === 'string')),
    [used],
  )
  if (!branchId) return null

  const add = () => {
    const packs = parseQty(qty)
    if (!itemId || !packs) {
      toast.error(itemId ? 'Poné cuánto pedir.' : 'Elegí un producto.')
      return
    }
    const name = items.find((item) => item.id === itemId)?.name ?? 'El producto'
    start(async () => {
      let res: Awaited<ReturnType<typeof addDraftLine>>
      try {
        res = await addDraftLine({ slug, branchId, itemId, packs })
      } catch {
        res = { ok: false, message: LOST }
      }
      if (!res.ok) {
        toast.error(res.message)
        return
      }
      toast.success(
        res.supplierName
          ? `${name}: sumado a ${res.supplierName}.`
          : `${name}: sumado. Elegile un proveedor, está arriba de todo.`,
      )
      setItemId(null)
      setQty('')
    })
  }

  return (
    <div className="flex flex-col gap-2 border-t border-border/70 px-4 py-3 sm:flex-row">
      <ItemPicker
        className="h-10 rounded-lg sm:max-w-sm sm:flex-1"
        items={items}
        supplierNames={supplierNames}
        preferSupplierId={null}
        excludeIds={exclude}
        value={itemId}
        onChange={setItemId}
      />
      <div className="flex gap-2">
        <input
          inputMode="decimal"
          value={qty}
          onChange={(event) => setQty(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add()
          }}
          placeholder="Cuánto"
          aria-label="Cuánto pedir"
          className="h-10 w-24 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
        />
        <Button
          type="button"
          variant="outline"
          className="h-10"
          onClick={add}
          disabled={pending || !itemId}
        >
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Agregar
        </Button>
      </div>
    </div>
  )
}

function SkipDialog({
  slug,
  group,
  onClose,
}: {
  slug: string
  group: DraftGroup
  onClose: () => void
}) {
  const [pending, start] = useTransition()
  const skip = () =>
    start(async () => {
      if (!group.order) return
      const res = await skipOrder({ slug, orderId: group.order.id })
      if (!res.ok) toast.error(res.message)
      else {
        toast.success(
          'Listo: hoy no se le pide. Lo que faltaba vuelve a salir en el próximo conteo.',
        )
      }
      onClose()
    })
  return (
    <AlertDialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {group.supplier ? `¿Hoy no le pedís a ${group.supplier.name}?` : '¿Hoy no pedís esto?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Sus{' '}
            {group.rows.length === 1 ? 'productos salen' : `${group.rows.length} productos salen`}{' '}
            de la planilla. Si algo sigue faltando, vuelve a aparecer en el próximo conteo.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Volver</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              event.preventDefault()
              skip()
            }}
          >
            Hoy no pido
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
