'use client'

import { format } from 'date-fns'
import { es } from 'date-fns/locale'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ClipboardList,
  Clock,
  Code2,
  FileUp,
  Images,
  Loader2,
  Settings2,
  Ticket,
  Upload,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { reach } from '@/lib/actions/reach'
import {
  fetchLandingVersionHtml,
  restoreLandingVersion,
  saveLandingHtml,
  setLandingPublished,
} from '@/lib/landings/actions'
import { analyzeLandingHtml, summarizeChecks } from '@/lib/landings/checks'
import { decorateLanding } from '@/lib/landings/decorate'
import { landingFileName } from '@/lib/landings/download'
import type { LandingPageDetail, LandingVersionRow, LandingViewPoint } from '@/lib/landings/queries'
import { LANDING_HTML_MAX_CHARS, LANDING_HTML_MAX_LABEL } from '@/lib/landings/schemas'
import { HAS_LANDINGS_HOST } from '@/lib/landings/security'
import type { LandingSales, LandingSelling } from '@/lib/landings/sell-queries'
import { landingBar } from '@/lib/landings/selling'
import { cn } from '@/lib/utils'
import { DownloadHtmlButton } from './download-button'
import { HistoryPanel } from './history-panel'
import { MediaPanel } from './media-panel'
import { PreviewPanel } from './preview-panel'
import { SellingPanel, type SellingState } from './selling-panel'
import { SettingsDialog } from './settings-dialog'

/**
 * El editor de una página HTML.
 *
 * DOS IDEAS QUE MANDAN SOBRE TODO EL RESTO:
 *
 * 1. La previa NO puede mentir. Se renderiza con el mismo `sandbox` con el que
 *    se sirve la página publicada (ver lib/landings/security.ts), así que si
 *    algo no anda online, tampoco anda acá — y se ve antes de publicar.
 *
 * 2. `landing_pages.html` es lo que está EN VIVO. Mientras la página está
 *    apagada da igual, pero una vez publicada, guardar = publicar. Por eso el
 *    botón cambia de nombre según el estado, y cada guardado deja una versión
 *    en el historial.
 */

/** Lo que tarda en refrescarse la previa después de tipear. */
const PREVIEW_DEBOUNCE_MS = 400

/** Sin señal al guardar: el código no se pierde, y hay que decirlo. */
const CODE_KEPT = 'No se guardó. Revisá la conexión y probá de nuevo: el código sigue acá.'

