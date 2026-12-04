'use client'

import { CirclePlay, Ellipsis, Link2, Pencil, Plus, Trash2, Users } from 'lucide-react'
import { useOptimistic, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { DragGrip, SortableList, useSortableRow } from '@/components/sortable/sortable'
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
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import { Switch } from '@/components/ui/switch'
import { deleteTutorial, reorderTutorials, setTutorialPublished } from '@/lib/tutorials/actions'
import { audienceLabel, groupTutorials, seenLabel, seenReport } from '@/lib/tutorials/audience'
import type { Tutorial, TutorialRole, TutorialsData, TutorialsManage } from '@/lib/tutorials/types'
import { cn } from '@/lib/utils'
import { SeenDialog } from './seen-dialog'
import { TutorialForm } from './tutorial-form'
import { TutorialThumb } from './tutorial-thumb'
import { NotYours } from './tutorials-gallery'
import { useWatching, type Watching } from './use-watching'
import { stayHere, WatchView } from './watch-view'

/** Sin señal, la acción no contesta: se dice y la lista vuelve a como estaba. */
const OFFLINE = {
  ok: false as const,
  message: 'No se cambió nada: parece que no hay conexión. Probá de nuevo.',
}

type Change =
  | { kind: 'published'; id: string; on: boolean }
  | { kind: 'gone'; id: string }
  | { kind: 'order'; ids: string[] }

/** La fila cambiada en el momento; si la base dice que no, vuelve sola a como estaba. */
function applyChange(tutorials: Tutorial[], change: Change): Tutorial[] {
  if (change.kind === 'published') {
    return tutorials.map((each) =>
      each.id === change.id ? { ...each, published: change.on } : each,
    )
  }
  if (change.kind === 'gone') return tutorials.filter((each) => each.id !== change.id)
  // Los de un tema: ocupan los mismos lugares que tenían entre ellos, en el orden nuevo.
  const queue = change.ids.flatMap((id) => tutorials.find((each) => each.id === id) ?? [])
  const moved = new Set(change.ids)
  return tutorials.map((each) => (moved.has(each.id) ? (queue.shift() ?? each) : each))
}

/**
 * Los tutoriales para un dueño: los mira como todos y además los carga, los ordena, dice para quiénes es cada uno y ve
 * quién falta. Todo en la misma pantalla (docs/features/tutoriales.md).
 */
export function TutorialsBoard({
  slug,
  data,
  manage,
  shareBase,
}: {
  slug: string
  data: TutorialsData
  manage: TutorialsManage
  shareBase: string
}) {
  const [shown, change] = useOptimistic(data.tutorials, applyChange)
  const [, startTransition] = useTransition()
  const watching = useWatching(slug, { ...data, tutorials: shown })
  const [form, setForm] = useState<Tutorial | 'new' | null>(null)
  const [seenOf, setSeenOf] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Tutorial | null>(null)

  const shareUrl = (id: string) => `${shareBase}?v=${id}`

  const run = (next: Change, action: () => ReturnType<typeof deleteTutorial>, done: () => void) =>
    startTransition(async () => {
      change(next)
      const result = await action().catch(() => OFFLINE)
      if (result.ok) done()
      else toast.error(result.message)
    })

  const publish = (tutorial: Tutorial, on: boolean) =>
    run(
      { kind: 'published', id: tutorial.id, on },
      () => setTutorialPublished(slug, tutorial.id, on),
      () =>
        toast(on ? `${tutorial.title}: a la vista` : `${tutorial.title}: apagado`, {
          description: on
            ? `Lo ven: ${audienceLabel(tutorial, manage.roles)}.`
            : 'Lo siguen viendo solo los dueños.',
        }),
    )

  const reorder = (ids: string[], movedId: string) =>
    run(
      { kind: 'order', ids },
      () => reorderTutorials(slug, ids),
      () => {
        const moved = shown.find((each) => each.id === movedId)
        if (moved) toast(`${moved.title}: ahora va en el lugar ${ids.indexOf(movedId) + 1}.`)
      },
    )

  const remove = (tutorial: Tutorial) => {
    setDeleting(null)
    run(
      { kind: 'gone', id: tutorial.id },
      () => deleteTutorial(slug, tutorial.id),
      () => toast(`${tutorial.title}: borrado`, { description: 'El video sigue en YouTube.' }),
    )
  }

  const copyLink = (tutorial: Tutorial) => {
    navigator.clipboard
      .writeText(shareUrl(tutorial.id))
      .then(() => toast('Link copiado.', { description: 'Abre derecho ese video.' }))
      .catch(() => toast.error('No se pudo copiar. Abrí el video y copialo de la barra.'))
  }

  const seenTutorial = shown.find((each) => each.id === seenOf) ?? null
  const actions = (tutorial: Tutorial) => (
    <RowMenu
      tutorial={tutorial}
      onEdit={() => setForm(tutorial)}
      onCopy={() => copyLink(tutorial)}
      onDelete={() => setDeleting(tutorial)}
    />
  )

  const dialogs = (
    <>
      {form ? (
        <TutorialForm
          key={form === 'new' ? 'new' : form.id}
          slug={slug}
          tutorial={form === 'new' ? null : form}
          roles={manage.roles}
          shareBase={shareBase}
          onClose={() => setForm(null)}
        />
      ) : null}
      {seenTutorial ? (
        <SeenDialog
          tutorial={seenTutorial}
          report={seenReport(seenTutorial, manage)}
          shareUrl={shareUrl(seenTutorial.id)}
          onClose={() => setSeenOf(null)}
        />
      ) : null}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Borrar «{deleting?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Sale de Tutoriales para todos y se pierde quién lo había visto. El video sigue en
              YouTube. Si es por un rato, apagalo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => deleting && remove(deleting)}
            >
              Borrar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )

  if (watching.open) {
    const video = watching.open
    return (
      <>
        <WatchView
          video={video}
          tutorials={shown}
          watching={watching}
          shareUrl={shareUrl(video.id)}
          aside={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3">
              <Audience tutorial={video} roles={manage.roles} />
              <SeenButton tutorial={video} manage={manage} onOpen={() => setSeenOf(video.id)} />
              <Button type="button" variant="ghost" size="sm" onClick={() => setForm(video)}>
                <Pencil aria-hidden className="size-3.5" />
                Cambiar
              </Button>
            </div>
          }
        />
        {dialogs}
      </>
    )
  }

  const addButton = (
    <Button type="button" onClick={() => setForm('new')} className="h-11 gap-1.5 sm:h-9">
      <Plus aria-hidden className="size-4" />
      Agregar video
    </Button>
  )
  const pending = watching.pending[0]

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-1.5">
          <h1 className="font-serif text-3xl font-semibold leading-tight tracking-[-0.015em] sm:text-[34px]">
            Tutoriales
          </h1>
          <p className="text-sm text-muted-foreground text-pretty">
            Videos cortos de cómo se usa. Cada uno ve los de su rol.
            {pending ? (
              <>
                {' '}
                A vos te{' '}
                {watching.pending.length === 1 ? 'falta 1' : `faltan ${watching.pending.length}`}:{' '}
                <a
                  href={watching.hrefOf(pending.id)}
                  onClick={(event) => stayHere(event, () => watching.watch(pending.id))}
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  {pending.title}
                </a>
                .
              </>
            ) : null}
          </p>
        </div>
        {shown.length > 0 ? addButton : null}
      </header>

      {watching.notFound ? <NotYours /> : null}

      {shown.length === 0 ? (
        <EmptyState
          icon={CirclePlay}
          title="Todavía no hay tutoriales"
          description="Subí el video a YouTube como «No listado» (lo ve solo quien tiene el link), copiá el link y pegalo acá."
          action={addButton}
        />
      ) : (
        <div className="space-y-7">
          {groupTutorials(shown).map((group) => (
            <section key={group.key} aria-labelledby={`tema-${group.key}`}>
              <h2 id={`tema-${group.key}`} className="mb-2.5 text-sm font-semibold">
                {group.label}
              </h2>
              <SortableList
                id={`tutoriales-${group.key}`}
                ids={group.tutorials.map((tutorial) => tutorial.id)}
                nameOf={(id) =>
                  group.tutorials.find((tutorial) => tutorial.id === id)?.title ?? 'El video'
                }
                onReorder={reorder}
              >
                <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-card">
                  {group.tutorials.map((tutorial) => (
                    <ManageRow
                      key={tutorial.id}
                      tutorial={tutorial}
                      manage={manage}
                      watching={watching}
                      sortable={group.tutorials.length > 1}
                      onPublish={(on) => publish(tutorial, on)}
                      onSeen={() => setSeenOf(tutorial.id)}
                      menu={actions(tutorial)}
                    />
                  ))}
                </ul>
              </SortableList>
            </section>
          ))}
        </div>
      )}
      {dialogs}
    </div>
  )
}

