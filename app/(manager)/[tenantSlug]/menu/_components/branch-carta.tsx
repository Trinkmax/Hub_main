'use client'

import { Check, ChevronDown, Power, PowerOff } from 'lucide-react'
import { useRouter } from 'next/navigation'
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { toast } from 'sonner'
import { BranchAwning } from '@/components/branches/awning'
import '@/components/branches/branches.css'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import type { BranchRef } from '@/lib/branches/types'
import {
  type BranchSale,
  type BranchSaleRow,
  type BranchSales,
  type Coverage,
  countSold,
  coverageOf,
  indexBranchSales,
  isSoldIn,
  itemsToChange,
  ownPriceIn,
  productsWord,
  type SoldCount,
  saleKey,
  whereSoldNote,
  whereSoldText,
} from '@/lib/menu/branch-sales'
import { setBranchAvailability } from '@/lib/menu/prices/actions'
import { cn } from '@/lib/utils'

/**
 * La carta mirada por sucursal (docs/features/carta-por-sucursal.md › En el panel).
 *
 * Con el selector de arriba en una sucursal, la carta es «la carta de esa sucursal»: cada producto tiene su interruptor
 * «Se vende en …» y cada categoría dice cuánto de lo suyo se vende ahí (con «Prender todo» / «Apagar todo»). En
 * «Todas» se ve la carta del bar entera y cada producto que no va en todas lo anota. El nombre, la foto y el orden son
 * de todo el bar.
 *
 * Lo que se toca se ve al instante y se guarda solo (`setBranchAvailability`, la misma acción de Carta → Precios), con
 * «Deshacer» en el aviso. Si no se guarda, vuelve como estaba y el aviso dice por qué.
 */

/** Lo que dura el «Deshacer» (el mismo tiempo que en Precios y Administración). */
const UNDO_MS = 6_000
const LOST_CONNECTION =
  'No pudimos confirmar si se guardó: se cortó la conexión. Lo que ves es lo que quedó.'

/** En el teléfono el aviso va arriba: abajo están los dedos y la barra de la app. */
function place(): { position?: 'top-center' } {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
    ? { position: 'top-center' }
    : {}
}

type Pending = { available: boolean; token: number; settled: boolean }

export type SetSoldRequest = {
  branchId: string
  itemIds: ReadonlyArray<string>
  available: boolean
  /** Para el aviso: un producto o una categoría (o «los elegidos»). */
  what: { item: string } | { group: string }
  /** Sin aviso de éxito ni «Deshacer» (la ficha del producto ya dice «Guardado»). */
  quiet?: boolean
}

type CartaBranchValue = {
  slug: string
  /** Las sucursales que esta persona ve, la principal primero. */
  branches: BranchRef[]
  /** La sucursal que se mira; `null` en «Todas». */
  current: BranchRef | null
  /** Qué se vende dónde, con lo recién tocado encima. */
  sales: BranchSales
  /** Se pudo leer qué se vende dónde. Si no, no se muestra nada de sucursales (antes que mostrarlo mal). */
  ready: boolean
  /** Prende o apaga productos en una sucursal. Devuelve si se guardó. */
  setSold: (request: SetSoldRequest) => Promise<boolean>
  /** Dónde se pone un precio propio por sucursal (Carta → Precios); `null` si el bar no tiene esa pantalla. */
  pricesHref: string | null
}

const CartaBranchContext = createContext<CartaBranchValue | null>(null)

/** La carta por sucursal. Fuera de un bar con varias sucursales devuelve `null`: la carta es una sola. */
export function useCartaBranch(): CartaBranchValue | null {
  return useContext(CartaBranchContext)
}

