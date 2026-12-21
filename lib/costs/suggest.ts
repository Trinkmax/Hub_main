import type { LineTarget } from './types'

/**
 * A qué insumo o preparación se parece el texto de un renglón («Mozzarella» → «Muzzarela»). Puro. Solo sugiere:
 * nunca vincula solo.
 */

const STOP = new Set([
  'de',
  'del',
  'la',
  'el',
  'los',
  'las',
  'en',
  'con',
  'y',
  'o',
  'a',
  'al',
  'para',
  'por',
  'sin',
  'x',
])

/** «Lactonesa clásica (B4)» → `lactonesa clasica`. La clave con la que se juntan los renglones que dicen lo mismo. */
export function labelKey(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stem(word: string): string {
  // Las letras dobles se escriben de cualquier manera («mozzarella», «muzzarela»): se comparan sin dobles.
  let w = word.replace(/(.)\1+/g, '$1')
  if (w.length > 4 && w.endsWith('es')) w = w.slice(0, -2)
  else if (w.length > 3 && w.endsWith('s')) w = w.slice(0, -1)
  return w
}

function tokens(label: string): string[] {
  return labelKey(label)
    .split(' ')
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem)
}

/** Letras de más o de menos entre dos palabras (hasta `max`; más que eso da `max + 1`). */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
      row.push(value)
      if (value < best) best = value
    }
    if (best > max) return max + 1
    prev = row
  }
  return prev[b.length] ?? max + 1
}

function sameWord(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length < 5 || b.length < 5) return false
  // Una letra de diferencia; dos en palabras largas («champiñones», «champignones»).
  const max = Math.min(a.length, b.length) >= 8 ? 2 : 1
  return distance(a, b, max) <= max || a.startsWith(b) || b.startsWith(a)
}

/** De 0 (nada que ver) a 1 (dicen lo mismo). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a)
  const tb = tokens(b)
  if (ta.length === 0 || tb.length === 0) return 0
  let hits = 0
  const used = new Set<number>()
  for (const word of ta) {
    const index = tb.findIndex((other, i) => !used.has(i) && sameWord(word, other))
    if (index >= 0) {
      used.add(index)
      hits += 1
    }
  }
  if (hits === 0) return 0
  // Cuánto de cada lado quedó explicado; que coincida la primera palabra (el sustantivo) pesa más.
  const coverage = (hits / ta.length + hits / tb.length) / 2
  const first = sameWord(ta[0] ?? '', tb[0] ?? '') ? 0.15 : 0
  return Math.min(1, coverage * 0.85 + first)
}

export type Candidate = { target: LineTarget; name: string }
export type Suggestion = Candidate & { score: number }

/** Los que más se parecen, del más parecido al menos. */
export function suggestTargets(
  label: string,
  candidates: ReadonlyArray<Candidate>,
  limit = 4,
  floor = 0.45,
): Suggestion[] {
  return candidates
    .map((c) => ({ ...c, score: similarity(label, c.name) }))
    .filter((c) => c.score >= floor)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'es'))
    .slice(0, limit)
}
