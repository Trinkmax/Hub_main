'use client'

import { ArrowRight, Check, CookingPot, Link2, Loader2, Package } from 'lucide-react'
import Link from 'next/link'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { linkLines, saveEquiv } from '@/lib/costs/actions'
import type { MissingEquiv, Pending, UnlinkedGroup } from '@/lib/costs/pending'
import { costRoutes } from '@/lib/costs/routes'
import type { LineTarget } from '@/lib/costs/types'
import type { TargetOption } from '@/lib/costs/view'
import { Eyebrow, QtyInput } from '../shared'
import { type PickedTarget, TargetPicker } from '../target-picker'

const EQUIV_ASK: Record<MissingEquiv['field'], { ask: (name: string) => string; unit: string }> = {
  gPerU: { ask: (name) => `¿Cuánto pesa una unidad de ${name}?`, unit: 'g' },
  mlPerU: { ask: (name) => `¿Cuántos mililitros trae una unidad de ${name}?`, unit: 'ml' },
  kgPerL: { ask: (name) => `¿Cuánto pesa un litro de ${name}?`, unit: 'kg' },
}

function recipesText(recipes: ReadonlyArray<{ name: string }>): string {
  const names = recipes.slice(0, 3).map((r) => r.name)
  const more = recipes.length - names.length
  return `${names.join(', ')}${more > 0 ? ` y ${more} más` : ''}`
}

/**
 * Lo que falta para que los números cierren, de lo que más destraba a lo que menos. Cada renglón es UNA decisión,
 * aunque resuelva nueve fichas.
 */