export function CartaBranchProvider({
  slug,
  branches,
  currentId,
  rows,
  pricesHref = null,
  wholeBar = false,
  say = null,
  children,
}: {
  slug: string
  branches: BranchRef[]
  currentId: string | null
  /** `null` = la lectura falló. */
  rows: BranchSaleRow[] | null
  pricesHref?: string | null
  /** El bar tiene una sola sucursal: lo que se prende y se apaga es en toda la carta. */
  wholeBar?: boolean
  /** Otras palabras para el aviso (la carta del encargado dice «no hay más», no «ya no se vende en»). */
  say?: ((request: SetSoldRequest, count: number, branch: BranchRef) => string) | null
  children: ReactNode
}) {
  const router = useRouter()
  const tokens = useRef(0)
  const [overlay, setOverlay] = useState<ReadonlyMap<string, Pending>>(() => new Map())
  // Llegó una lectura nueva del servidor (después de guardar, o al cambiar de sucursal): lo ya guardado vive ahí.
  const [seenRows, setSeenRows] = useState(rows)
  if (rows !== seenRows) {
    setSeenRows(rows)
    setOverlay((current) => {
      if (![...current.values()].some((pending) => pending.settled)) return current
      return new Map([...current].filter(([, pending]) => !pending.settled))
    })
  }

  const base = useMemo(() => indexBranchSales(rows ?? []), [rows])
  const sales = useMemo<BranchSales>(() => {
    if (overlay.size === 0) return base
    const out = new Map<string, BranchSale>(base)
    for (const [key, pending] of overlay) {
      out.set(key, { available: pending.available, priceCents: base.get(key)?.priceCents ?? null })
    }
    return out
  }, [base, overlay])

  const current = currentId ? (branches.find((branch) => branch.id === currentId) ?? null) : null

  const salesRef = useRef(sales)
  salesRef.current = sales

  const setSold = useCallback(
    async (request: SetSoldRequest): Promise<boolean> => {
      const branch = branches.find((candidate) => candidate.id === request.branchId)
      if (!branch) return false
      const ids = itemsToChange(salesRef.current, branch.id, request.itemIds, request.available)
      if (ids.length === 0) {
        if (!request.quiet) {
          toast(
            request.available
              ? `Ya se vende todo en ${branch.name}.`
              : `Ya no se vendía nada de eso en ${branch.name}.`,
            place(),
          )
        }
        return true
      }

      tokens.current += 1
      const token = tokens.current
      setOverlay((currentOverlay) => {
        const next = new Map(currentOverlay)
        for (const itemId of ids) {
          next.set(saleKey(branch.id, itemId), {
            available: request.available,
            token,
            settled: false,
          })
        }
        return next
      })
      const settle = (ok: boolean) =>
        setOverlay((currentOverlay) => {
          const next = new Map<string, Pending>()
          for (const [key, pending] of currentOverlay) {
            if (pending.token !== token) next.set(key, pending)
            else if (ok) next.set(key, { ...pending, settled: true })
          }
          return next
        })

      let result: Awaited<ReturnType<typeof setBranchAvailability>>
      try {
        result = await setBranchAvailability(slug, {
          branchId: wholeBar ? null : branch.id,
          itemIds: ids,
          available: request.available,
        })
      } catch {
        result = { ok: false, message: LOST_CONNECTION }
        router.refresh()
      }
      settle(result.ok)
      if (!result.ok) {
        const who = 'item' in request.what ? `${request.what.item}: ` : ''
        toast.error(`${who}${result.message}`, { ...place(), duration: 9_000 })
        return false
      }
      if (request.quiet) return true

      const message = say
        ? say(request, ids.length, branch)
        : 'item' in request.what
          ? request.available
            ? `${request.what.item} se vende en ${branch.name}`
            : `${request.what.item} ya no se vende en ${branch.name}`
          : request.available
            ? `Se prendieron ${productsWord(ids.length)} de ${request.what.group} en ${branch.name}`
            : `Se apagaron ${productsWord(ids.length)} de ${request.what.group} en ${branch.name}`
      toast(message, {
        ...place(),
        id: `vende:${branch.id}:${ids.length === 1 ? ids[0] : `${token}`}`,
        duration: UNDO_MS,
        action: {
          label: 'Deshacer',
          onClick: () => {
            void setSold({ ...request, itemIds: ids, available: !request.available, quiet: true })
          },
        },
      })
      return true
    },
    [branches, router, say, slug, wholeBar],
  )

  const value = useMemo<CartaBranchValue>(
    () => ({ slug, branches, current, sales, ready: rows !== null, setSold, pricesHref }),
    [branches, current, pricesHref, rows, sales, setSold, slug],
  )

  return <CartaBranchContext.Provider value={value}>{children}</CartaBranchContext.Provider>
}

/** El color de la sucursal para los detalles (`--suc`), con el verde del bar si falta. */
function branchStyle(branch: BranchRef | null): CSSProperties {
  return { '--suc': branch?.color ?? 'var(--primary)' } as CSSProperties
}

