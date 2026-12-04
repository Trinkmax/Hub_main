'use client'

import { Check, Loader2, TriangleAlert } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { lookupTutorialVideo, saveTutorial } from '@/lib/tutorials/actions'
import { audienceLabel } from '@/lib/tutorials/audience'
import {
  DESCRIPTION_MAX,
  TITLE_MAX,
  type TutorialAudience,
  type TutorialFormInput,
  tutorialFormSchema,
} from '@/lib/tutorials/schemas'
import { TUTORIAL_SECTIONS, type TutorialSection } from '@/lib/tutorials/sections'
import type { Tutorial, TutorialRole } from '@/lib/tutorials/types'
import { canonicalVideoUrl, parseVideoLink } from '@/lib/tutorials/youtube'
import { cn } from '@/lib/utils'
import { TutorialThumb } from './tutorial-thumb'

const AUDIENCE_OPTIONS: ReadonlyArray<{ value: TutorialAudience; label: string }> = [
  { value: 'everyone', label: 'Todos' },
  { value: 'roles', label: 'Algunos roles' },
  { value: 'owners', label: 'Solo dueños' },
]

type FieldName = 'link' | 'title' | 'description' | 'section' | 'audience' | 'roleIds'
type Errors = Partial<Record<FieldName, string>>

type Lookup = { id: string; loading: boolean; title: string | null; warning: string | null }

/** «ya lo ve todo el equipo», «ya está para Mozo y Encargado», «ya lo ven los dueños». */
function whoSees(
  audience: TutorialAudience,
  roleIds: string[],
  roles: ReadonlyArray<TutorialRole>,
) {
  if (audience === 'everyone') return 'ya lo ve todo el equipo'
  if (audience === 'owners') return 'ya lo ven los dueños'
  return `ya está para ${audienceLabel({ forEveryone: false, roleIds }, roles)}`
}

/**
 * Cargar un tutorial, o cambiarlo: se pega el link y lo demás viene solo (la miniatura en el momento y el nombre, de
 * YouTube). Si el video quedó «Privado» lo dice acá, antes de que se entere un mozo.
 */
