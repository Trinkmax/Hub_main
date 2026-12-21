'use client'

import { Check, CookingPot, Package } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatUnitCost } from '@/lib/costs/format'
import { suggestTargets } from '@/lib/costs/suggest'
import type { TargetOption } from '@/lib/costs/view'
import { cn } from '@/lib/utils'

export type PickedTarget = TargetOption | 'free' | 'none'

/**
 * Elegir a qué apunta un ingrediente: un insumo de Compras o una preparación. Arriba van los que se parecen a lo que
 * dice el renglón; escribiendo se busca en todos. `children` es el botón que lo abre.
 */
export function TargetPicker({
  options,
  value,
  label,
  blocked,
  onPick,
  allowFree = true,
  allowNone = true,
  align = 'start',
  children,
}: {
  options: ReadonlyArray<TargetOption>
  /** La clave de lo elegido hoy (`i:…` o `r:…`). */
  value: string | null
  /** Lo que dice el renglón, para sugerir parecidos. */
  label: string
  /** Las que no se pueden elegir (la misma ficha y las que ya la llevan adentro). */
  blocked?: ReadonlySet<string>
  onPick: (picked: PickedTarget) => void
  allowFree?: boolean
  allowNone?: boolean
  align?: 'start' | 'end' | 'center'
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const usable = useMemo(() => options.filter((o) => !blocked?.has(o.key)), [options, blocked])
  const suggested = useMemo(() => {
    if (!open || label.trim() === '') return []
    const byKey = new Map(usable.map((o) => [o.key, o]))
    return suggestTargets(
      label,
      usable.map((o) => ({ target: { kind: o.kind, id: o.id }, name: o.name })),
      4,
    )
      .map((s) => byKey.get(`${s.target.kind === 'item' ? 'i' : 'r'}:${s.target.id}`))
      .filter((o): o is TargetOption => o !== undefined)
  }, [open, label, usable])
  const suggestedKeys = new Set(suggested.map((o) => o.key))
  const preps = usable.filter((o) => o.kind === 'recipe' && !suggestedKeys.has(o.key))
  const items = usable.filter((o) => o.kind === 'item' && !suggestedKeys.has(o.key))

  const pick = (picked: PickedTarget) => {
    setOpen(false)
    onPick(picked)
  }

  const row = (option: TargetOption, group: string) => (
    <CommandItem
      key={`${group}-${option.key}`}
      value={`${option.name} ${option.hint ?? ''} ${group}`}
      onSelect={() => pick(option)}
      className="min-h-11 items-start gap-2.5 py-2"
    >
      <span
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md',
          option.kind === 'recipe'
            ? 'bg-primary/12 text-primary'
            : 'bg-secondary text-muted-foreground',
        )}
      >
        {option.kind === 'recipe' ? (
          <CookingPot className="size-3.5" aria-hidden />
        ) : (
          <Package className="size-3.5" aria-hidden />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{option.name}</span>
        {option.hint ? (
          <span className="block truncate text-xs text-muted-foreground">{option.hint}</span>
        ) : null}
      </span>
      <span className="shrink-0 pt-0.5 text-right text-xs tabular-nums text-muted-foreground">
        {option.unitCents === null
          ? option.kind === 'item'
            ? 'sin precio'
            : option.empty
              ? 'sin receta'
              : '—'
          : formatUnitCost(option.unitCents, option.base)}
      </span>
      <Check
        className={cn('mt-0.5 size-4 shrink-0', option.key === value ? 'opacity-100' : 'opacity-0')}
        aria-hidden
      />
    </CommandItem>
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-[min(94vw,26rem)] p-0" align={align} collisionPadding={10}>
        <Command>
          <CommandInput placeholder="Buscar un insumo o una preparación…" />
          <CommandList className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height,26rem)-3.25rem))]">
            <CommandEmpty>
              No hay ninguno con ese nombre. Los insumos se cargan en Compras › Insumos.
            </CommandEmpty>
            {suggested.length > 0 ? (
              <CommandGroup heading={`Se parecen a «${label.trim()}»`}>
                {suggested.map((o) => row(o, 'parecidos'))}
              </CommandGroup>
            ) : null}
            {preps.length > 0 ? (
              <CommandGroup heading="Preparaciones">
                {preps.map((o) => row(o, 'preparaciones'))}
              </CommandGroup>
            ) : null}
            {items.length > 0 ? (
              <CommandGroup heading="Insumos de Compras">
                {items.map((o) => row(o, 'insumos'))}
              </CommandGroup>
            ) : null}
            {allowFree || allowNone ? (
              <>
                <CommandSeparator />
                <CommandGroup>
                  {allowFree ? (
                    <CommandItem
                      value="no suma costo agua sal a gusto"
                      onSelect={() => pick('free')}
                      className="min-h-11"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">No suma costo</span>
                        <span className="block text-xs text-muted-foreground">
                          Agua, sal a gusto, lo que no vale la pena contar.
                        </span>
                      </span>
                    </CommandItem>
                  ) : null}
                  {allowNone && value !== null ? (
                    <CommandItem
                      value="dejar sin vincular quitar"
                      onSelect={() => pick('none')}
                      className="min-h-11"
                    >
                      <span className="font-medium">Dejarlo sin vincular</span>
                    </CommandItem>
                  ) : null}
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
