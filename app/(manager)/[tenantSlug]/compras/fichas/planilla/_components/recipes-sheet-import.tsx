'use client'

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  Save,
} from 'lucide-react'
import Link from 'next/link'
import { useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { FileDropZone } from '@/components/administracion/importar/file-drop-zone'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { costRoutes } from '@/lib/costs/routes'
import {
  applyRecipesSheet,
  previewRecipesSheet,
  type RecipesSheetApplyState,
  type RecipesSheetPreview,
  type RecipesSheetUnlinked,
} from '@/lib/costs/sheet-actions'
import { cn } from '@/lib/utils'

type Applied = Extract<RecipesSheetApplyState, { ok: true }>

/**
 * Lo más que puede viajar en una acción del servidor (`bodySizeLimit` de next.config, 4 MB): más que eso se corta
 * antes de llegar, sin decir por qué. Una planilla de fichas pesa cien veces menos.
 */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('es-AR')} ${n === 1 ? one : many}`
}

/** ['Cantidad', 'Unidad'] → «Cantidad y Unidad». */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} y ${items.at(-1)}`
}

/**
 * Compras › Fichas técnicas › Planilla: bajar las fichas, cambiarlas afuera y subirlas. Subir muestra primero qué
 * cambia (`previewRecipesSheet`); guardar vuelve a leer el archivo y solo guarda si sigue siendo lo que se vio.
 */
