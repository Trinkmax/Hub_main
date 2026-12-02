'use client'

import { formatInTimeZone } from 'date-fns-tz'
import { ChevronDown, Eye, Search, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Switch as SwitchPrimitive } from 'radix-ui'
import { useId, useMemo, useState } from 'react'
import { BranchAwning } from '@/components/branches/awning'
import '@/components/branches/branches.css'
import { StorageImage } from '@/components/media/storage-image'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { BranchRef } from '@/lib/branches/types'
import {
  type AvailabilityBoard,
  buildAvailabilityBoard,
  type MissingEntry,
  missingIn,
  missingSince,
} from '@/lib/menu/availability-board'
import {
  type BranchSaleRow,
  countSold,
  isSoldIn,
  priceIn,
  productsWord,
} from '@/lib/menu/branch-sales'
import type { CartaRoot } from '@/lib/menu/carta'
import type { listMenu, MenuItem } from '@/lib/menu/queries'
import { searchMenu } from '@/lib/menu/search'
import { formatCents } from '@/lib/money/format'
import { cn } from '@/lib/utils'
import {
  CartaBranchBadge,
  CartaBranchProvider,
  type SetSoldRequest,
  useCartaBranch,
  useCartaHref,
} from './branch-carta'
import './availability-view.css'

export type AvailabilityViewProps = {
  tenantSlug: string
  timeZone: string
  menu: Awaited<ReturnType<typeof listMenu>>
  /** El día de hoy del bar (`yyyy-MM-dd`) y el de ayer: para decir desde cuándo no hay algo. */
  today: string
  yesterday: string
  /** Desde cuándo (ISO) algo cuenta como «se terminó» y no como «acá no se vende». */
  recentFrom: string
  branches: BranchRef[]
  /** La que se mira; `null` mirando «Todas». */
  currentId: string | null
  /** Qué no se vende dónde. `null` = la lectura falló. */
  rows: BranchSaleRow[] | null
  /** Un bar de una sola sucursal: se prende y se apaga en toda la carta. */
  wholeBar: boolean
}

/** «Pastrami: no hay más», «Pastrami: volvió a la carta». Con la sucursal, si se miran varias. */
const sayFor =
  (several: boolean) =>
  (request: SetSoldRequest, count: number, branch: BranchRef): string => {
    const what = 'item' in request.what ? request.what.item : productsWord(count)
    const where = several ? ` en ${branch.name}` : ''
    return request.available ? `${what}: volvió a la carta${where}` : `${what}: no hay más${where}`
  }

/**
 * La Carta de quien solo la prende y la apaga (el encargado, de fábrica). Arriba, la pizarra con lo que no hay; abajo, la
 * carta por rubros con un interruptor grande por producto. Se busca como en la carta del cliente («birra» trae las
 * cervezas) y lo que se toca se ve al instante en la carta, en el salón y en la caja, con «Deshacer».
 */
export function AvailabilityView(props: AvailabilityViewProps) {
  const several = props.currentId === null && props.branches.length > 1
  const say = useMemo(() => sayFor(several), [several])
  return (
    <CartaBranchProvider
      slug={props.tenantSlug}
      branches={props.branches}
      currentId={props.currentId}
      rows={props.rows}
      wholeBar={props.wholeBar}
      say={say}
    >
      <AvailabilityBody {...props} />
    </CartaBranchProvider>
  )
}

function AvailabilityBody({
  tenantSlug,
  timeZone,
  menu,
  today,
  yesterday,
  recentFrom,
  rows,
  wholeBar,
}: AvailabilityViewProps) {
  const context = useCartaBranch()
  const branchHref = useCartaHref(tenantSlug)
  const [query, setQuery] = useState('')
  const searchId = useId()
  const board = useMemo(() => buildAvailabilityBoard(menu, wholeBar), [menu, wholeBar])
  const since = useMemo(() => missingSince(rows ?? []), [rows])
  const results = useMemo(() => searchMenu(board.index, query), [board, query])
  const searching = query.trim().length >= 2

  const shown = context ? (context.current ? [context.current] : context.branches) : []
  const when = (iso: string) => {
    const day = formatInTimeZone(iso, timeZone, 'yyyy-MM-dd')
    const time = formatInTimeZone(iso, timeZone, 'HH:mm')
    if (day === today) return `hoy ${time}`
    if (day === yesterday) return `ayer ${time}`
    return formatInTimeZone(iso, timeZone, 'dd/MM')
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-serif text-3xl font-semibold tracking-tight">Carta</h1>
            {wholeBar ? null : <CartaBranchBadge />}
          </div>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground text-pretty">
            Apagá lo que se terminó y prendelo cuando vuelve. Se ve al toque en la carta, en el
            salón y en la caja.
          </p>
        </div>
        <Button asChild variant="outline" size="sm" className="self-start">
          <a href={wholeBar ? `/carta/${tenantSlug}` : branchHref} target="_blank" rel="noopener">
            <Eye className="size-4" aria-hidden />
            Ver carta
          </a>
        </Button>
      </header>

      {context?.ready ? (
        <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
          <div className="space-y-4">
            {shown.map((branch) => (
              <Chalkboard
                key={branch.id}
                branch={branch}
                named={shown.length > 1}
                missing={missingIn(board.items, context.sales, branch.id, since, recentFrom)}
                when={when}
                onBack={(item) =>
                  void context.setSold({
                    branchId: branch.id,
                    itemIds: [item.id],
                    available: true,
                    what: { item: item.name },
                  })
                }
              />
            ))}
          </div>

          <div className="min-w-0 space-y-4">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <label htmlFor={searchId} className="sr-only">
                Buscar un producto
              </label>
              <Input
                id={searchId}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="¿Qué se terminó? Buscalo acá"
                autoComplete="off"
                enterKeyHint="search"
                className="h-12 rounded-xl bg-card pr-11 pl-10 text-base [&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Borrar lo buscado"
                  className="absolute top-1/2 right-1.5 grid size-9 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>

            {searching ? (
              results.items.length > 0 ? (
                <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/70 bg-card">
                  {results.items.map(({ entry }) => (
                    <ProductRow
                      key={entry.item.id}
                      item={entry.item}
                      where={entry.where}
                      branches={shown}
                    />
                  ))}
                </ul>
              ) : (
                <p className="rounded-2xl border border-dashed border-border/70 px-4 py-8 text-center text-sm text-muted-foreground text-pretty">
                  No hay nada en la carta que se llame «{query.trim()}».
                </p>
              )
            ) : (
              <Sections board={board} branches={shown} />
            )}
          </div>
        </div>
      ) : (
        <p className="rounded-2xl border border-dashed border-border/70 px-4 py-8 text-center text-sm text-muted-foreground">
          No pudimos leer qué hay y qué no. Recargá la página.
        </p>
      )}
    </div>
  )
}

