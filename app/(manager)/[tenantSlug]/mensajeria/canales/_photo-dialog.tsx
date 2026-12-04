'use client'

import { ImagePlus, Loader2, Minus, Plus, Store } from 'lucide-react'
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react'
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
import {
  clampPlacement,
  outputRect,
  PHOTO_SIZE,
  type PhotoPlacement,
  scaleRange,
  showsBackground,
  startPlacement,
  zoomTo,
} from '@/lib/meta/profile-photo'
import { cn } from '@/lib/utils'

/** El lado del cuadrado en pantalla. Entra en un celular de 360. */
const STAGE = 264
/** Cuánto mueve cada flecha del teclado. */
const NUDGE = 8

type Picked = { id: string; image: HTMLImageElement; transparent: boolean }

/**
 * Elegir la foto del WhatsApp y encuadrarla. WhatsApp la muestra siempre redonda: lo que queda afuera del círculo se ve
 * oscurecido, así nadie se entera después de que el logo salió cortado.
 *
 * Se mueve con el dedo, el mouse o las flechas, y se acerca con dos dedos, la ruedita o la barra.
 */
export function PhotoDialog({
  open,
  onOpenChange,
  logoUrl,
  accent,
  saving,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** El logo que el bar ya tiene cargado, para usarlo sin buscarlo. */
  logoUrl: string | null
  /** El color de la marca, para el fondo de un logo. */
  accent: string | null
  saving: boolean
  /** La foto lista para mandar y la misma para mostrar ya. */
  onSave: (photo: Blob, preview: string) => void
}) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const [loading, setLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Cada vez que se abre arranca por elegir.
  useEffect(() => {
    if (open) setPicked(null)
  }, [open])

  async function pick(source: string, failure: string) {
    setLoading(true)
    try {
      setPicked(await loadImage(source))
    } catch {
      toast.error(failure)
    } finally {
      setLoading(false)
    }
  }

  async function pickFile(file: File | undefined) {
    if (!file) return
    const url = URL.createObjectURL(file)
    try {
      await pick(url, 'No pudimos abrir esa foto. Probá con una JPG o PNG.')
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl">La foto de tu WhatsApp</DialogTitle>
          <DialogDescription>
            {picked
              ? 'Movela hasta que quede bien adentro del círculo.'
              : 'Lo que mejor funciona es el logo del bar: se reconoce aunque se vea chiquito.'}
          </DialogDescription>
        </DialogHeader>

        <input
          ref={inputRef}
          type="file"
          // Sin HEIC a propósito: pidiendo JPG, el iPhone convierte la foto solo.
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            void pickFile(event.target.files?.[0])
            // Para poder elegir la misma foto otra vez.
            event.target.value = ''
          }}
        />

        {picked ? (
          <Cropper
            key={picked.id}
            picked={picked}
            accent={accent}
            saving={saving}
            onPickAnother={() => inputRef.current?.click()}
            onSave={onSave}
          />
        ) : (
          <div className="grid gap-2.5 py-1">
            <Button
              type="button"
              className="h-12 gap-2 text-base sm:text-sm"
              disabled={loading}
              onClick={() => inputRef.current?.click()}
            >
              {loading ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <ImagePlus className="size-4" aria-hidden />
              )}
              Elegir una foto
            </Button>
            {logoUrl ? (
              <Button
                type="button"
                variant="outline"
                className="h-12 gap-2 text-base sm:text-sm"
                disabled={loading}
                onClick={() =>
                  void pick(logoUrl, 'No pudimos abrir el logo. Elegí la foto desde acá.')
                }
              >
                <Store className="size-4" aria-hidden />
                Usar el logo del bar
              </Button>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Cropper({
  picked,
  accent,
  saving,
  onPickAnother,
  onSave,
}: {
  picked: Picked
  accent: string | null
  saving: boolean
  onPickAnother: () => void
  onSave: (photo: Blob, preview: string) => void
}) {
  const { image, transparent } = picked
  const size = { width: image.naturalWidth, height: image.naturalHeight }
  const [placement, setPlacement] = useState<PhotoPlacement>(() =>
    startPlacement(size, STAGE, transparent),
  )
  const backgrounds = ['#ffffff', '#111111', ...(accent ? [accent] : [])]
  const [background, setBackground] = useState('#ffffff')
  const stageRef = useRef<HTMLDivElement>(null)
  /** Los dedos apoyados: con uno se mueve, con dos se acerca. */
  const pointers = useRef(new Map<number, { x: number; y: number }>())

  const range = scaleRange(size, STAGE)
  const steps = Math.log(range.max / range.min)
  const zoom = Math.round((Math.log(placement.scale / range.min) / steps) * 100)
  const setZoom = (value: number) =>
    setPlacement((now) => zoomTo(now, range.min * Math.exp((steps * value) / 100), size, STAGE))

  // La ruedita va por afuera de React: ahí el aviso es pasivo y no deja frenar el scroll del diálogo.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const imageSize = { width: image.naturalWidth, height: image.naturalHeight }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setPlacement((now) =>
        zoomTo(now, now.scale * Math.exp(-event.deltaY / 400), imageSize, STAGE),
      )
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [image])

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const before = pointers.current.get(event.pointerId)
    if (!before) return
    const now = { x: event.clientX, y: event.clientY }
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1]
    pointers.current.set(event.pointerId, now)
    if (other) {
      const distance = (point: { x: number; y: number }) =>
        Math.hypot(point.x - other.x, point.y - other.y)
      const ratio = distance(now) / Math.max(1, distance(before))
      setPlacement((current) => zoomTo(current, current.scale * ratio, size, STAGE))
      return
    }
    setPlacement((current) =>
      clampPlacement(
        {
          ...current,
          x: current.x + (now.x - before.x),
          y: current.y + (now.y - before.y),
        },
        size,
        STAGE,
      ),
    )
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-NUDGE, 0],
      ArrowRight: [NUDGE, 0],
      ArrowUp: [0, -NUDGE],
      ArrowDown: [0, NUDGE],
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    setPlacement((now) =>
      clampPlacement({ ...now, x: now.x + move[0], y: now.y + move[1] }, size, STAGE),
    )
  }

  async function save() {
    const photo = await drawPhoto(image, placement, background)
    if (!photo) {
      toast.error('No pudimos preparar esa foto. Elegí otra.')
      return
    }
    onSave(photo.blob, photo.preview)
  }

  const askBackground = transparent || showsBackground(placement, size, STAGE)

  return (
    <div className="space-y-4">
      {/* Una superficie para mover la foto: con el dedo o el mouse y, con el foco puesto, con las flechas. */}
      <div
        ref={stageRef}
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: sin foco no habría forma de moverla con el teclado
        tabIndex={0}
        aria-label="Foto: movela con las flechas"
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        className="relative mx-auto cursor-grab touch-none overflow-hidden rounded-xl outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/60 active:cursor-grabbing"
        style={{ width: STAGE, height: STAGE, backgroundColor: background }}
      >
        {/* biome-ignore lint/performance/noImgElement: es la foto elegida, todavía en el navegador */}
        <img
          src={image.src}
          alt=""
          draggable={false}
          className="pointer-events-none absolute top-1/2 left-1/2 max-w-none"
          style={{
            width: size.width * placement.scale,
            height: size.height * placement.scale,
            transform: `translate(calc(-50% + ${placement.x}px), calc(-50% + ${placement.y}px))`,
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_200px_rgb(0_0_0/0.5)] ring-1 ring-white/70"
        />
      </div>

      <div className="mx-auto flex items-center gap-3" style={{ width: STAGE }}>
        <Minus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          type="range"
          min={0}
          max={100}
          value={Math.min(100, Math.max(0, zoom))}
          onChange={(event) => setZoom(Number(event.target.value))}
          aria-label="Acercar o alejar la foto"
          className="h-11 min-w-0 flex-1 accent-primary sm:h-8"
        />
        <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </div>

      {askBackground ? (
        <fieldset className="flex items-center justify-center gap-2">
          <legend className="sr-only">Color del fondo</legend>
          <span aria-hidden className="mr-1 text-xs text-muted-foreground">
            Fondo
          </span>
          {backgrounds.map((color) => (
            <label key={color} className="cursor-pointer">
              <input
                type="radio"
                name="photo-background"
                value={color}
                checked={background === color}
                onChange={() => setBackground(color)}
                className="peer sr-only"
              />
              <span
                className="block size-9 rounded-full border border-border peer-checked:ring-2 peer-checked:ring-primary peer-checked:ring-offset-2 peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
                style={{ backgroundColor: color }}
              />
              <span className="sr-only">
                {color === '#ffffff' ? 'Blanco' : color === '#111111' ? 'Negro' : 'El del bar'}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onPickAnother} disabled={saving}>
          Elegir otra
        </Button>
        <Button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className={cn('gap-2', saving && 'cursor-wait')}
        >
          {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {saving ? 'Poniéndola…' : 'Poner esta foto'}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** Carga la imagen y mira si tiene partes transparentes (un logo), que es cuando importa el color del fondo. */
function loadImage(source: string): Promise<Picked> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    // El logo está en otro dominio (Storage): sin esto el navegador no deja recortarlo.
    if (!source.startsWith('blob:')) image.crossOrigin = 'anonymous'
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        reject(new Error('imagen vacía'))
        return
      }
      // Se copia a un lienzo propio: el link del archivo elegido se libera enseguida.
      try {
        const canvas = document.createElement('canvas')
        const shrink = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
        canvas.width = Math.max(1, Math.round(image.naturalWidth * shrink))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * shrink))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('sin lienzo')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const transparent = hasTransparency(canvas)
        const copy = new Image()
        copy.onload = () => resolve({ id: crypto.randomUUID(), image: copy, transparent })
        copy.onerror = () => reject(new Error('copia'))
        copy.src = canvas.toDataURL(transparent ? 'image/png' : 'image/jpeg', 0.95)
      } catch (error) {
        reject(error)
      }
    }
    image.onerror = () => reject(new Error('no es una imagen'))
    image.src = source
  })
}

function hasTransparency(source: HTMLCanvasElement): boolean {
  const sample = document.createElement('canvas')
  sample.width = 48
  sample.height = 48
  const context = sample.getContext('2d')
  if (!context) return false
  context.drawImage(source, 0, 0, 48, 48)
  const { data } = context.getImageData(0, 0, 48, 48)
  for (let index = 3; index < data.length; index += 4) {
    if ((data[index] ?? 255) < 250) return true
  }
  return false
}

/** La foto final: 640 × 640, JPG, con el fondo elegido debajo. */
async function drawPhoto(
  image: HTMLImageElement,
  placement: PhotoPlacement,
  background: string,
): Promise<{ blob: Blob; preview: string } | null> {
  const canvas = document.createElement('canvas')
  canvas.width = PHOTO_SIZE
  canvas.height = PHOTO_SIZE
  const context = canvas.getContext('2d')
  if (!context) return null
  context.imageSmoothingQuality = 'high'
  context.fillStyle = background
  context.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE)
  const rect = outputRect(
    placement,
    { width: image.naturalWidth, height: image.naturalHeight },
    STAGE,
  )
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height)
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.92),
  )
  return blob ? { blob, preview: canvas.toDataURL('image/jpeg', 0.85) } : null
}
