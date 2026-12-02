'use client'

import { Check, ChevronsUpDown } from 'lucide-react'
import Link from 'next/link'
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
import { nextDeliveryDate, relativeDayLabel } from '@/lib/purchasing/dates'
import type { PurSupplier } from '@/lib/purchasing/types'
import { cn } from '@/lib/utils'

/**
 * A quién se le pide un producto: el desplegable de la planilla, con los proveedores que ya están cargados. Primero el de
 * siempre (si es otro), después a los que ya se les está pidiendo, y al lado de cada uno cuándo entrega.
 */
export function SupplierSelect({
  slug,
  today,
  productName,
  suppliers,
  value,
  usualId,
  inUse,
  onChange,
  disabled = false,
}: {
  slug: string
  today: string
  productName: string
  /** Los prendidos. */
  suppliers: readonly PurSupplier[]
  value: PurSupplier | null
  /** El de siempre del insumo. */
  usualId: string | null
  /** A los que ya se les está armando un pedido. */
  inUse: ReadonlySet<string>
  onChange: (supplierId: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const { usual, current, rest } = useMemo(() => {
    const sorted = [...suppliers].sort((a, b) => a.name.localeCompare(b.name, 'es'))
    return {
      usual: sorted.filter((s) => s.id === usualId && s.id !== value?.id),
      current: sorted.filter((s) => inUse.has(s.id) && s.id !== usualId),
      rest: sorted.filter((s) => !inUse.has(s.id) && s.id !== usualId),
    }
  }, [suppliers, usualId, inUse, value?.id])
  // El de siempre, si es el que está puesto, va con los que ya se están pidiendo.
  const using = value && value.id === usualId ? [value, ...current] : current

  const option = (supplier: PurSupplier) => {
    const day = nextDeliveryDate(today, supplier.deliveryWeekdays, supplier.leadDays)
    return (
      <CommandItem
        key={supplier.id}
        value={supplier.name}
        onSelect={() => {
          setOpen(false)
          if (supplier.id !== value?.id) onChange(supplier.id)
        }}
        className="min-h-10 pointer-coarse:min-h-11"
      >
        <Check
          className={cn('size-4 shrink-0', supplier.id === value?.id ? 'opacity-100' : 'opacity-0')}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate">{supplier.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {day ? relativeDayLabel(day, today) : ''}
        </span>
      </CommandItem>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`Proveedor de ${productName}: ${value?.name ?? 'sin elegir'}`}
          className={cn(
            'flex h-9 w-full min-w-0 items-center justify-between gap-1.5 rounded-lg border bg-background px-2.5 text-left text-sm font-medium outline-none transition-colors hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60 pointer-coarse:h-11',
            value ? 'border-input' : 'border-warning text-warning-text',
          )}
        >
          <span className="truncate">{value?.name ?? 'Elegir…'}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(92vw,19rem)] p-0" align="end" collisionPadding={10}>
        <Command>
          <CommandInput placeholder="Buscar proveedor…" />
          <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height,24rem)-3.25rem))]">
            <CommandEmpty>
              No hay ninguno con ese nombre.{' '}
              <Link
                href={`/${slug}/compras/proveedores`}
                className="font-semibold underline underline-offset-4"
              >
                Cargarlo
              </Link>
            </CommandEmpty>
            {usual.length ? (
              <CommandGroup heading="El de siempre">{usual.map(option)}</CommandGroup>
            ) : null}
            {using.length ? (
              <CommandGroup heading="Ya les estás pidiendo">{using.map(option)}</CommandGroup>
            ) : null}
            {rest.length ? (
              <CommandGroup heading={using.length || usual.length ? 'Los demás' : 'Proveedores'}>
                {rest.map(option)}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
