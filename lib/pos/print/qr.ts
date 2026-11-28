/**
 * El código QR de un tique (el de ARCA en la factura) — PURO y testeado (`tests/lib/pos-invoice-ticket.test.ts`).
 *
 * Se dibuja como imagen de puntos (`GS v 0`), igual que el logo: sale igual en todas las térmicas (el QR
 * propio de cada impresora, `GS ( k`, no lo tienen todas las chinas). Lo usan los dos caminos: la comandera
 * por WiFi (`escpos.ts`) y la impresora de la compu (`html.ts`, como SVG).
 *
 * Tamaño: en la comandera, cada módulo son 3 puntos (0,375 mm en una térmica de 203 ppp): el QR de una
 * factura de ARCA (~300 letras, versión 13, 69 módulos) queda de unos 2,9 cm y pesa ~6,7 KB, la mitad que
 * con 4 puntos (la comandera de la barra no puede quedar trabada mandando imágenes). Se lee de una con
 * cualquier celular. En la compu (SVG) va de 3,2 cm.
 */
import QRCode from 'qrcode'
import type { Raster } from './escpos'

/** Los módulos de un QR: `size × size`, 1 = negro. */
export type QrMatrix = { size: number; data: Uint8Array }

/** Corrección M (15 %): la que usan las facturas de ARCA; aguanta un tique un poco gastado. */
export function qrMatrix(value: string): QrMatrix {
  const code = QRCode.create(value, { errorCorrectionLevel: 'M' })
  const size = code.modules.size
  const data = new Uint8Array(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) data[y * size + x] = code.modules.get(y, x) ? 1 : 0
  }
  return { size, data }
}

/** Puntos por módulo según el ancho que hay: 4 si entra, menos si no (nunca menos de 2). */
export function qrScale(size: number, maxDots: number, quiet = 4): number {
  return Math.max(2, Math.min(4, Math.floor(maxDots / (size + quiet * 2))))
}

/**
 * El QR como imagen de puntos para la cabeza térmica, con su margen blanco («zona de silencio», 4 módulos
 * por lado: sin él, muchos lectores no lo encuentran). El ancho queda en múltiplo de 8.
 */
export function qrRaster(value: string, maxDots: number): Raster {
  const matrix = qrMatrix(value)
  const quiet = 4
  const scale = qrScale(matrix.size, maxDots, quiet)
  const side = (matrix.size + quiet * 2) * scale
  const width = Math.ceil(side / 8) * 8
  const height = side
  const bytesPerRow = width / 8
  const data = new Uint8Array(bytesPerRow * height)
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (!matrix.data[y * matrix.size + x]) continue
      for (let dy = 0; dy < scale; dy++) {
        const row = (quiet + y) * scale + dy
        for (let dx = 0; dx < scale; dx++) {
          const col = (quiet + x) * scale + dx
          const index = row * bytesPerRow + (col >> 3)
          data[index] = (data[index] ?? 0) | (0x80 >> (col & 7))
        }
      }
    }
  }
  return { width, height, data }
}

/** El QR como SVG (para imprimir desde el navegador): un camino por fila, nítido a cualquier tamaño. */
export function qrSvg(value: string, sizeMm = 34): string {
  const matrix = qrMatrix(value)
  const quiet = 4
  const side = matrix.size + quiet * 2
  let path = ''
  for (let y = 0; y < matrix.size; y++) {
    let x = 0
    while (x < matrix.size) {
      if (!matrix.data[y * matrix.size + x]) {
        x++
        continue
      }
      const start = x
      while (x < matrix.size && matrix.data[y * matrix.size + x]) x++
      path += `M${start + quiet} ${y + quiet}h${x - start}v1h-${x - start}z`
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${sizeMm}mm" height="${sizeMm}mm" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}
