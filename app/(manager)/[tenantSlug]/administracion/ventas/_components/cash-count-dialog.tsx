'use client'

import { Pencil } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useAccounting } from '@/components/administracion/accounting-provider'
import { MoneyField } from '@/components/administracion/money-input'
import { BranchField } from '@/components/branches/branch-field'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { saveDailyCash } from '@/lib/accounting/actions/projection'
import { treasuriesForBranch } from '@/lib/accounting/branch'
import { cashDiffText } from '@/lib/accounting/projection'
import type { CashCountTreasury } from '@/lib/accounting/queries/projection'
import { MAX_CENTS } from '@/lib/accounting/schemas'
import { formatCentsShort } from '@/lib/money'
import { useMasterAction } from '../../ajustes/_components/use-master-action'

/**
 * «Entró» de un día (pedido de los socios, 12/10/2026): lo que entró de verdad
 * en cada caja o banco, cargado a mano, para compararlo con lo vendido en el
 * salón. No cambia ningún saldo. Un campo vacío es «sin cargar», que no es lo
 * mismo que cero.
 *
 * El disparador tiene dos formas y nada más cambia: `cell` es la celda de la
 * tabla (el importe con su lápiz) y `button`, el botón de la noche elegida
 * («Anotar lo que entró» / «Cambiar lo que entró», o el `buttonLabel` que le
 * pasen). El diálogo y lo que se guarda son los mismos.
 *
 * Por sucursal (entrega 2): cada sucursal carga lo suyo, en sus cajas y en las de
 * todo el bar (Mercado Pago: cada local anota su parte). Con una sucursal elegida
 * arriba, es esa; mirando «Todas», el diálogo pide de qué sucursal es (y entonces
 * no compara con lo vendido: lo de la planilla es de todas).
 */