export function LandingEditor({
  tenantSlug,
  tenantId,
  page,
  versions,
  views,
  landingsBase,
  resultsCount = 0,
  selling,
  sales,
  canEditSales,
}: {
  tenantSlug: string
  tenantId: string
  page: LandingPageDetail
  versions: LandingVersionRow[]
  views: LandingViewPoint[]
  /** Base pública ya resuelta: `${landingsBase}/${slug}` es el link. */
  landingsBase: string
  /** Si la página es un examen y alguien lo rindió: cuántos intentos hay guardados. */
  resultsCount?: number
  /** Lo que se vende online, para enlazarlo con la página. `null` si no se pudo leer. */
  selling: LandingSelling | null
  /** Lo vendido desde esta página. `null` para quien no ve las ventas. */
  sales: LandingSales | null
  /** Puede ir a Entradas a cargar o prender un evento (el dueño). */
  canEditSales: boolean
}) {
  const router = useRouter()
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const [html, setHtml] = useState(page.html)
  // Lo último confirmado por el server. La diferencia con `html` es lo que
  // todavía no se guardó.
  const [saved, setSaved] = useState(page.html)
  const [published, setPublished] = useState(page.published)
  const [tab, setTab] = useState<'codigo' | 'imagenes' | 'vender' | 'historial'>('codigo')
  // Qué vende la página. Se guarda aparte del código, al elegir: la previa lo muestra enseguida.
  const [sellingState, setSellingState] = useState<SellingState>({
    experienceId: page.experienceId,
    buyBar: page.buyBar,
  })
  const [pending, startTransition] = useTransition()

  // Una versión vieja que se está mirando en la previa (null = el código actual).
  const [viewing, setViewing] = useState<{ version: LandingVersionRow; html: string } | null>(null)
  // Archivo .html arrastrado cuando ya había código: hay que confirmar antes de pisar.
  const [droppedHtml, setDroppedHtml] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Intento de volver al listado con cambios sin guardar.
  const [leaving, setLeaving] = useState(false)
  // Hay un archivo encima del editor ahora mismo (todo el editor es zona de
  // drop, no sólo el textarea: si estás mirando Imágenes o Historial y soltás
  // tu landing, tiene que entrar igual).
  const [dropping, setDropping] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Sube en cada apertura de Ajustes: remonta el diálogo para que su estado
  // (link, indexable) vuelva a salir de las props. Sin esto, cancelar dejaba lo
  // tipeado en memoria y el guardado siguiente aplicaba cambios descartados.
  const [settingsSession, setSettingsSession] = useState(0)

  const dirty = html !== saved
  const publicUrl = `${landingsBase}/${page.slug}`

  // La previa se recalcula con retraso: recargar el iframe en cada tecla hace
  // parpadear la pantalla y come CPU con landings pesadas.
  const [debouncedHtml, setDebouncedHtml] = useState(page.html)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedHtml(html), PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [html])

  // Con host dedicado la página publicada NO va sandboxeada: avisar de
  // localStorage o de los videos sería mentir al revés.
  const checks = useMemo(
    () => analyzeLandingHtml(debouncedHtml, { isolated: !HAS_LANDINGS_HOST }),
    [debouncedHtml],
  )
  // Para el punto rojo de la solapa: estando en Imágenes o Historial, la
  // revisión queda fuera de la vista y hay que avisar igual.
  const checkCount = useMemo(() => summarizeChecks(checks), [checks])
  // La previa usa `srcdoc`, y ahí NUNCA podemos dar allow-same-origin (heredaría
  // el origen del panel, con la sesión adentro). O sea que los embebidos no se
  // reproducen acá aunque sí lo hagan publicados: hay que decirlo.
  const previewNote =
    HAS_LANDINGS_HOST && /<iframe/i.test(debouncedHtml)
      ? 'Los videos y mapas no se reproducen en esta previa (está aislada). En la página publicada sí.'
      : null
  const chars = html.length
  const overflow = chars > LANDING_HTML_MAX_CHARS

  // La previa lleva la misma barra que la página publicada, sin el píxel: mirarla no es una visita.
  const viewed = viewing ? viewing.html : debouncedHtml
  const previewHtml = useMemo(() => {
    const option = selling?.options.find((o) => o.id === sellingState.experienceId)
    if (!selling || !option || sellingState.buyBar === 'off' || viewed.trim() === '') return viewed
    return decorateLanding(viewed, {
      pixel: null,
      pageSlug: page.slug,
      bar: landingBar(option, selling.context, { slug: page.slug, buyBar: sellingState.buyBar }),
      preview: true,
    })
  }, [page.slug, selling, sellingState, viewed])

  const save = useCallback(
    (options: { silent?: boolean } = {}) =>
      new Promise<boolean>((resolve) => {
        if (overflow) {
          toast.error(
            `El código pasa los ${LANDING_HTML_MAX_LABEL}. Sacá las imágenes pegadas adentro del HTML y subilas en la solapa Imágenes.`,
          )
          resolve(false)
          return
        }
        startTransition(async () => {
          const result = await reach(saveLandingHtml(tenantSlug, { id: page.id, html }), CODE_KEPT)
          if (result.ok) {
            setSaved(html)
            if (!options.silent) {
              toast.success(published ? 'Cambios publicados.' : 'Guardado.')
            }
            router.refresh()
            resolve(true)
          } else {
            toast.error(result.message)
            resolve(false)
          }
        })
      }),
    [html, overflow, page.id, published, router, tenantSlug],
  )

  // ⌘S / Ctrl+S: el reflejo de cualquiera que escriba código.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        if (dirty) void save()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, save])

  // Cerrar la pestaña con cambios sin guardar tiene que costar una pregunta.
  useEffect(() => {
    if (!dirty) return
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  function togglePublished(next: boolean) {
    startTransition(async () => {
      // Publicar con cambios sin guardar publicaría la versión vieja: primero
      // se guarda lo que está en pantalla.
      if (next && dirty) {
        const okSave = await reach(saveLandingHtml(tenantSlug, { id: page.id, html }), CODE_KEPT)
        if (!okSave.ok) {
          toast.error(okSave.message)
          return
        }
        setSaved(html)
      }
      const result = await reach(setLandingPublished(tenantSlug, { id: page.id, published: next }))
      if (result.ok) {
        setPublished(next)
        toast.success(next ? '¡Página publicada!' : 'Página despublicada.')
        router.refresh()
      } else {
        toast.error(result.message)
      }
    })
  }

  /** Inserta texto en la posición del cursor del textarea (o al final). */
  const insertAtCursor = useCallback((snippet: string) => {
    const node = textareaRef.current
    setHtml((current) => {
      if (!node) return `${current}\n${snippet}`
      const start = node.selectionStart ?? current.length
      const end = node.selectionEnd ?? current.length
      const next = `${current.slice(0, start)}${snippet}${current.slice(end)}`
      // El cursor queda después de lo insertado, listo para seguir escribiendo.
      requestAnimationFrame(() => {
        node.focus()
        const caret = start + snippet.length
        node.setSelectionRange(caret, caret)
      })
      return next
    })
    setTab('codigo')
  }, [])

  async function loadFile(file: File) {
    if (!/\.html?$/i.test(file.name) && file.type !== 'text/html') {
      // El error más probable: soltar una foto en el editor en vez de en la
      // galería. Decirlo así ahorra el viaje a preguntar.
      toast.error(
        file.type.startsWith('image/')
          ? 'Eso es una imagen: soltala en la solapa Imágenes.'
          : 'Tiene que ser un archivo .html',
      )
      return
    }
    const text = await file.text()
    if (text.length > LANDING_HTML_MAX_CHARS) {
      toast.error(
        `Ese archivo pesa ${Math.round(text.length / 1024)} KB y el máximo es ${LANDING_HTML_MAX_LABEL}. Casi siempre es por imágenes pegadas adentro del HTML: subilas en la solapa Imágenes.`,
      )
      return
    }
    setTab('codigo')
    if (html.trim().length > 0) {
      setDroppedHtml(text)
      return
    }
    setHtml(text)
    toast.success(`"${file.name}" cargado. Mirá la previa y guardá.`)
  }

  function viewVersion(version: LandingVersionRow) {
    startTransition(async () => {
      const result = await reach(
        fetchLandingVersionHtml(tenantSlug, { id: page.id, versionId: version.id }),
        'No se pudo abrir. Revisá la conexión y probá de nuevo.',
      )
      if (result.ok) setViewing({ version, html: result.html })
      else toast.error(result.message)
    })
  }

  function restoreVersion(version: LandingVersionRow) {
    startTransition(async () => {
      // El diálogo promete que "lo que tenés ahora queda guardado en el
      // historial": para que sea verdad, el buffer sin guardar se guarda ANTES
      // (cada guardado deja su versión). Si no, restaurar borraba trabajo sin
      // dejar rastro en ningún lado.
      if (html !== saved) {
        const kept = await reach(saveLandingHtml(tenantSlug, { id: page.id, html }), CODE_KEPT)
        if (!kept.ok) {
          toast.error(kept.message)
          return
        }
        setSaved(html)
      }

      const result = await reach(
        restoreLandingVersion(tenantSlug, { id: page.id, versionId: version.id }),
      )
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      const loaded = await reach(
        fetchLandingVersionHtml(tenantSlug, { id: page.id, versionId: version.id }),
      )
      if (loaded.ok) {
        setHtml(loaded.html)
        setSaved(loaded.html)
        setDebouncedHtml(loaded.html)
      }
      setViewing(null)
      setTab('codigo')
      toast.success('Versión restaurada.')
      router.refresh()
    })
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: soltar el archivo es un atajo; el botón "Subir .html" hace exactamente lo mismo con teclado.
    <div
      className="relative mx-auto w-full max-w-screen-2xl space-y-4 px-4 py-6 sm:px-6 lg:px-8"
      onDragOver={(event) => {
        // Sólo reaccionamos a archivos: arrastrar texto seleccionado dentro del
        // textarea no tiene que prender la zona de drop.
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(event) => {
        // `dragleave` también salta al pasar de un hijo a otro: sólo apagamos
        // cuando el puntero se fue de verdad del editor.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDropping(false)
        }
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDropping(false)
        const file = event.dataTransfer.files?.[0]
        if (file) void loadFile(file)
      }}
    >
      {/* El input vive acá arriba porque lo abren dos lugares: el botón de la
          barra y el cartel del editor vacío. */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".html,.htm,text/html"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void loadFile(file)
          // Permite volver a elegir el MISMO archivo después de corregirlo.
          event.target.value = ''
        }}
      />

      {dropping ? (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/70 backdrop-blur-sm">
          <div className="card-hairline flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-card px-10 py-8 shadow-lg">
            <div className="flex size-14 items-center justify-center rounded-full bg-primary/10 text-primary">
              <FileUp className="size-7" aria-hidden />
            </div>
            <p className="font-serif text-xl font-semibold">Soltá tu archivo .html</p>
            <p className="text-sm text-muted-foreground">Lo cargamos en el editor al instante.</p>
          </div>
        </div>
      ) : null}
      {/* ── Barra de la página ───────────────────────────── */}
      {/* top-16 y z-10: el topbar del shell es `sticky top-0 z-20 h-14`. Con el
          mismo z-index ganaba esta barra (va después en el DOM) y tapaba el
          menú, el ⌘K y el avatar al scrollear. La tarjeta va adentro: `card-hairline` pone `position: relative` y le ganaba a
          `sticky`; la barra quedaba corrida 64px y tapaba las solapas. */}
      <header className="sticky top-16 z-10">
        <div className="card-hairline rounded-xl border bg-card/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-card/80">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            {/* La navegación del App Router no dispara `beforeunload`: sin este
              guard, volver al listado con cambios sin guardar los perdía sin
              una sola pregunta. */}
            <Button
              asChild
              variant="ghost"
              size="icon"
              aria-label="Volver a Páginas"
              onClick={(event) => {
                if (dirty) {
                  event.preventDefault()
                  setLeaving(true)
                }
              }}
            >
              <Link href={`/${tenantSlug}/paginas`}>
                <ArrowLeft className="size-4" aria-hidden />
              </Link>
            </Button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h1 className="truncate font-serif text-xl font-semibold tracking-tight">
                  {page.title}
                </h1>
                {published ? (
                  <Badge variant="secondary">Publicada</Badge>
                ) : (
                  <Badge variant="outline">Borrador</Badge>
                )}
                {dirty ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
                    Sin guardar
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5">
                <code className="truncate font-mono text-xs text-muted-foreground">
                  {publicUrl.replace(/^https?:\/\//, '')}
                </code>
                <CopyButton
                  value={publicUrl}
                  iconOnly
                  variant="ghost"
                  size="sm"
                  label="Copiar link"
                  copiedLabel="¡Copiado!"
                />
              </div>
            </div>

            {/* flex-wrap + textos que se esconden abajo de sm: con la página
              publicada, los cinco controles no entran en 360px de ancho. */}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {resultsCount > 0 ? (
                <Button asChild variant="outline" size="sm">
                  <Link
                    href={`/${tenantSlug}/paginas/${page.id}/resultados`}
                    onClick={(event) => {
                      // Irse con cambios sin guardar los perdería: primero guardar o descartar.
                      if (!dirty) return
                      event.preventDefault()
                      toast.info('Guardá o descartá los cambios antes de ir a los resultados.')
                    }}
                  >
                    <ClipboardList className="size-4" aria-hidden />
                    <span className="hidden sm:inline">Resultados</span>
                    <span className="tabular-nums">{resultsCount}</span>
                  </Link>
                </Button>
              ) : null}

              {/* Baja lo que está en el editor, no lo último guardado: si retocaste
                algo y se lo vas a pasar a ChatGPT, es eso lo que tiene que ver. */}
              <DownloadHtmlButton
                html={html}
                fileName={() => landingFileName(page.slug, new Date())}
                label="Descargar el código como .html"
                onDownloaded={() => {
                  if (!dirty) return
                  toast.info('Descargado con cambios sin guardar', {
                    description: published
                      ? 'El archivo tiene lo que ves en el editor, pero la página en vivo todavía no.'
                      : 'El archivo tiene lo que ves en el editor, pero acá todavía no está guardado.',
                  })
                }}
              />

              <div className="flex items-center gap-2 rounded-lg border border-border/70 px-2.5 py-1.5 sm:px-3">
                <Switch
                  id="published"
                  checked={published}
                  onCheckedChange={togglePublished}
                  disabled={pending}
                  aria-label="Publicar página"
                />
                <Label htmlFor="published" className="hidden cursor-pointer text-xs sm:inline">
                  {published ? 'En vivo' : 'Publicar'}
                </Label>
              </div>

              {published ? (
                <Button asChild variant="outline" size="sm">
                  <a
                    href={publicUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Ver la página publicada"
                  >
                    <span className="hidden sm:inline">Ver</span>
                    <ArrowUpRight className="size-4" aria-hidden />
                    <span className="sr-only sm:hidden">Ver la página publicada</span>
                  </a>
                </Button>
              ) : null}

              <Button
                variant="ghost"
                size="icon"
                aria-label="Ajustes de la página"
                onClick={() => {
                  setSettingsSession((n) => n + 1)
                  setSettingsOpen(true)
                }}
              >
                <Settings2 className="size-4" aria-hidden />
              </Button>

              <Button onClick={() => void save()} disabled={!dirty || pending || overflow}>
                {pending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : dirty ? null : (
                  <Check className="size-4" aria-hidden />
                )}
                {dirty ? (published ? 'Publicar cambios' : 'Guardar') : 'Guardado'}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] lg:items-start">
        {/* ── Previa (arriba en celular, a la derecha en escritorio) ── */}
        <div className="order-1 lg:order-2 lg:sticky lg:top-[9.5rem]">
          <PreviewPanel
            html={previewHtml}
            source={viewed}
            checks={checks}
            note={previewNote}
            viewingLabel={
              viewing
                ? `Versión del ${format(new Date(viewing.version.createdAt), "d 'de' MMM HH:mm", { locale: es })}`
                : null
            }
            viewingFileName={
              viewing ? landingFileName(page.slug, new Date(viewing.version.createdAt)) : null
            }
            onExitViewing={() => setViewing(null)}
            onRestoreViewing={viewing ? () => restoreVersion(viewing.version) : undefined}
            pending={pending}
          />
        </div>

        {/* ── Panel de trabajo ────────────────────────────── */}
        <div className="order-2 min-w-0 lg:order-1">
          <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="codigo">
                  <Code2 className="size-4 max-sm:hidden" aria-hidden />
                  Código
                  {checkCount.errors > 0 ? (
                    <span
                      className="ml-1 inline-flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-destructive-foreground"
                      title={`${checkCount.errors} ${checkCount.errors === 1 ? 'problema' : 'problemas'} para revisar`}
                    >
                      {checkCount.errors}
                    </span>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger value="imagenes">
                  <Images className="size-4 max-sm:hidden" aria-hidden />
                  Imágenes
                </TabsTrigger>
                <TabsTrigger value="vender">
                  <Ticket className="size-4 max-sm:hidden" aria-hidden />
                  Vender
                  {sellingState.experienceId ? (
                    <span
                      className="ml-1 size-1.5 rounded-full bg-success"
                      title="Esta página vende"
                    />
                  ) : null}
                </TabsTrigger>
                <TabsTrigger value="historial">
                  <Clock className="size-4 max-sm:hidden" aria-hidden />
                  Historial
                  {versions.length > 0 ? (
                    <span className="ml-1 text-xs text-muted-foreground">{versions.length}</span>
                  ) : null}
                </TabsTrigger>
              </TabsList>

              {tab === 'codigo' ? (
                <div className="flex items-center gap-3">
                  <span
                    className={cn(
                      'font-mono text-xs tabular-nums',
                      overflow ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {Math.round(chars / 1024)} KB / {LANDING_HTML_MAX_LABEL}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                    <Upload className="size-4" aria-hidden />
                    Subir .html
                  </Button>
                </div>
              ) : null}
            </div>

            {/* forceMount + `hidden`: sin esto Radix DESMONTA el textarea al
                cambiar de solapa, `textareaRef.current` queda en null y
                "Insertar" desde Imágenes pegaba el <img> al final del archivo
                (después de </html>) en vez de en el cursor. */}
            <TabsContent
              value="codigo"
              forceMount
              className={tab === 'codigo' ? undefined : 'hidden'}
            >
              <CodePanel
                ref={textareaRef}
                value={html}
                onChange={setHtml}
                onPick={() => fileInputRef.current?.click()}
                overflow={overflow}
              />
            </TabsContent>

            <TabsContent value="imagenes">
              <MediaPanel tenantId={tenantId} onInsert={insertAtCursor} />
            </TabsContent>

            <TabsContent value="vender">
              <SellingPanel
                tenantSlug={tenantSlug}
                page={{ id: page.id, slug: page.slug, published }}
                selling={selling}
                sales={sales}
                value={sellingState}
                onChange={setSellingState}
                canEditSales={canEditSales}
              />
            </TabsContent>

            <TabsContent value="historial">
              <HistoryPanel
                versions={versions}
                views={views}
                totalViews={page.views}
                lastViewedAt={page.lastViewedAt}
                pending={pending}
                onView={viewVersion}
                onRestore={restoreVersion}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <SettingsDialog
        key={settingsSession}
        tenantSlug={tenantSlug}
        page={page}
        urlPrefix={`${landingsBase.replace(/^https?:\/\//, '')}/`}
        hasPixel={selling?.hasPixel ?? false}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
      />

      {/* Salir con cambios sin guardar */}
      <AlertDialog open={leaving} onOpenChange={setLeaving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Tenés cambios sin guardar</AlertDialogTitle>
            <AlertDialogDescription>
              Si salís ahora se pierde lo que escribiste desde el último guardado.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Seguir editando</AlertDialogCancel>
            <Button
              variant="outline"
              disabled={pending}
              onClick={async () => {
                const ok = await save()
                if (ok) {
                  setLeaving(false)
                  router.push(`/${tenantSlug}/paginas`)
                }
              }}
            >
              Guardar y salir
            </Button>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                setLeaving(false)
                router.push(`/${tenantSlug}/paginas`)
              }}
            >
              Salir sin guardar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={droppedHtml !== null}
        onOpenChange={(open) => !open && setDroppedHtml(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Reemplazar el código actual?</AlertDialogTitle>
            <AlertDialogDescription>
              El archivo que soltaste va a pisar todo lo que hay en el editor. Si la página estaba
              publicada, todavía podés volver atrás desde el historial.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                if (droppedHtml !== null) {
                  setHtml(droppedHtml)
                  setDroppedHtml(null)
                  toast.success('Archivo cargado. Revisá la previa y guardá.')
                }
              }}
            >
              Reemplazar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function CodePanel({
  ref,
  value,
  onChange,
  onPick,
  overflow,
}: {
  ref: React.RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
  onPick: () => void
  overflow: boolean
}) {
  // Con el editor vacío, el textarea solo no comunica que se puede arrastrar un
  // archivo: el cartel se dibuja ENCIMA pero sin capturar el mouse
  // (`pointer-events-none`), así que hacer click igual entra a escribir. Sólo el
  // botón vuelve a ser clickeable.
  const empty = value.trim().length === 0

  return (
    <div
      className={cn(
        'card-hairline relative overflow-hidden rounded-xl border bg-card transition-colors',
        overflow && 'border-destructive',
      )}
    >
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="Código HTML de la página"
        placeholder={
          empty
            ? undefined
            : '<!doctype html>\n<html lang="es-AR">\n  <head>\n    <meta charset="utf-8">\n  </head>\n</html>'
        }
        className="block h-[52dvh] w-full resize-y bg-transparent p-4 font-mono text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground/50 lg:h-[calc(100dvh-16rem)]"
      />

      {empty ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
          <div className="flex max-w-sm flex-col items-center text-center">
            <div className="mb-4 flex size-14 items-center justify-center rounded-full border border-primary/20 bg-cream-tint text-primary shadow-2xs">
              <FileUp className="size-6" aria-hidden />
            </div>
            <p className="font-serif text-lg font-semibold tracking-tight">
              Arrastrá tu archivo .html acá
            </p>
            <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
              O pegá el código directamente: hacé click en cualquier lado y escribí.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="pointer-events-auto mt-4"
              onClick={onPick}
            >
              <Upload className="size-4" aria-hidden />
              Buscar el archivo en la compu
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
