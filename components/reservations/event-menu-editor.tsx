'use client'

import { ArrowDown, ArrowUp, Check, Plus, Trash2, UtensilsCrossed, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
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
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { saveTemplateMenu } from '@/lib/salon/actions'
import {
  type EventMenu,
  eventMenuSchema,
  MENU_DETAIL_MAX,
  MENU_MAX_COURSES,
  MENU_MAX_INCLUDED,
  MENU_MAX_OPTIONS,
  MENU_NAME_MAX,
  starterMenu,
} from '@/lib/salon/event-menu'
import { dishTone } from './dish-tone'

/**
 * El editor del menú a elegir de un formato («Cena de Navidad»): lo que cada uno elige paso por paso y lo que va para
 * todos. Vale para todas las fechas del formato, en todas las sucursales.
 *
 * Arranca con lo que pidió el bar (Entrada y Principal para elegir; Postre y Mesa dulce para todos). Los renglones que
 * quedan vacíos no se guardan. El número de cada plato es como lo van a nombrar en la reserva y en la cocina («la 2»).
 */

type DraftOption = { id: string; name: string; detail: string }
type DraftCourse = { id: string; name: string; options: DraftOption[] }
type DraftIncluded = { id: string; name: string; detail: string }
type Draft = { courses: DraftCourse[]; included: DraftIncluded[] }

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function toDraft(menu: EventMenu | null): Draft {
  const base = menu ?? starterMenu(newId)
  return {
    courses: base.courses.map((c) => ({
      id: c.id,
      name: c.name,
      options: c.options.map((o) => ({ id: o.id, name: o.name, detail: o.detail ?? '' })),
    })),
    included: base.included.map((i) => ({ id: i.id, name: i.name, detail: i.detail ?? '' })),
  }
}

/** Lo que se guarda: sin los renglones vacíos. */
function fromDraft(draft: Draft): unknown {
  return {
    courses: draft.courses.map((c) => ({
      id: c.id,
      name: c.name,
      options: c.options
        .filter((o) => o.name.trim() || o.detail.trim())
        .map((o) => ({ id: o.id, name: o.name, detail: o.detail })),
    })),
    included: draft.included
      .filter((i) => i.name.trim() || i.detail.trim())
      .map((i) => ({ id: i.id, name: i.name, detail: i.detail })),
  }
}

export function EventMenuEditor({
  open,
  onOpenChange,
  tenantSlug,
  templateId,
  templateName,
  initialMenu,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  tenantSlug: string
  templateId: string
  templateName: string
  initialMenu: EventMenu | null
}) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft>(() => toDraft(initialMenu))
  const [tried, setTried] = useState(false)
  const [pending, startTransition] = useTransition()
  const [confirmRemove, setConfirmRemove] = useState(false)

  // Cada vez que se abre, con lo guardado: lo que quedó sin guardar la vez anterior no vuelve.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setDraft(toDraft(initialMenu))
      setTried(false)
    }
  }

  const candidate = fromDraft(draft)
  const parsed = eventMenuSchema.safeParse(candidate)
  const firstError = parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Revisá el menú.')

  function patchCourse(ci: number, patch: Partial<DraftCourse>) {
    setDraft((d) => ({
      ...d,
      courses: d.courses.map((c, i) => (i === ci ? { ...c, ...patch } : c)),
    }))
  }
  function patchOption(ci: number, oi: number, patch: Partial<DraftOption>) {
    setDraft((d) => ({
      ...d,
      courses: d.courses.map((c, i) =>
        i === ci
          ? { ...c, options: c.options.map((o, j) => (j === oi ? { ...o, ...patch } : o)) }
          : c,
      ),
    }))
  }
  function moveOption(ci: number, oi: number, delta: -1 | 1) {
    setDraft((d) => ({
      ...d,
      courses: d.courses.map((c, i) => {
        if (i !== ci) return c
        const target = oi + delta
        if (target < 0 || target >= c.options.length) return c
        const options = [...c.options]
        const [moved] = options.splice(oi, 1)
        if (moved) options.splice(target, 0, moved)
        return { ...c, options }
      }),
    }))
  }
  function removeOption(ci: number, oi: number) {
    setDraft((d) => ({
      ...d,
      courses: d.courses.map((c, i) =>
        i === ci ? { ...c, options: c.options.filter((_, j) => j !== oi) } : c,
      ),
    }))
  }
  function addOption(ci: number) {
    setDraft((d) => ({
      ...d,
      courses: d.courses.map((c, i) =>
        i === ci ? { ...c, options: [...c.options, { id: newId(), name: '', detail: '' }] } : c,
      ),
    }))
  }
  function addCourse() {
    setDraft((d) => ({
      ...d,
      courses: [
        ...d.courses,
        { id: newId(), name: '', options: [{ id: newId(), name: '', detail: '' }] },
      ],
    }))
  }
  function removeCourse(ci: number) {
    setDraft((d) => ({ ...d, courses: d.courses.filter((_, i) => i !== ci) }))
  }
  function patchIncluded(ii: number, patch: Partial<DraftIncluded>) {
    setDraft((d) => ({
      ...d,
      included: d.included.map((it, i) => (i === ii ? { ...it, ...patch } : it)),
    }))
  }

  function save(menu: unknown) {
    startTransition(async () => {
      const result = await saveTemplateMenu(tenantSlug, { template_id: templateId, menu })
      if (result.ok) {
        toast.success(result.message ?? 'Menú guardado.')
        onOpenChange(false)
        router.refresh()
      } else {
        toast.error(result.message)
      }
    })
  }

  function onSave() {
    setTried(true)
    if (!parsed.success) {
      toast.error(firstError)
      return
    }
    save(parsed.data)
  }

  return (
    <>
      <Sheet open={open} onOpenChange={(o) => (pending ? undefined : onOpenChange(o))}>
        <SheetContent side="right" showClose={false} className="w-full gap-0 p-0 sm:max-w-xl">
          <SheetHeader className="border-b border-border/60 px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Menú a elegir
                </p>
                <SheetTitle className="font-serif text-xl">{templateName}</SheetTitle>
                <SheetDescription className="mt-1 text-[13px] leading-snug">
                  Al reservar se pide qué come cada uno: un plato de cada paso, y se puede mezclar.
                  Vale para todas las fechas de este formato, en todas las sucursales.
                </SheetDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Cerrar"
                onClick={() => onOpenChange(false)}
                disabled={pending}
              >
                <X className="size-4" />
              </Button>
            </div>
          </SheetHeader>

          <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
            <section className="space-y-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Se elige · cada uno, un plato de cada paso
              </h3>
              {draft.courses.map((course, ci) => (
                <div
                  key={course.id}
                  className="space-y-2 rounded-xl border border-border/70 bg-card/60 p-3 shadow-xs"
                >
                  <div className="flex items-center gap-2">
                    <Input
                      value={course.name}
                      onChange={(e) => patchCourse(ci, { name: e.target.value })}
                      placeholder="Entrada, Principal…"
                      maxLength={MENU_NAME_MAX}
                      aria-label="Nombre del paso"
                      aria-invalid={tried && !course.name.trim()}
                      className="h-10 font-serif text-base font-semibold"
                    />
                    {draft.courses.length > 1 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Sacar el paso ${course.name || 'sin nombre'}`}
                        onClick={() => removeCourse(ci)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    ) : null}
                  </div>
                  <ol className="space-y-2">
                    {course.options.map((option, oi) => (
                      <li key={option.id} className="flex items-start gap-2">
                        <span
                          aria-hidden
                          style={{ backgroundColor: dishTone(oi) }}
                          className="mt-2 flex size-7 shrink-0 items-center justify-center rounded-lg font-mono text-[13px] font-semibold text-background"
                        >
                          {oi + 1}
                        </span>
                        <div className="min-w-0 flex-1 space-y-1">
                          <Input
                            value={option.name}
                            onChange={(e) => patchOption(ci, oi, { name: e.target.value })}
                            placeholder="Nombre del plato"
                            maxLength={MENU_NAME_MAX}
                            aria-label={`Plato ${oi + 1} de ${course.name || 'este paso'}`}
                            aria-invalid={
                              tried && !option.name.trim() && Boolean(option.detail.trim())
                            }
                            className="h-10"
                          />
                          <Input
                            value={option.detail}
                            onChange={(e) => patchOption(ci, oi, { detail: e.target.value })}
                            placeholder="Qué lleva (opcional)"
                            maxLength={MENU_DETAIL_MAX}
                            aria-label={`Qué lleva el plato ${oi + 1}`}
                            className="h-9 text-[13px]"
                          />
                        </div>
                        <div className="flex shrink-0 flex-col items-center">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            aria-label="Subir"
                            disabled={oi === 0}
                            onClick={() => moveOption(ci, oi, -1)}
                          >
                            <ArrowUp className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            aria-label="Bajar"
                            disabled={oi === course.options.length - 1}
                            onClick={() => moveOption(ci, oi, 1)}
                          >
                            <ArrowDown className="size-3.5" />
                          </Button>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="mt-1 size-8 shrink-0"
                          aria-label={`Sacar ${option.name || 'este plato'}`}
                          onClick={() => removeOption(ci, oi)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </li>
                    ))}
                  </ol>
                  {course.options.length < MENU_MAX_OPTIONS ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-1.5 text-muted-foreground"
                      onClick={() => addOption(ci)}
                    >
                      <Plus className="size-3.5" />
                      Otro plato
                    </Button>
                  ) : null}
                </div>
              ))}
              {draft.courses.length < MENU_MAX_COURSES ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full gap-2"
                  onClick={addCourse}
                >
                  <Plus className="size-4" />
                  Otro paso para elegir
                </Button>
              ) : null}
            </section>

            <section className="space-y-3">
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Para todos · no se elige
                </h3>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  La cocina lo cuenta una vez por persona.
                </p>
              </div>
              {draft.included.map((item, ii) => (
                <div key={item.id} className="flex items-start gap-2">
                  <span className="mt-2 flex size-7 shrink-0 items-center justify-center rounded-lg bg-success/15 text-success">
                    <Check className="size-3.5" aria-hidden />
                  </span>
                  <div className="grid min-w-0 flex-1 gap-1 sm:grid-cols-[minmax(0,10rem)_1fr]">
                    <Input
                      value={item.name}
                      onChange={(e) => patchIncluded(ii, { name: e.target.value })}
                      placeholder="Postre, Mesa dulce…"
                      maxLength={MENU_NAME_MAX}
                      aria-label="Qué va para todos"
                      className="h-10"
                    />
                    <Input
                      value={item.detail}
                      onChange={(e) => patchIncluded(ii, { detail: e.target.value })}
                      placeholder="Tiramisú, pan dulce y budín… (opcional)"
                      maxLength={MENU_DETAIL_MAX}
                      aria-label={`Qué es ${item.name || 'esto'}`}
                      className="h-10 text-[13px]"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="mt-1 size-8 shrink-0"
                    aria-label={`Sacar ${item.name || 'esto'}`}
                    onClick={() =>
                      setDraft((d) => ({ ...d, included: d.included.filter((_, i) => i !== ii) }))
                    }
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
              {draft.included.length < MENU_MAX_INCLUDED ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-muted-foreground"
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      included: [...d.included, { id: newId(), name: '', detail: '' }],
                    }))
                  }
                >
                  <Plus className="size-3.5" />
                  Agregar
                </Button>
              ) : null}
            </section>
          </div>

          <div className="space-y-2 border-t border-border/60 bg-card/80 px-5 py-3">
            {tried && firstError ? (
              <p className="text-[13px] text-destructive">{firstError}</p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {initialMenu ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="gap-1.5 text-muted-foreground hover:text-destructive"
                  onClick={() => setConfirmRemove(true)}
                  disabled={pending}
                >
                  <Trash2 className="size-4" />
                  Sacar el menú
                </Button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={pending}
                >
                  Cancelar
                </Button>
                <Button type="button" onClick={onSave} disabled={pending} className="gap-2">
                  <UtensilsCrossed className="size-4" />
                  {pending ? 'Guardando…' : 'Guardar el menú'}
                </Button>
              </div>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Sacar el menú de «{templateName}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Las reservas de sus fechas dejan de pedir qué come cada uno. Si alguna ya eligió
              platos, no se puede sacar: primero hay que pasarlas a otro menú.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => save(null)}
            >
              Sacar el menú
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
