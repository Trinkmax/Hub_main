'use client'

import { Check, ChevronRight, Minus, Search, X } from 'lucide-react'
import {
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatCentsShort } from '@/lib/money/format'
import { normalize, wordsOf } from '@/lib/pos/order/text'
import { type EditorItem, type EditorMenu, scopeCount } from '@/lib/promos/draft'
import {
  categoryState,
  type ScopeState,
  scopeItemIds,
  scopeLabel,
  toggleCategory,
  toggleItem,
  withSubcategories,
} from '@/lib/promos/scope'
import { EMPTY_SCOPE, type PromoScope } from '@/lib/promos/types'
import { cn } from '@/lib/utils'

/**
 * Elegir productos de la carta: un grupo entero (lo nuevo que se cargue ahí entra solo), productos sueltos, o toda la carta
 * menos algunos. Arriba se escribe y se marca lo que coincide de una; abajo, la carta por grupos.
 */
export function ScopeButton({
  value,
  onChange,
  menu,
  title,
  empty,
  allowAll = true,
  invalid = false,
  testId,
}: {
  value: PromoScope
  onChange: (next: PromoScope) => void
  menu: EditorMenu
  /** El título de la lista: «¿A qué productos?». */
  title: string
  /** Lo que dice el botón cuando no hay nada elegido. */
  empty: string
  allowAll?: boolean
  invalid?: boolean
  testId?: string
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const count = scopeCount(value, menu)
  const label = scopeLabel(value, menu, 4)
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-invalid={invalid || undefined}
        className={cn(
          'flex min-h-14 w-full items-center gap-3 rounded-xl border bg-card px-4 py-2.5 text-left shadow-xs outline-none transition-colors duration-(--duration-fast) hover:border-primary/40 hover:bg-(--cream-tint) focus-visible:ring-[3px] focus-visible:ring-ring/50',
          count === 0 && 'border-dashed',
          invalid && 'border-destructive',
        )}
        data-testid={testId}
      >
        <span className="min-w-0 flex-1">
          {count === 0 ? (
            <span className="text-muted-foreground">{empty}</span>
          ) : (
            <>
              <span className="block font-medium leading-snug">
                {label.charAt(0).toUpperCase() + label.slice(1)}
              </span>
              <span className="block text-sm text-muted-foreground">
                {count === 1 ? 'Un producto' : `${count} productos`}
              </span>
            </>
          )}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <ScopeDialog
          value={value}
          onChange={onChange}
          menu={menu}
          title={title}
          allowAll={allowAll}
          onClose={() => {
            setOpen(false)
            window.requestAnimationFrame(() => buttonRef.current?.focus())
          }}
        />
      ) : null}
    </>
  )
}