// ─── Un video, para administrarlo ────────────────────────────────────────────

function ManageRow({
  tutorial,
  manage,
  watching,
  sortable,
  onPublish,
  onSeen,
  menu,
}: {
  tutorial: Tutorial
  manage: TutorialsManage
  watching: Watching
  sortable: boolean
  onPublish: (on: boolean) => void
  onSeen: () => void
  menu: React.ReactNode
}) {
  const row = useSortableRow(tutorial.id)
  const switchId = `tutorial-on-${tutorial.id}`
  return (
    <li
      ref={row.setNodeRef}
      style={row.style}
      className={cn(
        'flex items-center gap-2 bg-card py-2.5 pr-1.5 sm:gap-3 sm:pr-3',
        sortable ? 'pl-0.5' : 'pl-3',
        row.dragging && 'shadow-lg ring-1 ring-primary/20',
      )}
    >
      {sortable ? (
        <DragGrip row={row} label={`Mover ${tutorial.title}`} className="-mr-1 self-center" />
      ) : null}

      {/* El link del título se estira sobre la miniatura: se toca en cualquiera de los dos. */}
      <div className="group relative flex min-w-0 flex-1 items-start gap-3 sm:items-center">
        <TutorialThumb
          videoId={tutorial.videoId}
          state="pending"
          size="sm"
          className={cn('w-24 sm:w-32', !tutorial.published && 'opacity-50')}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <a
            href={watching.hrefOf(tutorial.id)}
            data-tutorial={tutorial.id}
            onClick={(event) => stayHere(event, () => watching.watch(tutorial.id))}
            className="line-clamp-2 rounded-sm text-[15px] font-medium leading-snug outline-none after:absolute after:inset-0 after:rounded-lg group-hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {tutorial.title}
          </a>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <Audience tutorial={tutorial} roles={manage.roles} />
            {tutorial.published ? (
              <SeenButton tutorial={tutorial} manage={manage} onOpen={onSeen} />
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-center self-stretch sm:flex-row sm:gap-1 sm:self-center">
        <label
          htmlFor={switchId}
          className="grid min-h-11 min-w-11 cursor-pointer place-items-center sm:flex sm:gap-2 sm:text-sm sm:text-muted-foreground"
        >
          <span aria-hidden className="hidden w-16 text-right sm:inline">
            {tutorial.published ? 'A la vista' : 'Apagado'}
          </span>
          <Switch
            id={switchId}
            checked={tutorial.published}
            onCheckedChange={onPublish}
            aria-label={`${tutorial.title}: a la vista`}
          />
        </label>
        {menu}
      </div>
    </li>
  )
}

/** Para quiénes es: los roles con su color, «Todos» o «Solo dueños». */
function Audience({ tutorial, roles }: { tutorial: Tutorial; roles: ReadonlyArray<TutorialRole> }) {
  const mine = tutorial.forEveryone
    ? []
    : roles.filter((role) => tutorial.roleIds.includes(role.id))
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      {mine.map((role) => (
        <span
          key={role.id}
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: role.color }}
        />
      ))}
      <span className="sr-only">Para: </span>
      {audienceLabel(tutorial, roles)}
    </span>
  )
}

function SeenButton({
  tutorial,
  manage,
  onOpen,
}: {
  tutorial: Tutorial
  manage: TutorialsManage
  onOpen: () => void
}) {
  // Si no se pudo leer, no se dice «nadie lo vio».
  if (!manage.viewsOk) return null
  const report = seenReport(tutorial, manage)
  if (report.expected === 0) {
    return <span className="text-xs text-muted-foreground">{seenLabel(report)}</span>
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${seenLabel(report)}. Ver quiénes: ${tutorial.title}`}
      className="relative z-10 inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      <Users aria-hidden className="size-3.5 text-muted-foreground" />
      {seenLabel(report)}
    </button>
  )
}

function RowMenu({
  tutorial,
  onEdit,
  onCopy,
  onDelete,
}: {
  tutorial: Tutorial
  onEdit: () => void
  onCopy: () => void
  onDelete: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Más de ${tutorial.title}`}
          className="grid size-11 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:size-9"
        >
          <Ellipsis aria-hidden className="size-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}>
          <Pencil aria-hidden /> Cambiar
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopy}>
          <Link2 aria-hidden /> Copiar link
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 aria-hidden /> Borrar
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
