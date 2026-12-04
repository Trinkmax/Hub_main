'use client'

import {
  ArrowUpRight,
  ArrowUpToLine,
  CalendarPlus,
  Clapperboard,
  Loader2,
  Pencil,
  Sparkles,
  Users,
} from 'lucide-react'
import Link from 'next/link'
import { useOptimistic, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useBranchScope } from '@/components/branches/branch-scope-provider'
import { ElsewhereNote } from '@/components/branches/elsewhere-note'
import { DragGrip, SortableList, useSortableRow } from '@/components/sortable/sortable'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { EmptyState } from '@/components/ui/empty-state'
import { Switch } from '@/components/ui/switch'
import { reach } from '@/lib/actions/reach'
import { branchShortLabel } from '@/lib/branches/types'
import { reorderExperiences, setExperiencePublished } from '@/lib/ticketing/actions'
import { formatPesos, hasDepositOption } from '@/lib/ticketing/pricing'
import type { AdminExperience, BranchCount } from '@/lib/ticketing/queries'
import { cn } from '@/lib/utils'
import { moveToTop, orderedBy, reorderedMessage } from '../_lib/overview'
import { FunctionPills } from './function-pill'
import {
  NewExperienceButton,
  type PriceDefaults,
  type TemplateOption,
} from './new-experience-dialog'
import { PanelSection } from './panel-section'
import { PosterThumb } from './poster-thumb'

type PublishChange = { id: string; published: boolean }

/**
 * Lo que se vende online: las películas de la cartelera, en el orden en que las ve la gente, y los otros eventos, que se
 * venden con su link.
 *
 * Prender y apagar es al toque (optimista): si la base dice que no, vuelve sola a como estaba y avisa. El orden se
 * arrastra desde la manija, igual que en la Carta (pedido de Nacho Badra, 02/12/2026: «yo lo subo arriba»), y el botón de
 * la flecha manda una derecho al primer lugar, que es lo que más se hace: con siete películas, arrastrar en el celular la
 * de abajo hasta arriba de todo es un viaje largo.
 */
export function ExperiencesSection({
  tenantSlug,
  publicBase,
  experiences,
  elsewhere,
  availableTemplates,
  defaults,
}: {
  tenantSlug: string
  /** `https://…/entradas/<bar>`: para copiar el link de compra de los que no están en la cartelera. */
  publicBase: string
  experiences: AdminExperience[]
  /** Fechas a la venta en las sucursales que no se están mirando. */
  elsewhere: BranchCount[]
  availableTemplates: TemplateOption[]
  defaults: PriceDefaults
}) {
  const [shown, applyChange] = useOptimistic(experiences, (state, change: PublishChange) =>
    state.map((experience) =>
      experience.id === change.id ? { ...experience, published: change.published } : experience,
    ),
  )
  const [, startTransition] = useTransition()

  function togglePublished(experience: AdminExperience, published: boolean) {
    startTransition(async () => {
      applyChange({ id: experience.id, published })
      const result = await reach(setExperiencePublished(tenantSlug, experience.id, published))
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      if (experience.listed) {
        toast.success(
          result.message ?? (published ? 'Publicada en la cartelera.' : 'Sacada de la cartelera.'),
        )
      } else {
        toast.success(published ? 'A la venta con su link.' : 'Ya no se puede comprar.')
      }
    })
  }

  const films = shown.filter((experience) => experience.listed)
  const events = shown.filter((experience) => !experience.listed)
  const addButton = (
    <NewExperienceButton
      tenantSlug={tenantSlug}
      templates={availableTemplates}
      defaults={defaults}
    />
  )

  return (
    <>
      <PanelSection
        id="peliculas"
        icon={Clapperboard}
        title="Películas"
        description={
          films.length > 1
            ? 'En este orden las ve la gente en la cartelera. Arrastralas para moverlas.'
            : 'Cada formato del calendario puede tener su página. Las fechas a la venta son las que tenga en el Calendario.'
        }
        actions={shown.length > 0 ? addButton : null}
        bodyClassName="space-y-3"
      >
        <ElsewhereNote counts={elsewhere} one="fecha" many="fechas" />
        {films.length === 0 ? (
          <EmptyState
            icon={Clapperboard}
            title="Todavía no hay películas en la cartelera"
            description="Agregá una: elegís el formato del calendario (por ejemplo, Shrek), ponés el precio y la seña por persona, y después completás su página con textos, afiche y menú."
            action={shown.length === 0 ? addButton : undefined}
            className="py-10"
          />
        ) : (
          <FilmList tenantSlug={tenantSlug} films={films} onToggle={togglePublished} />
        )}
      </PanelSection>

      {events.length > 0 ? (
        <PanelSection
          id="otros-eventos"
          icon={Sparkles}
          title="Otros eventos"
          description="Se venden con su link, desde su página de marketing. No están en la cartelera."
          bodyClassName="space-y-3"
        >
          <ul className="grid gap-3">
            {events.map((event) => (
              <li key={event.id}>
                <ExperienceCard
                  tenantSlug={tenantSlug}
                  experience={event}
                  buyUrl={`${publicBase}/${event.slug}/comprar`}
                  onToggle={(published) => togglePublished(event, published)}
                />
              </li>
            ))}
          </ul>
        </PanelSection>
      ) : null}
    </>
  )
}

