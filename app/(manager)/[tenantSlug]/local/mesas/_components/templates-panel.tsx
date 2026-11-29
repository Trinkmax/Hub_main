'use client'

import { LayoutTemplate, LoaderCircle, MoreHorizontal, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  applyTemplate,
  deleteTemplate,
  listTemplates,
  renameTemplate,
  saveTemplate,
} from '@/lib/floor-plan/templates'
import {
  busyNote,
  type PlanTemplate,
  sortTemplates,
  suggestTemplateName,
  TEMPLATE_NAME_MAX,
  templateScope,
  templateSize,
} from '@/lib/floor-plan/templates-model'
import { cn } from '@/lib/utils'
import { PAPEL } from './papel'
import './templates-panel.css'

/**
 * Plantillas del plano (29/11/2026). Nacho: «que puedan guardar plantillas de disposición de sectores y del bar
 * completo». Guardar lo que se ve (este sector o todo el local) y volver a eso con un toque. Antes de usar una
 * plantilla la base guarda sola cómo estaba: «Para volver atrás» lista esas fotos.
 */
export function TemplatesButton({
  slug,
  branch,
  area,
  areaNames,
  timeZone,
  onApplied,
}: {
  slug: string
  branch: { id: string; name: string }
  /** El sector que se está mirando (para «Este sector»). */
  area: { id: string; name: string } | null
  areaNames: Readonly<Record<string, string>>
  timeZone: string
  /** Después de usar una plantilla: el editor vuelve a leer el plano. */
  onApplied: () => void
}) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<PlanTemplate[] | null>(null)
  const [scope, setScope] = useState<'area' | 'branch'>('area')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<PlanTemplate | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const areaCount = Object.keys(areaNames).length
  const place = scope === 'branch' || !area ? branch.name : area.name

  const load = useCallback(async () => {
    const result = await listTemplates(slug, branch.id)
    if (result.ok) setRows(result.data)
    else toast.error(result.message)
  }, [slug, branch.id])

  useEffect(() => {
    if (!open) return
    void load()
    setName('')
    setMenu(null)
    setRenaming(null)
    setDeleting(null)
  }, [open, load])

  const save = async (replace?: PlanTemplate) => {
    const chosenName = replace
      ? replace.name
      : name.trim() || suggestTemplateName(place, new Date(), timeZone)
    const areaId = replace ? replace.area_id : scope === 'area' && area ? area.id : null
    setBusy(replace ? `replace:${replace.id}` : 'save')
    const result = await saveTemplate(slug, {
      branchId: branch.id,
      areaId,
      name: chosenName,
      replaceId: replace?.id ?? null,
    })
    setBusy(null)
    setMenu(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    toast.success(
      replace ? `«${chosenName}» quedó con lo de ahora` : `Plantilla guardada: «${chosenName}»`,
      {
        description: templateSize(result.data.tables, result.data.seats),
      },
    )
    setName('')
    void load()
  }

  const apply = async (template: PlanTemplate, undoOf?: string) => {
    setBusy(`apply:${template.id}`)
    const result = await applyTemplate(slug, template.id)
    setBusy(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    onApplied()
    void load()
    const note = busyNote(result.data.kept_busy)
    const undoId = result.data.undo_id
    toast.success(undoOf ? 'Volvió como estaba' : `Listo: «${template.name}»`, {
      description: note ?? templateSize(result.data.tables, result.data.seats),
      duration: 8000,
      action:
        undoId && !undoOf
          ? {
              label: 'Deshacer',
              onClick: () =>
                void apply(
                  { ...template, id: undoId, name: `Antes de «${template.name}»`, kind: 'auto' },
                  template.id,
                ),
            }
          : undefined,
    })
  }

  const rename = async () => {
    if (!renaming) return
    const clean = renaming.name.trim()
    if (!clean) return
    setBusy(`rename:${renaming.id}`)
    const result = await renameTemplate(slug, renaming.id, clean)
    setBusy(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    setRenaming(null)
    setMenu(null)
    void load()
  }

  const remove = async (template: PlanTemplate) => {
    setBusy(`delete:${template.id}`)
    const result = await deleteTemplate(slug, template.id)
    setBusy(null)
    setDeleting(null)
    setMenu(null)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    toast(`Plantilla borrada: «${template.name}»`)
    void load()
  }

  const { saved, auto } = sortTemplates(rows ?? [])
  const when = (iso: string) =>
    new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    }).format(new Date(iso))

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="fpe-btn fpe-btn-ghost fpe-btn-sm fpe-tpl-trigger"
            aria-label="Plantillas del plano"
            title="Plantillas: guardar cómo está el plano y volver a eso"
            data-testid="plan-templates"
          >
            <LayoutTemplate aria-hidden />
            <span>Plantillas</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={8} className={cn(PAPEL, 'fpe-pop fpe-tpl')}>
          <div className="fpe-form">
            <div>
              <h2 className="fpe-pop-title">Plantillas</h2>
              <p className="fpe-hint">
                Guardá cómo está el plano y volvé a eso con un toque. Las mesas con gente nunca se
                mueven.
              </p>
            </div>

            <form
              className="fpe-tpl-save"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <span className="fpe-group-title">Guardar lo que ves</span>
              <fieldset className="fpe-seg fpe-tpl-scope">
                <legend className="fpe-sr">Qué guardar</legend>
                {area ? (
                  <button
                    type="button"
                    aria-pressed={scope === 'area'}
                    onClick={() => setScope('area')}
                  >
                    Este sector · {area.name}
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-pressed={scope === 'branch' || !area}
                  onClick={() => setScope('branch')}
                >
                  Todo el local{areaCount > 1 ? ` · ${areaCount} sectores` : ''}
                </button>
              </fieldset>
              <div className="fpe-tpl-row">
                <label className="fpe-sr" htmlFor="fpe-tpl-name">
                  Nombre de la plantilla
                </label>
                <input
                  id="fpe-tpl-name"
                  className="fpe-input"
                  value={name}
                  maxLength={TEMPLATE_NAME_MAX}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={suggestTemplateName(place, new Date(), timeZone)}
                  autoComplete="off"
                  enterKeyHint="done"
                  data-testid="plan-template-name"
                />
                <button
                  type="submit"
                  className="fpe-btn fpe-btn-primary fpe-btn-sm"
                  disabled={busy !== null}
                  data-testid="plan-template-save"
                >
                  {busy === 'save' ? <LoaderCircle className="fpe-spin" aria-hidden /> : null}
                  Guardar
                </button>
              </div>
            </form>

            <section className="fpe-tpl-list" aria-label="Plantillas guardadas">
              <span className="fpe-group-title">Guardadas</span>
              {rows === null ? (
                <p className="fpe-hint">
                  <LoaderCircle className="fpe-spin" aria-hidden /> Leyendo…
                </p>
              ) : saved.length === 0 ? (
                <p className="fpe-hint">
                  Todavía no hay. Armá el plano como lo usan una noche y guardalo: «Noche de
                  sábado», «Mediodía», «Evento».
                </p>
              ) : (
                <ul>
                  {saved.map((template) => (
                    <li key={template.id} className="fpe-tpl-item">
                      {renaming?.id === template.id ? (
                        <form
                          className="fpe-tpl-row"
                          onSubmit={(event) => {
                            event.preventDefault()
                            void rename()
                          }}
                        >
                          <input
                            className="fpe-input"
                            value={renaming.name}
                            maxLength={TEMPLATE_NAME_MAX}
                            onChange={(event) =>
                              setRenaming({ id: template.id, name: event.target.value })
                            }
                            aria-label="Nuevo nombre"
                          />
                          <button type="submit" className="fpe-btn fpe-btn-primary fpe-btn-sm">
                            Listo
                          </button>
                        </form>
                      ) : (
                        <div className="fpe-tpl-head">
                          <span className="fpe-tpl-name">
                            <b>{template.name}</b>
                            <small>
                              {templateScope(template, areaNames)} ·{' '}
                              {templateSize(template.tables_count, template.seats_count)}
                            </small>
                            <small>
                              {template.created_by_name ? `${template.created_by_name} · ` : ''}
                              {when(template.updated_at)}
                            </small>
                          </span>
                          <button
                            type="button"
                            className="fpe-btn fpe-btn-primary fpe-btn-sm"
                            onClick={() => {
                              setOpen(false)
                              setConfirm(template)
                            }}
                            disabled={busy !== null}
                            data-testid={`plan-template-use-${template.id}`}
                          >
                            Usar
                          </button>
                          <button
                            type="button"
                            className="fpe-btn fpe-btn-ghost fpe-btn-sm fpe-btn-icon"
                            aria-label={`Más opciones de ${template.name}`}
                            aria-expanded={menu === template.id}
                            onClick={() => {
                              setMenu((current) => (current === template.id ? null : template.id))
                              setDeleting(null)
                            }}
                          >
                            <MoreHorizontal aria-hidden />
                          </button>
                        </div>
                      )}
                      {menu === template.id && renaming?.id !== template.id ? (
                        <div className="fpe-tpl-menu">
                          {deleting === template.id ? (
                            <>
                              <span>¿Borrar «{template.name}»?</span>
                              <button
                                type="button"
                                className="fpe-btn fpe-btn-quiet fpe-btn-sm"
                                onClick={() => setDeleting(null)}
                              >
                                No
                              </button>
                              <button
                                type="button"
                                className="fpe-btn fpe-btn-danger-solid fpe-btn-sm"
                                onClick={() => void remove(template)}
                                disabled={busy !== null}
                              >
                                Sí, borrar
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="fpe-btn fpe-btn-quiet fpe-btn-sm"
                                onClick={() => void save(template)}
                                disabled={busy !== null}
                                title="Pisa esta plantilla con cómo está el plano ahora"
                              >
                                Guardar lo de ahora acá
                              </button>
                              <button
                                type="button"
                                className="fpe-btn fpe-btn-quiet fpe-btn-sm"
                                onClick={() =>
                                  setRenaming({ id: template.id, name: template.name })
                                }
                              >
                                Cambiar nombre
                              </button>
                              <button
                                type="button"
                                className="fpe-btn fpe-btn-danger fpe-btn-sm"
                                onClick={() => setDeleting(template.id)}
                              >
                                Borrar
                              </button>
                            </>
                          )}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {auto.length > 0 ? (
              <details className="fpe-tpl-auto">
                <summary>
                  <RotateCcw aria-hidden /> Para volver atrás ({auto.length})
                </summary>
                <ul>
                  {auto.map((template) => (
                    <li key={template.id} className="fpe-tpl-head">
                      <span className="fpe-tpl-name">
                        <b>{template.name}</b>
                        <small>
                          {templateScope(template, areaNames)} · {when(template.updated_at)}
                        </small>
                      </span>
                      <button
                        type="button"
                        className="fpe-btn fpe-btn-quiet fpe-btn-sm"
                        onClick={() => {
                          setOpen(false)
                          setConfirm(template)
                        }}
                        disabled={busy !== null}
                      >
                        Volver a esto
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      <AlertDialog open={confirm !== null} onOpenChange={(next) => !next && setConfirm(null)}>
        <AlertDialogContent className={cn(PAPEL, 'fpe-dialog')}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === 'auto' ? 'Volver como estaba' : `¿Usar «${confirm?.name ?? ''}»?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm
                ? `${confirm.area_id === null ? 'Todo el local vuelve' : `El sector ${templateScope(confirm, areaNames)} vuelve`} a quedar como en la plantilla: ${templateSize(confirm.tables_count, confirm.seats_count)}, cada mesa con su número y su lugar. Las mesas con gente no se mueven. Antes guardo cómo está ahora, así podés volver.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const chosen = confirm
                setConfirm(null)
                if (chosen) void apply(chosen)
              }}
              data-testid="plan-template-confirm"
            >
              Usar plantilla
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