export function RecipesSheetImport({
  tenantSlug,
  recipeCount,
}: {
  tenantSlug: string
  /** Cuántas fichas hay hoy (para decir qué trae la planilla). */
  recipeCount: number
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<RecipesSheetPreview | null>(null)
  const [applied, setApplied] = useState<Applied | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reading, startReading] = useTransition()
  const [applying, startApplying] = useTransition()
  // La última vista previa pedida: si se eligen dos archivos seguidos, la respuesta vieja no pisa la nueva.
  const asked = useRef(0)
  const downloadHref = `/api/compras/fichas/planilla?slug=${encodeURIComponent(tenantSlug)}`

  function pick(next: File) {
    setFile(next)
    setPreview(null)
    setApplied(null)
    setError(null)
    setNotice(null)
    const ticket = ++asked.current
    if (next.size > MAX_UPLOAD_BYTES) {
      setError('El archivo es demasiado grande para una planilla de fichas.')
      return
    }
    startReading(async () => {
      const form = new FormData()
      form.set('slug', tenantSlug)
      form.set('file', next)
      try {
        const result = await previewRecipesSheet(form)
        if (ticket !== asked.current) return
        if (result.ok) setPreview(result.preview)
        else setError(result.message)
      } catch {
        // Sin conexión (o se cortó): que se pueda volver a elegir, sin tirar la pantalla.
        if (ticket !== asked.current) return
        setError('No pudimos subir la planilla. Revisá la conexión y elegila de nuevo.')
      }
    })
  }

  function reset() {
    asked.current++
    setFile(null)
    setPreview(null)
    setApplied(null)
    setError(null)
    setNotice(null)
  }

  function apply() {
    if (!file || !preview) return
    setError(null)
    setNotice(null)
    startApplying(async () => {
      const form = new FormData()
      form.set('slug', tenantSlug)
      form.set('file', file)
      form.set('fingerprint', preview.fingerprint)
      let result: RecipesSheetApplyState
      try {
        result = await applyRecipesSheet(form)
      } catch {
        // Puede haberse guardado antes de cortarse: subirla de nuevo muestra lo que falta (o que no falta nada).
        setError(
          'Se cortó la conexión y no sabemos si llegó a guardarse. Subí la planilla de nuevo para ver qué falta.',
        )
        return
      }
      if (!result.ok) {
        if (result.preview) {
          setPreview(result.preview)
          setNotice(result.message)
        } else {
          setError(result.message)
        }
        return
      }
      setApplied(result)
      setPreview(null)
      toast.success('Fichas guardadas.')
    })
  }

  if (applied) {
    return <AppliedSummary applied={applied} tenantSlug={tenantSlug} onAgain={reset} />
  }

  return (
    <div className="space-y-6">
      {!preview ? (
        <ol className="card-hairline divide-y rounded-xl border bg-card">
          <Step n={1} title="Bajá la planilla">
            <p className="text-sm text-muted-foreground text-pretty">
              {recipeCount > 0
                ? `Trae ${recipeCount === 1 ? 'la ficha' : `las ${plural(recipeCount, 'ficha', 'fichas')}`} de hoy, con una fila por ingrediente: preparaciones, platos y eventos.`
                : 'Todavía no hay fichas: baja con los títulos, las listas para elegir y tres filas de ejemplo.'}
            </p>
            <Button asChild variant="outline" className="h-11 gap-2 self-start md:h-10">
              <a href={downloadHref} download>
                <Download className="size-4" aria-hidden />
                Bajar la planilla
              </a>
            </Button>
          </Step>
          <Step n={2} title="Cambiala en Excel o en Google Sheets">
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-pretty">
              <li>
                Cada <strong>fila es un ingrediente</strong>. Las filas de una ficha van juntas, una
                abajo de la otra, con el mismo nombre en «Ficha».
              </li>
              <li>
                En <strong>Ingrediente</strong> va el nombre de un insumo de Compras o de una
                preparación. Si escribís uno que HUB no conoce, la ficha se carga igual y ese queda
                sin vincular.
              </li>
              <li>
                Para <strong>agregar una ficha</strong>, sumá sus filas abajo. Para cambiar una,
                cambiá sus filas: los ingredientes pasan a ser los de la planilla.
              </li>
              <li>
                En <strong>Se vende como</strong> va el producto de la carta. Si son varios,
                separalos con punto y coma (;).
              </li>
              <li>
                Borrar las filas de una ficha <strong>no la borra</strong> de HUB. Los pasos y las
                notas no están en la planilla: no se tocan.
              </li>
            </ul>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground pointer-coarse:py-2">
                ¿Con Google Sheets?
              </summary>
              <p className="mt-2 text-pretty text-muted-foreground">
                Subí el archivo a tu Drive y abrilo con Hojas de cálculo de Google. Cuando termines,
                bajalo con Archivo › Descargar › Microsoft Excel (.xlsx) y subí ese.
              </p>
            </details>
          </Step>
          <Step n={3} title="Subila">
            <FileDropZone
              accept=".xlsx,.csv,.txt"
              title="Soltá acá la planilla"
              touchTitle="Elegí la planilla"
              hint="Excel (.xlsx) o CSV. Antes de guardar te mostramos qué cambia."
              art={<FileSpreadsheet className="size-9 text-primary" aria-hidden />}
              disabled={reading}
              onFile={pick}
            />
          </Step>
        </ol>
      ) : null}

      <div aria-live="polite" className="space-y-3 empty:hidden">
        {reading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
            Leyendo {file?.name ?? 'el archivo'}…
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-text"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {notice}
          </p>
        ) : null}
      </div>

      {preview ? (
        <PreviewView preview={preview} applying={applying} onApply={apply} onReset={reset} />
      ) : null}
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 px-4 py-5 sm:px-5">
      <span
        aria-hidden
        className="flex size-8 items-center justify-center rounded-full bg-primary/10 font-serif text-base font-semibold text-primary tabular-nums"
      >
        {n}
      </span>
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className="pt-1 font-serif text-lg leading-tight font-semibold tracking-tight">
          <span className="sr-only">Paso {n}: </span>
          {title}
        </h2>
        {children}
      </div>
    </li>
  )
}

/** Lo que se pierde al guardar se lee en otro color: que no pase de largo. */
function isLoss(change: string): boolean {
  return change.startsWith('queda sin ingredientes') || change.startsWith('ya no se vende')
}

