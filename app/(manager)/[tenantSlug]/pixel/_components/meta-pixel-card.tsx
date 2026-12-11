'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import { formatInTimeZone } from 'date-fns-tz'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Loader2,
  Minus,
  Pencil,
  TriangleAlert,
  Unplug,
} from 'lucide-react'
import { type ReactNode, useState, useTransition } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { Panel } from '@/components/administracion/kit/panel'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { reach } from '@/lib/actions/reach'
import { DEFAULT_TZ } from '@/lib/ticketing/dates'
import { type MetaPixelInput, metaPixelSchema } from '@/lib/ticketing/meta-pixel'
import { removeMetaPixel, saveMetaPixel } from '@/lib/ticketing/meta-pixel-actions'
import type { TicketingSettingsView } from '@/lib/ticketing/types'
import { cn } from '@/lib/utils'

const EVENTS_MANAGER_URL = 'https://business.facebook.com/events_manager2'

type Pixel = Pick<
  TicketingSettingsView,
  'meta_pixel_id' | 'meta_capi_connected_at' | 'meta_capi_ok_at' | 'meta_capi_error'
>

/**
 * El píxel de Meta: para saber cuánto cuesta cada compra que trae un anuncio (pedido de Nacho Badra, 02/12/2026: «que entre,
 * ponga comprar y efectivamente compre, y yo poder ver cuánto me cuesta la compra»).
 *
 * Con el número alcanza para empezar. El token suma el aviso desde el servidor, que es el que no se pierde a quien paga y
 * cierra Mercado Pago sin volver.
 */
export function MetaPixelCard({ tenantSlug, pixel }: { tenantSlug: string; pixel: Pixel }) {
  const [editing, setEditing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [pending, startTransition] = useTransition()
  const id = pixel.meta_pixel_id
  const withToken = Boolean(pixel.meta_capi_connected_at)

  function remove() {
    startTransition(async () => {
      const result = await reach(removeMetaPixel(tenantSlug))
      if (result.ok) {
        setConfirmRemove(false)
        setEditing(false)
        toast.success(result.message ?? 'Píxel sacado.')
      } else {
        toast.error(result.message)
      }
    })
  }

  return (
    <Panel
      id="pixel-meta"
      title={id ? 'El píxel' : 'Poné el píxel de Meta'}
      description={
        id
          ? 'Lo que mide va a tus anuncios: ahí ves cuánto te costó cada compra.'
          : 'Con el píxel, tus anuncios saben quién compró y cuánto te costó cada compra. Lo de abajo se cuenta igual, con o sin píxel.'
      }
      action={
        id && !editing ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-11 sm:h-8"
              onClick={() => setEditing(true)}
            >
              <Pencil className="size-3.5" aria-hidden />
              Cambiar
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-11 text-muted-foreground hover:text-destructive sm:h-8"
              onClick={() => setConfirmRemove(true)}
            >
              <Unplug className="size-3.5" aria-hidden />
              Sacar
            </Button>
          </>
        ) : null
      }
    >
      {id && !editing ? (
        <div className="space-y-3">
          <p className="font-mono text-sm tabular-nums">
            <span className="sr-only">Píxel </span>
            {id}
          </p>
          <ul className="space-y-2 text-sm">
            <Line ok>
              Cuenta las visitas a la cartelera, a la compra y a tus páginas, y quién empezó a
              comprar.
            </Line>
            {withToken && !pixel.meta_capi_error ? (
              <Line ok>
                Cuenta cada compra, también la de quien paga y no vuelve y la que se confirma por
                transferencia.
                {pixel.meta_capi_ok_at ? (
                  <span className="text-muted-foreground tabular-nums">
                    {' '}
                    Último aviso:{' '}
                    {formatInTimeZone(new Date(pixel.meta_capi_ok_at), DEFAULT_TZ, 'dd/MM HH:mm')}.
                  </span>
                ) : null}
              </Line>
            ) : withToken ? (
              <Line problem>
                Meta rechazó el último aviso de compra: {pixel.meta_capi_error} Mientras tanto
                cuenta solo las de quien vuelve a la entrada.
              </Line>
            ) : (
              <Line>
                Cuenta la compra de quien vuelve a su entrada. Para no perder ninguna,{' '}
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  sumale el token
                </button>
                .
              </Line>
            )}
          </ul>
          <p className="text-xs text-muted-foreground text-pretty">
            En el Administrador de anuncios, elegí el objetivo «Ventas» con el evento «Compra»: ahí
            ves el costo por compra. Con tu sesión abierta no te contamos; para probar, usá una
            ventana de incógnito.
          </p>
        </div>
      ) : (
        <PixelForm
          tenantSlug={tenantSlug}
          currentId={id}
          hasToken={withToken}
          onDone={() => setEditing(false)}
          onCancel={id ? () => setEditing(false) : undefined}
        />
      )}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Sacar el píxel?</AlertDialogTitle>
            <AlertDialogDescription>
              Meta deja de contar las visitas y las compras de estas páginas, y tus anuncios dejan
              de saber cuánto cuesta cada una. La venta sigue igual.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault()
                remove()
              }}
            >
              {pending ? 'Sacando…' : 'Sí, sacarlo'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
  )
}