// ─── La cartelera, para ordenar ──────────────────────────────────────────────

function FilmList({
  tenantSlug,
  films,
  onToggle,
}: {
  tenantSlug: string
  films: AdminExperience[]
  onToggle: (experience: AdminExperience, published: boolean) => void
}) {
  // El orden vive acá para que la fila quede donde se la soltó sin esperar al servidor. Cuando llega una lista distinta
  // (se guardó, o la movió otro dueño), manda esa.
  const serverOrder = films.map((film) => film.id)
  const serverKey = serverOrder.join()
  const [seenKey, setSeenKey] = useState(serverKey)
  const [order, setOrder] = useState(serverOrder)
  if (seenKey !== serverKey) {
    setSeenKey(serverKey)
    setOrder(serverOrder)
  }
  const [saving, startSaving] = useTransition()

  const ordered = orderedBy(films, order)
  const titles = new Map(films.map((film) => [film.id, film.title]))
  const nameOf = (id: string) => titles.get(id) ?? 'La película'
  // El número de la cartelera cuenta solo las publicadas: una apagada ocupa su lugar en la lista, no en la página.
  const places = new Map(
    ordered.filter((film) => film.published).map((film, index) => [film.id, index + 1]),
  )

  function save(next: string[], movedId: string) {
    const before = order
    setOrder(next)
    startSaving(async () => {
      const result = await reach(reorderExperiences(tenantSlug, next))
      if (result.ok) {
        toast.success(reorderedMessage(orderedBy(films, next), movedId), { id: 'orden-cartelera' })
      } else {
        setOrder(before)
        toast.error(result.message, { id: 'orden-cartelera' })
      }
    })
  }

  return (
    <SortableList
      id="cartelera-orden"
      ids={order}
      nameOf={nameOf}
      onReorder={(next, movedId) => save(next, movedId)}
    >
      <ol className="grid gap-3" aria-busy={saving}>
        {ordered.map((film, index) => (
          <SortableFilm
            key={film.id}
            tenantSlug={tenantSlug}
            film={film}
            place={places.get(film.id) ?? null}
            canSort={ordered.length > 1}
            isFirst={index === 0}
            saving={saving}
            onToTop={() => save(moveToTop(order, film.id), film.id)}
            onToggle={(published) => onToggle(film, published)}
          />
        ))}
      </ol>
    </SortableList>
  )
}

