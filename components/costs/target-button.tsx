'use client'

import { Loader2, Pencil } from 'lucide-react'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { saveCostSettings } from '@/lib/costs/actions'
import { formatPct } from '@/lib/costs/format'
import type { CostSettings } from '@/lib/costs/types'
import { QtyInput } from './shared'

/** El techo de mercadería, que se cambia ahí mismo. */
export function TargetButton({ slug, settings }: { slug: string; settings: CostSettings }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState<number | null>(settings.targetCostPct)
  const [pending, startTransition] = useTransition()
  const valid = value !== null && value >= 5 && value <= 90
  const save = () => {
    if (!valid || value === null) return
    startTransition(async () => {
      const result = await saveCostSettings({
        slug,
        targetCostPct: value,
        priceStaleDays: settings.priceStaleDays,
      })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(`Techo de mercadería: ${formatPct(value / 100)}.`)
      setOpen(false)
    })
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setValue(settings.targetCostPct)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md font-semibold text-foreground underline decoration-dotted underline-offset-4 outline-none hover:decoration-solid focus-visible:ring-2 focus-visible:ring-ring"
        >
          {formatPct(settings.targetCostPct / 100)}
          <Pencil className="size-3" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3">
        <p className="text-sm font-semibold">El techo de mercadería</p>
        <p className="text-xs text-muted-foreground text-pretty">
          Qué parte del precio querés gastar en mercadería, como mucho. Lo usual en un bar con
          cocina es entre 28 y 35. Los platos que lo pasan se marcan, y el precio sugerido se
          calcula con este número.
        </p>
        <div className="flex items-center gap-2">
          <QtyInput
            value={value}
            onValue={setValue}
            aria-label="Techo de mercadería, en porcentaje del precio"
            className="w-20"
            invalid={!valid}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                save()
              }
            }}
          />
          <span className="text-sm text-muted-foreground">% del precio</span>
          <Button
            type="button"
            size="sm"
            className="ml-auto h-9 gap-1.5"
            disabled={pending || !valid}
            onClick={save}
          >
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            Guardar
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
