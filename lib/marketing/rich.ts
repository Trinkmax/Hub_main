/**
 * Un mensaje de una tarea: texto con etiquetas (@) e imágenes adentro. Viaja como una lista de
 * partes (`marketing_task_updates.rich`) y, al lado, como texto plano (`body`): el plano es el que
 * leen Tex, los avisos y la búsqueda. Puro: lo usan el editor, la acción y los tests.
 */

import { normalizeText, type TeamMember } from './board'

/** Texto, una etiqueta (una persona, `*task` o `*all`) o una imagen (el id de su archivo). */
export type RichSegment = { x: string } | { m: string } | { i: string }

export const MENTION_TASK = '*task'
export const MENTION_ALL = '*all'

export const MENTION_TASK_LABEL = 'Todos en la tarea'
export const MENTION_ALL_LABEL = 'Todo el equipo'

/** Lo más largo que puede ser un mensaje (en texto plano). */
export const MESSAGE_MAX = 10_000

export function mentionLabel(mention: string, nameOf: (id: string) => string): string {
  if (mention === MENTION_TASK) return MENTION_TASK_LABEL
  if (mention === MENTION_ALL) return MENTION_ALL_LABEL
  return nameOf(mention)
}

/** Junta el texto pegado, saca lo vacío y los blancos de las puntas. */
export function tidyRich(segments: readonly RichSegment[]): RichSegment[] {
  const merged: RichSegment[] = []
  for (const segment of segments) {
    if (!('x' in segment)) {
      merged.push(segment)
      continue
    }
    // Los espacios de ancho cero son del editor (para poder pararse al lado de una imagen).
    const text = segment.x.replace(/\u200B/g, '').replace(/\u00A0/g, ' ')
    if (text.length === 0) continue
    const last = merged[merged.length - 1]
    if (last && 'x' in last) merged[merged.length - 1] = { x: last.x + text }
    else merged.push({ x: text })
  }
  const first = merged[0]
  if (first && 'x' in first) merged[0] = { x: first.x.trimStart() }
  const end = merged.length - 1
  const last = merged[end]
  if (last && 'x' in last) merged[end] = { x: last.x.trimEnd() }
  return merged.filter((segment) => !('x' in segment) || segment.x.length > 0)
}

/** El mensaje en texto plano: las etiquetas con su nombre y sin las imágenes. */
export function richToText(
  segments: readonly RichSegment[],
  nameOf: (id: string) => string,
): string {
  return segments
    .map((segment) => {
      if ('x' in segment) return segment.x
      if ('m' in segment) return `@${mentionLabel(segment.m, nameOf)}`
      return '\n'
    })
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Un mensaje guardado, como partes: los de antes (o de Tex) son solo texto. */
export function richOf(message: {
  body: string
  rich: readonly RichSegment[] | null
}): RichSegment[] {
  if (message.rich && message.rich.length > 0) return [...message.rich]
  return message.body ? [{ x: message.body }] : []
}

/** Lo que hay en la base puede ser cualquier cosa: se queda con las partes que se entienden. */
export function parseRich(value: unknown): RichSegment[] | null {
  if (!Array.isArray(value)) return null
  return value.flatMap((item): RichSegment[] => {
    if (typeof item !== 'object' || item === null) return []
    const { x, m, i } = item as { x?: unknown; m?: unknown; i?: unknown }
    if (typeof x === 'string') return [{ x }]
    if (typeof m === 'string') return [{ m }]
    if (typeof i === 'string') return [{ i }]
    return []
  })
}

// ──────────────────────────────────────────────
// Cómo se dibuja
// ──────────────────────────────────────────────

export type MessageBlock =
  | { kind: 'text'; segments: Array<{ x: string } | { m: string }> }
  | { kind: 'image'; id: string }

/** Párrafos e imágenes, en orden. Un bloque de puros blancos entre dos imágenes no se dibuja. */
export function messageBlocks(segments: readonly RichSegment[]): MessageBlock[] {
  const blocks: MessageBlock[] = []
  let text: Array<{ x: string } | { m: string }> = []
  const flush = () => {
    const tidy = tidyRich(text).filter(
      (part): part is { x: string } | { m: string } => !('i' in part),
    )
    if (tidy.length > 0) blocks.push({ kind: 'text', segments: tidy })
    text = []
  }
  for (const segment of segments) {
    if ('i' in segment) {
      flush()
      blocks.push({ kind: 'image', id: segment.i })
    } else {
      text.push(segment)
    }
  }
  flush()
  return blocks
}

export type TextPiece = { text: string; href?: string }

/** Corta un texto en pedazos comunes y links. El punto o el paréntesis del final no es del link. */
export function linkify(text: string): TextPiece[] {
  return text.split(/(https?:\/\/[^\s<>"']+)/g).flatMap((piece, index): TextPiece[] => {
    if (index % 2 === 0) return piece ? [{ text: piece }] : []
    const tail = piece.match(/[.,;:!?)\]]*$/)?.[0] ?? ''
    const url = tail ? piece.slice(0, piece.length - tail.length) : piece
    return [{ text: url, href: url }, ...(tail ? [{ text: tail }] : [])]
  })
}

// ──────────────────────────────────────────────
// Etiquetar
// ──────────────────────────────────────────────

/** Lo que se viene escribiendo después de la @ (`''` recién tocada), o `null` si no hay ninguna. */
export function mentionQuery(textBeforeCaret: string): string | null {
  return textBeforeCaret.match(/(?:^|[\s\u200B(])@([\p{L}\d]*)$/u)?.[1] ?? null
}

export type MentionOption = { id: string; label: string }

/** A quién se puede etiquetar: por cómo empieza cualquiera de sus nombres, sin tildes. */
export function mentionOptions(
  team: ReadonlyArray<Pick<TeamMember, 'id' | 'name'>>,
  me: string,
  query: string,
): MentionOption[] {
  const needle = normalizeText(query)
  return [
    ...team.filter((member) => member.id !== me).map(({ id, name }) => ({ id, label: name })),
    { id: MENTION_TASK, label: MENTION_TASK_LABEL },
    { id: MENTION_ALL, label: MENTION_ALL_LABEL },
  ].filter((option) =>
    normalizeText(option.label)
      .split(/\s+/)
      .some((word) => word.startsWith(needle)),
  )
}