/**
 * El interruptor de un producto en la sucursal que se mira, como franja al pie de su tarjeta. Apagado, la tarjeta se
 * atenúa (lo hace quien la dibuja con `soldHere`).
 */
export function ItemBranchSwitch({ itemId, itemName }: { itemId: string; itemName: string }) {
  const context = useCartaBranch()
  const switchId = useId()
  if (!context?.ready || !context.current) return null
  const branch = context.current
  const sold = isSoldIn(context.sales, branch.id, itemId)
  return (
    <div
      style={branchStyle(branch)}
      data-sold={sold ? '' : undefined}
      data-testid="carta-sucursal-switch"
      className={cn(
        '-mx-3 -mb-3 flex items-center gap-2 rounded-b-xl border-t py-1 pr-1 pl-3 text-xs font-medium transition-colors',
        sold
          ? 'border-[color-mix(in_oklab,var(--suc)_22%,transparent)] bg-[color-mix(in_oklab,var(--suc)_8%,transparent)] text-foreground'
          : 'border-border/60 bg-secondary/40 text-muted-foreground',
      )}
    >
      <BranchAwning colors={[branch.color]} muted={!sold} className="h-3 w-[1.15rem]" />
      <span className="min-w-0 flex-1 truncate">
        {sold ? `Se vende en ${branch.name}` : `No se vende en ${branch.name}`}
      </span>
      {/* Lo que se toca es solo el interruptor (con su margen para el dedo): una franja entera tocable se
          prendía o apagaba sola al deslizar la lista en el celular (lo mismo que en Precios). */}
      <label
        htmlFor={switchId}
        className="flex min-h-9 min-w-11 cursor-pointer items-center justify-center pointer-coarse:min-h-11"
      >
        <Switch
          id={switchId}
          checked={sold}
          aria-label={`${itemName}: se vende en ${branch.name}`}
          onCheckedChange={(next) =>
            void context.setSold({
              branchId: branch.id,
              itemIds: [itemId],
              available: next,
              what: { item: itemName },
            })
          }
          style={sold ? { backgroundColor: branch.color } : undefined}
        />
      </label>
    </div>
  )
}

/** ¿Se vende en la sucursal que se mira? En «Todas» (o sin sucursales) siempre sí: nada se atenúa. */
export function useSoldHere(itemId: string): boolean {
  const context = useCartaBranch()
  if (!context?.ready || !context.current) return true
  return isSoldIn(context.sales, context.current.id, itemId)
}

/** Mirando «Todas»: dónde NO va un producto (lo normal, que vaya en todas, no se anota). */
export function ItemWhereSold({ itemId }: { itemId: string }) {
  const context = useCartaBranch()
  if (!context?.ready || context.current) return null
  const note = whereSoldNote(context.sales, context.branches, itemId)
  if (!note) return null
  const colors =
    note.kind === 'only'
      ? context.branches
          .filter((branch) => isSoldIn(context.sales, branch.id, itemId))
          .map((branch) => branch.color)
      : []
  return (
    <span
      data-testid="carta-donde-se-vende"
      className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/70 bg-background/60 py-0.5 pr-1.5 pl-1 text-[10px] leading-none font-medium text-foreground/80"
    >
      <BranchAwning colors={colors} muted={note.kind !== 'only'} className="h-2.5 w-[0.95rem]" />
      <span className="truncate">{whereSoldText(note)}</span>
    </span>
  )
}

/** Un anillo chico que se llena con el color de la sucursal: cuánto de la categoría se vende ahí. */
function CoverageRing({ count, className }: { count: SoldCount; className?: string }) {
  const radius = 6.5
  const length = 2 * Math.PI * radius
  const ratio = count.total === 0 ? 0 : count.sold / count.total
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={cn('size-4 shrink-0', className)}>
      <circle cx="8" cy="8" r={radius} fill="none" strokeWidth="2.5" className="stroke-border" />
      {ratio > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          stroke="var(--suc)"
          strokeDasharray={`${ratio * length} ${length}`}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  )
}

/** Lo que dice el botón de una categoría. */
function coverageWords(coverage: Coverage, count: SoldCount): string {
  if (coverage === 'all') return 'Se vende todo'
  if (coverage === 'none') return 'No se vende'
  return `Se ${count.sold === 1 ? 'vende' : 'venden'} ${count.sold} de ${count.total}`
}

