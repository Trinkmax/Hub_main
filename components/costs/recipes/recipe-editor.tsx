'use client'

import { ArrowLeft, BadgeCheck, CopyPlus, Ellipsis, Loader2, Plus, Trash2, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { deleteRecipe, duplicateRecipe, saveRecipe, setRecipeReviewed } from '@/lib/costs/actions'
import type { LineCost } from '@/lib/costs/engine'
import { costRoutes } from '@/lib/costs/routes'
import { isSold, type Recipe, type RecipeKind, type Unit } from '@/lib/costs/types'
import type { TargetOption } from '@/lib/costs/view'
import { cn } from '@/lib/utils'
import { CELL_INPUT, Eyebrow, Notice, QtyInput, UnitSelect } from '../shared'
import {
  costDraft,
  type Draft,
  type DraftProduct,
  draftOf,
  filledLines,
  toInput,
  uid,
} from './draft'
import { RecipeLines } from './recipe-lines'
import { type MenuChoice, RecipeTicket } from './recipe-ticket'

const PREP_UNITS: ReadonlyArray<Unit> = ['kg', 'g', 'L', 'ml', 'u']

/**
 * La ficha técnica: lo que lleva, cómo se hace y, al costado, lo que cuesta y lo que deja. Se parece a la hoja que
 * cuelga en la cocina, pero los números se hacen solos y cambian con cada tecla.
 */
export function RecipeEditor({
  slug,
  recipe,
  template = null,
  initialKind,
  initialName,
  initialProducts,
  options,
  blocked,
  menu,
  categories,
  usedIn,
  targetCostPct,
}: {
  slug: string
  /** `null`: una ficha nueva. */
  recipe: Recipe | null
  /** Una ficha nueva que parte de otra (sus ingredientes y sus pasos), para ajustar lo que cambia. */
  template?: Recipe | null
  initialKind: RecipeKind
  initialName: string
  initialProducts: DraftProduct[]
  options: ReadonlyArray<TargetOption>
  /** Claves que no se pueden elegir como ingrediente: esta ficha y las que ya la llevan. */
  blocked: ReadonlyArray<string>
  menu: ReadonlyArray<MenuChoice>
  categories: ReadonlyArray<string>
  usedIn: ReadonlyArray<{ id: string; name: string; kind: RecipeKind }>
  targetCostPct: number
}) {
  const router = useRouter()
  const listId = useId()
  const [draft, setDraft] = useState<Draft>(() =>
    recipe === null && template
      ? {
          ...draftOf(template, template.kind, initialProducts),
          name: initialName || `${template.name} (copia)`.slice(0, 100),
        }
      : draftOf(recipe, initialKind, initialProducts, initialName),
  )
  const [dirty, setDirty] = useState(recipe === null && (initialName !== '' || Boolean(template)))
  const [saving, startSaving] = useTransition()
  const [busy, startBusy] = useTransition()
  const [confirmDelete, setConfirmDelete] = useState(false)
  // La marca de la versión que se está editando: cambia cuando se guarda, no cuando otro dato de la página se refresca.
  const versionRef = useRef(recipe?.updatedAt ?? null)
  useEffect(() => {
    if (!dirty) versionRef.current = recipe?.updatedAt ?? null
  }, [recipe?.updatedAt, dirty])

  // Una ficha nueva arranca con el cursor en el nombre.
  const nameRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (recipe === null && initialName === '' && !template) nameRef.current?.focus()
  }, [recipe, initialName, template])

  const optionByKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options])
  const blockedSet = useMemo(() => new Set(blocked), [blocked])
  const cost = useMemo(() => costDraft(draft, optionByKey), [draft, optionByKey])
  const counted = useMemo(() => filledLines(draft), [draft])
  const costByLine = useMemo(() => {
    const map = new Map<string, LineCost>()
    counted.forEach((line, index) => {
      const result = cost.lines[index]
      if (result) map.set(line.uid, result)
    })
    return map
  }, [counted, cost.lines])

  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }))
    setDirty(true)
  }

  // No perder lo escrito por cerrar la pestaña sin querer.
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const save = () => {
    const built = toInput(draft, slug, recipe?.id ?? null, versionRef.current, optionByKey)
    if ('problem' in built) {
      toast.error(built.problem)
      return
    }
    startSaving(async () => {
      const result = await saveRecipe(built.input)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      setDirty(false)
      toast.success(recipe ? 'Ficha guardada.' : 'Ficha creada.')
      // Una nueva pasa a su dirección; una que cambió de tipo (plato ↔ preparación), a la pestaña que le toca.
      if (!recipe || isSold(recipe.kind) !== isSold(draft.kind)) {
        router.replace(costRoutes.recipe(slug, result.id, draft.kind))
      } else router.refresh()
    })
  }

  // ⌘S / Ctrl+S guarda, como en cualquier planilla.
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleReviewed = () => {
    if (!recipe) return
    startBusy(async () => {
      const result = await setRecipeReviewed({
        slug,
        id: recipe.id,
        reviewed: recipe.reviewedAt === null,
      })
      if (!result.ok) toast.error(result.message)
      else
        toast.success(
          recipe.reviewedAt === null ? 'Marcada como revisada.' : 'Vuelve a «sin revisar».',
        )
    })
  }
  const duplicate = () => {
    if (!recipe) return
    startBusy(async () => {
      const result = await duplicateRecipe({ slug, id: recipe.id })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('Copia lista: ajustala y guardá.')
      router.push(costRoutes.recipe(slug, result.id, recipe.kind))
    })
  }
  const remove = () => {
    if (!recipe) return
    startBusy(async () => {
      const result = await deleteRecipe({ slug, id: recipe.id })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      setDirty(false)
      toast.success('Ficha borrada.')
      router.push(costRoutes.list(slug, recipe.kind))
    })
  }

  const setKind = (kind: RecipeKind) => {
    if (kind === draft.kind) return
    if (kind === 'dish') {
      // Un plato rinde porciones: lo que rendía en kilos o en personas no sirve.
      change({
        kind,
        yieldUnit: 'u',
        yieldQty: draft.kind === 'prep' && draft.yieldUnit === 'u' ? draft.yieldQty : 1,
      })
    } else if (kind === 'event') {
      // Un evento se carga para toda la gente que viene: hay que decir para cuántos son esas cantidades.
      change({ kind, yieldUnit: 'u', yieldQty: null, yieldLabel: '' })
    } else change({ kind })
  }

  const isDish = draft.kind === 'dish'
  const isEvent = draft.kind === 'event'
  const backKind = recipe?.kind ?? initialKind
  const reviewed = recipe?.reviewedAt !== null && recipe !== null

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-4 pb-10 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={costRoutes.list(slug, backKind)}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {backKind === 'prep' ? 'Preparaciones' : 'Fichas técnicas'}
        </Link>
        <div className="ml-auto flex items-center gap-2">
          {recipe ? (
            <Button
              type="button"
              variant={reviewed ? 'secondary' : 'outline'}
              size="sm"
              className="h-9 gap-1.5"
              disabled={busy || dirty}
              onClick={toggleReviewed}
              title={dirty ? 'Guardá los cambios antes de marcarla' : undefined}
            >
              <BadgeCheck className={cn('size-4', reviewed ? 'text-success' : '')} aria-hidden />
              {reviewed ? 'Revisada' : 'Marcar como revisada'}
            </Button>
          ) : null}
          {recipe ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-9"
                  aria-label="Más opciones de la ficha"
                >
                  <Ellipsis className="size-4" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem disabled={busy || dirty} onSelect={duplicate}>
                  <CopyPlus className="size-4" aria-hidden />
                  Duplicar para ajustar
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => setConfirmDelete(true)}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="size-4" aria-hidden />
                  Borrar la ficha
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      <div className="mt-3 grid gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_21rem] xl:gap-6">
        <div className="min-w-0 space-y-6">
          {/* La cabecera de la hoja */}
          <header className="space-y-3">
            <div className="inline-flex rounded-full border bg-card p-0.5 text-sm">
              {(
                [
                  ['dish', 'Plato'],
                  ['event', 'Evento'],
                  ['prep', 'Preparación'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={draft.kind === kind}
                  onClick={() => setKind(kind)}
                  className={cn(
                    'h-8 rounded-full px-3.5 font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-10',
                    draft.kind === kind
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              value={draft.name}
              onChange={(event) => change({ name: event.target.value })}
              placeholder={
                isDish
                  ? 'Nombre del plato'
                  : isEvent
                    ? 'Nombre del evento'
                    : 'Nombre de la preparación'
              }
              aria-label="Nombre de la ficha"
              maxLength={100}
              ref={nameRef}
              className="w-full rounded-lg border border-transparent bg-transparent px-1 py-1 font-display text-3xl leading-tight font-semibold tracking-tight outline-none transition-colors placeholder:text-muted-foreground/50 hover:border-input focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/40 sm:text-4xl"
            />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <label className="flex items-center gap-2">
                <span className="text-muted-foreground">Grupo</span>
                <input
                  value={draft.category}
                  onChange={(event) => change({ category: event.target.value })}
                  list={listId}
                  placeholder={
                    isDish ? 'Hamburguesas, Pizzas…' : isEvent ? 'Eventos' : 'Preparaciones base'
                  }
                  maxLength={60}
                  className={cn(CELL_INPUT, 'w-48')}
                />
                <datalist id={listId}>
                  {categories.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{isEvent ? 'Para' : 'Rinde'}</span>
                <QtyInput
                  value={draft.yieldQty}
                  onValue={(yieldQty) => change({ yieldQty })}
                  aria-label={
                    isEvent ? 'Para cuántas personas son estas cantidades' : 'Cuánto rinde'
                  }
                  className="w-20"
                  invalid={draft.yieldQty === null || draft.yieldQty <= 0}
                />
                {isEvent ? (
                  <span
                    className="text-muted-foreground"
                    title="Las cantidades de abajo son para toda esa gente. El costo sale por persona."
                  >
                    personas
                  </span>
                ) : null}
                {isSold(draft.kind) ? null : (
                  <UnitSelect
                    value={draft.yieldUnit}
                    onValue={(unit) => change({ yieldUnit: unit ?? 'kg' })}
                    only={PREP_UNITS}
                    aria-label="Unidad de lo que rinde"
                    className="w-16"
                  />
                )}
                {isEvent ? null : (
                  <input
                    value={draft.yieldLabel}
                    onChange={(event) => change({ yieldLabel: event.target.value })}
                    placeholder={
                      isDish
                        ? draft.yieldQty === 1
                          ? 'porción'
                          : 'porciones'
                        : draft.yieldUnit === 'u'
                          ? 'bolas de 90 g'
                          : 'aclaración'
                    }
                    aria-label="Cómo se llama lo que rinde"
                    maxLength={60}
                    className={cn(CELL_INPUT, 'w-44')}
                  />
                )}
              </div>
              {draft.kind === 'prep' && draft.yieldUnit === 'u' ? (
                <div
                  className="flex items-center gap-2"
                  title="Sirve cuando otra ficha pide esta preparación en gramos"
                >
                  <span className="text-muted-foreground">Cada una pesa</span>
                  <QtyInput
                    value={draft.gPerU}
                    onValue={(gPerU) => change({ gPerU })}
                    aria-label="Gramos de cada unidad"
                    className="w-20"
                  />
                  <span className="text-muted-foreground">g</span>
                </div>
              ) : null}
            </div>
            <textarea
              value={draft.description}
              onChange={(event) => change({ description: event.target.value })}
              placeholder={
                isDish
                  ? 'Cómo se describe en la carta (opcional)'
                  : isEvent
                    ? 'Qué incluye el evento (opcional)'
                    : 'Para qué se usa (opcional)'
              }
              aria-label="Descripción"
              rows={Math.min(6, Math.max(2, Math.ceil(draft.description.length / 60)))}
              maxLength={600}
              className="w-full resize-none [field-sizing:content] rounded-lg border border-transparent bg-transparent px-1 py-1 text-sm text-muted-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:border-input focus-visible:border-ring focus-visible:bg-background focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
            />
          </header>

          {recipe === null && template ? (
            <Notice tone="muted">
              Arranca como una copia de «{template.name}»: ajustá lo que cambia (las cantidades, lo
              que lleva de más) y creala.
            </Notice>
          ) : null}

          {usedIn.length > 0 ? (
            <p className="text-sm text-muted-foreground text-pretty">
              La llevan{' '}
              {usedIn.slice(0, 6).map((r, index) => (
                <span key={r.id}>
                  {index > 0 ? ', ' : ''}
                  <Link
                    href={costRoutes.recipe(slug, r.id, r.kind)}
                    className="font-medium text-foreground underline decoration-dotted underline-offset-4"
                  >
                    {r.name}
                  </Link>
                </span>
              ))}
              {usedIn.length > 6 ? ` y ${usedIn.length - 6} más` : ''}: si cambia esta, cambian
              esas.
            </p>
          ) : null}

          <section
            aria-label="Ingredientes"
            className="card-hairline rounded-2xl border bg-card px-3 py-4 shadow-xs sm:px-5"
          >
            <div className="mb-3 flex items-baseline justify-between gap-3 px-1">
              <h2 className="font-display text-xl font-semibold tracking-tight">Lo que lleva</h2>
              <p className="text-xs text-muted-foreground">
                {isDish
                  ? 'por porción'
                  : isEvent
                    ? draft.yieldQty
                      ? `para las ${draft.yieldQty.toLocaleString('es-AR')} personas`
                      : 'para toda la gente del evento'
                    : 'para todo el lote'}
              </p>
            </div>
            <RecipeLines
              slug={slug}
              lines={draft.lines}
              costs={costByLine}
              totalCents={cost.totalCents}
              options={options}
              optionByKey={optionByKey}
              blocked={blockedSet}
              onChange={(lines) => change({ lines })}
            />
          </section>

          <section
            aria-label="Procedimiento"
            className="card-hairline rounded-2xl border bg-card px-4 py-4 shadow-xs sm:px-6"
          >
            <h2 className="font-display text-xl font-semibold tracking-tight">Cómo se hace</h2>
            <ol className="mt-3 space-y-2">
              {draft.steps.map((step, index) => (
                <li key={step.uid} className="flex items-start gap-3">
                  <span className="mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary tabular-nums">
                    {index + 1}
                  </span>
                  <textarea
                    value={step.text}
                    onChange={(event) =>
                      change({
                        steps: draft.steps.map((s) =>
                          s.uid === step.uid ? { ...s, text: event.target.value } : s,
                        ),
                      })
                    }
                    rows={Math.min(8, Math.max(1, Math.ceil(step.text.length / 46)))}
                    maxLength={800}
                    aria-label={`Paso ${index + 1}`}
                    className="min-w-0 flex-1 resize-none [field-sizing:content] rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm leading-relaxed outline-none transition-colors hover:border-input focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/40"
                  />
                  <button
                    type="button"
                    onClick={() => change({ steps: draft.steps.filter((s) => s.uid !== step.uid) })}
                    className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-10"
                    aria-label={`Quitar el paso ${index + 1}`}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => change({ steps: [...draft.steps, { uid: uid(), text: '' }] })}
              className="mt-2 inline-flex h-10 items-center gap-2 rounded-lg px-2 text-sm font-medium text-primary outline-none transition-colors hover:bg-primary/8 focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              <Plus className="size-4" aria-hidden />
              Agregar un paso
            </button>
            <div className="mt-4 border-t border-border/60 pt-3">
              <Eyebrow>Notas</Eyebrow>
              <textarea
                value={draft.notes}
                onChange={(event) => change({ notes: event.target.value })}
                placeholder="Emplatado, conservación, alérgenos, lo que haga falta."
                aria-label="Notas de la ficha"
                rows={Math.min(10, Math.max(2, Math.ceil(draft.notes.length / 50)))}
                maxLength={2000}
                className="mt-1.5 w-full resize-none [field-sizing:content] rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm leading-relaxed text-muted-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:border-input focus-visible:border-ring focus-visible:bg-background focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
              />
            </div>
          </section>
        </div>

        <aside className="space-y-3 lg:sticky lg:top-[4.5rem]">
          <RecipeTicket
            draft={draft}
            cost={cost}
            lines={counted}
            menu={menu}
            recipeId={recipe?.id ?? null}
            targetCostPct={targetCostPct}
            onProducts={(products) => change({ products })}
          />
          {!cost.complete && !cost.empty ? (
            <Notice>
              El costo es «por lo menos»: hay{' '}
              {cost.issues === 1 ? 'un ingrediente' : `${cost.issues} ingredientes`} sin resolver.
              Están marcados en la lista.
            </Notice>
          ) : null}
        </aside>
      </div>

      {/* La barra de guardar: aparece cuando hay algo sin guardar. En el celular queda arriba de la barra de abajo. */}
      {dirty || recipe === null ? (
        <div className="sticky bottom-(--dock-space) z-20 -mx-4 mt-6 border-t border-border/60 bg-background/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-md supports-[backdrop-filter]:bg-background/80 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              {recipe ? 'Tenés cambios sin guardar.' : 'Ficha nueva.'}
              <span className="hidden sm:inline"> Se guarda también con ⌘S.</span>
            </p>
            {recipe && dirty ? (
              <Button
                type="button"
                variant="ghost"
                className="h-10"
                disabled={saving}
                onClick={() => {
                  setDraft(draftOf(recipe, initialKind, initialProducts))
                  setDirty(false)
                }}
              >
                Descartar
              </Button>
            ) : null}
            <Button type="button" className="h-10 min-w-28 gap-2" disabled={saving} onClick={save}>
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {recipe ? 'Guardar' : 'Crear la ficha'}
            </Button>
          </div>
        </div>
      ) : null}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Borrar «{recipe?.name}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borran sus ingredientes y deja de contar en la ganancia. Los insumos y la carta no
              se tocan. No se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No, dejarla</AlertDialogCancel>
            <AlertDialogAction
              onClick={remove}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Sí, borrarla
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
