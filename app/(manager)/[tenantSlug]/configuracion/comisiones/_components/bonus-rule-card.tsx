'use client'

import { Sparkles } from 'lucide-react'
import { useId, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { reach } from '@/lib/actions/reach'
import { upsertBonusRule } from '@/lib/salon/actions'
import type { CommissionBonusRuleRow } from '@/lib/salon/types'

/** Lo que se propone al tildar «compró sola menos del…»: lo que acordaron en HUB (02/12/2026). */
const DEFAULT_DIRECT_PCT = 65

export function BonusRuleCard({
  tenantSlug,
  initial,
  sellsOnline,
  today,
}: {
  tenantSlug: string
  initial: CommissionBonusRuleRow | null
  /** El bar vende eventos online: recién ahí las condiciones tienen sentido. */
  sellsOnline: boolean
  /** Hoy en el bar, YYYY-MM-DD: desde cuándo valen las condiciones si no se elige otra cosa. */
  today: string
}) {
  const ids = useId()
  const [bonus, setBonus] = useState(initial?.bonus_per_guest_cents ?? 20000)
  const [active, setActive] = useState(initial?.active ?? true)
  const [requiresAds, setRequiresAds] = useState(
    Boolean(initial?.online_from && initial.online_requires_ads),
  )
  const [limitsDirect, setLimitsDirect] = useState(
    Boolean(initial?.online_from && initial.online_max_direct_pct !== null),
  )
  const [directPct, setDirectPct] = useState(
    String(initial?.online_max_direct_pct ?? DEFAULT_DIRECT_PCT),
  )
  const [from, setFrom] = useState(initial?.online_from ?? today)
  const [pending, startTransition] = useTransition()
  const conditioned = requiresAds || limitsDirect

  function save() {
    startTransition(async () => {
      const r = await reach(
        upsertBonusRule(tenantSlug, {
          scope: 'scheduled_event_full',
          bonus_per_guest_cents: bonus,
          active,
          ...(sellsOnline
            ? {
                online: {
                  requires_ads: requiresAds,
                  // Vacío no es «sin tope»: que lo diga el server en vez de guardar otra cosa.
                  max_direct_pct: limitsDirect ? Number(directPct || Number.NaN) : null,
                  from: conditioned ? from : null,
                },
              }
            : {}),
        } as Record<string, unknown>),
      )
      if (r.ok) toast.success('Extra guardado.')
      else toast.error(r.message)
    })
  }

  return (
    <div className="space-y-5 rounded-xl border bg-card/60 p-5">
      <header className="flex items-center gap-2">
        <Sparkles className="size-5 text-amber-500" aria-hidden />
        <div>
          <h2 className="font-serif text-base font-semibold">Extra por función llena</h2>
          <p className="text-xs text-muted-foreground">
            Cuando un evento del calendario se llena, cada gestor cobra este extra por persona
            reservada.
          </p>
        </div>
      </header>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="w-44 space-y-1.5">
          <Label htmlFor={`${ids}-monto`} className="text-[11px] uppercase tracking-wide">
            $ por persona
          </Label>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
              $
            </span>
            <Input
              id={`${ids}-monto`}
              type="number"
              min={0}
              step={10}
              value={Math.round(bonus / 100)}
              onChange={(e) => setBonus(Math.max(0, Number(e.target.value) * 100))}
              className="pl-7 tabular-nums"
            />
          </div>
        </div>
        <div className="flex h-9 items-center gap-2">
          <Switch id={`${ids}-activo`} checked={active} onCheckedChange={setActive} />
          <label htmlFor={`${ids}-activo`} className="cursor-pointer text-sm">
            Activo
          </label>
        </div>
      </div>

      {sellsOnline ? (
        <fieldset className="space-y-3 border-t border-border/60 pt-4">
          <legend className="sr-only">Condiciones en lo que se vende online</legend>
          <p className="text-sm font-medium">En lo que se vende online, pagarlo solo si además…</p>
          <label
            htmlFor={`${ids}-pauta`}
            className="flex min-h-9 cursor-pointer items-start gap-2.5 pointer-coarse:min-h-11"
          >
            <Checkbox
              id={`${ids}-pauta`}
              checked={requiresAds}
              onCheckedChange={(value) => setRequiresAds(value === true)}
              className="mt-0.5"
            />
            <span className="text-sm">
              la fecha tuvo pauta
              <span className="mt-0.5 block text-xs text-muted-foreground text-pretty">
                Se marca en Ventas online › Funciones y cupos. Si cargás el gasto en «Cómo nos fue»,
                se marca sola.
              </span>
            </span>
          </label>
          <div className="flex min-h-9 items-start gap-2.5 pointer-coarse:min-h-11">
            <Checkbox
              id={`${ids}-solos`}
              checked={limitsDirect}
              onCheckedChange={(value) => setLimitsDirect(value === true)}
              className="mt-2"
              aria-label="Compró sola por la web menos de un porcentaje de la gente"
            />
            <div className="text-sm">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <label htmlFor={`${ids}-solos`} className="cursor-pointer">
                  compró sola por la web menos del
                </label>
                <span className="inline-flex items-center gap-1.5">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={100}
                    value={directPct}
                    disabled={!limitsDirect}
                    onChange={(e) => setDirectPct(e.target.value)}
                    aria-label="Porcentaje de gente que compró sola"
                    className="h-9 w-16 text-center tabular-nums"
                  />
                  % de la gente
                </span>
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground text-pretty">
                Las compras que entraron solas, sin que nadie del equipo las gestione. Si alguien
                tomó la reserva como suya, cuenta como gestionada.
              </span>
            </div>
          </div>
          {conditioned ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label htmlFor={`${ids}-desde`}>Vale para las funciones desde el</label>
              <Input
                id={`${ids}-desde`}
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="h-9 w-40 tabular-nums"
              />
              <span className="w-full text-xs text-muted-foreground text-pretty">
                Lo que ya está pagado no cambia. Lo que falta pagar de esas funciones se recalcula
                al guardar.
              </span>
            </div>
          ) : null}
        </fieldset>
      ) : null}

      <div className="flex justify-end">
        <Button onClick={save} disabled={pending} className="h-11 sm:h-9">
          {pending ? 'Guardando…' : 'Guardar'}
        </Button>
      </div>
    </div>
  )
}