function PreviewView({
  preview,
  applying,
  onApply,
  onReset,
}: {
  preview: RecipesSheetPreview
  applying: boolean
  onApply: () => void
  onReset: () => void
}) {
  if (preview.noColumns) {
    return (
      <div className="space-y-4">
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive text-pretty"
        >
          No encontramos la fila de títulos en «{preview.fileName}». Tiene que tener la columna
          «Ficha» y alguna más, como «Ingrediente» o «Cantidad». Lo más fácil: bajá la planilla de
          HUB y cambiá esa.
        </p>
        <Button type="button" variant="outline" className="h-11 gap-2 md:h-10" onClick={onReset}>
          <RotateCcw className="size-4" aria-hidden />
          Elegir otro archivo
        </Button>
      </div>
    )
  }

  const changes = preview.created + preview.updated
  const summary = [
    preview.created ? plural(preview.created, 'ficha nueva', 'fichas nuevas') : null,
    preview.updated ? plural(preview.updated, 'cambia', 'cambian') : null,
    preview.skipped ? plural(preview.skipped, 'con problemas', 'con problemas') : null,
    preview.same ? plural(preview.same, 'queda igual', 'quedan igual') : null,
  ].filter(Boolean)
  const blocked = preview.blocked !== null

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <p className="truncate text-sm text-muted-foreground">
          {preview.fileName} · {plural(preview.rows, 'fila', 'filas')}
        </p>
        <p className="font-serif text-xl font-semibold tracking-tight text-balance">
          {summary.length > 0 ? summary.join(' · ') : 'La planilla no trae fichas.'}
        </p>
        {preview.missing.length > 0 ? (
          <p className="text-sm text-muted-foreground text-pretty">
            {preview.missing.length === 1
              ? `No vino la columna ${preview.missing[0]}: eso queda como está en HUB.`
              : `No vinieron las columnas ${listText(preview.missing)}: eso queda como está en HUB.`}
          </p>
        ) : null}
        {preview.examples > 0 ? (
          <p className="text-sm text-muted-foreground text-pretty">
            {preview.examples === 1
              ? 'La ficha de ejemplo no se carga.'
              : `Las ${preview.examples} fichas de ejemplo no se cargan.`}
          </p>
        ) : null}
        {preview.reordered > 0 ? (
          <p className="text-sm text-muted-foreground text-pretty">
            {preview.reordered === 1
              ? 'En 1 ficha los ingredientes vienen en otro orden: se deja el que tiene en HUB.'
              : `En ${preview.reordered.toLocaleString('es-AR')} fichas los ingredientes vienen en otro orden: se deja el que tienen en HUB.`}{' '}
            El orden se cambia desde cada ficha.
          </p>
        ) : null}
      </div>

      {preview.split > 0 ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-text text-pretty"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {preview.split === 1
            ? 'Una ficha tiene sus filas en dos lugares de la planilla: no se carga hasta que estén juntas.'
            : `${preview.split.toLocaleString('es-AR')} fichas tienen sus filas repartidas por la planilla y no se cargan. Si la ordenaste por otra columna, ordenala de nuevo por «Ficha» y subila otra vez.`}
        </p>
      ) : null}

      {blocked ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive text-pretty"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {preview.blocked}
        </p>
      ) : null}

      {preview.creates.length > 0 ? (
        <Group title="Nuevas" tone="success">
          {preview.creates.map((c) => (
            <li key={c.key} className="grid gap-0.5 py-3">
              <span className="font-medium text-pretty">{c.name}</span>
              <span className="text-sm text-muted-foreground text-pretty">{c.detail}</span>
            </li>
          ))}
          <More left={preview.created - preview.creates.length} one="ficha más" many="fichas más" />
        </Group>
      ) : null}

      {preview.updates.length > 0 ? (
        <Group title="Cambian" tone="info">
          {preview.updates.map((u) => (
            <li key={u.key} className="grid gap-1 py-3">
              <span className="font-medium text-pretty">{u.name}</span>
              <ul className="grid gap-0.5 text-sm">
                {u.changes.map((change) => (
                  <li
                    key={change}
                    className={cn(
                      'text-pretty first-letter:uppercase',
                      isLoss(change) ? 'font-medium text-warning-text' : 'text-muted-foreground',
                    )}
                  >
                    {change}
                  </li>
                ))}
              </ul>
            </li>
          ))}
          <More left={preview.updated - preview.updates.length} one="ficha más" many="fichas más" />
        </Group>
      ) : null}

      {preview.unlinked.length > 0 ? (
        <Group
          title={
            preview.unlinkedLines === 1
              ? 'Un ingrediente sin vincular'
              : 'Ingredientes sin vincular'
          }
          tone="warning"
          note="Se cargan igual, con ese texto, y por ahora no suman costo. Después los unís con un toque desde la ficha."
        >
          {preview.unlinked.map((u) => (
            <li key={u.key} className="grid gap-0.5 py-3">
              <span className="font-medium text-pretty">
                {u.text}
                <span className="font-normal text-muted-foreground"> · {whereText(u)}</span>
              </span>
              <span className="text-sm text-muted-foreground text-pretty">{whyText(u)}</span>
            </li>
          ))}
          <More
            left={preview.unlinkedTexts - preview.unlinked.length}
            one="ingrediente más"
            many="ingredientes más"
          />
        </Group>
      ) : null}

      {preview.warnings.length > 0 ? (
        <Group title="Para revisar" tone="warning" note="No frenan la carga.">
          {preview.warnings.map((w) => (
            <li key={w.key} className="grid gap-0.5 py-3">
              <span className="font-medium text-pretty">
                <span className="text-muted-foreground tabular-nums">Fila {w.line} · </span>
                {w.recipe}
              </span>
              <span className="text-sm text-muted-foreground text-pretty">{w.text}</span>
            </li>
          ))}
          <More
            left={preview.warningCount - preview.warnings.length}
            one="aviso más"
            many="avisos más"
          />
        </Group>
      ) : null}

      {preview.problems.length > 0 ? (
        <Group
          title="Con problemas (no se cargan)"
          tone="danger"
          note="La ficha entera queda afuera hasta corregirla. Arreglala en la planilla y subila de nuevo, o cargala a mano."
        >
          {preview.problems.map((p) => (
            <li key={p.key} className="grid gap-0.5 py-3">
              <span className="font-medium text-pretty">
                <span className="text-muted-foreground tabular-nums">Fila {p.line} · </span>
                {p.recipe || 'Sin ficha'}
              </span>
              {p.reasons.map((reason) => (
                <span key={reason} className="text-sm text-destructive text-pretty">
                  {reason}
                </span>
              ))}
            </li>
          ))}
          <More
            left={preview.problemCount - preview.problems.length}
            one="fila más con problemas"
            many="filas más con problemas"
          />
        </Group>
      ) : null}

      {preview.notInSheet > 0 ? (
        <p className="text-sm text-muted-foreground text-pretty">
          {preview.notInSheet === 1
            ? '1 ficha de HUB no está en la planilla: queda como está.'
            : `${preview.notInSheet.toLocaleString('es-AR')} fichas de HUB no están en la planilla: quedan como están.`}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button
          type="button"
          className="h-11 gap-2 md:h-10"
          onClick={onApply}
          disabled={applying || blocked || changes === 0}
        >
          {applying ? (
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Save className="size-4" aria-hidden />
          )}
          {applying
            ? 'Guardando…'
            : changes === 0
              ? 'No hay cambios para guardar'
              : `Guardar ${plural(changes, 'ficha', 'fichas')}`}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 gap-2 md:h-10"
          onClick={onReset}
          disabled={applying}
        >
          <RotateCcw className="size-4" aria-hidden />
          Elegir otro archivo
        </Button>
      </div>
    </div>
  )
}

