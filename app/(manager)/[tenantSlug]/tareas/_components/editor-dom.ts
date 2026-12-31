'use client'

import { type RichSegment, tidyRich } from '@/lib/marketing/rich'

/**
 * El campo donde se escribe un mensaje: texto con etiquetas e imágenes en el medio. Un
 * `contenteditable` que maneja el navegador y no React; acá está todo lo que se le hace al DOM.
 */

export type EditorImage = { id: string; name: string; src: string }

/** Ancho cero: deja pararse antes y después de una imagen. */
const ZERO = '\u200B'
const NBSP = '\u00A0'

function chipNode(mention: string, label: string): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'at'
  chip.contentEditable = 'false'
  chip.dataset.mention = mention
  chip.textContent = `@${label}`
  return chip
}

function imageNode(image: EditorImage): HTMLElement {
  const box = document.createElement('span')
  box.className = 'pi'
  box.contentEditable = 'false'
  box.dataset.image = image.id
  const picture = document.createElement('img')
  picture.src = image.src
  picture.alt = image.name
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.dataset.remove = ''
  remove.textContent = 'Quitar'
  box.append(picture, remove)
  return box
}

export function fillEditor(
  editor: HTMLElement,
  segments: readonly RichSegment[],
  labelOf: (mention: string) => string,
  imageOf: (id: string) => EditorImage | undefined,
): void {
  editor.replaceChildren(
    ...segments.flatMap((segment): Array<Node | string> => {
      if ('x' in segment) return [segment.x]
      if ('m' in segment) return [chipNode(segment.m, labelOf(segment.m))]
      const image = imageOf(segment.i)
      return image ? [ZERO, imageNode(image), ZERO] : []
    }),
  )
}

/** Lo escrito, como partes. Cada navegador arma los renglones a su manera: <br>, <div> o \n. */
export function readEditor(editor: HTMLElement): RichSegment[] {
  const parts: RichSegment[] = []
  const add = (text: string) => {
    const clean = text.replaceAll(ZERO, '').replaceAll(NBSP, ' ')
    if (clean) parts.push({ x: clean })
  }
  const breakLine = () => {
    const last = parts[parts.length - 1]
    if (last && !('i' in last) && !('x' in last && last.x.endsWith('\n'))) add('\n')
  }
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        add(child.data)
        continue
      }
      if (!(child instanceof HTMLElement)) continue
      const { mention, image } = child.dataset
      if (mention) parts.push({ m: mention })
      else if (image) parts.push({ i: image })
      else if (child.tagName === 'BR') {
        // Un <br> solo adentro de su renglón es el renglón vacío: ya lo cuenta el <div>.
        if (node === editor || node.childNodes.length > 1) add('\n')
      } else if (child.tagName === 'DIV' || child.tagName === 'P') {
        breakLine()
        const before = parts.length
        walk(child)
        if (parts.length === before) add('\n')
      } else walk(child)
    }
  }
  walk(editor)
  return tidyRich(parts)
}

/** Dónde está el cursor; si nunca estuvo adentro, al final. */
export function caretOf(editor: HTMLElement, saved: Range | null): Range {
  if (saved && editor.contains(saved.startContainer)) return saved.cloneRange()
  const end = document.createRange()
  end.selectNodeContents(editor)
  end.collapse(false)
  return end
}

export function placeCaret(editor: HTMLElement, range: Range): void {
  editor.focus({ preventScroll: true })
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function caretAfter(node: Text): Range {
  const range = document.createRange()
  range.setStart(node, node.length)
  range.collapse(true)
  return range
}

export function insertImage(editor: HTMLElement, at: Range, image: EditorImage): void {
  at.deleteContents()
  const node = imageNode(image)
  const after = document.createTextNode(ZERO)
  at.insertNode(after)
  at.insertNode(node)
  const previous = node.previousSibling
  if (!previous || (previous instanceof HTMLElement && previous.dataset.image)) node.before(ZERO)
  placeCaret(editor, caretAfter(after))
  node.querySelector('img')?.addEventListener('load', () => {
    node.scrollIntoView({ block: 'nearest' })
  })
}

/** Cambia el «@por» que se venía escribiendo por la etiqueta. */
export function insertMention(
  editor: HTMLElement,
  typed: Range,
  mention: string,
  label: string,
): void {
  typed.deleteContents()
  const after = document.createTextNode(NBSP)
  typed.insertNode(after)
  typed.insertNode(chipNode(mention, label))
  placeCaret(editor, caretAfter(after))
}

/** Escribe como si se tipeara: así ⌘Z lo deshace. */
export function typeText(text: string): void {
  // Está marcado como viejo, pero no hay otra forma que respete el deshacer del navegador.
  document.execCommand('insertText', false, text)
}

/** El renglón hasta el cursor, si el cursor está adentro de un texto del editor. */
export function textBeforeCaret(
  editor: HTMLElement,
): { node: Text; offset: number; text: string } | null {
  const selection = window.getSelection()
  const node = selection?.anchorNode
  if (!selection?.isCollapsed || !(node instanceof Text) || !editor.contains(node)) return null
  const offset = selection.anchorOffset
  return { node, offset, text: node.data.slice(0, offset) }
}

/** El lugar del editor que está abajo del puntero (para soltar una foto ahí). */
export function caretAtPoint(editor: HTMLElement, x: number, y: number): Range | null {
  let range: Range | null = null
  if (typeof document.caretPositionFromPoint === 'function') {
    const position = document.caretPositionFromPoint(x, y)
    if (position) {
      range = document.createRange()
      range.setStart(position.offsetNode, position.offset)
    }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    range = document.caretRangeFromPoint(x, y)
  }
  if (!range || !editor.contains(range.startContainer)) return null
  const { startContainer } = range
  const element = startContainer instanceof Element ? startContainer : startContainer.parentElement
  return element?.closest('.pi, .at') ? null : range
}
