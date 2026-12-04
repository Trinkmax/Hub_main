'use client'

import { Loader2, Pause, Power, RefreshCw } from 'lucide-react'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { checkBirthdayRecipe, setBirthdayRecipeActive } from '@/lib/flows/recipe-actions'

/** Sin señal, la llamada tira en vez de contestar. Se dice acá: si no, la pantalla entera pasaba a «No pudimos cargar». */
const NO_SIGNAL = 'No se pudo. Revisá la conexión y probá de nuevo.'

/** «¿Ya lo aprobaron?»: le pregunta a Meta ahora, sin esperar a que el sistema se entere solo (cada media hora). */
export function CheckReviewButton({ tenantSlug }: { tenantSlug: string }) {
  const [pending, startTransition] = useTransition()
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 gap-2 sm:h-9"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await checkBirthdayRecipe(tenantSlug).catch(() => null)
          if (result?.ok) toast.success(result.message)
          else toast.error(result?.message ?? NO_SIGNAL)
        })
      }
    >
      <RefreshCw className={pending ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
      {pending ? 'Preguntando…' : '¿Ya lo aprobaron?'}
    </Button>
  )
}

/**
 * Prenderla se confirma: desde ahí les manda mensajes a los clientes sola y lo que salió no se puede deshacer. Pausarla, no.
 */
export function RecipeSwitch({
  tenantSlug,
  active,
  ready,
  summary,
}: {
  tenantSlug: string
  active: boolean
  /** Con el mensaje aprobado y WhatsApp conectado. */
  ready: boolean
  /** Lo que va a pasar al prenderla, en una oración. */
  summary: string
}) {
  const [asking, setAsking] = useState(false)
  const [pending, startTransition] = useTransition()

  function set(next: boolean) {
    startTransition(async () => {
      const result = await setBirthdayRecipeActive(tenantSlug, next).catch(() => null)
      setAsking(false)
      if (result?.ok) toast.success(result.message)
      else toast.error(result?.message ?? NO_SIGNAL)
    })
  }

  if (active) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11 gap-2 sm:h-9"
        disabled={pending}
        onClick={() => set(false)}
      >
        {pending ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Pause className="size-4" aria-hidden />
        )}
        Pausar
      </Button>
    )
  }

  return (
    <>
      <Button
        type="button"
        className="h-11 gap-2 sm:h-9"
        disabled={!ready || pending}
        onClick={() => setAsking(true)}
      >
        <Power className="size-4" aria-hidden />
        Prenderla
      </Button>
      <AlertDialog open={asking} onOpenChange={(open) => (pending ? undefined : setAsking(open))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿La prendemos?</AlertDialogTitle>
            <AlertDialogDescription>{summary}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Todavía no</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault()
                set(true)
              }}
            >
              {pending ? 'Prendiendo…' : 'Sí, prenderla'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
