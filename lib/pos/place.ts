/**
 * Cómo se nombra una cuenta — PURO y testeado (`tests/lib/pos-place.test.ts`).
 *
 * Una mesa es «Mesa 12». Lo que no tiene mesa se llama por lo que es: una venta de mostrador es «Mostrador 205»,
 * con su número del día (arranca después de la última mesa del plano, así nunca se confunden). Está en un solo
 * lugar porque la misma cuenta se nombra en el mapa, la comanda, la cuenta, la cocina, la caja y el papel.
 */
export type SessionPlace = {
  table_label?: string | null
  kind?: string | null
  counter_number?: number | null
  alias?: string | null
}

const clean = (text: string | null | undefined): string | null => text?.trim() || null

/** ¿Es una venta de mostrador? Si al final se sentaron, pasó a ser una mesa común. */
export function isCounterSale(session: Pick<SessionPlace, 'table_label' | 'kind'>): boolean {
  return session.kind === 'quick' && !clean(session.table_label)
}

/** «Mesa 12», «Mostrador 205», «Delivery». */
export function placeTitle(session: Omit<SessionPlace, 'alias'>): string {
  const label = clean(session.table_label)
  if (label) return `Mesa ${label}`
  if (session.kind === 'quick') {
    return session.counter_number ? `Mostrador ${session.counter_number}` : 'Mostrador'
  }
  return session.kind === 'delivery' ? 'Delivery' : 'Sin mesa'
}

/** Con a nombre de quién está, si se sabe: «Mostrador 205 · Martín», «Mesa 12 · Sofi». */
export function placeWithName(session: SessionPlace): string {
  const name = clean(session.alias)
  return name ? `${placeTitle(session)} · ${name}` : placeTitle(session)
}

/**
 * El nombre solo, de una venta de mostrador que llega ya nombrada entera («Mostrador 205 · Martín»). Así se la manda
 * la base a las comanderas: los programas instalados titulan por el nombre lo que no tiene mesa.
 */
export function counterAlias(alias: string | null | undefined): string | null {
  const text = clean(alias)
  return text ? clean(text.replace(/^Mostrador(?: \d+)?(?: · |$)/, '')) : null
}

/** En las frases de la cuenta, una mesa es «la mesa» y lo del mostrador «la venta». */
export function placeNoun(session: Pick<SessionPlace, 'table_label' | 'kind'>): 'mesa' | 'venta' {
  return isCounterSale(session) ? 'venta' : 'mesa'
}

/**
 * En una lista del panel, donde la mesa llega por su número: «Mesa 12». Lo que no tiene mesa ya viene nombrado
 * («Mostrador 205», un alias).
 */
export function spotWords(label: string): string {
  return /^(?:Mostrador|Delivery)(?: |$)/.test(label) ? label : `Mesa ${label}`
}

/**
 * Las mesas y lo del mostrador, contadas aparte: «9 mesas abiertas», «2 ventas de mostrador», «9 mesas abiertas y 1
 * venta de mostrador». `one` y `many`: cómo se dice una mesa acá.
 */
export function tablesAndSales(tables: number, sales: number, one: string, many: string): string {
  const parts: string[] = []
  if (tables > 0 || sales === 0) parts.push(tables === 1 ? `1 ${one}` : `${tables} ${many}`)
  if (sales > 0) parts.push(sales === 1 ? '1 venta de mostrador' : `${sales} ventas de mostrador`)
  return parts.join(' y ')
}
