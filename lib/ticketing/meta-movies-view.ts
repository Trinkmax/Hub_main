/**
 * «Cada película, su conversión» (Marketing › Píxel, 15/12/2026). Pedido de Nacho Badra (14/12): «el evento de compra de
 * Coraline, el de los Simpsons, el de Ratatouille: le digo a Meta, hacemos una campaña de compra de Ratatouille, y que me tome
 * la conversión cuando alguien efectivamente compre».
 *
 * Cada compra le llega a Meta como «Compra» con la dirección de su película (lib/ticketing/meta-conversions.ts). En Meta, una
 * conversión personalizada con «URL contiene /entradas/<bar>/<película>» separa las de esa película, y se puede armar antes de
 * la primera venta. Esto arma la lista: la dirección de cada una y cuántas de sus compras del período le llegaron a Meta.
 * Puro.
 */

export type MetaMovieExperience = {
  id: string
  slug: string
  title: string
  published: boolean
  sortOrder: number
  posterUrl: string | null
  accent: string | null
}

/** Una compra aprobada del período. */
export type MetaMovieOrder = {
  experienceId: string | null
  paidAt: string
  /** Cuándo le llegó a Meta desde el servidor; null = todavía no. */
  metaAt: string | null
  /**
   * Si todavía puede salir: tiene con qué reconocerla (`canSendPurchase`) y está dentro de las 48 horas en que se reintenta.
   * Lo calcula quien lee la base, para que esto no vea la IP ni el navegador de nadie.
   */
  retryable: boolean
}

export type MetaMovieRow = {
  id: string
  slug: string
  title: string
  posterUrl: string | null
  accent: string | null
  /** Lo que va en Meta: «URL contiene …». */
  rule: string
  /** Las compras aprobadas del período. */
  orders: number
  /** Las que le llegaron a Meta desde el servidor. */
  sent: number
  /** Las que no se le mandaron porque se pagaron sin el token puesto. */
  early: number
  /** Las que, con el token puesto, todavía no le llegaron: salen en minutos, o Meta las está rechazando. */
  waiting: number
  /** Las que, con el token puesto, ya no van a salir: pasaron las 48 horas, o no hay con qué reconocerlas. */
  missed: number
  /** Las otras películas cuya dirección también agarra esta regla («/entradas/hub/shrek» agarra «…/shrek-2»). */
  clashes: Array<{ title: string; rule: string }>
}

type Tally = Pick<MetaMovieRow, 'orders' | 'sent' | 'early' | 'waiting' | 'missed'>

export type MetaMoviesView = Tally & { rows: MetaMovieRow[] }

/** Lo que se pega en la regla de la conversión de una película: igual en el navegador y en el servidor. */
export function movieRule(tenantSlug: string, slug: string): string {
  return `/entradas/${tenantSlug}/${slug}`
}

export function buildMetaMovies(input: {
  tenantSlug: string
  experiences: MetaMovieExperience[]
  orders: MetaMovieOrder[]
  /** Cuándo se conectó el token. null = no está. */
  connectedAt: string | null
}): MetaMoviesView {
  const connected = input.connectedAt ? Date.parse(input.connectedAt) : Number.NaN
  const empty = (): Tally => ({ orders: 0, sent: 0, early: 0, waiting: 0, missed: 0 })
  const tally = new Map<string, Tally>()
  for (const order of input.orders) {
    if (!order.experienceId) continue
    const row = tally.get(order.experienceId) ?? empty()
    row.orders += 1
    if (order.metaAt) row.sent += 1
    // Sin token, o pagada antes de ponerlo: no se le mandó (y pasadas 48 horas ya no se le manda).
    else if (!Number.isFinite(connected) || Date.parse(order.paidAt) < connected) row.early += 1
    else if (order.retryable) row.waiting += 1
    else row.missed += 1
    tally.set(order.experienceId, row)
  }

  const rows = input.experiences
    // Las que se pueden comprar, y las que vendieron en el período aunque ya no estén publicadas.
    .filter((experience) => experience.published || tally.has(experience.id))
    .map((experience) => {
      const counts = tally.get(experience.id) ?? empty()
      return {
        id: experience.id,
        slug: experience.slug,
        title: experience.title,
        posterUrl: experience.posterUrl,
        accent: experience.accent,
        rule: movieRule(input.tenantSlug, experience.slug),
        ...counts,
        clashes: [] as MetaMovieRow['clashes'],
        sortOrder: experience.sortOrder,
      }
    })
    // Primero las que más venden: son las que tienen campaña. Después, el orden de la cartelera.
    .sort(
      (a, b) =>
        b.orders - a.orders ||
        a.sortOrder - b.sortOrder ||
        a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }),
    )
    .map(({ sortOrder: _sortOrder, ...row }) => row)

  // «URL contiene» es por pedazo de texto: la regla de una película agarra también a la que la empieza igual y sigue.
  for (const row of rows) {
    row.clashes = rows
      .filter((other) => other.id !== row.id && other.rule.startsWith(row.rule))
      .map((other) => ({ title: other.title, rule: other.rule }))
  }

  const sum = (key: keyof Tally) => rows.reduce((total, row) => total + row[key], 0)
  return {
    rows,
    orders: sum('orders'),
    sent: sum('sent'),
    early: sum('early'),
    waiting: sum('waiting'),
    missed: sum('missed'),
  }
}

/**
 * La línea de Meta de una película: cuántas le llegaron y por qué faltan las que faltan. Sin token, nada (`null`): eso lo dice
 * una vez el panel, no cada película. Puro.
 */
export function metaLine(
  row: Tally,
  server: 'off' | 'on' | 'error',
): { tone: 'ok' | 'muted' | 'warn'; text: string } | null {
  if (row.orders === 0) return { tone: 'muted', text: 'Todavía sin compras' }
  if (server === 'off') return null
  if (row.sent === row.orders) {
    return {
      tone: 'ok',
      text: row.orders === 1 ? 'Meta la recibió' : `Meta recibió las ${row.orders}`,
    }
  }
  const parts = [`Meta recibió ${row.sent} de ${row.orders}`]
  if (row.waiting > 0) {
    const one = row.waiting === 1
    parts.push(
      server === 'error'
        ? one
          ? 'una espera que se arregle el token'
          : `${row.waiting} esperan que se arregle el token`
        : one
          ? 'una sale en minutos'
          : `${row.waiting} salen en minutos`,
    )
  }
  if (row.missed > 0) {
    parts.push(row.missed === 1 ? 'una no le llegó' : `${row.missed} no le llegaron`)
  }
  if (row.early > 0) {
    parts.push(
      row.early === 1 ? 'una es de antes del token' : `${row.early} son de antes del token`,
    )
  }
  return { tone: server === 'error' && row.waiting > 0 ? 'warn' : 'muted', text: parts.join(' · ') }
}