/** Un renglón que se marca: una casilla de verdad (con «algunos» incluido) y todo el renglón para tocar. */
function CheckRow({
  state,
  onToggle,
  className,
  testId,
  children,
}: {
  state: ScopeState
  onToggle: () => void
  className?: string
  testId?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return (
    <label
      className={cn(
        'flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-(--cream-tint) has-focus-visible:ring-2 has-focus-visible:ring-ring',
        className,
      )}
    >
      <input
        ref={ref}
        type="checkbox"
        checked={state === 'all'}
        onChange={onToggle}
        className="peer sr-only"
        data-testid={testId}
      />
      <span
        aria-hidden
        className={cn(
          'grid size-5.5 shrink-0 place-items-center rounded-md border-2 transition-colors duration-(--duration-fast)',
          state === 'none'
            ? 'border-input bg-card'
            : 'border-primary bg-primary text-primary-foreground',
        )}
      >
        {state === 'all' ? <Check className="size-3.5" strokeWidth={3.5} /> : null}
        {state === 'some' ? <Minus className="size-3.5" strokeWidth={3.5} /> : null}
      </span>
      {children}
    </label>
  )
}

type Node = { id: string; name: string; depth: number; items: EditorItem[]; hasMore: boolean }

/** La carta de arriba abajo: cada grupo con lo que cuelga directo de él. Sin los que no tienen nada. */
function walk(menu: EditorMenu): Node[] {
  const items = new Map<string, EditorItem[]>()
  for (const item of menu.items) {
    if (!item.active || !item.category_id) continue
    const list = items.get(item.category_id)
    if (list) list.push(item)
    else items.set(item.category_id, [item])
  }
  const children = new Map<string | null, EditorMenu['categories'][number][]>()
  const known = new Set(menu.categories.map((category) => category.id))
  for (const category of menu.categories) {
    const parent = category.parent_id && known.has(category.parent_id) ? category.parent_id : null
    const list = children.get(parent)
    if (list) list.push(category)
    else children.set(parent, [category])
  }
  const out: Node[] = []
  const visit = (parent: string | null, depth: number) => {
    for (const category of children.get(parent) ?? []) {
      const inside = withSubcategories(menu.categories, [category.id])
      const total = [...inside].reduce((sum, id) => sum + (items.get(id)?.length ?? 0), 0)
      if (total === 0 || depth > 8) continue
      out.push({
        id: category.id,
        name: category.name.trim(),
        depth,
        items: items.get(category.id) ?? [],
        hasMore: inside.size > 1,
      })
      visit(category.id, depth + 1)
    }
  }
  visit(null, 0)
  return out
}

function ScopeDialog({
  value,
  onChange,
  menu,
  title,
  allowAll,
  onClose,
}: {
  value: PromoScope
  onChange: (next: PromoScope) => void
  menu: EditorMenu
  title: string
  allowAll: boolean
  onClose: () => void
}) {
  const searchId = useId()
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  const nodes = useMemo(() => walk(menu), [menu])
  const chosen = useMemo(() => scopeItemIds(value, menu), [value, menu])
  // Los grupos con algunos elegidos abren a la vista: se entra a ver qué hay marcado.
  const [opened, setOpened] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        nodes.flatMap((node) => {
          const on = node.items.filter((item) => chosen.has(item.id)).length
          return on > 0 && on < node.items.length ? [node.id] : []
        }),
      ),
  )
  const path = useMemo(() => new Map(nodes.map((node) => [node.id, node.name])), [nodes])
  const count = scopeCount(value, menu)

  const tokens = normalize(deferred).split(' ').filter(Boolean)
  const found =
    tokens.length === 0
      ? []
      : menu.items.filter((item) => {
          if (!item.active) return false
          const words = [...wordsOf(item.name), ...wordsOf(path.get(item.category_id ?? '') ?? '')]
          return tokens.every((token) => words.some((word) => word.startsWith(token)))
        })
  const allFound = found.length > 0 && found.every((item) => chosen.has(item.id))

  const toggleFound = () => {
    let next = value
    for (const item of found) {
      if (chosen.has(item.id) === allFound) next = toggleItem(next, item.id, menu)
    }
    onChange(next)
  }

  const row = (item: EditorItem, where: string | null) => {
    const on = chosen.has(item.id)
    return (
      <li key={item.id}>
        <CheckRow
          state={on ? 'all' : 'none'}
          onToggle={() => onChange(toggleItem(value, item.id, menu))}
          className="min-h-11"
          testId={`scope-item-${item.id}`}
        >
          <span className="min-w-0 flex-1 text-sm">
            <span className={cn(on && 'font-medium')}>{item.name}</span>
            {where ? <span className="block text-xs text-muted-foreground">{where}</span> : null}
          </span>
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
            {formatCentsShort(item.price_cents)}
          </span>
        </CheckRow>
      </li>
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          // Con mouse, a escribir de una; en el celular, sin que salte el teclado arriba de la lista.
          event.preventDefault()
          const search = document.getElementById(searchId)
          if (window.matchMedia('(pointer: fine)').matches) search?.focus()
          else if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
        }}
        data-testid="scope-dialog"
      >
        <header className="shrink-0 space-y-3 border-b border-border/60 px-4 pt-4 pb-3 sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <DialogTitle className="font-serif text-xl font-semibold tracking-tight">
                {title}
              </DialogTitle>
              <DialogDescription className="text-sm">
                Si marcás un grupo, lo nuevo que cargues ahí entra solo.
              </DialogDescription>
            </div>
            <DialogClose className="-mt-1 -mr-1 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
              <X className="size-5" aria-hidden />
              <span className="sr-only">Cerrar</span>
            </DialogClose>
          </div>
          <label
            htmlFor={searchId}
            className="flex h-11 items-center gap-2.5 rounded-xl border border-input bg-card px-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
          >
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="sr-only">Buscar un producto</span>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar: lomo, fernet, coca…"
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm [&::-webkit-search-cancel-button]:hidden"
              data-testid="scope-search"
            />
          </label>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2.5 sm:px-3.5">
          {tokens.length > 0 ? (
            found.length === 0 ? (
              <p className="px-2 py-6 text-sm text-muted-foreground">
                No hay nada con «{deferred.trim()}» en la carta.
              </p>
            ) : (
              <>
                {found.length > 1 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mb-1.5 ml-2"
                    onClick={toggleFound}
                    data-testid="scope-all-found"
                  >
                    {allFound ? `Sacar los ${found.length}` : `Marcar los ${found.length}`}
                  </Button>
                ) : null}
                <ul>{found.map((item) => row(item, path.get(item.category_id ?? '') ?? null))}</ul>
              </>
            )
          ) : (
            <>
              {allowAll ? (
                <CheckRow
                  state={value.all ? (value.except.length > 0 ? 'some' : 'all') : 'none'}
                  onToggle={() =>
                    onChange(
                      value.all && value.except.length === 0
                        ? EMPTY_SCOPE
                        : { ...EMPTY_SCOPE, all: true },
                    )
                  }
                  className="min-h-12 font-medium"
                  testId="scope-all"
                >
                  Toda la carta
                </CheckRow>
              ) : null}
              <ul>
                {nodes.map((node) => {
                  const state = categoryState(value, node.id, menu)
                  const isOpen = opened.has(node.id)
                  return (
                    <li key={node.id} style={{ paddingInlineStart: `${node.depth * 1.5}rem` }}>
                      <div className="flex items-center gap-1">
                        <CheckRow
                          state={state}
                          onToggle={() => onChange(toggleCategory(value, node.id, menu))}
                          className={cn(
                            'min-h-12 min-w-0 flex-1',
                            node.depth === 0 && 'font-medium',
                          )}
                          testId={`scope-category-${node.id}`}
                        >
                          <span className="min-w-0 flex-1">{node.name}</span>
                        </CheckRow>
                        {node.items.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`Ver los productos de ${node.name}`}
                            onClick={() =>
                              setOpened((current) => {
                                const next = new Set(current)
                                if (!next.delete(node.id)) next.add(node.id)
                                return next
                              })
                            }
                            className="flex h-11 items-center gap-1 rounded-lg px-2.5 text-sm text-muted-foreground outline-none tabular-nums hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {node.items.length}
                            <ChevronRight
                              className={cn(
                                'size-4 transition-transform duration-(--duration-fast) motion-reduce:transition-none',
                                isOpen && 'rotate-90',
                              )}
                              aria-hidden
                            />
                          </button>
                        ) : null}
                      </div>
                      {isOpen ? (
                        <ul className="mb-1 ml-6">{node.items.map((item) => row(item, null))}</ul>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <p className="min-w-0 truncate text-sm text-muted-foreground" aria-live="polite">
            {count === 0 ? 'Nada marcado' : count === 1 ? '1 producto' : `${count} productos`}
          </p>
          <Button type="button" onClick={onClose} data-testid="scope-done">
            Listo
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  )
}