export function CashCountDialog({
  day,
  dayLabel,
  treasuries,
  counts,
  branchId,
  summed = false,
  salesCents,
  countedCents,
  trigger = 'cell',
  buttonLabel,
}: {
  /** Cómo se ve lo que abre el diálogo. */
  trigger?: 'cell' | 'button'
  /** El texto del botón, si no es el de siempre: «Anotar lo que entró el lun 05/10». */
  buttonLabel?: string
  day: string
  /** «lunes 05/10». */
  dayLabel: string
  /**
   * Las cajas: las de la sucursal y las de todo el bar (mirando «Todas», las de todas: se ofrecen las de la
   * sucursal elegida). Se muestran las activas y las que ya tenían algo cargado.
   */
  treasuries: readonly CashCountTreasury[]
  /** Lo ya cargado ese día, por sucursal y por caja. */
  counts: Readonly<Record<string, Readonly<Record<string, number>>>>
  /** La sucursal que se mira; `null` mirando «Todas» (se elige en el diálogo). */
  branchId: string | null
  /** Mirando «Todas» con varias sucursales: hay que elegir la sucursal. */
  summed?: boolean
  /** Lo vendido en el salón según el cierre; `null` si falta el cierre. */
  salesCents: number | null
  /** Σ de lo cargado; `null` si ese día no se cargó nada. */
  countedCents: number | null
}) {
  const { tenantSlug } = useAccounting()
  const { pending, run } = useMasterAction()
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<string | null>(branchId)
  const [values, setValues] = useState<Record<string, number | null>>({})
  const [error, setError] = useState<string | null>(null)
  const [branchError, setBranchError] = useState<string | null>(null)

  // La sucursal de lo que se carga: la que se mira, o la elegida acá mirando «Todas».
  const target = branchId ?? chosen
  const initialOf = (id: string | null): Readonly<Record<string, number>> =>
    (id ? counts[id] : summed ? undefined : Object.values(counts)[0]) ?? {}
  const initial = initialOf(target)
  const choosing = summed && target === null
  const shown = useMemo(
    () =>
      choosing
        ? []
        : treasuriesForBranch(treasuries, target).filter(
            (t) => t.active || initial[t.id] !== undefined,
          ),
    [choosing, treasuries, target, initial],
  )

  const loaded = shown.filter((t) => typeof values[t.id] === 'number')
  const total = loaded.reduce((sum, t) => sum + (values[t.id] ?? 0), 0)
  // Mirando «Todas», lo vendido de la planilla es de todas las sucursales: no se compara con una.
  const compare = !summed

  const openDialog = () => {
    setChosen(branchId)
    setValues({ ...initialOf(branchId) })
    setError(null)
    setBranchError(null)
    setOpen(true)
  }

  const chooseBranch = (next: string) => {
    if (next === target) return
    setChosen(next)
    setValues({ ...initialOf(next) })
    setError(null)
    setBranchError(null)
  }

  const submit = () => {
    setError(null)
    if (choosing) {
      setBranchError('Elegí en qué sucursal.')
      return
    }
    run(
      () =>
        saveDailyCash(tenantSlug, {
          day,
          ...(target ? { branchId: target } : {}),
          items: shown.map((t) => ({
            treasuryAccountId: t.id,
            amountCents: values[t.id] ?? null,
          })),
        }),
      {
        onSuccess: () => setOpen(false),
        onFailure: (state) => {
          if (state.fieldErrors?.branchId) setBranchError(state.fieldErrors.branchId)
          setError(state.message)
        },
      },
    )
  }

  return (
    <>
      {trigger === 'button' ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 gap-2 md:pointer-fine:h-9"
          onClick={openDialog}
        >
          <Pencil className="size-3.5" aria-hidden />
          {buttonLabel ?? (countedCents === null ? 'Anotar lo que entró' : 'Cambiar lo que entró')}
        </Button>
      ) : (
        <button
          type="button"
          onClick={openDialog}
          aria-label={
            countedCents === null
              ? `Cargar lo que entró el ${dayLabel}`
              : `Entró el ${dayLabel}: ${formatCentsShort(countedCents)}. Cambiar`
          }
          className="-mr-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm tabular-nums outline-none transition-colors hover:bg-cream-tint focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
        >
          {countedCents === null ? (
            <span className="text-xs font-medium text-muted-foreground">Cargar</span>
          ) : (
            <span className="whitespace-nowrap">{formatCentsShort(countedCents)}</span>
          )}
          <Pencil className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
        </button>
      )}
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Lo que entró el {dayLabel}</DialogTitle>
            <DialogDescription>
              Cargá lo que entró de verdad ese día en cada caja o banco. No cambia ningún saldo: es
              para comparar con lo vendido en el salón.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            {/* Mirando «Todas»: de qué sucursal es lo que entró. Con una sola sucursal no se ve. */}
            {summed ? (
              <BranchField
                value={target}
                onChange={chooseBranch}
                error={branchError}
                disabled={pending}
              />
            ) : null}
            {choosing ? (
              <p className="text-sm text-muted-foreground">
                Elegí la sucursal para ver sus cajas y lo que ya se cargó.
              </p>
            ) : shown.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Todavía no hay cajas cargadas. Se agregan en Ajustes.
              </p>
            ) : (
              shown.map((t) => (
                <MoneyField
                  key={t.id}
                  label={t.active ? t.name : `${t.name} (desactivada)`}
                  value={values[t.id] ?? null}
                  maxCents={MAX_CENTS}
                  onValueChange={(cents) => {
                    setValues((prev) => ({ ...prev, [t.id]: cents }))
                    setError(null)
                  }}
                />
              ))
            )}
            <dl className="grid gap-1 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Entró</dt>
                <dd className="font-medium tabular-nums">
                  {loaded.length === 0 ? 'Sin cargar' : formatCentsShort(total)}
                </dd>
              </div>
              {compare ? (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">Vendido en el salón</dt>
                  <dd className="tabular-nums">
                    {salesCents === null ? 'Falta el cierre' : formatCentsShort(salesCents)}
                  </dd>
                </div>
              ) : null}
              {compare && salesCents !== null && loaded.length > 0 ? (
                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1">
                  <dt className="text-muted-foreground">Diferencia</dt>
                  <dd className="font-medium tabular-nums">{cashDiffText(total - salesCents)}</dd>
                </div>
              ) : null}
            </dl>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                disabled={pending}
                onClick={() => setOpen(false)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                className="h-11 min-w-[120px] md:h-9"
                disabled={pending || (!choosing && shown.length === 0)}
              >
                {pending ? 'Guardando…' : 'Guardar'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
