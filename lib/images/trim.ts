'use client'

/**
 * Sacarle a un afiche el margen vacío.
 *
 * Los afiches de HUB se subieron con un marco transparente alrededor, para que el recorte que hacía el sistema no se comiera
 * el título (lib/images/supabase-loader.ts, arreglado el 04/12/2026). Sin ese recorte, el marco deja el afiche chiquito en el
 * medio. Al subirlo se le saca solo: lo que se ve en la cartelera es el afiche, de borde a borde.
 *
 * Solo transparencia: un fondo blanco o negro puede ser parte del afiche.
 */

export type ContentBox = { x: number; y: number; width: number; height: number }

/** Alfa hasta acá es «nada»: los bordes suavizados de un PNG dejan valores chiquitos. */
const EMPTY_ALPHA = 8

/**
 * El rectángulo con contenido de una imagen RGBA, o null si es toda transparente. Puro: recorre desde los bordes hacia
 * adentro y frena apenas encuentra algo, así una foto sin transparencia sale en la primera fila.
 */
export function contentBox(
  data: ArrayLike<number>,
  width: number,
  height: number,
): ContentBox | null {
  const filled = (x: number, y: number) => Number(data[(y * width + x) * 4 + 3]) > EMPTY_ALPHA
  const rowFilled = (y: number, from: number, to: number) => {
    for (let x = from; x < to; x += 1) if (filled(x, y)) return true
    return false
  }
  const columnFilled = (x: number, from: number, to: number) => {
    for (let y = from; y < to; y += 1) if (filled(x, y)) return true
    return false
  }
  let top = 0
  while (top < height && !rowFilled(top, 0, width)) top += 1
  if (top === height) return null
  let bottom = height
  while (bottom > top && !rowFilled(bottom - 1, 0, width)) bottom -= 1
  let left = 0
  while (left < width && !columnFilled(left, top, bottom)) left += 1
  let right = width
  while (right > left && !columnFilled(right - 1, top, bottom)) right -= 1
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Vale la pena recortar: el margen es de verdad un margen, no un borde suavizado. */
export function worthTrimming(box: ContentBox, width: number, height: number): boolean {
  return box.width < width * 0.98 || box.height < height * 0.98
}

/** El mismo archivo sin su margen transparente. Si no tiene, o el navegador no puede, vuelve el de antes. */
export async function trimTransparentMargins(file: File): Promise<File> {
  // Un JPG no tiene transparencia y un GIF perdería la animación.
  if (!/^image\/(?:png|webp|avif)$/.test(file.type)) return file
  try {
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return file
    context.drawImage(bitmap, 0, 0)
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)
    const box = contentBox(data, bitmap.width, bitmap.height)
    if (!box || !worthTrimming(box, bitmap.width, bitmap.height)) {
      bitmap.close()
      return file
    }
    const trimmed = document.createElement('canvas')
    trimmed.width = box.width
    trimmed.height = box.height
    trimmed
      .getContext('2d')
      ?.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
    bitmap.close()
    const blob = await new Promise<Blob | null>((resolve) => {
      trimmed.toBlob(resolve, 'image/webp', 0.92)
    })
    // Safari viejo devuelve PNG si no sabe WebP: sirve igual, que la subida lo comprime.
    return blob ? new File([blob], file.name, { type: blob.type }) : file
  } catch {
    return file
  }
}
