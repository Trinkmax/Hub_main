'use client'

import { ArrowUpRight, Check, Loader2, Sparkles, TriangleAlert } from 'lucide-react'
import Link from 'next/link'
import { useOptimistic, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { reach } from '@/lib/actions/reach'
import { saveLandingSelling } from '@/lib/landings/actions'
import type { LandingSales, LandingSelling } from '@/lib/landings/sell-queries'
import {
  type BuyBar,
  buyButtonHtml,
  buyPrompt,
  buyUrl,
  reserveWhatsappUrl,
  type SellOption,
} from '@/lib/landings/selling'
import { formatShortDate } from '@/lib/ticketing/dates'
import { formatPesos } from '@/lib/ticketing/pricing'
import { cn } from '@/lib/utils'

const NOTHING = 'nada'

export type SellingState = { experienceId: string | null; buyBar: BuyBar }

/**
 * «Vender»: qué se compra desde esta página y con qué botón.
 *
 * Pedido de Nacho Badra (02/12/2026): un botón de comprar en cada página, «igual que acá», al lado de reservar por WhatsApp,
 * y «la partecita del prompt» para pedirle a la IA que lo ponga en las páginas nuevas. Por eso están las dos cosas: la barra
 * que se agrega sola, con un toque, y el link con su prompt para quien lo quiere adentro del diseño.
 *
 * Se guarda al elegir, aparte del código: no hace falta tocar el HTML, y se ve al instante en la previa.
 */
export function SellingPanel({
  tenantSlug,
  page,
  selling,
  sales,
  value,
  onChange,
  canEditSales,
}: {
  tenantSlug: string
  page: { id: string; slug: string; published: boolean }
  /** `null` si no se pudo leer. */
  selling: LandingSelling | null
  /** Lo vendido desde esta página. `null` para quien no ve las ventas. */
  sales: LandingSales | null
  value: SellingState
  /** Ya guardado: lo mismo que ve la previa. */
  onChange: (next: SellingState) => void
  /** Puede ir a Entradas a cargar un evento (el dueño). */
  canEditSales: boolean
}) {
  const [pending, startTransition] = useTransition()
  const [shown, setShown] = useOptimistic(value)

  if (!selling) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="No pudimos cargar lo que se vende"
        description="Suele ser algo de un momento. Recargá la página."
        className="py-10"
      />
    )
  }

  const { options, context } = selling
  if (options.length === 0) {
    return (
      <EmptyState
        icon={Sparkles}
        title="Vendé desde esta página"
        description="Primero cargá el evento en Entradas con su precio y su seña. Después lo elegís acá y la página tiene su botón de comprar."
        action={
          canEditSales ? (
            <Button asChild className="h-11 sm:h-9">
              <Link href={`/${tenantSlug}/entradas#peliculas`}>Ir a Entradas</Link>
            </Button>
          ) : undefined
        }
        className="py-10"
      />
    )
  }

  const chosen = options.find((option) => option.id === shown.experienceId) ?? null
  const events = options.filter((option) => !option.listed)
  const films = options.filter((option) => option.listed)

  function save(next: SellingState) {
    startTransition(async () => {
      setShown(next)
      const result = await reach(
        saveLandingSelling(tenantSlug, {
          id: page.id,
          experience_id: next.experienceId,
          buy_bar: next.buyBar,
        }),
      )
      if (result.ok) {
        onChange(next)
        toast.success(
          next.experienceId === null
            ? 'Esta página ya no vende nada.'
            : page.published
              ? 'Guardado. Ya está en la página publicada.'
              : 'Guardado.',
          { id: 'pagina-vender' },
        )
      } else {
        toast.error(result.message, { id: 'pagina-vender' })
      }
    })
  }

  return (
    <div className="card-hairline space-y-6 rounded-xl border bg-card p-4 sm:p-5">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="vender-que" className="text-sm font-medium">
            ¿Qué se compra desde esta página?
          </label>
          {pending ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Guardando" />
          ) : null}
        </div>
        <Select
          value={shown.experienceId ?? NOTHING}
          onValueChange={(id) =>
            save(
              id === NOTHING
                ? { experienceId: null, buyBar: 'off' }
                : { experienceId: id, buyBar: shown.buyBar },
            )
          }
        >
          <SelectTrigger id="vender-que" className="h-11 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NOTHING}>Nada</SelectItem>
            {events.length > 0 ? (
              <SelectGroup>
                <SelectLabel>Eventos</SelectLabel>
                {events.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null}
            {films.length > 0 ? (
              <SelectGroup>
                <SelectLabel>Cartelera</SelectLabel>
                {films.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null}
          </SelectContent>
        </Select>
        {chosen ? (
          <OptionState
            tenantSlug={tenantSlug}
            option={chosen}
            canSell={context.canSell}
            canEdit={canEditSales}
          />
        ) : (
          <p className="text-xs text-muted-foreground text-pretty">
            Elegí un evento y la página tiene su botón de comprar: se paga con Mercado Pago y la
            reserva se carga sola.
            {canEditSales ? (
              <>
                {' '}
                Si no está en la lista,{' '}
                <Link
                  href={`/${tenantSlug}/entradas#peliculas`}
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  cargalo en Entradas
                </Link>
                .
              </>
            ) : null}
          </p>
        )}
      </div>

      {chosen ? (
        <>
          <BarChoice
            value={shown.buyBar}
            hasWhatsapp={context.whatsapp !== null}
            onChange={(buyBar) => save({ experienceId: chosen.id, buyBar })}
          />
          <OwnButton
            option={chosen}
            url={buyUrl(context.entradasBase, chosen.slug, page.slug)}
            whatsappUrl={reserveWhatsappUrl(context, chosen.title)}
          />
          {sales ? <PageSales sales={sales} /> : null}
        </>
      ) : null}
    </div>
  )
}

/** Cómo está lo elegido: a la venta y con qué fechas, o por qué el botón todavía no sirve. */
function OptionState({
  tenantSlug,
  option,
  canSell,
  canEdit,
}: {
  tenantSlug: string
  option: SellOption
  canSell: boolean
  canEdit: boolean
}) {
  const problem = !canSell
    ? 'Falta conectar Mercado Pago en Entradas: hasta entonces nadie puede pagar.'
    : !option.published
      ? 'Está apagado en Entradas: el botón no va a andar hasta que lo pongas a la venta.'
      : option.sale === 'none'
        ? 'No tiene fechas en el Calendario: no hay nada para comprar.'
        : option.sale === 'sold_out'
          ? 'Está agotado en todas sus fechas.'
          : null
  return (
    <p
      className={cn(
        'flex items-start gap-1.5 text-xs text-pretty',
        problem ? 'text-warning-text' : 'text-muted-foreground',
      )}
    >
      {problem ? (
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      ) : (
        <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />
      )}
      <span>
        {problem ?? (
          <>
            A la venta, {formatPesos(option.priceCents)} por persona
            {option.depositCents > 0 ? ` con seña de ${formatPesos(option.depositCents)}` : ''}.{' '}
            {option.dates.length === 1 ? 'Próxima fecha' : 'Próximas fechas'}:{' '}
            {option.dates.map((date) => formatShortDate(date)).join(', ')}.
          </>
        )}{' '}
        {canEdit ? (
          <Link
            href={`/${tenantSlug}/entradas/${option.id}`}
            className="font-medium whitespace-nowrap text-foreground underline underline-offset-2"
          >
            Ver en Entradas
          </Link>
        ) : null}
      </span>
    </p>
  )
}

const BARS: ReadonlyArray<{ value: BuyBar; label: string; hint: string }> = [
  {
    value: 'buy_whatsapp',
    label: 'Barra con «Comprar» y «WhatsApp»',
    hint: 'Las dos opciones, siempre a la vista abajo de la página.',
  },
  { value: 'buy', label: 'Barra con «Comprar»', hint: 'Solo la compra.' },
  {
    value: 'off',
    label: 'Sin barra',
    hint: 'El botón lo ponés vos adentro del diseño, con el link de abajo.',
  },
]

function BarChoice({
  value,
  hasWhatsapp,
  onChange,
}: {
  value: BuyBar
  hasWhatsapp: boolean
  onChange: (next: BuyBar) => void
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium">El botón</legend>
      <div className="mt-2 grid gap-2">
        {BARS.map((bar) => {
          const blocked = bar.value === 'buy_whatsapp' && !hasWhatsapp
          return (
            <label
              key={bar.value}
              className={cn(blocked ? 'cursor-not-allowed' : 'cursor-pointer')}
            >
              <input
                type="radio"
                name="barra"
                value={bar.value}
                checked={value === bar.value}
                disabled={blocked}
                onChange={() => onChange(bar.value)}
                className="peer sr-only"
              />
              <span
                className={cn(
                  'flex items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors',
                  'border-border bg-background/60 hover:bg-secondary',
                  'peer-checked:border-primary peer-checked:bg-primary/10',
                  'peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50',
                  'peer-disabled:opacity-60 peer-disabled:hover:bg-background/60',
                )}
              >
                <BarSketch bar={bar.value} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{bar.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground text-pretty">
                    {blocked ? 'Falta cargar el WhatsApp del bar en Entradas.' : bar.hint}
                  </span>
                </span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/** Un celular chiquito con la barra puesta: se entiende sin leer. */
function BarSketch({ bar }: { bar: BuyBar }) {
  return (
    <span
      aria-hidden
      className="relative mt-0.5 flex h-11 w-8 shrink-0 flex-col gap-1 overflow-hidden rounded-[6px] border border-border bg-card p-1"
    >
      <span className="h-1 w-full rounded-full bg-muted" />
      <span className="h-1 w-2/3 rounded-full bg-muted" />
      <span className="h-1 w-full rounded-full bg-muted" />
      {bar === 'off' ? null : (
        <span className="absolute inset-x-0.5 bottom-0.5 flex gap-0.5">
          {bar === 'buy_whatsapp' ? (
            <span className="h-2 flex-1 rounded-[3px] border border-foreground/40" />
          ) : null}
          <span className="h-2 flex-1 rounded-[3px] bg-primary" />
        </span>
      )}
    </span>
  )
}

/** Para quien lo quiere en el diseño: el link, el botón hecho y lo que se le pide a la IA. */
function OwnButton({
  option,
  url,
  whatsappUrl,
}: {
  option: SellOption
  url: string
  whatsappUrl: string | null
}) {
  return (
    <section aria-labelledby="vender-propio" className="space-y-3 border-t border-border/60 pt-5">
      <div>
        <h3 id="vender-propio" className="text-sm font-medium">
          Para ponerlo en el diseño
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground text-pretty">
          Pegale el prompt a ChatGPT o a Claude junto con el código de la página, y te devuelve el
          archivo con el botón puesto.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-cream-tint px-2.5 py-2 font-mono text-xs text-muted-foreground">
          {url.replace(/^https?:\/\//, '')}
        </code>
        <Button asChild variant="ghost" size="icon" className="size-9 shrink-0">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Probar el link de compra"
          >
            <ArrowUpRight className="size-4" aria-hidden />
          </a>
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <CopyButton
          value={buyPrompt({ title: option.title, url, whatsappUrl })}
          label="Copiar prompt"
          copiedLabel="¡Copiado! Pegalo en la IA"
          variant="default"
          size="sm"
          className="h-11 sm:h-9"
        />
        <CopyButton value={url} label="Copiar link" size="sm" className="h-11 sm:h-9" />
        <CopyButton
          value={buyButtonHtml(url, option.accent)}
          label="Copiar botón en HTML"
          size="sm"
          className="h-11 sm:h-9"
        />
      </div>
    </section>
  )
}

function PageSales({ sales }: { sales: LandingSales }) {
  return (
    <section aria-labelledby="vender-ventas" className="border-t border-border/60 pt-5">
      <h3 id="vender-ventas" className="text-sm font-medium">
        Vendido desde esta página
      </h3>
      {sales.orders === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Todavía nada. Cada compra que llegue desde acá se cuenta sola.
        </p>
      ) : (
        <p className="mt-1.5 text-sm tabular-nums">
          <strong className="font-serif text-2xl font-semibold">{sales.orders}</strong>{' '}
          {sales.orders === 1 ? 'compra' : 'compras'}
          <span className="text-muted-foreground">
            {' '}
            · {sales.people} {sales.people === 1 ? 'persona' : 'personas'} ·{' '}
            {formatPesos(sales.paidCents)} cobrados online
          </span>
        </p>
      )}
    </section>
  )
}