/** Cuánto de una categoría (con todo lo de adentro) se vende en la sucursal que se mira. */
export function useCategoryCoverage(
  itemIds: ReadonlyArray<string>,
): { count: SoldCount; coverage: Coverage } | null {
  const context = useCartaBranch()
  const branchId = context?.current?.id ?? null
  const sales = context?.sales
  return useMemo(() => {
    if (!context?.ready || !branchId || !sales) return null
    const count = countSold(sales, branchId, itemIds)
    return { count, coverage: coverageOf(count) }
  }, [branchId, context?.ready, itemIds, sales])
}

/**
 * En una categoría, mirando una sucursal: el anillo con cuánto se vende ahí y, al tocarlo, «Prender todo» / «Apagar
 * todo» de esa categoría y lo que tiene adentro.
 */
export function CategoryBranchControl({
  name,
  itemIds,
  compact = false,
}: {
  name: string
  itemIds: ReadonlyArray<string>
  /** En el renglón de una categoría (el número y el anillo); si no, con el nombre de la sucursal. */
  compact?: boolean
}) {
  const context = useCartaBranch()
  const status = useCategoryCoverage(itemIds)
  const [open, setOpen] = useState(false)
  if (!context?.current || !status || status.coverage === 'empty') return null
  const branch = context.current
  const { count, coverage } = status
  const words = coverageWords(coverage, count)
  const toTurnOn = count.total - count.sold
  const apply = (available: boolean) => {
    setOpen(false)
    void context.setSold({ branchId: branch.id, itemIds, available, what: { group: name } })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          style={branchStyle(branch)}
          data-coverage={coverage}
          data-testid="carta-sucursal-categoria"
          aria-label={`${name}: ${count.sold} de ${count.total} productos se venden en ${branch.name}. Prender o apagar todo`}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10',
            coverage === 'all' &&
              'border-[color-mix(in_oklab,var(--suc)_35%,transparent)] bg-[color-mix(in_oklab,var(--suc)_10%,transparent)] text-foreground hover:bg-[color-mix(in_oklab,var(--suc)_16%,transparent)]',
            coverage === 'some' && 'border-border bg-card text-foreground hover:bg-secondary/60',
            coverage === 'none' &&
              'border-dashed border-border bg-transparent text-muted-foreground hover:bg-secondary/60',
          )}
        >
          {coverage === 'all' ? (
            <span
              aria-hidden
              className="flex size-4 items-center justify-center rounded-full bg-(--suc) text-white"
            >
              <Check className="size-2.5" strokeWidth={3} />
            </span>
          ) : (
            <CoverageRing count={count} />
          )}
          <span>{words}</span>
          {compact ? null : <span className="text-muted-foreground">en {branch.name}</span>}
          <ChevronDown className="size-3 opacity-60" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-72 p-3" style={branchStyle(branch)}>
        <div className="mb-3 flex items-start gap-2">
          <BranchAwning colors={[branch.color]} className="mt-0.5 h-3.5 w-[1.35rem]" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">
              {name} en {branch.name}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {coverage === 'all'
                ? `Se venden los ${count.total} productos.`
                : coverage === 'none'
                  ? `No se vende ninguno de sus ${count.total} productos.`
                  : `Se venden ${count.sold} de sus ${count.total} productos.`}
            </p>
          </div>
        </div>
        <div className="grid gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-start gap-2"
            disabled={coverage === 'all'}
            onClick={() => apply(true)}
            data-testid="carta-sucursal-prender-todo"
          >
            <Power className="size-3.5" aria-hidden />
            Prender todo
            {toTurnOn > 0 && coverage !== 'all' ? (
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                +{toTurnOn}
              </span>
            ) : null}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-start gap-2"
            disabled={coverage === 'none'}
            onClick={() => apply(false)}
            data-testid="carta-sucursal-apagar-todo"
          >
            <PowerOff className="size-3.5" aria-hidden />
            Apagar todo
            {count.sold > 0 ? (
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                −{count.sold}
              </span>
            ) : null}
          </Button>
        </div>
        <p className="mt-2.5 text-[11px] leading-snug text-muted-foreground">
          Lo apagado no sale en la carta ni en la caja de {branch.name}. Para elegir de a uno, entrá
          a la categoría.
        </p>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Mirando «Todas»: en cada categoría, las sucursales donde no va todo lo suyo, con cuánto sí («Cerro 43 de 79»). Si va
 * todo en todas, nada.
 */