function SortableFilm({
  tenantSlug,
  film,
  place,
  canSort,
  isFirst,
  saving,
  onToTop,
  onToggle,
}: {
  tenantSlug: string
  film: AdminExperience
  place: number | null
  canSort: boolean
  isFirst: boolean
  saving: boolean
  onToTop: () => void
  onToggle: (published: boolean) => void
}) {
  const row = useSortableRow(film.id)
  return (
    <li ref={row.setNodeRef} style={row.style}>
      <ExperienceCard
        tenantSlug={tenantSlug}
        experience={film}
        place={place}
        dragging={row.dragging}
        onToggle={onToggle}
        handle={
          canSort ? (
            <div className="-my-1 -ml-2 flex shrink-0 flex-col items-center self-stretch sm:-ml-2.5">
              <DragGrip row={row} label={`Mover ${film.title}`} className="flex-1" />
              <button
                type="button"
                onClick={onToTop}
                disabled={isFirst || saving}
                aria-label={`Poner ${film.title} primera en la cartelera`}
                title="Poner primera"
                className="grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-0 pointer-coarse:size-11"
              >
                <ArrowUpToLine className="size-4" aria-hidden />
              </button>
            </div>
          ) : null
        }
      />
    </li>
  )
}

// ─── Una película (o un evento) ──────────────────────────────────────────────

function ExperienceCard({
  tenantSlug,
  experience,
  place = null,
  handle = null,
  dragging = false,
  buyUrl,
  onToggle,
}: {
  tenantSlug: string
  experience: AdminExperience
  /** Su lugar en la cartelera, si está publicada. */
  place?: number | null
  /** La manija y «Poner primera»: solo en la cartelera. */
  handle?: React.ReactNode
  dragging?: boolean
  /** Los que no están en la cartelera: su link de compra, para copiarlo. */
  buyUrl?: string
  onToggle: (published: boolean) => void
}) {
  const switchId = `publicada-${experience.id}`
  const editHref = `/${tenantSlug}/entradas/${experience.id}`
  const publicHref = `/entradas/${tenantSlug}/${experience.slug}${buyUrl ? '/comprar' : ''}`
  const capacityHref = `/${tenantSlug}/ventas-online/funciones?pelicula=${encodeURIComponent(experience.slug)}`
  const withDeposit = hasDepositOption(experience.depositCents, experience.priceCents)
  const onWord = buyUrl ? 'A la venta' : 'Publicada'

  return (
    <article
      className={cn(
        'flex gap-2 rounded-xl border bg-background/60 p-3 transition-[box-shadow,border-color] duration-150 sm:gap-3',
        experience.published ? 'border-border/70' : 'border-dashed border-border',
        dragging && 'border-primary/40 bg-card shadow-lg ring-1 ring-primary/20',
      )}
    >
      {handle}

      {/* Cada película mide lo que su afiche en la compu (las fechas y las acciones van al costado) y lo menos posible en el
          celular: para ordenarlas hay que ver varias a la vez. */}
      <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 gap-y-3 sm:grid-rows-[auto_1fr] sm:gap-x-4 sm:gap-y-2">
        <div className="relative self-start sm:row-span-2">
          <PosterThumb
            url={experience.cardUrl ?? experience.posterUrl ?? (buyUrl ? experience.heroUrl : null)}
            color={experience.templateColor}
            icon={buyUrl ? Sparkles : undefined}
            sizes="64px"
            className={cn('w-14 sm:w-16', !experience.published && 'opacity-60')}
          />
          {place !== null ? (
            <span
              className="absolute -top-1.5 -left-1.5 grid size-6 place-items-center rounded-full bg-foreground font-serif text-xs font-semibold text-background shadow-sm tabular-nums"
              title={`Sale ${place}.ª en la cartelera`}
            >
              <span className="sr-only">Lugar en la cartelera: </span>
              {place}
            </span>
          ) : null}
        </div>

        <div className="min-w-0">
          <h3 className="font-serif text-lg font-semibold leading-tight tracking-tight text-balance">
            <Link href={editHref} className="hover:underline">
              {experience.title}
            </Link>
          </h3>
          <p className="mt-0.5 text-sm">
            <span className="font-medium tabular-nums">{formatPesos(experience.priceCents)}</span>{' '}
            <span className="hidden text-muted-foreground sm:inline">por persona</span>
            {withDeposit ? (
              <span className="text-muted-foreground">
                {' '}
                · seña{' '}
                <span className="whitespace-nowrap text-foreground tabular-nums">
                  {formatPesos(experience.depositCents)}
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground"> · sin seña, solo pago total</span>
            )}
            {experience.published ? null : (
              <span className="text-muted-foreground sm:hidden"> · apagada</span>
            )}
          </p>
        </div>

        {/* La etiqueta entera es el área de toque: el switch solo mide 32 px. */}
        <label
          htmlFor={switchId}
          className={cn(
            'inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 self-start justify-self-end rounded-full border px-2.5 text-sm font-medium transition-colors sm:min-h-9 sm:px-3',
            experience.published
              ? 'border-primary/40 bg-primary/10 text-foreground'
              : 'border-border bg-card text-muted-foreground',
          )}
        >
          <Switch
            id={switchId}
            checked={experience.published}
            onCheckedChange={onToggle}
            aria-label={
              buyUrl
                ? `Vender ${experience.title} con su link`
                : `Publicar ${experience.title} en la cartelera`
            }
          />
          <span aria-hidden className="hidden sm:inline">
            {experience.published ? onWord : 'Apagada'}
          </span>
        </label>

        <div className="col-span-3 sm:col-span-1 sm:col-start-2">
          <Dates tenantSlug={tenantSlug} experience={experience} />
        </div>

        <div className="col-span-3 -ml-1 flex flex-wrap gap-1 sm:col-span-1 sm:col-start-3 sm:ml-0 sm:self-end sm:justify-end">
          <Button asChild variant="outline" size="sm" className="h-11 sm:h-8">
            <Link href={editHref}>
              <Pencil className="size-3.5" aria-hidden />
              Editar
              <span className="sr-only">{experience.title}</span>
            </Link>
          </Button>
          {buyUrl ? (
            <CopyButton
              value={buyUrl}
              label="Copiar link"
              copiedLabel="¡Copiado!"
              size="sm"
              className="h-11 sm:h-8"
            />
          ) : null}
          {experience.functions.length > 0 ? (
            // El cupo de cada función vive en Ventas online, donde también lo cambia la anfitriona.
            <Button asChild variant="ghost" size="sm" className="h-11 sm:h-8">
              <Link href={capacityHref}>
                <Users className="size-3.5" aria-hidden />
                Cupos
                <span className="sr-only">de las funciones de {experience.title}</span>
              </Link>
            </Button>
          ) : null}
          <Button asChild variant="ghost" size="sm" className="h-11 sm:h-8">
            <a href={publicHref} target="_blank" rel="noopener noreferrer">
              {experience.published ? 'Ver' : 'Vista previa'}
              <ArrowUpRight className="size-3.5" aria-hidden />
              <span className="sr-only">
                la página de {experience.title} (se abre en otra pestaña)
              </span>
            </a>
          </Button>
        </div>
      </div>
    </article>
  )
}

