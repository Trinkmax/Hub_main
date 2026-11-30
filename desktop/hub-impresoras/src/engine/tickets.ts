/**
 * Los tiques propios del programa (no los de la cocina): el número para reconocer cada impresora y la
 * prueba. Y el logo del bar, pasado a puntos para la cabeza térmica.
 */
import { inflateSync } from 'node:zlib'
import { comandaDoc } from '@/lib/pos/print/comanda'
import { type PaperWidth, type PrintDoc, p } from '@/lib/pos/print/doc'
import type { Raster } from '@/lib/pos/print/escpos'
import { decodePng } from '@/lib/pos/print/png'
import { toRaster } from '@/lib/pos/print/raster'
import { sampleCard } from '@/lib/pos/print/sample'

/** «IMPRESORA 2» bien grande, con su dirección: para saber cuál es cuál al configurarlas. */
export function identifyDoc(number: number, address: string): PrintDoc {
  return {
    title: `Impresora ${number}`,
    lines: [
      { kind: 'logo' },
      p.banner('HUB Impresoras'),
      { kind: 'hero', caption: 'Impresora', text: String(number) },
      p.center(address, { size: 'lg', bold: true }),
      p.space(),
      p.center('Es la que tiene este número en la pantalla de HUB Impresoras.'),
      p.rule('solid'),
    ],
  }
}

/** Una comanda inventada con todo lo que puede traer una de verdad, y una línea con tildes. */
export function testDoc(
  printerName: string,
  context: { branch: string; timeZone: string },
): PrintDoc {
  const doc = comandaDoc(sampleCard(context.branch, new Date()), {
    branch: context.branch,
    timeZone: context.timeZone,
    stationLabel: printerName,
  })
  return {
    ...doc,
    title: `Prueba · ${printerName}`,
    lines: [
      ...doc.lines,
      p.center('Tique de prueba · HUB Impresoras', { size: 'sm', bold: true }),
      p.center('Tildes: á é í ó ú ñ Ñ ¿ ¡ «»', { size: 'sm' }),
    ],
  }
}

export type LogoSet = Record<PaperWidth, Raster | null>
export const NO_LOGO: LogoSet = { 80: null, 58: null }

/** La dirección completa del logo (en la base puede estar guardada relativa a la app). */
export function logoAddress(logoUrl: string | null, appUrl: string): string | null {
  if (!logoUrl) return null
  try {
    const url = new URL(logoUrl, appUrl)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

/** El logo del bar, en puntos para cada ancho de rollo. Sin logo (o si no es un PNG), sin logo. */
export async function loadLogo(
  logoUrl: string | null,
  appUrl: string,
): Promise<{ logo: LogoSet; dataUrl: string | null; problem: string | null }> {
  const address = logoAddress(logoUrl, appUrl)
  if (!address) return { logo: NO_LOGO, dataUrl: null, problem: null }
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(String(response.status))
    const bytes = new Uint8Array(await response.arrayBuffer())
    const image = decodePng(bytes, (data) => Uint8Array.from(inflateSync(data)))
    return {
      logo: { 80: toRaster(image, 256, 110), 58: toRaster(image, 200, 90) },
      // Para ver los tiques en la ventana (hasta 1 MB; más grande no hace falta).
      dataUrl:
        bytes.length <= 1024 * 1024
          ? `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
          : null,
      problem: null,
    }
  } catch {
    return {
      logo: NO_LOGO,
      dataUrl: null,
      problem: 'No pude leer el logo del bar (tiene que ser un PNG). Los tiques salen sin logo.',
    }
  }
}
