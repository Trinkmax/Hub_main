import { describe, expect, it } from 'vitest'
import {
  clampPlacement,
  containScale,
  coverScale,
  inspectPhoto,
  outputRect,
  PHOTO_MAX_BYTES,
  PHOTO_SIZE,
  photoProblem,
  scaleRange,
  showsBackground,
  startPlacement,
  zoomTo,
} from '@/lib/meta/profile-photo'

/** La foto del WhatsApp del bar: las cuentas del recorte y qué archivos pasan. */

const STAGE = 264
const landscape = { width: 4000, height: 3000 }
const logo = { width: 800, height: 200 }

describe('el recorte', () => {
  it('una foto arranca tapando el cuadrado; un logo, entero y con aire', () => {
    const photo = startPlacement(landscape, STAGE, false)
    expect(photo.scale).toBeCloseTo(coverScale(landscape, STAGE))
    expect(showsBackground(photo, landscape, STAGE)).toBe(false)

    const mark = startPlacement(logo, STAGE, true)
    expect(logo.width * mark.scale).toBeLessThan(STAGE)
    expect(showsBackground(mark, logo, STAGE)).toBe(true)
  })

  it('no se puede correr hasta dejar un hueco', () => {
    const start = startPlacement(landscape, STAGE, false)
    const moved = clampPlacement({ ...start, x: 9999, y: 9999 }, landscape, STAGE)
    // Sobra a los costados, y arriba y abajo está justa.
    expect(moved.x).toBeCloseTo((landscape.width * start.scale - STAGE) / 2)
    expect(moved.y).toBeCloseTo(0)
  })

  it('un logo chico se mueve, pero no se escapa del cuadrado', () => {
    const start = startPlacement(logo, STAGE, true)
    const moved = clampPlacement({ ...start, y: -9999 }, logo, STAGE)
    expect(moved.y).toBeCloseTo(-(STAGE - logo.height * start.scale) / 2)
  })

  it('acercar y alejar tienen un tope, y no mueven lo que se está mirando', () => {
    const range = scaleRange(landscape, STAGE)
    const start = startPlacement(landscape, STAGE, false)
    expect(zoomTo(start, 99, landscape, STAGE).scale).toBeCloseTo(range.max)
    expect(zoomTo(start, 0, landscape, STAGE).scale).toBeCloseTo(range.min)
    expect(range.min).toBeLessThan(containScale(landscape, STAGE))

    const off = { scale: start.scale * 2, x: 40, y: -20 }
    expect(zoomTo(off, start.scale * 4, landscape, STAGE)).toMatchObject({ x: 80, y: -40 })
  })

  it('la foto final es la misma que se ve, en 640', () => {
    const square = { width: 1000, height: 1000 }
    expect(outputRect(startPlacement(square, STAGE, false), square, STAGE)).toEqual({
      x: 0,
      y: 0,
      width: expect.closeTo(PHOTO_SIZE),
      height: expect.closeTo(PHOTO_SIZE),
    })
    // Corrida 10 puntos a la derecha en pantalla, corrida en la misma proporción.
    const rect = outputRect({ scale: 0.528, x: 10, y: 0 }, square, STAGE)
    expect(rect.x + rect.width / 2).toBeCloseTo(((STAGE / 2 + 10) * PHOTO_SIZE) / STAGE)
  })
})

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(64)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

/** Un JPEG mínimo: principio, una marca con datos (APP0), el tamaño (SOF) y el resto. */
function jpeg(width: number, height: number, frame = 0xc0): Uint8Array {
  const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0x11)]
  const sof = [0xff, frame, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3]
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array(40).fill(0)])
}

describe('qué archivo pasa', () => {
  it('reconoce un JPG y un PNG por lo que son, con su tamaño', () => {
    expect(inspectPhoto(jpeg(640, 640))).toEqual({ type: 'image/jpeg', width: 640, height: 640 })
    // Los progresivos (los de casi cualquier web) también.
    expect(inspectPhoto(jpeg(1200, 800, 0xc2))).toMatchObject({ width: 1200, height: 800 })
    expect(inspectPhoto(png(512, 512))).toEqual({ type: 'image/png', width: 512, height: 512 })
  })

  it('lo que no es una foto, no, diga lo que diga su nombre', () => {
    const text = new TextEncoder().encode('<svg onload="alert(1)"></svg>'.padEnd(80))
    const webp = new TextEncoder().encode('RIFF0000WEBPVP8 '.padEnd(80))
    for (const bytes of [text, webp, new Uint8Array([0xff, 0xd8]), new Uint8Array()]) {
      expect(inspectPhoto(bytes)).toBeNull()
    }
    // Un JPG cortado antes de decir el tamaño.
    expect(
      inspectPhoto(new Uint8Array([0xff, 0xd8, 0xff, 0xda, ...new Array(40).fill(0)])),
    ).toBeNull()
  })

  it('cuadrada, con un mínimo de tamaño y sin pasarse de peso', () => {
    expect(photoProblem(jpeg(640, 640))).toBeNull()
    expect(photoProblem(jpeg(640, 480))).toMatch(/cuadrada/)
    expect(photoProblem(png(100, 100))).toMatch(/muy chica/)
    expect(photoProblem(new Uint8Array())).toMatch(/vacía/)
    expect(photoProblem(new Uint8Array(PHOTO_MAX_BYTES + 1))).toMatch(/pesa demasiado/)
    expect(photoProblem(new Uint8Array(200))).toMatch(/JPG o PNG/)
  })

  it('lee bien aunque los bytes sean un pedazo de otro buffer', () => {
    const photo = jpeg(640, 640)
    const buffer = new Uint8Array(photo.length + 7)
    buffer.set(photo, 7)
    expect(inspectPhoto(buffer.subarray(7))).toMatchObject({ width: 640 })
  })
})