/** Sus fechas; o por qué no hay: porque falta programarlas, o porque están en otra sucursal. */
function Dates({ tenantSlug, experience }: { tenantSlug: string; experience: AdminExperience }) {
  const context = useBranchScope()
  if (experience.functions.length > 0) {
    return (
      <FunctionPills
        functions={experience.functions}
        color={experience.templateColor}
        label={`Fechas de ${experience.title}`}
      />
    )
  }
  // Solo las sucursales que esta persona ve: si no, «ver» no le mostraría nada.
  const elsewhere = (experience.elsewhere ?? []).reduce(
    (sum, { branchId, count }) => (context?.byId.has(branchId) ? sum + count : sum),
    0,
  )
  if (elsewhere > 0 && context?.current) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        Sin fechas en {branchShortLabel(context.current)}.
        <button
          type="button"
          onClick={() => context.switchTo('all')}
          disabled={context.switching}
          className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline underline-offset-2 pointer-coarse:min-h-11"
        >
          {context.switching ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
          {elsewhere === 1
            ? 'Tiene 1 en otra sucursal'
            : `Tiene ${elsewhere} en las otras sucursales`}
        </button>
      </p>
    )
  }
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      Sin fechas a la venta.
      <Link
        href={`/${tenantSlug}/eventos/programados`}
        className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline underline-offset-2 pointer-coarse:min-h-11"
      >
        <CalendarPlus className="size-3.5" aria-hidden />
        Programalas en el Calendario
      </Link>
    </p>
  )
}
