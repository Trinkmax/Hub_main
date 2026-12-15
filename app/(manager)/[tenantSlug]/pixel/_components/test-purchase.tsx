'use client'

import { ArrowUpRight, CircleCheck, FlaskConical, Loader2 } from 'lucide-react'
import { type FormEvent, useId, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { reach } from '@/lib/actions/reach'
import { sendMetaTestPurchase } from '@/lib/ticketing/meta-pixel-actions'
import { cn } from '@/lib/utils'

const EVENTS_MANAGER_URL = 'https://business.facebook.com/events_manager2'
/** El código se usa para varias pruebas seguidas: se recuerda mientras dura la pestaña. */
const CODE_KEY = 'hub-meta-test-code'

function readCode(): string {
  try {
    return window.sessionStorage.getItem(CODE_KEY) ?? ''
  } catch {
    return ''
  }
}

function keepCode(code: string): void {
  try {
    window.sessionStorage.setItem(CODE_KEY, code)
  } catch {
    // Almacenamiento bloqueado: la próxima vez se pega de nuevo.
  }
}

/**
 * «Probar»: le manda a Meta una compra de prueba de una película para verla llegar en «Eventos de prueba» (pedido de Nacho
 * Badra, 14/12/2026: «así yo lo controlo, hago testeo»). Sale por la API de conversiones, como una compra de verdad.
 */
export function TestPurchaseButton({
  tenantSlug,
  slug,
  title,
  valueLabel,
}: {
  tenantSlug: string
  slug: string
  title: string
  /** «2 entradas, $ 90.000»: lo que va a decir la compra de prueba. */
  valueLabel: string
}) {
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState(0)
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-11 sm:h-8"
        aria-label={`Probar la compra de ${title} con Meta`}
        onClick={() => {
          setSession((n) => n + 1)
          setOpen(true)
        }}
      >
        <FlaskConical className="size-3.5" aria-hidden />
        Probar
      </Button>
      <TestPurchaseDialog
        key={session}
        open={open}
        onOpenChange={setOpen}
        tenantSlug={tenantSlug}
        slug={slug}
        title={title}
        valueLabel={valueLabel}
      />
    </>
  )
}

function TestPurchaseDialog({
  open,
  onOpenChange,
  tenantSlug,
  slug,
  title,
  valueLabel,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  tenantSlug: string
  slug: string
  title: string
  valueLabel: string
}) {
  const inputId = useId()
  const hintId = useId()
  const [code, setCode] = useState(readCode)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [pending, startTransition] = useTransition()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const clean = code.replace(/\s/g, '').toUpperCase()
    if (!/^TEST[A-Z0-9]{1,30}$/.test(clean)) {
      setError('Es el código de «Eventos de prueba» en Meta: empieza con TEST.')
      return
    }
    setError(null)
    startTransition(async () => {
      const result = await reach(
        sendMetaTestPurchase(tenantSlug, { experience_slug: slug, test_code: clean }),
      )
      if (result.ok) {
        keepCode(clean)
        setSent(true)
        return
      }
      setError(result.message)
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {sent ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 font-serif">
                <CircleCheck className="size-5 text-success" aria-hidden />
                Meta la recibió
              </DialogTitle>
              <DialogDescription className="text-pretty">
                En «Eventos de prueba» tiene que aparecer en unos segundos una «Compra» de {title},
                recibida desde el servidor.
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-secondary/50 p-3 text-sm">
              <dt className="text-muted-foreground">Evento</dt>
              <dd>Compra (Purchase)</dd>
              <dt className="text-muted-foreground">Película</dt>
              <dd className="min-w-0 break-words">{title}</dd>
              <dt className="text-muted-foreground">Valor</dt>
              <dd className="tabular-nums">{valueLabel}</dd>
            </dl>
            <p className="text-xs text-muted-foreground text-pretty">
              Si armaste la conversión de esta película, también la suma: la ves en «Conversiones
              personalizadas» en un rato (Meta tarda más en contarlas que en mostrar la prueba).
            </p>
            <DialogFooter>
              <Button type="button" className="h-11 sm:h-9" onClick={() => onOpenChange(false)}>
                Listo
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle className="font-serif">Probar con Meta</DialogTitle>
              <DialogDescription className="text-pretty">
                Una compra de prueba de <span className="font-medium text-foreground">{title}</span>
                , para verla llegar sin pagar nada.
              </DialogDescription>
            </DialogHeader>

            <ol className="grid gap-2 text-sm">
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
                , abrí el píxel y la pestaña «Eventos de prueba».
              </Step>
              <Step n={2}>Copiá el código que empieza con TEST y pegalo acá:</Step>
            </ol>

            <div className="grid gap-1.5">
              <Label htmlFor={inputId} className="sr-only">
                Código de «Eventos de prueba»
              </Label>
              <Input
                id={inputId}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="TEST12345"
                className="h-11 font-mono text-sm tracking-wide md:text-sm"
                aria-invalid={error ? true : undefined}
                aria-describedby={hintId}
              />
              <p
                id={hintId}
                role={error ? 'alert' : undefined}
                className={cn(
                  'text-xs text-pretty',
                  error ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {error ??
                  `Le llega como una compra de ${valueLabel}, igual que una de verdad. Meta la suma a sus totales, pero sin atribuírsela a ningún anuncio.`}
              </p>
            </div>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="ghost"
                className="h-11 sm:h-9"
                onClick={() => onOpenChange(false)}
                disabled={pending}
              >
                Cancelar
              </Button>
              <Button type="submit" className="h-11 sm:h-9" disabled={pending}>
                {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {pending ? 'Mandando…' : 'Mandar la prueba'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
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