/** Cuántos de «acá no se venden» se ven de entrada cuando no hay nada reciente. */
const MAX_RECENT = 12

/**
 * La pizarra del bar: lo que no hay, con la hora, y «Volvió» para ponerlo de vuelta. Lo que en esa sucursal no se vende
 * nunca queda plegado al pie.
 */
function Chalkboard({
  branch,
  named,
  missing,
  when,
  onBack,
}: {
  branch: BranchRef
  /** Con más de una a la vista, cada pizarra dice de cuál es. */
  named: boolean
  missing: { recent: MissingEntry[]; older: MissingEntry[] }
  when: (iso: string) => string
  onBack: (item: MenuItem) => void
}) {
  const [open, setOpen] = useState(false)
  const still = useReducedMotion()
  const titleId = useId()
  const { recent, older } = missing
  return (
    <section aria-labelledby={titleId} className="pizarra">
      <header className="flex items-baseline justify-between gap-3">
        <h2 id={titleId} className="pizarra-title">
          {recent.length === 0 ? 'Hay de todo' : 'No hay'}
        </h2>
        {named ? <span className="truncate text-xs opacity-75">{branch.name}</span> : null}
      </header>

      {recent.length > 0 ? (
        <ul className="mt-2">
          <AnimatePresence initial={false}>
            {recent.slice(0, open ? undefined : MAX_RECENT).map((entry) => (
              <motion.li
                key={entry.item.id}
                layout={!still}
                initial={still ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={still ? undefined : { opacity: 0, height: 0 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="overflow-hidden"
              >
                <MissingLine entry={entry} when={when} onBack={onBack} />
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      ) : (
        <p className="mt-1 text-sm opacity-80 text-pretty">
          Cuando se termine algo, buscalo y apagalo.
        </p>
      )}

      {older.length > 0 ? (
        <div className="mt-3 border-white/15 border-t border-dashed pt-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md text-left text-sm opacity-85 outline-none transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {recent.length === 0 ? 'Acá' : 'Y acá'} no{' '}
            {older.length === 1 ? 'se vende 1 producto' : `se venden ${older.length} productos`}
            <ChevronDown
              className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')}
              aria-hidden
            />
          </button>
          {open ? (
            <ul className="mt-1">
              {older.map((entry) => (
                <li key={entry.item.id}>
                  <MissingLine entry={entry} when={when} onBack={onBack} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function MissingLine({
  entry,
  when,
  onBack,
}: {
  entry: MissingEntry
  when: (iso: string) => string
  onBack: (item: MenuItem) => void
}) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="pizarra-item">{entry.item.name}</span>
        <span className="block text-xs opacity-70">
          {entry.since ? when(entry.since) : 'recién'}
        </span>
      </span>
      <button
        type="button"
        onClick={() => onBack(entry.item)}
        aria-label={`${entry.item.name}: volvió, ponerlo en la carta`}
        className="min-h-9 shrink-0 rounded-full border border-white/35 px-3.5 text-sm font-medium outline-none transition-[background-color,transform] hover:bg-white/12 focus-visible:ring-2 focus-visible:ring-white/70 active:scale-[0.97] pointer-coarse:min-h-11"
      >
        Volvió
      </button>
    </div>
  )
}

/** La carta por rubros, plegada: cada uno dice cuántos productos tiene y cuántos no hay. */
function Sections({
  board,
  branches,
}: {
  board: AvailabilityBoard
  branches: ReadonlyArray<BranchRef>
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  return (
    <ul className="space-y-2">
      {board.roots.map((root) => (
        <RootCard
          key={root.id}
          root={root}
          branches={branches}
          open={open.has(root.id)}
          onToggle={() => toggle(root.id)}
        />
      ))}
    </ul>
  )
}

function RootCard({
  root,
  branches,
  open,
  onToggle,
}: {
  root: CartaRoot
  branches: ReadonlyArray<BranchRef>
  open: boolean
  onToggle: () => void
}) {
  const context = useCartaBranch()
  const panelId = useId()
  const ids = root.sections.flatMap((section) => section.items.map((item) => item.id))
  const missing = context
    ? branches.reduce((sum, branch) => {
        const { sold, total } = countSold(context.sales, branch.id, ids)
        return sum + (total - sold)
      }, 0)
    : 0
  return (
    <li className="overflow-hidden rounded-2xl border border-border/70 bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex min-h-14 w-full items-center gap-3 px-4 text-left outline-none transition-colors hover:bg-(--cream-tint) focus-visible:bg-(--cream-tint)"
      >
        <span className="min-w-0 flex-1 truncate font-serif text-lg font-semibold tracking-tight">
          {root.name}
        </span>
        {missing > 0 ? (
          <span className="shrink-0 rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium tabular-nums">
            {missing === 1 ? '1 no hay' : `${missing} no hay`}
          </span>
        ) : null}
        <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
          {root.itemCount}
        </span>
        <ChevronDown
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>
      {open ? (
        <div id={panelId} className="border-t border-border/60">
          {root.sections.map((section) => (
            <div key={section.id}>
              {root.sections.length > 1 ? (
                <h3 className="bg-(--cream-tint) px-4 py-1.5 text-xs font-semibold text-muted-foreground">
                  {section.title}
                </h3>
              ) : null}
              <ul className="divide-y divide-border/60">
                {section.items.map((item) => (
                  <ProductRow key={item.id} item={item} branches={branches} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </li>
  )
}

function ProductRow({
  item,
  where,
  branches,
}: {
  item: MenuItem
  /** Dónde está en la carta: solo al buscar. */
  where?: string
  branches: ReadonlyArray<BranchRef>
}) {
  const context = useCartaBranch()
  if (!context) return null
  const only = branches.length === 1 ? branches[0] : undefined
  const off = branches.every((branch) => !isSoldIn(context.sales, branch.id, item.id))
  const cents = only ? priceIn(context.sales, only.id, item.id, item.price_cents) : item.price_cents
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span
        className={cn(
          'relative size-11 shrink-0 overflow-hidden rounded-lg bg-secondary transition-opacity',
          off && 'opacity-45 grayscale',
        )}
      >
        {item.image_url ? (
          <StorageImage src={item.image_url} alt="" sizes="44px" className="object-cover" />
        ) : null}
      </span>
      <span className={cn('min-w-0 flex-1 transition-opacity', off && 'opacity-60')}>
        <span
          className={cn(
            'block text-sm font-medium text-pretty',
            off && 'line-through decoration-2 decoration-destructive/70',
          )}
        >
          {item.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {where ? `${where} · ` : ''}
          {formatCents(cents, { decimals: 0 })}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1.5">
        {branches.map((branch) => (
          <HaySwitch
            key={branch.id}
            branch={branch}
            named={branches.length > 1}
            itemName={item.name}
            on={isSoldIn(context.sales, branch.id, item.id)}
            onChange={(next) =>
              void context.setSold({
                branchId: branch.id,
                itemIds: [item.id],
                available: next,
                what: { item: item.name },
              })
            }
          />
        ))}
      </span>
    </li>
  )
}

/**
 * El interruptor: grande, para el pulgar, con la palabra al lado. Lo que se toca es solo esto, no el renglón. Verde es que hay,
 * en cualquier sucursal: el color del Cerro es un rojo y prendido parecía apagado.
 */
function HaySwitch({
  branch,
  named,
  itemName,
  on,
  onChange,
}: {
  branch: BranchRef
  named: boolean
  itemName: string
  on: boolean
  onChange: (next: boolean) => void
}) {
  const id = useId()
  return (
    <label
      htmlFor={id}
      className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium pointer-coarse:min-h-11"
    >
      {named ? (
        <BranchAwning colors={[branch.color]} muted={!on} className="h-3 w-[1.15rem]" />
      ) : null}
      <span className={cn('w-12 text-right', on ? 'text-foreground' : 'text-muted-foreground')}>
        {on ? 'Hay' : 'No hay'}
      </span>
      <SwitchPrimitive.Root
        id={id}
        checked={on}
        onCheckedChange={onChange}
        aria-label={named ? `${itemName}: hay en ${branch.name}` : `${itemName}: hay`}
        className="inline-flex h-8 w-13 shrink-0 items-center rounded-full border-2 border-transparent bg-input shadow-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:bg-success"
      >
        <SwitchPrimitive.Thumb className="pointer-events-none block size-7 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0" />
      </SwitchPrimitive.Root>
    </label>
  )
}