export function CategoryWhereSold({ itemIds }: { itemIds: ReadonlyArray<string> }) {
  const context = useCartaBranch()
  const parts = useMemo(() => {
    if (!context?.ready || context.current || itemIds.length === 0) return []
    return context.branches.flatMap((branch) => {
      const count = countSold(context.sales, branch.id, itemIds)
      return count.sold === count.total ? [] : [{ branch, count }]
    })
  }, [context, itemIds])
  if (parts.length === 0) return null
  return (
    <span
      className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
      data-testid="carta-categoria-sucursales"
    >
      <span aria-hidden>·</span>
      {parts.map(({ branch, count }) => (
        <span
          key={branch.id}
          className="inline-flex items-center gap-1"
          style={branchStyle(branch)}
        >
          <CoverageRing count={count} className="size-3" />
          <span>
            {count.sold === 0
              ? `Nada en ${branch.name}`
              : `${branch.name}: ${count.sold} de ${count.total}`}
          </span>
        </span>
      ))}
    </span>
  )
}

/** Al lado del título, mirando una sucursal: de cuál es esta carta. */
export function CartaBranchBadge() {
  const context = useCartaBranch()
  if (!context?.ready || !context.current) return null
  const branch = context.current
  return (
    <span
      data-testid="carta-sucursal-titulo"
      style={branchStyle(branch)}
      className="inline-flex items-center gap-1.5 rounded-full border border-[color-mix(in_oklab,var(--suc)_35%,transparent)] bg-[color-mix(in_oklab,var(--suc)_10%,transparent)] py-1 pr-3 pl-2 align-middle font-sans text-sm font-semibold tracking-normal text-foreground"
    >
      <BranchAwning colors={[branch.color]} className="h-3.5 w-[1.35rem]" />
      {branch.name}
    </span>
  )
}

/**
 * La línea de abajo del título: cuánto hay y, con varias sucursales, cómo se usa el selector. Mirando una sucursal
 * dice cuánto de la carta se vende ahí (con lo recién tocado).
 */
export function CartaSummary({
  categories,
  itemIds,
}: {
  categories: number
  itemIds: ReadonlyArray<string>
}) {
  const context = useCartaBranch()
  const base = `${categories} categoría${categories === 1 ? '' : 's'} · ${itemIds.length} ítem${itemIds.length === 1 ? '' : 's'}`
  const sold = useMemo(() => {
    if (!context?.ready || !context.current) return null
    return countSold(context.sales, context.current.id, itemIds).sold
  }, [context, itemIds])

  if (!context) return <>{`${base}. Cargá y ordená lo que vendés.`}</>
  if (!context.ready) {
    return (
      <>
        {`${base}. `}
        <span className="text-warning-text">
          No pudimos leer qué se vende en cada sucursal. Recargá la página para verlo.
        </span>
      </>
    )
  }
  if (!context.current || sold === null) {
    return <>{`${base}. Elegí una sucursal arriba para ver y cambiar qué se vende en cada una.`}</>
  }
  return (
    <>
      <span className="font-medium text-foreground tabular-nums">
        {`En ${context.current.name} se venden ${sold} de ${itemIds.length} ítems.`}
      </span>
      {` Lo que apagues acá no sale en su carta ni en su caja.`}
    </>
  )
}

/** «Ver carta»: mirando una sucursal, abre la carta de esa sucursal; si no, la del bar (con su selector). */
export function useCartaHref(tenantSlug: string): string {
  const context = useCartaBranch()
  const base = `/carta/${tenantSlug}`
  if (!context?.current) return base
  return `${base}?sucursal=${encodeURIComponent(context.current.slug)}`
}

/**
 * El precio que se cobra en la sucursal que se mira: el propio si lo tiene (con la marca), si no el de la carta. En
 * «Todas», el de la carta.
 */
export function useBranchPrice(
  itemId: string,
  menuCents: number,
): { cents: number; own: boolean; branchName: string | null } {
  const context = useCartaBranch()
  if (!context?.ready || !context.current) return { cents: menuCents, own: false, branchName: null }
  const own = ownPriceIn(context.sales, context.current.id, itemId)
  return {
    cents: own ?? menuCents,
    own: own !== null && own !== menuCents,
    branchName: context.current.name,
  }
}
