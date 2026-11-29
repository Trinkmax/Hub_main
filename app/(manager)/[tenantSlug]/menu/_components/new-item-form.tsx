'use client'

import { Check, Plus } from 'lucide-react'
import { useActionState, useEffect, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { toast } from 'sonner'
import { BranchAwning } from '@/components/branches/awning'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { createMenuItem, type MenuActionState } from '@/lib/menu/actions'
import { useCartaBranch } from './branch-carta'
import { MenuImageUploader } from './image-uploader'
import { MenuVideoUploader } from './video-uploader'

const initial: MenuActionState = { ok: true }

function SubmitBtn() {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" disabled={pending} size="sm" className="gap-1.5">
      <Plus className="size-3.5" />
      {pending ? 'Creando…' : 'Agregar ítem'}
    </Button>
  )
}

export function NewItemForm({
  tenantSlug,
  tenantId,
  categoryId,
  onCreated,
}: {
  tenantSlug: string
  tenantId: string
  categoryId: string
  // Callback opcional para que el contenedor (p. ej. un Popover) se cierre tras
  // crear el ítem con éxito. Si no se pasa, el form sólo se resetea.
  onCreated?: () => void
}) {
  const action = createMenuItem.bind(null, tenantSlug)
  const [state, formAction] = useActionState(action, initial)
  const formRef = useRef<HTMLFormElement>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  // Input en pesos (entero); el hidden mirror manda centavos al action.
  const [pricePesos, setPricePesos] = useState('')
  // Con varias sucursales: dónde se vende. Arranca en todas (lo de siempre); lo destildado viaja como
  // `unsold_branch_id` y la acción lo deja sin vender ahí en el mismo paso.
  const cartaBranch = useCartaBranch()
  const branches = cartaBranch?.ready && cartaBranch.branches.length > 1 ? cartaBranch.branches : []
  const [unsold, setUnsold] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    if (state.ok && state.message) {
      toast.success(state.message)
      formRef.current?.reset()
      setImageUrl(null)
      setVideoUrl(null)
      setPricePesos('')
      setUnsold(new Set())
      onCreated?.()
    } else if (!state.ok) {
      toast.error(state.message)
    }
  }, [state, onCreated])

  const pesosParsed = Number.parseInt(pricePesos, 10)
  const priceCents = Number.isFinite(pesosParsed) && pesosParsed >= 0 ? pesosParsed * 100 : ''

  return (
    <form
      ref={formRef}
      action={formAction}
      className="grid gap-3 rounded-lg border border-dashed border-border/60 bg-background/30 p-3"
    >
      <input type="hidden" name="category_id" value={categoryId} />
      <input type="hidden" name="image_url" value={imageUrl ?? ''} />
      <input type="hidden" name="video_url" value={videoUrl ?? ''} />
      <input type="hidden" name="price_cents" value={priceCents} />

      <div className="grid gap-2 sm:grid-cols-[1fr_120px_120px_auto] sm:items-end">
        <div className="grid gap-1">
          <Label
            htmlFor={`name-${categoryId}`}
            className="text-[11px] uppercase tracking-wider text-muted-foreground"
          >
            Nombre
          </Label>
          <Input
            id={`name-${categoryId}`}
            name="name"
            required
            maxLength={80}
            placeholder="Fernet con cola"
          />
        </div>
        <div className="grid gap-1">
          <Label
            htmlFor={`price-${categoryId}`}
            className="text-[11px] uppercase tracking-wider text-muted-foreground"
          >
            Precio
          </Label>
          <div className="relative">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
              $
            </span>
            <Input
              id={`price-${categoryId}`}
              type="number"
              required
              min={0}
              step={1}
              inputMode="numeric"
              value={pricePesos}
              onChange={(e) => setPricePesos(e.target.value)}
              placeholder="15500"
              className="pl-6 tabular-nums"
            />
          </div>
        </div>
        <div className="grid gap-1">
          <Label
            htmlFor={`pts-${categoryId}`}
            className="text-[11px] uppercase tracking-wider text-muted-foreground"
          >
            Pts override
          </Label>
          <Input
            id={`pts-${categoryId}`}
            name="points_override"
            type="number"
            step={1}
            placeholder="opcional"
            className="tabular-nums"
          />
        </div>
        <SubmitBtn />
      </div>

      {branches.length > 0 ? (
        <fieldset
          className="flex flex-wrap items-center gap-1.5"
          data-testid="nuevo-item-sucursales"
        >
          <legend className="sr-only">Dónde se vende</legend>
          <span
            aria-hidden
            className="mr-0.5 text-[11px] uppercase tracking-wider text-muted-foreground"
          >
            Se vende en
          </span>
          {branches.map((branch) => {
            const sold = !unsold.has(branch.id)
            return (
              <button
                key={branch.id}
                type="button"
                aria-pressed={sold}
                onClick={() =>
                  setUnsold((prev) => {
                    const next = new Set(prev)
                    if (next.has(branch.id)) next.delete(branch.id)
                    else next.add(branch.id)
                    return next
                  })
                }
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors pointer-coarse:h-10 ${
                  sold
                    ? 'border-foreground/25 bg-card text-foreground'
                    : 'border-dashed border-border text-muted-foreground line-through'
                }`}
              >
                <BranchAwning colors={[branch.color]} muted={!sold} className="h-3 w-[1.15rem]" />
                {branch.name}
                {sold ? <Check className="size-3" aria-hidden /> : null}
              </button>
            )
          })}
          {[...unsold].map((branchId) => (
            <input key={branchId} type="hidden" name="unsold_branch_id" value={branchId} />
          ))}
        </fieldset>
      ) : null}

      <MenuImageUploader tenantId={tenantId} value={imageUrl} onChange={setImageUrl} />

      <MenuVideoUploader tenantId={tenantId} value={videoUrl} onChange={setVideoUrl} />
    </form>
  )
}