export function TutorialForm({
  slug,
  tutorial,
  roles,
  shareBase,
  onClose,
}: {
  slug: string
  /** `null`: uno nuevo. */
  tutorial: Tutorial | null
  roles: ReadonlyArray<TutorialRole>
  shareBase: string
  onClose: () => void
}) {
  const [link, setLink] = useState(() =>
    tutorial ? canonicalVideoUrl({ id: tutorial.videoId, vertical: tutorial.vertical }) : '',
  )
  const [title, setTitle] = useState(tutorial?.title ?? '')
  const [description, setDescription] = useState(tutorial?.description ?? '')
  const [section, setSection] = useState<TutorialSection>(tutorial?.section ?? 'general')
  const [audience, setAudience] = useState<TutorialAudience>(() => {
    if (!tutorial || tutorial.forEveryone) return 'everyone'
    return tutorial.roleIds.length > 0 ? 'roles' : 'owners'
  })
  const [roleIds, setRoleIds] = useState<string[]>(tutorial?.roleIds ?? [])
  const [published, setPublished] = useState(tutorial?.published ?? true)
  const [errors, setErrors] = useState<Errors>({})
  const [dirty, setDirty] = useState(false)
  const [saving, startSaving] = useTransition()
  const form = useRef<HTMLFormElement>(null)

  // ── El video: la miniatura sale del link; el nombre, de YouTube ────────────
  const video = parseVideoLink(link)
  const videoId = video?.id ?? null
  const [lookup, setLookup] = useState<Lookup | null>(null)
  // El nombre que puso YouTube se pisa con el del video siguiente; el que se escribió a mano, no.
  const suggested = useRef<string | null>(null)
  const otherVideo = tutorial !== null && videoId !== null && videoId !== tutorial.videoId

  useEffect(() => {
    if (!videoId) return
    let current = true
    setLookup({ id: videoId, loading: true, title: null, warning: null })
    lookupTutorialVideo(slug, canonicalVideoUrl({ id: videoId, vertical: false })).then(
      (found) => {
        if (!current) return
        const name = found.ok ? found.title : null
        setLookup({
          id: videoId,
          loading: false,
          title: name,
          warning: found.ok ? found.warning : found.message,
        })
        if (!name) return
        setTitle((typed) => {
          if (typed.trim() !== '' && typed !== suggested.current) return typed
          suggested.current = name
          return name
        })
        setErrors(({ title: _, ...rest }) => rest)
      },
      () => {
        // Sin conexión: se completa a mano y, si sigue sin haber, lo dice al guardar.
        if (current) setLookup({ id: videoId, loading: false, title: null, warning: null })
      },
    )
    return () => {
      current = false
    }
  }, [slug, videoId])

  const change = (field: FieldName | null, apply: () => void) => {
    apply()
    setDirty(true)
    if (field && errors[field]) setErrors((all) => ({ ...all, [field]: undefined }))
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const input: TutorialFormInput = {
      link,
      title,
      description,
      section,
      audience,
      roleIds: audience === 'roles' ? roleIds : [],
      published,
    }
    const parsed = tutorialFormSchema.safeParse(input)
    if (!parsed.success) {
      const found: Errors = {}
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as FieldName | undefined
        if (field && !found[field]) found[field] = issue.message
      }
      setErrors(found)
      // Al primero que falta: en el celular puede haber quedado arriba.
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      )
      return
    }
    startSaving(async () => {
      const result = await saveTutorial(slug, tutorial?.id ?? null, input).catch(() => ({
        ok: false as const,
        message: 'No se guardó: parece que no hay conexión. Probá de nuevo.',
        field: undefined,
      }))
      if (!result.ok) {
        if (result.field) setErrors({ [result.field]: result.message })
        else toast.error(result.message)
        return
      }
      onClose()
      const url = `${shareBase}?v=${result.id ?? tutorial?.id}`
      if (tutorial) {
        toast.success(
          otherVideo ? 'Guardado. Como es otro video, les queda pendiente de nuevo.' : 'Guardado.',
        )
      } else if (!published) {
        toast.success('Guardado, apagado.', {
          description: 'Prendelo cuando quieras que lo vean.',
        })
      } else {
        toast.success(`Listo: ${whoSees(audience, roleIds, roles)}.`, {
          action: {
            label: 'Copiar link',
            onClick: () => {
              navigator.clipboard
                .writeText(url)
                .then(() => toast('Link copiado.'))
                .catch(() => toast.error('No se pudo copiar. Está en el menú del video.'))
            },
          },
        })
      }
    })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[92dvh] overflow-y-auto sm:max-w-lg"
        // Con algo escrito, tocar afuera sin querer no lo tira.
        onInteractOutside={(event) => {
          if (dirty) event.preventDefault()
        }}
      >
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="font-serif text-xl">
            {tutorial ? 'Cambiar el tutorial' : 'Agregar un tutorial'}
          </DialogTitle>
          <DialogDescription>
            {tutorial
              ? 'Corregir el nombre o para quiénes es no toca lo que cada uno ya vio.'
              : 'Subí el video a YouTube como «No listado», copiá el link y pegalo acá.'}
          </DialogDescription>
        </DialogHeader>

        <form ref={form} onSubmit={submit} noValidate className="space-y-5">
          <Field id="tutorial-link" label="Link del video" error={errors.link}>
            <Input
              id="tutorial-link"
              type="url"
              inputMode="url"
              autoComplete="off"
              autoFocus={!tutorial}
              placeholder="https://youtu.be/…"
              value={link}
              onChange={(event) => change('link', () => setLink(event.target.value))}
              aria-invalid={errors.link ? true : undefined}
              aria-describedby={errors.link ? 'tutorial-link-error' : undefined}
              className="h-11"
            />
            {video ? (
              <div className="flex items-center gap-3 pt-1">
                <TutorialThumb videoId={video.id} state="plain" className="w-28" />
                <div className="min-w-0 text-sm" aria-live="polite">
                  {lookup?.id !== video.id || lookup.loading ? (
                    <span className="inline-flex items-center gap-2 text-muted-foreground">
                      <Loader2 aria-hidden className="size-3.5 animate-spin" />
                      Buscando el nombre…
                    </span>
                  ) : lookup.warning ? (
                    <span className="flex gap-2 text-warning-text">
                      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                      <span className="text-pretty">{lookup.warning}</span>
                    </span>
                  ) : (
                    <span className="line-clamp-2 text-muted-foreground">
                      {lookup.title ?? 'Fijate que sea este.'}
                    </span>
                  )}
                  {otherVideo ? (
                    <span className="mt-1 block text-xs text-pretty">
                      Es otro video: les vuelve a quedar pendiente a todos.
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </Field>

          <Field
            id="tutorial-title"
            label="Cómo se llama"
            hint="Así lo van a buscar. Por ejemplo: «Cómo cobrar una mesa»."
            error={errors.title}
          >
            <Input
              id="tutorial-title"
              maxLength={TITLE_MAX}
              value={title}
              onChange={(event) => change('title', () => setTitle(event.target.value))}
              aria-invalid={errors.title ? true : undefined}
              aria-describedby={`tutorial-title-hint${errors.title ? ' tutorial-title-error' : ''}`}
              className="h-11"
            />
          </Field>

          <Field id="tutorial-description" label="Qué muestra" optional error={errors.description}>
            <Textarea
              id="tutorial-description"
              rows={2}
              maxLength={DESCRIPTION_MAX}
              value={description}
              onChange={(event) => change('description', () => setDescription(event.target.value))}
              aria-invalid={errors.description ? true : undefined}
              aria-describedby={errors.description ? 'tutorial-description-error' : undefined}
            />
          </Field>

          <fieldset className="min-w-0 space-y-2.5">
            <legend className="mb-2 text-sm font-medium">¿Para quiénes es?</legend>
            <div className="grid grid-cols-3 gap-1.5">
              {AUDIENCE_OPTIONS.map((option) => (
                <label key={option.value} className="cursor-pointer">
                  <input
                    type="radio"
                    name="tutorial-audience"
                    value={option.value}
                    checked={audience === option.value}
                    onChange={() => change('roleIds', () => setAudience(option.value))}
                    className="peer sr-only"
                  />
                  <span className="flex min-h-11 items-center justify-center rounded-lg border border-border bg-background/60 px-2 text-center text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary peer-checked:border-primary peer-checked:bg-primary/10 peer-checked:text-foreground peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50">
                    {option.label}
                  </span>
                </label>
              ))}
            </div>
            {audience === 'roles' ? (
              // biome-ignore lint/a11y/useSemanticElements: un grupo de fichas que se prenden y apagan, adentro del fieldset
              <div role="group" aria-label="Roles que lo ven" className="flex flex-wrap gap-1.5">
                {roles.map((role) => {
                  const on = roleIds.includes(role.id)
                  return (
                    <button
                      key={role.id}
                      type="button"
                      aria-pressed={on}
                      aria-invalid={errors.roleIds ? true : undefined}
                      onClick={() =>
                        change('roleIds', () =>
                          setRoleIds((ids) =>
                            on ? ids.filter((id) => id !== role.id) : [...ids, role.id],
                          ),
                        )
                      }
                      className={cn(
                        'inline-flex min-h-11 items-center gap-2 rounded-full border px-3.5 text-sm font-medium outline-none transition-[background-color,border-color,transform] focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98] sm:min-h-9',
                        on
                          ? 'border-transparent text-white'
                          : 'border-border/70 bg-card hover:bg-cream-tint',
                        errors.roleIds && !on && 'border-destructive/60',
                      )}
                      style={on ? { backgroundColor: role.color } : undefined}
                    >
                      {on ? (
                        <Check aria-hidden className="size-3.5" />
                      ) : (
                        <span
                          aria-hidden
                          className="size-2 rounded-full"
                          style={{ backgroundColor: role.color }}
                        />
                      )}
                      {role.name}
                    </button>
                  )
                })}
              </div>
            ) : null}
            {errors.roleIds ? (
              <p role="alert" className="text-xs text-destructive">
                {errors.roleIds}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground text-pretty">
                Los dueños ven todos. Cada uno de los demás, solo los suyos.
              </p>
            )}
          </fieldset>

          <div className="grid gap-5 sm:grid-cols-2">
            <Field id="tutorial-section" label="De qué parte es" error={errors.section}>
              <Select
                value={section}
                onValueChange={(value) =>
                  change('section', () => setSection(value as TutorialSection))
                }
              >
                <SelectTrigger id="tutorial-section" className="w-full data-[size=default]:h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TUTORIAL_SECTIONS.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <div className="grid content-start gap-1.5">
              <Label htmlFor="tutorial-published">A la vista</Label>
              <label
                htmlFor="tutorial-published"
                className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-muted-foreground"
              >
                <Switch
                  id="tutorial-published"
                  checked={published}
                  onCheckedChange={(on) => change(null, () => setPublished(on))}
                />
                {published ? 'Ya lo pueden ver.' : 'Apagado: solo los dueños.'}
              </label>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
              className="h-11 sm:h-9"
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving} className="h-11 sm:h-9">
              {saving ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
              {saving ? 'Guardando…' : tutorial ? 'Guardar' : 'Agregar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({
  id,
  label,
  optional = false,
  hint,
  error,
  children,
}: {
  id: string
  label: string
  optional?: boolean
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id} className="gap-1">
        {label}
        {optional ? <span className="font-normal text-muted-foreground">(opcional)</span> : null}
      </Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground text-pretty">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
