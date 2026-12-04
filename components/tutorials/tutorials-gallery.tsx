'use client'

import { CircleCheckBig, CirclePlay, Play } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { groupTutorials } from '@/lib/tutorials/audience'
import type { Tutorial, TutorialsData } from '@/lib/tutorials/types'
import { cn } from '@/lib/utils'
import { TutorialThumb } from './tutorial-thumb'
import { useWatching, type Watching } from './use-watching'
import { stayHere, WatchView } from './watch-view'

/**
 * Los tutoriales de quien trabaja en el bar (docs/features/tutoriales.md): primero qué le falta, con el que sigue listo para
 * darle play, y después todos, por tema. La misma en el panel y en el salón; la administración es de `TutorialsBoard`.
 */
export function TutorialsGallery({
  slug,
  data,
  shareBase,
  inSalon = false,
}: {
  slug: string
  data: TutorialsData
  /** `https://…/<bar>/tutoriales`: el link para compartir es el mismo se mire desde donde se mire. */
  shareBase: string
  /** En el salón la barra de arriba ya dice «Tutoriales». */
  inSalon?: boolean
}) {
  const watching = useWatching(slug, data)
  const title = inSalon ? null : (
    <h1 className="font-serif text-3xl font-semibold leading-tight tracking-[-0.015em] sm:text-[34px]">
      Tutoriales
    </h1>
  )

  if (watching.open) {
    return (
      <WatchView
        video={watching.open}
        tutorials={data.tutorials}
        watching={watching}
        shareUrl={`${shareBase}?v=${watching.open.id}`}
        heading={inSalon ? 'h2' : 'h1'}
      />
    )
  }

  if (data.tutorials.length === 0) {
    return (
      <div className="space-y-6">
        {title}
        {watching.notFound ? <NotYours /> : null}
        <EmptyState
          icon={CirclePlay}
          title="Todavía no hay videos para vos"
          description="Cuando suban uno de lo que hacés, aparece acá."
        />
      </div>
    )
  }

  const next = watching.pending[0]
  return (
    <div className="space-y-6 sm:space-y-8">
      {title}
      {watching.notFound ? <NotYours /> : null}
      {next ? (
        <UpNext video={next} pending={watching.pending.length} watching={watching} />
      ) : (
        <AllSeen total={watching.own.length} />
      )}
      {/* Con un solo video, la tarjeta de arriba ya es la lista. */}
      {next && data.tutorials.length === 1 ? null : (
        <TutorialGroups tutorials={data.tutorials} watching={watching} />
      )}
    </div>
  )
}

/** Un link a un video que no es de los suyos: de otro rol, apagado o borrado. No se le dice cuál de las tres. */
export function NotYours() {
  return (
    <p
      role="status"
      className="rounded-xl border border-border/70 bg-cream-tint px-4 py-3 text-sm text-pretty"
    >
      Ese video no está entre los tuyos: puede ser de otro rol, o que lo hayan sacado.
    </p>
  )
}

/** Cuántos faltan y el que sigue, listo para verlo. */
function UpNext({
  video,
  pending,
  watching,
}: {
  video: Tutorial
  pending: number
  watching: Watching
}) {
  const total = watching.own.length
  const started = pending < total
  return (
    <section aria-labelledby="te-faltan" className="space-y-3">
      <h2 id="te-faltan" className="font-serif text-2xl font-semibold tracking-tight">
        {pending === 1 ? 'Te falta 1' : `Te faltan ${pending}`}
        {started ? (
          <span className="font-sans text-sm font-normal text-muted-foreground"> de {total}</span>
        ) : null}
      </h2>
      <a
        href={watching.hrefOf(video.id)}
        onClick={(event) => stayHere(event, () => watching.watch(video.id))}
        className="group grid overflow-hidden rounded-2xl border border-border/70 bg-card outline-none transition-[box-shadow,transform] duration-(--duration-base) hover:shadow-md focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.995] motion-reduce:transition-none sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:items-center"
      >
        <TutorialThumb
          videoId={video.videoId}
          state="pending"
          size="lg"
          className="rounded-none border-0"
        />
        <span className="block space-y-2 p-4 sm:p-6">
          <span className="block text-sm text-muted-foreground">
            {started ? 'Seguí con' : 'Empezá por'}
          </span>
          <span className="block font-serif text-xl font-semibold leading-snug text-balance">
            {video.title}
          </span>
          {video.description ? (
            <span className="line-clamp-2 text-sm text-muted-foreground text-pretty">
              {video.description}
            </span>
          ) : null}
          <span className="mt-1 inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-base font-medium text-primary-foreground">
            <Play aria-hidden className="size-4 fill-current" />
            Ver
          </span>
        </span>
      </a>
    </section>
  )
}

function AllSeen({ total }: { total: number }) {
  return (
    <section className="flex items-center gap-3">
      <CircleCheckBig aria-hidden className="size-7 shrink-0 text-success" />
      <div>
        <h2 className="font-serif text-xl font-semibold leading-tight tracking-tight">
          {total === 1 ? 'Ya lo viste' : 'Ya viste todos'}
        </h2>
        <p className="text-sm text-muted-foreground">
          Cuando suban uno nuevo, aparece acá. Estos los podés volver a mirar cuando quieras.
        </p>
      </div>
    </section>
  )
}

/** Todos, por tema: en el celular un renglón por video; con más ancho, tarjetas. */
function TutorialGroups({
  tutorials,
  watching,
}: {
  tutorials: ReadonlyArray<Tutorial>
  watching: Watching
}) {
  const groups = groupTutorials(tutorials)
  return (
    <div className="space-y-7">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`tema-${group.key}`}>
          <h2 id={`tema-${group.key}`} className="mb-2.5 text-sm font-semibold">
            {group.label}
          </h2>
          <ul className="grid gap-x-5 gap-y-1 sm:grid-cols-2 sm:gap-y-6 lg:grid-cols-3">
            {group.tutorials.map((tutorial) => (
              <li key={tutorial.id}>
                <TutorialCard tutorial={tutorial} watching={watching} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function TutorialCard({ tutorial, watching }: { tutorial: Tutorial; watching: Watching }) {
  const seen = watching.finished(tutorial.id)
  // Un dueño ve también los de los demás roles: esos no le faltan a él.
  const mine = watching.own.some(({ id }) => id === tutorial.id)
  return (
    <a
      href={watching.hrefOf(tutorial.id)}
      data-tutorial={tutorial.id}
      onClick={(event) => stayHere(event, () => watching.watch(tutorial.id))}
      className={cn(
        'group -mx-2 flex items-center gap-3.5 rounded-xl p-2 outline-none transition-colors hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring active:bg-secondary',
        'sm:mx-0 sm:flex-col sm:items-stretch sm:gap-2.5 sm:p-0 sm:hover:bg-transparent sm:active:bg-transparent',
      )}
    >
      <TutorialThumb
        videoId={tutorial.videoId}
        state={seen ? 'seen' : 'pending'}
        className="w-36 sm:w-full"
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-3 text-[15px] font-medium leading-snug sm:line-clamp-2 sm:text-sm">
          {tutorial.title}
        </span>
        {seen || mine ? (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {seen ? 'Visto' : 'Te falta'}
          </span>
        ) : null}
      </span>
    </a>
  )
}
