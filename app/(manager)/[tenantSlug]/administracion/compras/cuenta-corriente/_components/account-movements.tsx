'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useBranchScope } from '@/components/branches/branch-scope-provider'
import { BranchTag } from '@/components/branches/branch-tag'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  accountLegalName,
  movementAmount,
  movementBranchNote,
  movementColumn,
  movementDetail,
  movementTitle,
  type SpotPurchase,
  type SupplierAccount,
  type SupplierMovement,
  shortDay,
  spotDetail,
  spotPaidWith,
} from '@/lib/accounting/supplier-accounts'
import { addDays } from '@/lib/dates'
import { formatCuit } from '@/lib/fiscal'
import { formatCents, formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { documentHref, supplierHref } from '../../_lib/links'
import { loadSupplierMovements, type SupplierMovementsData } from '../_lib/actions'
import { NARROW_HIDDEN, type SheetColumn } from './account-columns'
import { AccountMoney } from './account-money'

const OFFLINE = 'Sin conexión: no pudimos traer los movimientos. Probá de nuevo.'
/** Cuántos renglones se dibujan mientras llegan. */
const SKELETON_ROWS = 5

const ROW = 'border-b border-border/50 bg-secondary/25 text-[13px]'
const TEXT_CELL = 'py-1.5 pr-3 pl-5 align-top @min-[47.5rem]:pl-9'
const MONEY_CELL = 'px-3 py-1.5 text-right align-top whitespace-nowrap'
/** Con el menú abierto queda el toldito: el lugar es para el número de factura. */
const TAG_LABEL = '@max-[60rem]:sr-only'
const DOC_LINK =
  'rounded-sm underline-offset-4 outline-none hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring'

export type MovementsCache = Map<string, SupplierMovementsData>

type Loaded = { key: string; data: SupplierMovementsData }

/**
 * Los movimientos de un proveedor. Se piden al abrir la fila y quedan guardados mientras dure la pantalla; si la fecha o
 * lo cargado cambian, se vuelven a pedir y lo que se veía queda atenuado hasta que llegan.
 */
function useMovements(
  slug: string,
  supplier: SupplierAccount,
  period: { to: string; from: string | null },
  cache: MovementsCache,
) {
  const branch = useBranchScope()?.filter ?? null
  const key = [
    supplier.id,
    period.to,
    period.from ?? '',
    branch?.ids?.join(',') ?? 'todas',
    // Si alguien carga una compra o un pago mientras tanto, la fila cambia y sus movimientos también.
    supplier.movementCount,
    supplier.purchasesCents,
    supplier.paymentsCents,
    supplier.balanceCents,
    supplier.spotCents,
  ].join('|')

  const [loaded, setLoaded] = useState<Loaded | null>(() => {
    const data = cache.get(key)
    return data ? { key, data } : null
  })
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` y `attempt` deciden cuándo volver a pedir
  useEffect(() => {
    const known = cache.get(key)
    if (known) {
      setLoaded({ key, data: known })
      return
    }
    let alive = true
    setFailed(null)
    loadSupplierMovements({
      slug,
      supplierId: supplier.id,
      to: period.to,
      from: period.from,
      branch: branch ? { ids: branch.ids ? [...branch.ids] : null } : null,
    })
      .then((result) => {
        if (!alive) return
        if (result.ok) {
          cache.set(key, result.data)
          setLoaded({ key, data: result.data })
        } else setFailed({ key, message: result.message })
      })
      .catch(() => {
        if (alive) setFailed({ key, message: OFFLINE })
      })
    return () => {
      alive = false
    }
  }, [key, attempt])

  return {
    data: loaded?.data ?? null,
    stale: loaded !== null && loaded.key !== key,
    error: failed?.key === key ? failed.message : null,
    retry: () => setAttempt((n) => n + 1),
  }
}

/**
 * La cuenta de un proveedor desplegada adentro de la planilla: cada movimiento en la columna que le toca y, en la última,
 * lo que se le debía después de ese movimiento. El último renglón da el saldo de la fila.
 */
export function AccountMovements({
  id,
  tenantSlug,
  supplier,
  columns,
  to,
  from,
  cache,
}: {
  id: string
  tenantSlug: string
  supplier: SupplierAccount
  columns: readonly SheetColumn[]
  to: string
  from: string | null
  cache: MovementsCache
}) {
  const { data, stale, error, retry } = useMovements(tenantSlug, supplier, { to, from }, cache)
  const [spotOpen, setSpotOpen] = useState(false)
  const span = columns.length + 2
  const legal = accountLegalName(supplier)

  return (
    <tbody
      id={id}
      aria-busy={data === null || stale}
      className={cn('transition-opacity motion-reduce:transition-none', stale && 'opacity-50')}
    >
      {data === null && error === null
        ? Array.from({ length: skeletonRows(supplier) }, (_, index) => `cargando-${index}`).map(
            (key) => (
              <tr key={key} className={ROW}>
                <td colSpan={2} className={TEXT_CELL}>
                  <Skeleton className="h-3.5 w-full max-w-52" />
                </td>
                {columns.slice(1).map((column) => (
                  <td key={column.key} className={cn(MONEY_CELL, NARROW_HIDDEN)} />
                ))}
                <td className={MONEY_CELL}>
                  <Skeleton className="ml-auto h-3.5 w-20" />
                </td>
              </tr>
            ),
          )
        : null}

      {error !== null ? (
        <tr className={ROW}>
          <td colSpan={span} className="py-2.5 pr-3 pl-5 @min-[47.5rem]:pl-9">
            <span role="alert" className="text-muted-foreground">
              {error}
            </span>
            <Button type="button" variant="outline" size="sm" className="ml-3" onClick={retry}>
              Probar de nuevo
            </Button>
          </td>
        </tr>
      ) : null}

      {data !== null && from !== null && data.startCents !== 0 ? (
        <tr className={ROW}>
          <td className={TEXT_CELL}>
            <span className="flex items-baseline gap-2">
              <DateText iso={addDays(from, -1)} to={to} />
              <span className="text-muted-foreground">Lo que venía de antes</span>
            </span>
          </td>
          {columns.map((column) => (
            <td key={column.key} className={cn(MONEY_CELL, NARROW_HIDDEN)}>
              {column.key === 'start' ? <AccountMoney cents={data.startCents} /> : null}
            </td>
          ))}
          <td className={MONEY_CELL}>
            <AccountMoney cents={data.startCents} className="text-muted-foreground" />
          </td>
        </tr>
      ) : null}

      {data?.movements.map((movement) => (
        <MovementRow
          key={movement.lineId}
          tenantSlug={tenantSlug}
          movement={movement}
          columns={columns}
          to={to}
        />
      ))}

      {data !== null && data.spot.length > 0 ? (
        <tr className={ROW}>
          <td colSpan={span} className="py-1 pr-3 pl-3 @min-[47.5rem]:pl-7">
            <button
              type="button"
              aria-expanded={spotOpen}
              onClick={() => setSpotOpen((open) => !open)}
              className="inline-flex min-h-9 items-center gap-1 rounded-sm px-1 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:pointer-fine:min-h-7"
            >
              <ChevronRight
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
                  spotOpen && 'rotate-90',
                )}
              />
              <span>
                {data.spot.length === 1
                  ? 'Además, 1 compra pagada en el momento'
                  : `Además, ${data.spot.length} compras pagadas en el momento`}{' '}
                por {formatCents(data.spot.reduce((sum, item) => sum + item.totalCents, 0))}: no
                cambian el saldo
              </span>
            </button>
          </td>
        </tr>
      ) : null}
      {spotOpen
        ? data?.spot.map((purchase) => (
            <SpotRow
              key={purchase.documentId}
              tenantSlug={tenantSlug}
              purchase={purchase}
              columns={columns}
              to={to}
            />
          ))
        : null}

      {data !== null ? (
        <tr className={cn(ROW, 'border-border')}>
          <td
            colSpan={span}
            className="py-2 pr-3 pl-5 text-xs text-muted-foreground @min-[47.5rem]:pl-9"
          >
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {legal ? <span>{legal}</span> : null}
              {supplier.taxId ? <span>CUIT {formatCuit(supplier.taxId)}</span> : null}
              {supplier.active ? null : <span>Dado de baja</span>}
              <Link
                href={supplierHref(tenantSlug, supplier.id)}
                className="inline-flex min-h-9 items-center rounded-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:pointer-fine:min-h-0"
              >
                Abrir su ficha
              </Link>
            </span>
          </td>
        </tr>
      ) : null}
    </tbody>
  )
}

function skeletonRows(supplier: SupplierAccount): number {
  return Math.min(Math.max(supplier.movementCount, 1), SKELETON_ROWS)
}

function DateText({ iso, to }: { iso: string; to: string }) {
  return (
    <span className="min-w-9 shrink-0 text-xs text-muted-foreground tabular-nums">
      {shortDay(iso, to)}
    </span>
  )
}

/**
 * El día, el comprobante, de qué fue y su sucursal. En la planilla angosta la sucursal baja al renglón del detalle: arriba, el
 * lugar es para el número de la factura, que no se corta por el guion.
 */
function RowText({
  iso,
  to,
  href,
  title,
  detail,
  detailClassName,
  branchId,
}: {
  iso: string
  to: string
  href: string
  title: string
  detail: string
  detailClassName?: string
  branchId: string | null
}) {
  const last = title.lastIndexOf(' ') + 1
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <DateText iso={iso} to={to} />
      {/* Un renglón de alto: el detalle que no entra pasa al de abajo, que no se ve, en vez de quedar en «Be…». */}
      <span
        className="min-w-0 flex-1 @min-[47.5rem]:flex @min-[47.5rem]:h-[1lh] @min-[47.5rem]:flex-wrap @min-[47.5rem]:items-baseline @min-[47.5rem]:gap-x-2 @min-[47.5rem]:overflow-hidden"
        title={detail || undefined}
      >
        <Link
          href={href}
          className={cn(DOC_LINK, '@min-[47.5rem]:max-w-full @min-[47.5rem]:truncate')}
        >
          {title.slice(0, last)}
          <span className="whitespace-nowrap">{title.slice(last)}</span>
        </Link>
        <span className="text-xs text-muted-foreground @max-[47.5rem]:flex @max-[47.5rem]:flex-wrap @max-[47.5rem]:items-center @max-[47.5rem]:gap-x-2 @max-[47.5rem]:gap-y-0.5 @min-[47.5rem]:min-w-16 @min-[47.5rem]:flex-1 @min-[47.5rem]:truncate">
          {detail ? <span className={detailClassName}>{detail}</span> : null}
          <BranchTag branchId={branchId} className="@min-[47.5rem]:hidden" />
        </span>
      </span>
      <BranchTag branchId={branchId} labelClassName={TAG_LABEL} className="@max-[47.5rem]:hidden" />
    </span>
  )
}

function MovementRow({
  tenantSlug,
  movement,
  columns,
  to,
}: {
  tenantSlug: string
  movement: SupplierMovement
  columns: readonly SheetColumn[]
  to: string
}) {
  const branches = useBranchScope()?.byId
  const own = movementColumn(movement.kind)
  const amount = movementAmount(movement)
  const detail = movementDetail(movement)
  const pending = pendingText(movement)
  const note = movementBranchNote(movement, (id) => branches?.get(id)?.name)
  // El texto aprovecha las columnas que este movimiento deja vacías, hasta la de su importe.
  const before = Math.max(
    columns.findIndex((column) => column.key === own),
    0,
  )

  return (
    <tr className={cn(ROW, 'hover:bg-secondary/50')}>
      <td colSpan={before + 1} className={TEXT_CELL}>
        <RowText
          iso={movement.date}
          to={to}
          href={documentHref(tenantSlug, movement.documentId)}
          title={movementTitle(movement)}
          detail={detail}
          // En la columna del nombre no entra, y «Saldo inicial» ya lo dice.
          detailClassName={own === 'start' ? '@max-[60rem]:hidden' : undefined}
          branchId={movement.branchId}
        />
        {note ? (
          <span className="mt-0.5 block pl-11 text-xs text-muted-foreground text-pretty">
            {note}
          </span>
        ) : null}
      </td>
      {columns.slice(before).map((column) => (
        <td key={column.key} className={cn(MONEY_CELL, NARROW_HIDDEN)}>
          {column.key === own ? (
            <>
              <AccountMoney cents={amount} />
              {pending ? (
                <span className="block text-[11px] leading-tight text-warning-text">{pending}</span>
              ) : null}
            </>
          ) : null}
        </td>
      ))}
      <td className={MONEY_CELL}>
        {/* Angosta, no entran las columnas: el importe va acá, con su signo, y abajo cómo quedó la cuenta. */}
        <span className="block @min-[47.5rem]:hidden">
          {movement.deltaCents === 0
            ? null
            : formatCents(movement.deltaCents, { currency: false, sign: 'always' })}
          {pending ? (
            <span className="block text-[11px] leading-tight text-warning-text">{pending}</span>
          ) : null}
        </span>
        <span className="text-muted-foreground @max-[47.5rem]:text-xs">
          {movement.runningCents === 0 ? (
            <>
              <span className="@min-[47.5rem]:hidden">queda en cero</span>
              <span className="@max-[47.5rem]:hidden">
                <AccountMoney cents={0} />
              </span>
            </>
          ) : (
            <>
              <span className="@min-[47.5rem]:hidden">queda </span>
              <AccountMoney cents={movement.runningCents} />
            </>
          )}
        </span>
      </td>
    </tr>
  )
}

/** «sin pagar», «faltan $ 120.000», o lo que quedó de un pago sin usar. Pagada del todo, nada. */
function pendingText(movement: SupplierMovement): string | null {
  if (movement.openCents <= 0) return null
  if (movement.deltaCents > 0) {
    return movement.openCents >= movement.deltaCents
      ? 'sin pagar'
      : `faltan ${formatCentsShort(movement.openCents)}`
  }
  return movement.share === null ? `${formatCentsShort(movement.openCents)} sin usar` : null
}

/** Una compra pagada en el momento: se compró y se pagó el mismo día. Va apagada: no entra en la cuenta. */
function SpotRow({
  tenantSlug,
  purchase,
  columns,
  to,
}: {
  tenantSlug: string
  purchase: SpotPurchase
  columns: readonly SheetColumn[]
  to: string
}) {
  const detail = [spotDetail(purchase), spotPaidWith(purchase) && `Con ${spotPaidWith(purchase)}`]
    .filter(Boolean)
    .join(' · ')
  return (
    <tr className={cn(ROW, 'text-muted-foreground')}>
      <td colSpan={2} className={TEXT_CELL}>
        <RowText
          iso={purchase.date}
          to={to}
          href={documentHref(tenantSlug, purchase.documentId)}
          title={purchase.hasVoucher ? purchase.label : 'Compra sin factura'}
          detail={detail}
          branchId={purchase.branchId}
        />
      </td>
      {columns.slice(1).map((column) => (
        <td key={column.key} className={cn(MONEY_CELL, NARROW_HIDDEN)}>
          {column.key === 'purchases' || column.key === 'payments' ? (
            <AccountMoney cents={purchase.totalCents} />
          ) : null}
        </td>
      ))}
      <td className={MONEY_CELL}>
        <span className="@min-[47.5rem]:hidden">
          <AccountMoney cents={purchase.totalCents} />
          <span className="block text-[11px] leading-tight">pagada</span>
        </span>
      </td>
    </tr>
  )
}
