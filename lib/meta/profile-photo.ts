/**
 * La foto del WhatsApp del bar: las cuentas del recorte y el control de lo que se sube.
 *
 * WhatsApp la muestra siempre en un círculo, así que se recorta cuadrada y se mira redonda. Sale de 640 × 640 en JPEG, que
 * es lo que recomienda Meta, sin importar lo que se haya elegido (una foto de 12 megas del celular o un logo chico).
 *
 * Puro: lo usan el recorte en el navegador, la acción del servidor y las pruebas.
 */

/** El lado de la foto que se manda. */
export const PHOTO_SIZE = 640
/** Menos que esto, WhatsApp la rechaza o se ve borrosa. */
export const PHOTO_MIN_SIZE = 192
/** Un JPEG de 640 pesa unos 100 KB. Con 2 MB sobra y no pasa cualquier archivo. */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024

// ─── El recorte ──────────────────────────────────────────────────────────────

export type ImageSize = { width: number; height: number }

/**
 * Cómo está puesta la imagen adentro del cuadrado: `scale` son los puntos de pantalla por cada píxel de la imagen, y `x`, `y`
 * cuánto se corrió su centro del centro del cuadrado.
 */
export type PhotoPlacement = { scale: number; x: number; y: number }

/** La escala con la que la imagen tapa todo el cuadrado. */
export function coverScale(image: ImageSize, stage: number): number {
  return Math.max(stage / image.width, stage / image.height)
}

/** La escala con la que entra entera. */
export function containScale(image: ImageSize, stage: number): number {
  return Math.min(stage / image.width, stage / image.height)
}

/** De un logo entero con aire alrededor (para que no lo corte el círculo) a cuatro veces más cerca. */
export function scaleRange(image: ImageSize, stage: number): { min: number; max: number } {
  return { min: containScale(image, stage) * 0.6, max: coverScale(image, stage) * 4 }
}

const between = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** Adentro de lo posible: ni más cerca ni más lejos que el rango, y sin que la imagen se escape del cuadrado. */
export function clampPlacement(
  placement: PhotoPlacement,
  image: ImageSize,
  stage: number,
): PhotoPlacement {
  const range = scaleRange(image, stage)
  const scale = between(placement.scale, range.min, range.max)
  const limit = (side: number) => Math.abs(side * scale - stage) / 2
  const limitX = limit(image.width)
  const limitY = limit(image.height)
  return {
    scale,
    x: between(placement.x, -limitX, limitX),
    y: between(placement.y, -limitY, limitY),
  }
}

/** Una foto arranca tapando el cuadrado; un logo, entero y con aire. */
export function startPlacement(image: ImageSize, stage: number, isLogo: boolean): PhotoPlacement {
  const scale = isLogo ? containScale(image, stage) * 0.72 : coverScale(image, stage)
  return clampPlacement({ scale, x: 0, y: 0 }, image, stage)
}

/** Acercar o alejar sin que se mueva el punto que se está mirando (el centro del cuadrado). */
export function zoomTo(
  placement: PhotoPlacement,
  scale: number,
  image: ImageSize,
  stage: number,
): PhotoPlacement {
  const range = scaleRange(image, stage)
  const next = between(scale, range.min, range.max)
  const ratio = next / placement.scale
  return clampPlacement(
    { scale: next, x: placement.x * ratio, y: placement.y * ratio },
    image,
    stage,
  )
}

/** ¿Queda fondo a la vista? Entonces importa de qué color es. */
export function showsBackground(
  placement: PhotoPlacement,
  image: ImageSize,
  stage: number,
): boolean {
  // Medio punto de margen: los decimales no son un borde.
  return image.width * placement.scale < stage - 0.5 || image.height * placement.scale < stage - 0.5
}

/** Dónde dibujar la imagen en la foto final (`PHOTO_SIZE` de lado). */
export function outputRect(
  placement: PhotoPlacement,
  image: ImageSize,
  stage: number,
): { x: number; y: number; width: number; height: number } {
  const factor = PHOTO_SIZE / stage
  const width = image.width * placement.scale
  const height = image.height * placement.scale
  return {
    x: (stage / 2 + placement.x - width / 2) * factor,
    y: (stage / 2 + placement.y - height / 2) * factor,
    width: width * factor,
    height: height * factor,
  }
}

// ─── Lo que se sube ──────────────────────────────────────────────────────────

export type PhotoInfo = { type: 'image/jpeg' | 'image/png'; width: number; height: number }

/**
 * Qué es de verdad el archivo, leyendo sus primeros bytes: el nombre y el tipo los pone quien lo manda. `null` si no es un
 * JPEG ni un PNG entero.
 */
export function inspectPhoto(bytes: Uint8Array): PhotoInfo | null {
  return inspectPng(bytes) ?? inspectJpeg(bytes)
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function inspectPng(bytes: Uint8Array): PhotoInfo | null {
  if (bytes.length < 24 || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  return width > 0 && height > 0 ? { type: 'image/png', width, height } : null
}

/** Las marcas de un JPEG que dicen el tamaño (SOF0–SOF15, sin las tres que son otra cosa). */
const isFrameMarker = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

function inspectJpeg(bytes: Uint8Array): PhotoInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1] ?? 0
    // Relleno y marcas sueltas: no llevan largo.
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    // Empezó la imagen (o terminó el archivo) sin decir el tamaño: está rota.
    if (marker === 0xda || marker === 0xd9) return null
    if (isFrameMarker(marker)) {
      const height = view.getUint16(offset + 5)
      const width = view.getUint16(offset + 7)
      return width > 0 && height > 0 ? { type: 'image/jpeg', width, height } : null
    }
    const length = view.getUint16(offset + 2)
    if (length < 2) return null
    offset += 2 + length
  }
  return null
}

/** Lo que tiene mal la foto, o `null`. El recorte siempre la manda bien: esto es para lo que llegue de otro lado. */
export function photoProblem(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return 'La foto llegó vacía. Elegila de nuevo.'
  if (bytes.length > PHOTO_MAX_BYTES) return 'La foto pesa demasiado. Elegí otra.'
  const info = inspectPhoto(bytes)
  if (!info) return 'Tiene que ser una foto JPG o PNG.'
  if (Math.abs(info.width - info.height) > 1) return 'La foto tiene que ser cuadrada.'
  if (info.width < PHOTO_MIN_SIZE) {
    return `La foto es muy chica: tiene que tener al menos ${PHOTO_MIN_SIZE} píxeles de lado.`
  }
  return null
}