/** «en Pizza muzzarella», «en Pizza muzzarella, Fugazza y 3 fichas más». */
function whereText(u: RecipesSheetUnlinked): string {
  const rest = u.recipeCount - u.recipes.length
  const names = rest > 0 ? [...u.recipes, plural(rest, 'ficha más', 'fichas más')] : u.recipes
  return `en ${listText(names)}`
}

function whyText(u: RecipesSheetUnlinked): string {
  if (u.reason === 'ambiguous') {
    return 'En HUB hay más de uno con ese nombre: escribilo completo, o unilo desde la ficha.'
  }
  if (u.reason === 'sold') {
    return 'Es un plato o un evento, y esos no van adentro de otra ficha. Si es un lote que usan otras fichas, poné Preparación en Tipo.'
  }
  return u.suggestion
    ? `No está en Compras ni es una preparación. ¿Es «${u.suggestion}»?`
    : 'No está en Compras ni es una preparación.'
}

/** Lo que no entró en una lista larga: «y 340 filas más con problemas». */
function More({ left, one, many }: { left: number; one: string; many: string }) {
  if (left <= 0) return null
  return <li className="py-3 text-sm text-muted-foreground">y {plural(left, one, many)}.</li>
}

const TONES = {
  success: 'success',
  info: 'info',
  warning: 'warning',
  danger: 'destructive',
} as const

