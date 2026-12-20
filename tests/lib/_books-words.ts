/**
 * Las palabras de los libros, para comprobar que no se leen en un bar sin contabilidad (interruptor `books`). Es una
 * lista corta a propósito: lo que una persona que carga una compra no tiene por qué saber.
 */
export const BOOK_WORDS =
  /\b[Aa]sientos?\b|\b[Ll]ibros?\b|[Ss]umas y saldos|\bMayor\b|\bDebe\b|\bHaber\b|[Ii]mputa|[Rr]eimput|[Dd]eveng|[Pp]lan de cuentas|[Cc]rédito fiscal|[Dd]ébito fiscal|[Pp]osición de IVA/

/** En una pantalla de carga, además, nadie espera a la contadora (en la guía sí: los recibos los sigue llevando ella). */
const ON_SCREEN = new RegExp(`${BOOK_WORDS.source}|contadora`, 'g')

/** Lo que se lee en un HTML: sin etiquetas, con espacios comunes. */
export function readable(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replaceAll(String.fromCharCode(160), ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Cada palabra que sobra, con un poco de lo que la rodea para encontrarla. Vacío = la pantalla está limpia. */
export function bookWordsIn(html: string): string[] {
  const text = readable(html)
  return [...text.matchAll(ON_SCREEN)].map((match) =>
    text.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40),
  )
}