function Line({
  ok = false,
  problem = false,
  children,
}: {
  ok?: boolean
  problem?: boolean
  children: ReactNode
}) {
  const Icon = problem ? TriangleAlert : ok ? Check : Minus
  return (
    <li className="flex items-start gap-2 text-pretty">
      <Icon
        className={cn(
          'mt-0.5 size-4 shrink-0',
          problem ? 'text-warning-text' : ok ? 'text-success' : 'text-muted-foreground',
        )}
        aria-hidden
      />
      <span>{children}</span>
    </li>
  )
}

function PixelForm({
  tenantSlug,
  currentId,
  hasToken,
  onDone,
  onCancel,
}: {
  tenantSlug: string
  currentId: string | null
  hasToken: boolean
  onDone: () => void
  onCancel?: () => void
}) {
  const form = useForm<MetaPixelInput>({
    // raw: zod valida, pero a la acción va lo tipeado (ella vuelve a validar).
    resolver: zodResolver(metaPixelSchema, undefined, { raw: true }),
    defaultValues: { pixel_id: currentId ?? '', token: '' },
  })
  const { errors } = form.formState
  const [pending, startTransition] = useTransition()

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      const result = await reach(saveMetaPixel(tenantSlug, values))
      if (result.ok) {
        toast.success(result.message ?? 'Píxel guardado.')
        onDone()
        return
      }
      if (result.field === 'pixel_id' || result.field === 'token') {
        form.setError(result.field, { type: 'server', message: result.message })
      }
      toast.error(result.message)
    })
  })

  const idError = errors.pixel_id?.message
  const tokenError = errors.token?.message

  return (
    <form onSubmit={onSubmit} noValidate className="max-w-xl space-y-4">
      <div className="grid gap-1.5">
        <Label htmlFor="pixel-id">Identificador del píxel</Label>
        <Input
          id="pixel-id"
          inputMode="numeric"
          autoComplete="off"
          placeholder="1234567890123456"
          className="h-11 font-mono text-sm tabular-nums md:text-sm"
          aria-invalid={idError ? true : undefined}
          aria-describedby="pixel-id-hint"
          {...form.register('pixel_id')}
        />
        <p
          id="pixel-id-hint"
          role={idError ? 'alert' : undefined}
          className={cn('text-xs', idError ? 'text-destructive' : 'text-muted-foreground')}
        >
          {idError ?? (
            <>
              Está en el{' '}
              <a
                href={EVENTS_MANAGER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2"
              >
                Administrador de eventos
                <ArrowUpRight className="size-3" aria-hidden />
              </a>
              , debajo del nombre del píxel.
            </>
          )}
        </p>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="pixel-token">
          Token
          <span className="font-normal text-muted-foreground">(opcional, recomendado)</span>
        </Label>
        <Input
          id="pixel-token"
          type="password"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          placeholder={hasToken ? 'Ya está puesto. Pegá otro para cambiarlo.' : 'EAA…'}
          className="h-11 font-mono text-sm md:text-sm"
          aria-invalid={tokenError ? true : undefined}
          aria-describedby="pixel-token-hint"
          {...form.register('token')}
        />
        <p
          id="pixel-token-hint"
          role={tokenError ? 'alert' : undefined}
          className={cn('text-xs', tokenError ? 'text-destructive' : 'text-muted-foreground')}
        >
          {tokenError ?? 'Con esto no se pierde la compra de quien paga y no vuelve a la página.'}
        </p>
        <details className="group text-xs text-muted-foreground">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1 font-medium text-foreground [&::-webkit-details-marker]:hidden">
            ¿De dónde lo saco?
            <ChevronDown
              className="size-3.5 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>En el Administrador de eventos, elegí el píxel y abrí «Configuración».</li>
            <li>Bajá hasta «API de conversiones» y tocá «Generar token de acceso».</li>
            <li>Copialo y pegalo acá. Lo guardamos cifrado y no se vuelve a mostrar.</li>
          </ol>
        </details>
      </div>

      <p className="text-xs text-muted-foreground text-pretty">
        A Meta le mandamos qué se compró y cuánto vale, nunca el nombre ni el teléfono. En la
        configuración del píxel, dejá apagadas las coincidencias avanzadas automáticas: prendidas,
        el píxel los lee de lo que la gente escribe al comprar.
      </p>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            className="h-11 sm:h-9"
            onClick={onCancel}
            disabled={pending}
          >
            Cancelar
          </Button>
        ) : null}
        <Button type="submit" className="h-11 sm:h-9" disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {pending ? 'Probando con Meta…' : 'Guardar'}
        </Button>
      </div>
    </form>
  )
}
