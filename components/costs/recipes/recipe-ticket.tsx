'use client'

import { Check, Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { RecipeCost } from '@/lib/costs/engine'
import { formatCost, formatPct, formatUnitCost } from '@/lib/costs/format'
import { suggestedPriceCents } from '@/lib/costs/products'
import { isSold } from '@/lib/costs/types'
import { perBaseText } from '@/lib/costs/units'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { CostBar, Eyebrow, QtyInput } from '../shared'
import type { Draft, DraftLine, DraftProduct } from './draft'

export type MenuChoice = {
  id: string
  name: string
  category: string | null
  priceCents: number
  /** Un rubro que solo existe para cobrar (los «E-…» de los eventos). */
  posOnly: boolean
  /** La ficha que hoy tiene este producto (si es otra, al guardar pasa a esta). */
  recipeId: string | null
  recipeName: string | null
}

/**
 * El costado de la ficha: lo que cuesta la porción, con qué se vende y cuánto queda. Se mueve con cada tecla.
 */
export function RecipeTicket({
  draft,
  cost,
  lines,
  menu,
  recipeId,
  targetCostPct,
  onProducts,
}: {
  draft: Draft
  cost: RecipeCost
  /** Los renglones que cuentan, en el mismo orden que `cost.lines`. */
  lines: DraftLine[]
  menu: ReadonlyArray<MenuChoice>
  recipeId: string | null
  targetCostPct: number
  onProducts: (products: DraftProduct[]) => void
}) {
  const menuById = useMemo(() => new Map(menu.map((m) => [m.id, m])), [menu])
  const unit = cost.unitCents
  const isDish = draft.kind === 'dish'
  const isEvent = draft.kind === 'event'
  const sold = isSold(draft.kind)
  // Un evento se cobra con su producto «E-…»; un plato, con uno de la carta. Lo ya elegido queda siempre a la vista.
  const choices = useMemo(() => {
    const chosen = new Set(draft.products.map((p) => p.menuItemId))
    const some = menu.some((m) => m.posOnly)
    return menu.filter((m) => chosen.has(m.id) || !isEvent === !m.posOnly || (isEvent && !some))
  }, [menu, draft.products, isEvent])
  const anatomy = useMemo(() => {
    const rows = cost.lines
      .map((result, index) => ({ label: lines[index]?.label ?? '', cents: result.cents ?? 0 }))
      .filter((row) => row.cents > 0)
      .sort((a, b) => b.cents - a.cents)
    const top = rows.slice(0, 5)
    const rest = rows.slice(5).reduce((sum, row) => sum + row.cents, 0)
    return rest > 0 ? [...top, { label: `Lo demás (${rows.length - 5})`, cents: rest }] : top
  }, [cost.lines, lines])

  return (
    <div className="card-hairline overflow-hidden rounded-2xl border bg-card shadow-xs">
      <div className="space-y-1 px-5 pt-5 pb-4">
        <Eyebrow>
          {isDish
            ? 'Cuesta la porción'
            : isEvent
              ? 'Cuesta por persona'
              : `Cuesta ${perBaseText(cost.base)}`}
        </Eyebrow>
        <p className="font-display text-4xl leading-none font-semibold tracking-tight tabular-nums">
          {unit === null ? '—' : formatCost(unit)}
        </p>
        <p className="text-sm text-muted-foreground text-pretty">
          {cost.empty
            ? 'Cargá los ingredientes y el costo aparece solo.'
            : cost.complete
              ? isDish
                ? 'De mercadería, con los precios de hoy.'
                : isEvent
                  ? `De mercadería. Todo el evento sale ${formatCost(cost.totalCents)}.`
                  : `El lote entero sale ${formatCost(cost.totalCents)}.`
              : `Por lo menos: ${cost.issues === 1 ? 'falta resolver 1 ingrediente' : `faltan resolver ${cost.issues} ingredientes`}.`}
        </p>
      </div>

      {sold ? (
        <div className="border-t border-border/70 px-5 py-4">
          <Eyebrow>{isEvent ? 'Se cobra como' : 'Se vende como'}</Eyebrow>
          {draft.products.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground text-pretty">
              {isEvent
                ? 'Todavía no está unida al producto con el que se cobra en el salón (los «E-…»): sin eso no se puede decir cuánto deja.'
                : 'Todavía no está unida a un producto de la carta: sin eso no se puede decir cuánto deja.'}
            </p>
          ) : (
            <ul className="mt-2 space-y-3">
              {draft.products.map((product) => {
                const item = menuById.get(product.menuItemId)
                if (!item) return null
                const productCost = unit === null ? null : unit * product.portions
                const pct =
                  productCost === null || item.priceCents <= 0
                    ? null
                    : productCost / item.priceCents
                return (
                  <li key={product.menuItemId} className="space-y-1.5">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{item.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {item.category ? `${item.category} · ` : ''}
                          {formatCentsShort(item.priceCents)}
                        </p>
                      </div>
                      <div
                        className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                        title={
                          isEvent
                            ? 'Cuántas personas cubre cada unidad que se cobra (una entrada = 1)'
                            : 'Cuántas porciones de la ficha lleva este producto (media pizza = 0,5)'
                        }
                      >
                        ×
                        <QtyInput
                          value={product.portions}
                          onValue={(portions) =>
                            onProducts(
                              draft.products.map((p) =>
                                p.menuItemId === product.menuItemId
                                  ? { ...p, portions: portions ?? 0 }
                                  : p,
                              ),
                            )
                          }
                          aria-label={`Porciones de la ficha que lleva ${item.name}`}
                          className="h-8 w-14 px-1.5 text-sm pointer-coarse:h-10"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onProducts(
                            draft.products.filter((p) => p.menuItemId !== product.menuItemId),
                          )
                        }
                        className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-10"
                        aria-label={`Sacar ${item.name}`}
                      >
                        <X className="size-4" aria-hidden />
                      </button>
                    </div>
                    <CostBar
                      costPct={pct}
                      targetPct={targetCostPct}
                      incomplete={!cost.complete}
                      size="md"
                    />
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span
                        className={cn(
                          'tabular-nums',
                          pct !== null && pct * 100 > targetCostPct
                            ? 'font-semibold text-destructive'
                            : 'text-muted-foreground',
                        )}
                      >
                        {pct === null ? 'Sin costo todavía' : `${formatPct(pct)} es mercadería`}
                      </span>
                      <span className="font-semibold tabular-nums">
                        {productCost === null
                          ? ''
                          : `Deja ${formatCost(item.priceCents - productCost)}${pct === null ? '' : ` (${formatPct(1 - pct)})`}`}
                      </span>
                    </div>
                    {productCost !== null && pct !== null && pct * 100 > targetCostPct ? (
                      <p className="text-xs text-muted-foreground text-pretty">
                        Para que la mercadería sea el {formatPct(targetCostPct / 100)}, tendría que
                        venderse a{' '}
                        <span className="font-semibold text-foreground">
                          {formatCentsShort(suggestedPriceCents(productCost, targetCostPct))}
                        </span>
                        .
                      </p>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
          <ProductPicker
            menu={choices}
            chosen={draft.products}
            recipeId={recipeId}
            label={isEvent ? 'Producto con el que se cobra' : 'Producto de la carta'}
            onAdd={(menuItemId) => onProducts([...draft.products, { menuItemId, portions: 1 }])}
          />
          {draft.products.length > 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">
              El precio de venta es el de la carta: se cambia allá.
            </p>
          ) : null}
          {draft.products.length === 0 && unit !== null ? (
            <p className="mt-3 rounded-lg bg-secondary/60 px-3 py-2 text-xs text-muted-foreground text-pretty">
              Para que la mercadería sea el {formatPct(targetCostPct / 100)} del precio, habría que
              venderla a{' '}
              <span className="font-semibold text-foreground">
                {formatCentsShort(suggestedPriceCents(unit, targetCostPct))}
              </span>
              .
            </p>
          ) : null}
        </div>
      ) : null}

      {anatomy.length > 0 ? (
        <div className="border-t border-border/70 px-5 py-4">
          <Eyebrow>De qué está hecho el costo</Eyebrow>
          <ul className="mt-2.5 space-y-2">
            {anatomy.map((row) => {
              const share = cost.totalCents > 0 ? row.cents / cost.totalCents : 0
              return (
                <li key={row.label} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate">{row.label}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {formatPct(share)}
                    </span>
                  </div>
                  <span
                    className="block h-1.5 overflow-hidden rounded-full bg-secondary"
                    aria-hidden
                  >
                    <span
                      className="block h-full rounded-full bg-warning"
                      style={{ width: `${Math.min(share * 100, 100)}%` }}
                    />
                  </span>
                </li>
              )
            })}
          </ul>
          {!isDish && unit !== null ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {formatUnitCost(unit, cost.base)} en las fichas que la llevan.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function ProductPicker({
  menu,
  chosen,
  recipeId,
  label,
  onAdd,
}: {
  menu: ReadonlyArray<MenuChoice>
  chosen: ReadonlyArray<DraftProduct>
  recipeId: string | null
  label: string
  onAdd: (menuItemId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const taken = new Set(chosen.map((p) => p.menuItemId))
  const groups = useMemo(() => {
    const map = new Map<string, MenuChoice[]>()
    for (const item of menu) {
      const key = item.category ?? 'Sin categoría'
      const list = map.get(key) ?? []
      list.push(item)
      map.set(key, list)
    }
    return [...map.entries()]
  }, [menu])
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg px-1.5 text-sm font-medium text-primary outline-none transition-colors hover:bg-primary/8 focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-11"
        >
          <Plus className="size-4" aria-hidden />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(94vw,24rem)] p-0" align="end" collisionPadding={10}>
        <Command>
          <CommandInput placeholder="Buscar en la carta…" />
          <CommandList className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height,26rem)-3.25rem))]">
            <CommandEmpty>No hay ningún producto con ese nombre en la carta.</CommandEmpty>
            {groups.map(([category, items]) => (
              <CommandGroup key={category} heading={category}>
                {items.map((item) => {
                  const mine = taken.has(item.id)
                  const elsewhere = item.recipeId !== null && item.recipeId !== recipeId
                  return (
                    <CommandItem
                      key={item.id}
                      value={`${item.name} ${category} ${item.id}`}
                      disabled={mine}
                      onSelect={() => {
                        setOpen(false)
                        onAdd(item.id)
                      }}
                      className="min-h-11 items-start gap-2 py-2"
                    >
                      <Check
                        className={cn('mt-0.5 size-4 shrink-0', mine ? 'opacity-100' : 'opacity-0')}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.name}</span>
                        {elsewhere ? (
                          <span className="block truncate text-xs text-warning-text">
                            Hoy está en «{item.recipeName}»: pasa a esta
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">
                        {formatCentsShort(item.priceCents)}
                      </span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