function Group({
  title,
  tone,
  note,
  children,
}: {
  title: string
  tone: keyof typeof TONES
  note?: string
  children: React.ReactNode
}) {
  return (
    <section className="card-hairline rounded-xl border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={TONES[tone]}>{title}</Badge>
        {note ? <p className="text-xs text-muted-foreground text-pretty">{note}</p> : null}
      </div>
      <ul className="mt-1 divide-y">{children}</ul>
    </section>
  )
}

function AppliedSummary({
  applied,
  tenantSlug,
  onAgain,
}: {
  applied: Applied
  tenantSlug: string
  onAgain: () => void
}) {
  const parts = [
    applied.created ? plural(applied.created, 'ficha nueva', 'fichas nuevas') : null,
    applied.updated ? plural(applied.updated, 'cambiada', 'cambiadas') : null,
  ].filter((part): part is string => part !== null)
  return (
    <div className="space-y-5">
      <div className="card-hairline space-y-2 rounded-xl border bg-card p-5">
        <p className="flex items-center gap-2 font-serif text-xl font-semibold tracking-tight">
          <CheckCircle2 className="size-5 text-success" aria-hidden />
          Listo
        </p>
        <p className="text-sm text-pretty">
          {parts.length > 0
            ? `${listText(parts)}. Los costos ya se calculan con ellas.`
            : 'No hubo nada para cambiar.'}
        </p>
        {applied.unlinked > 0 ? (
          <p className="text-sm text-pretty">
            {applied.unlinked === 1
              ? 'Quedó 1 ingrediente sin vincular, y hasta entonces no suma costo: abrí su ficha y unilo con un toque.'
              : `Quedaron ${applied.unlinked.toLocaleString('es-AR')} ingredientes sin vincular, y hasta entonces no suman costo: abrí cada ficha y unilos con un toque.`}
          </p>
        ) : null}
        {applied.skipped > 0 ? (
          <p className="text-sm text-warning-text text-pretty">
            {applied.skipped === 1
              ? '1 ficha con problemas no se cargó: corregila y subí la planilla de nuevo.'
              : `${applied.skipped.toLocaleString('es-AR')} fichas con problemas no se cargaron: corregilas y subí la planilla de nuevo.`}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild className="h-11 md:h-10">
          <Link href={costRoutes.recipes(tenantSlug)}>Ver las fichas</Link>
        </Button>
        <Button asChild variant="outline" className="h-11 md:h-10">
          <Link href={costRoutes.preps(tenantSlug)}>Ver las preparaciones</Link>
        </Button>
        <Button type="button" variant="ghost" className="h-11 gap-2 md:h-10" onClick={onAgain}>
          <RotateCcw className="size-4" aria-hidden />
          Subir otra planilla
        </Button>
      </div>
    </div>
  )
}
