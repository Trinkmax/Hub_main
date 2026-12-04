import { describe, expect, it } from 'vitest'
import { contentBox, worthTrimming } from '@/lib/images/trim'

/** Una imagen RGBA a partir de un dibujo: «#» lleno, «.» transparente, «·» casi transparente (borde suavizado). */
function image(rows: string[]): { data: number[]; width: number; height: number } {
  const alpha: Record<string, number> = { '#': 255, '.': 0, '·': 5 }
  return {
    data: rows.flatMap((row) => [...row].flatMap((char) => [10, 20, 30, alpha[char] ?? 0])),
    width: [...(rows[0] ?? '')].length,
    height: rows.length,
  }
}
const box = (rows: string[]) => {
  const { data, width, height } = image(rows)
  return contentBox(data, width, height)
}

describe('contentBox', () => {
  it('el afiche sin su marco transparente', () => {
    expect(box(['......', '.###..', '.###..', '.###..', '......'])).toEqual({
      x: 1,
      y: 1,
      width: 3,
      height: 3,
    })
  })

  it('sin margen, la imagen entera', () => {
    expect(box(['##', '##'])).toEqual({ x: 0, y: 0, width: 2, height: 2 })
  })

  it('los agujeros de adentro no cuentan, y un borde suavizado no es contenido', () => {
    expect(box(['····', '·#.#', '·..·', '·#.#', '····'])).toEqual({
      x: 1,
      y: 1,
      width: 3,
      height: 3,
    })
  })

  it('un solo punto, y nada', () => {
    expect(box(['...', '..#'])).toEqual({ x: 2, y: 1, width: 1, height: 1 })
    expect(box(['...', '...'])).toBeNull()
  })
})

describe('worthTrimming', () => {
  it('los de HUB (12 % por lado) sí; un par de píxeles, no', () => {
    expect(worthTrimming({ x: 120, y: 181, width: 760, height: 1138 }, 1000, 1500)).toBe(true)
    expect(worthTrimming({ x: 3, y: 2, width: 994, height: 1496 }, 1000, 1500)).toBe(false)
  })
})
