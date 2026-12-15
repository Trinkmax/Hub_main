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
import { useRouter } from 'next/navigation'
import { type FormEvent, type ReactNode, useId, useState, useTransition } from 'react'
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
import { count } from '@/lib/ticketing/visit-report-view'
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
 * Con el número alcanza para medir las visitas. La compra se cierra en Mercado Pago: sin el token, Meta solo ve la de quien
 * vuelve a su entrada por el mismo camino. Por eso, con el píxel puesto y sin token, la tarjeta va arriba de todo y pide el
 * token ahí mismo (14/12/2026: Nacho Badra veía «iniciar el pago» pero no la compra).
 */
export function MetaPixelCard({
  tenantSlug,
  pixel,
  sales,
}: {
  tenantSlug: string
  pixel: Pixel
  /** Las compras del período de la pantalla, para decir cuántas se pierde Meta sin el token. */
  sales?: { orders: number; words: string }
}) {
  const [editing, setEditing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [pending, startTransition] = useTransition()
  const id = pixel.meta_pixel_id
  const withToken = Boolean(pixel.meta_capi_connected_at)
  const serverMissing = Boolean(id) && !withToken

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
      title={
        !id
          ? 'Poné el píxel de Meta'
          : serverMissing && !editing
            ? 'A Meta le faltan las compras'
            : 'El píxel'
      }
      description={
        !id
          ? 'Con el píxel, tus anuncios saben quién compró y cuánto te costó cada compra. Lo de abajo se cuenta igual, con o sin píxel.'
          : serverMissing && !editing
            ? 'La compra se cierra en Mercado Pago: para que Meta vea cada una, falta un paso.'
            : 'Lo que mide va a tus anuncios: ahí ves cuánto te costó cada compra.'
      }
      action={
        id && !editing ? (
          // Sin token, en el celular le sacarían el ancho al título: van abajo de todo.
          <div className={cn('flex items-center gap-2', serverMissing && 'max-sm:hidden')}>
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
          </div>
        ) : null
      }
    >
      {id && !editing && serverMissing ? (
        <>
          <ServerMissing tenantSlug={tenantSlug} pixelId={id} sales={sales} />
          <div className="mt-4 flex gap-1 border-t border-border/60 pt-2 sm:hidden">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-11"
              onClick={() => setEditing(true)}
            >
              <Pencil className="size-3.5" aria-hidden />
              Cambiar el píxel
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-11 text-muted-foreground hover:text-destructive"
              onClick={() => setConfirmRemove(true)}
            >
              <Unplug className="size-3.5" aria-hidden />
              Sacarlo
            </Button>
          </div>
        </>
      ) : id && !editing ? (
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
                Cuenta cada compra apenas se aprueba el pago, con el nombre de la película: también
                la de quien paga y no vuelve y la que se confirma por transferencia.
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
            En el Administrador de anuncios, elegí el objetivo «Ventas» con el evento «Compra» (o la
            conversión de una película): ahí ves el costo por compra. Con tu sesión abierta no te
            contamos; para probar, usá «Probar» o una ventana de incógnito.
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

/** Lo que tarda Meta en contestar las compras que salen al conectar el token: después se relee la pantalla. */
const REFRESH_AFTER_TOKEN_MS = 4_000

/**
 * El píxel puesto y sin token: cuántas compras hubo, por qué Meta no las ve y el token ahí mismo, en tres pasos. Es lo que
 * frenaba a Nacho Badra (14/12/2026): veía «iniciar el pago» y no la compra.
 */
function ServerMissing({
  tenantSlug,
  pixelId,
  sales,
}: {
  tenantSlug: string
  pixelId: string
  sales?: { orders: number; words: string }
}) {
  const router = useRouter()
  const inputId = useId()
  const hintId = useId()
  const [token, setToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const orders = sales?.orders ?? 0

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = { pixel_id: pixelId, token }
    const parsed = metaPixelSchema.safeParse(values)
    if (!parsed.success || !parsed.data.token) {
      setError(
        parsed.success
          ? 'Pegá el token que te dio Meta.'
          : (parsed.error.issues[0]?.message ?? 'Revisá el token.'),
      )
      return
    }
    setError(null)
    startTransition(async () => {
      const result = await reach(saveMetaPixel(tenantSlug, values))
      if (result.ok) {
        toast.success(result.message ?? 'Listo: Meta recibe cada compra.')
        setToken('')
        // Las compras de las últimas 48 horas salen después de contestar: al rato, la lista por película ya las muestra.
        setTimeout(() => router.refresh(), REFRESH_AFTER_TOKEN_MS)
        return
      }
      setError(result.message)
    })
  }

  return (
    <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
      <div className="min-w-0">
        {orders > 0 ? (
          <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 font-serif font-semibold leading-none tracking-tight">
            <span className="text-5xl tabular-nums" data-testid="pixel-missing-orders">
              {count(orders)}
            </span>
            <span className="font-sans text-sm font-medium tracking-normal text-muted-foreground">
              {orders === 1 ? 'compra online' : 'compras online'}{' '}
              {sales?.words === 'hoy' ? 'hoy' : `en ${sales?.words}`}
            </span>
          </p>
        ) : null}
        <p className={cn('text-sm text-muted-foreground text-pretty', orders > 0 && 'mt-3')}>
          {orders > 0 ? 'De esas, Meta solo ve las' : 'Meta solo ve la compra'} de quien vuelve a su
          entrada desde donde compró. Si paga en la app de Mercado Pago o cierra antes de volver, no
          se entera.
        </p>
        <p className="mt-2 text-sm font-medium text-pretty">
          Con el token le llega cada una apenas se aprueba el pago, con el nombre de la película:
          así armás una campaña por película.
        </p>
      </div>

      <form onSubmit={submit} noValidate className="min-w-0 space-y-3">
        <ol className="space-y-2 text-sm">
          <Step n={1}>
            En el{' '}
            <a
              href={EVENTS_MANAGER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-medium underline underline-offset-2"
            >
              Administrador de eventos
              <ArrowUpRight className="size-3" aria-hidden />
            </a>
            , abrí el píxel y entrá a «Configuración».
          </Step>
          <Step n={2}>En «API de conversiones», tocá «Generar token de acceso» y copialo.</Step>
          <Step n={3}>Pegalo acá:</Step>
        </ol>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Label htmlFor={inputId} className="sr-only">
            Token de la API de conversiones
          </Label>
          <Input
            id={inputId}
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            placeholder="EAA…"
            // En columna (el celular), `flex-1` le ganaría a la altura: crece solo en fila.
            className="h-11 w-full min-w-0 font-mono text-sm sm:flex-1 md:text-sm"
            aria-invalid={error ? true : undefined}
            aria-describedby={hintId}
          />
          <Button type="submit" className="h-11 shrink-0" disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {pending ? 'Probando con Meta…' : 'Conectar'}
          </Button>
        </div>
        <p
          id={hintId}
          role={error ? 'alert' : undefined}
          className={cn(
            'text-xs text-pretty',
            error ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {error ??
            'Lo guardamos cifrado y no se vuelve a mostrar. Al conectarlo le mandamos las compras de las últimas 48 horas.'}
        </p>
      </form>
    </div>
  )
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-pretty">
      <span
        aria-hidden
        className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary text-[11px] font-semibold tabular-nums"
      >
        {n}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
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
  const router = useRouter()

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      const result = await reach(saveMetaPixel(tenantSlug, values))
      if (result.ok) {
        toast.success(result.message ?? 'Píxel guardado.')
        onDone()
        // Con un token nuevo salen las compras de las últimas 48 horas: al rato, la lista por película ya las muestra.
        if (values.token?.trim()) setTimeout(() => router.refresh(), REFRESH_AFTER_TOKEN_MS)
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
