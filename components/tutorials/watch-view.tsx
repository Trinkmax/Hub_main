'use client'

import { ArrowRight, Check, ChevronLeft } from 'lucide-react'
import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { groupTutorials, nextTutorial } from '@/lib/tutorials/audience'
import type { Tutorial } from '@/lib/tutorials/types'
import { cn } from '@/lib/utils'
import { TutorialThumb } from './tutorial-thumb'
import type { Watching } from './use-watching'
import { VideoPlayer } from './video-player'

/** Un toque común se queda en la pantalla; con Cmd, Ctrl o el botón del medio, el link abre otra pestaña como siempre. */
export function stayHere(event: MouseEvent<HTMLAnchorElement>, go: () => void) {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  go()
}

/**
 * Mirando un video: el reproductor, de qué es y qué sigue. Al terminar queda visto solo; si no, «Ya lo vi». Los demás van
 * abajo (al costado en una pantalla bien ancha) para pasar de uno a otro sin volver.
 */
export function WatchView({
  video,
  tutorials,
  watching,
  shareUrl,
  heading: Title = 'h1',
  aside,
}: {
  video: Tutorial
  /** Todos los que ve, en el orden de la pantalla. */
  tutorials: ReadonlyArray<Tutorial>
  watching: Watching
  /** El link que abre este video. */
  shareUrl: string
  /** En el salón la barra de arriba ya es el título de la pantalla. */
  heading?: 'h1' | 'h2'
  /** Lo que un dueño además sabe o puede hacer con este. */
  aside?: ReactNode
}) {
  const { finished, finish, watch, backToList, hrefOf } = watching
  const done = finished(video.id)
  // Para un dueño, «el que sigue» es de los suyos: no lo lleva a recorrer los de la cocina.
  const line = watching.own.some(({ id }) => id === video.id) ? watching.own : tutorials
  const next = nextTutorial(line, video.id, finished)

  // La lista se fue de la pantalla: el foco pasa al nombre del video, que es lo que hay que leer ahora.
  const title = useRef<HTMLHeadingElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: con cada video que se abre
  useEffect(() => {
    title.current?.focus({ preventScroll: true })
  }, [video.id])

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={backToList}
        className="-ml-1.5 inline-flex min-h-11 items-center gap-1 rounded-md px-1.5 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
      >
        <ChevronLeft aria-hidden className="size-4" />
        Todos los tutoriales
      </button>

      <div
        className={cn(
          'grid gap-x-8 gap-y-8',
          // Al costado recién cuando sobra lugar: antes le sacaría tamaño al video.
          tutorials.length > 1 && 'min-[1400px]:grid-cols-[minmax(0,1fr)_19rem]',
        )}
      >
        <article
          className={cn(
            // Un Short es alto: al lado del texto entra entero sin correr la pantalla.
            video.vertical && 'md:grid md:grid-cols-[auto_minmax(0,1fr)] md:items-start md:gap-7',
          )}
        >
          <VideoPlayer
            // Con el video adentro: si se cambia el link de este mismo tutorial, hay que armar otro reproductor.
            key={`${video.id}:${video.videoId}`}
            video={video}
            onEnd={() => finish(video)}
            className={cn(
              // De borde a borde en el celular. En la compu, nunca más alto que lo que deja ver el título y los botones.
              video.vertical
                ? 'mx-auto w-full max-w-[min(22rem,calc((100dvh-13rem)*9/16))] rounded-2xl md:mx-0 md:w-[min(20rem,calc((100dvh-9rem)*9/16))] md:max-w-none'
                : '-mx-4 sm:mx-0 sm:rounded-2xl lg:max-w-[max(24rem,calc((100dvh-17rem)*16/9))]',
            )}
          />

          <div className={cn('space-y-4 pt-4', video.vertical && 'md:pt-1')}>
            <div className="space-y-1.5">
              <Title
                ref={title}
                tabIndex={-1}
                className="font-serif text-2xl font-semibold leading-tight tracking-tight text-balance outline-none"
              >
                {video.title}
              </Title>
              {video.description ? (
                <p className="max-w-prose text-sm text-muted-foreground text-pretty whitespace-pre-line">
                  {video.description}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="xl"
                variant={done ? 'outline' : 'default'}
                aria-pressed={done}
                // Visto queda visto: no hay nada que deshacer, y apagado se leería como que falta algo.
                onClick={() => finish(video)}
                className={cn('flex-1 sm:flex-none', done && 'pointer-events-none')}
              >
                <Check aria-hidden className={cn('size-4', done && 'text-success')} />
                {done ? 'Visto' : 'Ya lo vi'}
              </Button>
              {next ? (
                <Button
                  asChild
                  size="xl"
                  variant={done ? 'default' : 'outline'}
                  className="min-w-0 flex-1 sm:flex-none"
                >
                  <a
                    href={hrefOf(next.id)}
                    title={next.title}
                    onClick={(event) => stayHere(event, () => watch(next.id))}
                  >
                    Siguiente
                    <span className="sr-only">: {next.title}</span>
                    <ArrowRight aria-hidden className="size-4" />
                  </a>
                </Button>
              ) : null}
              <CopyButton
                value={shareUrl}
                label="Copiar link"
                copiedLabel="¡Copiado!"
                variant="ghost"
                className="h-11"
              />
            </div>

            {next ? (
              <p className="text-sm text-muted-foreground">
                Sigue: <span className="text-foreground">{next.title}</span>
              </p>
            ) : null}
            {aside}
          </div>
        </article>

        {tutorials.length > 1 ? (
          <nav aria-label="Los demás tutoriales" className="space-y-5">
            {groupTutorials(tutorials).map((group) => (
              <section key={group.key} aria-labelledby={`siguen-${group.key}`}>
                <h2
                  id={`siguen-${group.key}`}
                  className="mb-1 text-xs font-medium text-muted-foreground"
                >
                  {group.label}
                </h2>
                <ul className="-mx-2">
                  {group.tutorials.map((tutorial) => {
                    const current = tutorial.id === video.id
                    const seen = finished(tutorial.id)
                    return (
                      <li key={tutorial.id}>
                        <a
                          href={hrefOf(tutorial.id)}
                          aria-current={current ? 'true' : undefined}
                          onClick={(event) => stayHere(event, () => watch(tutorial.id))}
                          className={cn(
                            'group flex items-center gap-3 rounded-lg p-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                            current ? 'bg-secondary' : 'hover:bg-secondary/60 active:bg-secondary',
                          )}
                        >
                          <TutorialThumb
                            videoId={tutorial.videoId}
                            size="sm"
                            state={current ? 'playing' : seen ? 'seen' : 'pending'}
                            className="w-24"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-sm font-medium leading-snug">
                              {tutorial.title}
                            </span>
                            {seen ? (
                              <span className="text-xs text-muted-foreground">Visto</span>
                            ) : null}
                          </span>
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  )
}