export function PendingSheet({
  slug,
  open,
  onOpenChange,
  pending,
  options,
}: {
  slug: string
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: Pending
  options: ReadonlyArray<TargetOption>
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        <SheetHeader className="border-b border-border/60">
          <SheetTitle className="font-display text-xl">Para completar</SheetTitle>
          <SheetDescription>
            Mientras falte algo, el costo de esas fichas es «por lo menos». Cada cosa de acá se
            resuelve una sola vez.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-7 overflow-y-auto px-4 py-4">
          {pending.total === 0 ? (
            <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Check className="size-4 text-success" aria-hidden />
              No falta nada: todas las fichas tienen su costo completo.
            </p>
          ) : null}

          {pending.unlinked.length > 0 ? (
            <section className="space-y-2.5">
              <div>
                <Eyebrow>Ingredientes sin vincular · {pending.unlinked.length}</Eyebrow>
                <p className="mt-1 text-sm text-muted-foreground text-pretty">
                  La ficha los nombra, pero no se sabe qué insumo de Compras son. Si el insumo no
                  existe, se carga en Compras › Insumos y aparece acá.
                </p>
              </div>
              <ul className="space-y-2">
                {pending.unlinked.map((group) => (
                  <UnlinkedRow key={group.key} slug={slug} group={group} options={options} />
                ))}
              </ul>
            </section>
          ) : null}

          {pending.missingEquivs.length > 0 ? (
            <section className="space-y-2.5">
              <div>
                <Eyebrow>Falta un dato para la cuenta · {pending.missingEquivs.length}</Eyebrow>
                <p className="mt-1 text-sm text-muted-foreground text-pretty">
                  Se compran en una medida y las fichas los piden en otra.
                </p>
              </div>
              <ul className="space-y-2">
                {pending.missingEquivs.map((entry) => (
                  <EquivRow
                    key={`${entry.target.kind}:${entry.target.id}:${entry.field}`}
                    slug={slug}
                    entry={entry}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {pending.missingPrices.length > 0 ? (
            <section className="space-y-2.5">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <Eyebrow>Insumos sin precio · {pending.missingPrices.length}</Eyebrow>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Las fichas los usan y todavía no se sabe cuánto cuestan.
                  </p>
                </div>
                <Button asChild size="sm" className="h-9 shrink-0 gap-1.5">
                  <Link href={costRoutes.prices(slug)}>
                    Ponerles precio
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              </div>
              <ul className="divide-y divide-border/60 rounded-xl border bg-card">
                {pending.missingPrices.slice(0, 12).map((item) => (
                  <li
                    key={item.itemId}
                    className="flex items-center justify-between gap-3 px-3.5 py-2 text-sm"
                  >
                    <span className="min-w-0 truncate">
                      {item.name}
                      {item.supplierName ? (
                        <span className="text-muted-foreground"> · {item.supplierName}</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {item.recipes} {item.recipes === 1 ? 'ficha' : 'fichas'}
                    </span>
                  </li>
                ))}
                {pending.missingPrices.length > 12 ? (
                  <li className="px-3.5 py-2 text-xs text-muted-foreground">
                    y {pending.missingPrices.length - 12} más
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}

          {pending.emptyPreps.length > 0 ? (
            <section className="space-y-2.5">
              <div>
                <Eyebrow>Preparaciones sin receta · {pending.emptyPreps.length}</Eyebrow>
                <p className="mt-1 text-sm text-muted-foreground text-pretty">
                  Otras fichas las llevan, pero no se cargó qué llevan ellas.
                </p>
              </div>
              <ul className="divide-y divide-border/60 rounded-xl border bg-card">
                {pending.emptyPreps.map((prep) => (
                  <li key={prep.recipeId}>
                    <Link
                      href={costRoutes.recipe(slug, prep.recipeId, 'prep')}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm outline-none transition-colors hover:bg-cream-tint focus-visible:bg-cream-tint"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <CookingPot className="size-4 shrink-0 text-primary" aria-hidden />
                        <span className="truncate font-medium">{prep.name}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                        {prep.usedIn > 0
                          ? `en ${prep.usedIn} ${prep.usedIn === 1 ? 'ficha' : 'fichas'}`
                          : 'sin usar'}
                        <ArrowRight className="size-3.5" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {pending.missingQty.length > 0 ? (
            <section className="space-y-2.5">
              <Eyebrow>Ingredientes sin cantidad · {pending.missingQty.length}</Eyebrow>
              <ul className="divide-y divide-border/60 rounded-xl border bg-card">
                {pending.missingQty.slice(0, 15).map((line) => (
                  <li key={line.lineId}>
                    <Link
                      href={costRoutes.recipe(slug, line.recipeId)}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm outline-none transition-colors hover:bg-cream-tint focus-visible:bg-cream-tint"
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-medium">{line.label}</span>
                        <span className="text-muted-foreground"> · {line.recipeName}</span>
                      </span>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function UnlinkedRow({
  slug,
  group,
  options,
}: {
  slug: string
  group: UnlinkedGroup
  options: ReadonlyArray<TargetOption>
}) {
  const [pending, startTransition] = useTransition()
  const apply = (target: LineTarget | { kind: 'free' }, name: string) => {
    startTransition(async () => {
      const result = await linkLines({ slug, lineIds: group.lineIds, target })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(
        target.kind === 'free'
          ? `«${group.label}» ya no suma costo en ${result.linked === 1 ? '1 renglón' : `${result.linked} renglones`}.`
          : `«${group.label}» → ${name} en ${result.linked === 1 ? '1 renglón' : `${result.linked} renglones`}.`,
        {
          description:
            result.skipped > 0
              ? `${result.skipped} quedaron como estaban: esa preparación ya lleva a esas fichas.`
              : undefined,
        },
      )
    })
  }
  const onPick = (picked: PickedTarget) => {
    if (picked === 'none') return
    if (picked === 'free') apply({ kind: 'free' }, '')
    else apply({ kind: picked.kind, id: picked.id }, picked.name)
  }
  return (
    <li className="rounded-xl border bg-card px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{group.label}</p>
          <p className="text-xs text-muted-foreground text-pretty">
            {group.lineIds.length === 1 ? '1 renglón' : `${group.lineIds.length} renglones`} ·{' '}
            {recipesText(group.recipes)}
          </p>
        </div>
        {pending ? (
          <Loader2
            className="mt-1 size-4 shrink-0 animate-spin text-muted-foreground"
            aria-label="Guardando"
          />
        ) : null}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {group.suggestions.slice(0, 2).map((s) => (
          <button
            key={`${s.target.kind}:${s.target.id}`}
            type="button"
            disabled={pending}
            onClick={() => apply(s.target, s.name)}
            className="inline-flex h-9 max-w-full items-center gap-1.5 rounded-full border border-primary/30 bg-primary/8 px-3 text-sm font-medium text-primary outline-none transition-colors hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50 pointer-coarse:h-11"
          >
            {s.target.kind === 'recipe' ? (
              <CookingPot className="size-3.5 shrink-0" aria-hidden />
            ) : (
              <Package className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="truncate">Es {s.name}</span>
          </button>
        ))}
        <TargetPicker
          options={options}
          value={null}
          label={group.label}
          onPick={onPick}
          allowNone={false}
          align="end"
        >
          <button
            type="button"
            disabled={pending}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-dashed border-border px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50 pointer-coarse:h-11"
          >
            <Link2 className="size-3.5" aria-hidden />
            {group.suggestions.length > 0 ? 'Es otro…' : 'Elegir cuál es…'}
          </button>
        </TargetPicker>
      </div>
    </li>
  )
}

function EquivRow({ slug, entry }: { slug: string; entry: MissingEquiv }) {
  const [value, setValue] = useState<number | null>(null)
  const [pending, startTransition] = useTransition()
  const ask = EQUIV_ASK[entry.field]
  const save = () => {
    if (value === null || value <= 0) return
    startTransition(async () => {
      const result = await saveEquiv({ slug, target: entry.target, field: entry.field, value })
      if (!result.ok) toast.error(result.message)
      else toast.success(`${entry.name}: listo, ya se calcula.`)
    })
  }
  return (
    <li className="rounded-xl border bg-card px-3.5 py-3">
      <p className="font-medium text-pretty">{ask.ask(entry.name)}</p>
      <p className="text-xs text-muted-foreground text-pretty">
        Lo piden así: {recipesText(entry.recipes)}.
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <QtyInput
          value={value}
          onValue={setValue}
          aria-label={ask.ask(entry.name)}
          className="w-24"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              save()
            }
          }}
        />
        <span className="text-sm text-muted-foreground">{ask.unit}</span>
        <Button
          type="button"
          size="sm"
          className="ml-auto h-9 gap-1.5"
          disabled={pending || value === null || value <= 0}
          onClick={save}
        >
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Guardar
        </Button>
      </div>
    </li>
  )
}
