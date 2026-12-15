import { describe, expect, it } from 'vitest'
import {
  buildMetaMovies,
  type MetaMovieExperience,
  type MetaMovieOrder,
  metaLine,
  movieRule,
} from '@/lib/ticketing/meta-movies-view'

/**
 * «Cada película, su conversión» (Marketing › Píxel). Lo que se fija: cada película publicada aparece con la dirección que va
 * en la regla de Meta (también la que todavía no vendió, para armar su campaña antes); las que vendieron y ya no están
 * publicadas también; primero las que más venden; y la cuenta de lo que le llegó a Meta separa lo de antes del token de lo
 * que está en camino.
 */

const exp = (extra: Partial<MetaMovieExperience> & { id: string }): MetaMovieExperience => ({
  slug: extra.id,
  title: extra.id,
  published: true,
  sortOrder: 0,
  posterUrl: null,
  accent: null,
  ...extra,
})

const paid = (
  experienceId: string | null,
  paidAt: string,
  metaAt: string | null = null,
  retryable = true,
) => ({ experienceId, paidAt, metaAt, retryable }) satisfies MetaMovieOrder

const TOKEN_AT = '2026-12-15T12:00:00.000Z'

describe('buildMetaMovies', () => {
  it('cada película con su regla; primero las que más venden, después el orden de la cartelera', () => {
    const view = buildMetaMovies({
      tenantSlug: 'hub',
      connectedAt: TOKEN_AT,
      experiences: [
        exp({ id: 'shrek-2', sortOrder: 1 }),
        exp({ id: 'coraline', sortOrder: 2 }),
        exp({ id: 'los-simpsons', sortOrder: 0 }),
        exp({ id: 'borrador', published: false }),
        exp({ id: 'vieja', published: false, sortOrder: 9 }),
      ],
      orders: [
        paid('coraline', '2026-12-15T13:00:00Z', '2026-12-15T13:00:05Z'),
        paid('coraline', '2026-12-15T14:00:00Z', '2026-12-15T14:00:05Z'),
        paid('vieja', '2026-12-15T15:00:00Z', '2026-12-15T15:00:03Z'),
        paid(null, '2026-12-15T15:00:00Z'),
      ],
    })
    expect(view.rows.map((row) => row.slug)).toEqual([
      'coraline',
      'vieja',
      'los-simpsons',
      'shrek-2',
    ])
    expect(view.rows[0]).toMatchObject({ rule: '/entradas/hub/coraline', orders: 2, sent: 2 })
    // La que todavía no vendió está igual: se arma su conversión antes de la primera venta.
    expect(view.rows[2]).toMatchObject({ slug: 'los-simpsons', orders: 0, sent: 0 })
    expect(view).toMatchObject({ orders: 3, sent: 3, early: 0, waiting: 0, missed: 0 })
  })

  it('lo que no le llegó: de antes del token, en camino, o que ya no va a salir', () => {
    const view = buildMetaMovies({
      tenantSlug: 'hub',
      connectedAt: TOKEN_AT,
      experiences: [exp({ id: 'ratatouille' })],
      orders: [
        paid('ratatouille', '2026-12-14T21:00:00Z'),
        paid('ratatouille', '2026-12-15T11:59:59Z'),
        paid('ratatouille', '2026-12-15T12:30:00Z'),
        paid('ratatouille', '2026-12-15T12:40:00Z', '2026-12-15T12:40:02Z'),
        // Con el token puesto pero sin con qué reconocerla, o pasadas las 48 horas: no se reintenta.
        paid('ratatouille', '2026-12-15T12:50:00Z', null, false),
      ],
    })
    expect(view.rows[0]).toMatchObject({ orders: 5, sent: 1, early: 2, waiting: 1, missed: 1 })
    expect(view).toMatchObject({ early: 2, waiting: 1, missed: 1 })
  })

  it('una regla que es el principio de otra también la agarra: lo dice', () => {
    const view = buildMetaMovies({
      tenantSlug: 'hub',
      connectedAt: null,
      experiences: [
        exp({ id: 'shrek', title: 'Shrek' }),
        exp({ id: 'shrek-2', title: 'Shrek 2' }),
        exp({ id: 'coraline', title: 'Coraline' }),
      ],
      orders: [],
    })
    const clashes = Object.fromEntries(view.rows.map((row) => [row.slug, row.clashes]))
    expect(clashes).toEqual({
      shrek: [{ title: 'Shrek 2', rule: '/entradas/hub/shrek-2' }],
      'shrek-2': [],
      coraline: [],
    })
  })

  it('sin token, todo lo que no salió es «de antes del token»', () => {
    const view = buildMetaMovies({
      tenantSlug: 'hub',
      connectedAt: null,
      experiences: [exp({ id: 'ratatouille' })],
      orders: [paid('ratatouille', '2026-12-15T12:30:00Z')],
    })
    expect(view.rows[0]).toMatchObject({ orders: 1, sent: 0, early: 1, waiting: 0 })
  })

  it('la regla es la misma dirección que viaja en la compra', () => {
    expect(movieRule('hub', 'el-viaje-de-chihiro')).toBe('/entradas/hub/el-viaje-de-chihiro')
  })
})

describe('metaLine', () => {
  const row = (orders: number, sent: number, early = 0, waiting = 0) => ({
    orders,
    sent,
    early,
    waiting,
    missed: 0,
  })

  it('sin compras, sin token, todas', () => {
    expect(metaLine(row(0, 0), 'on')).toEqual({ tone: 'muted', text: 'Todavía sin compras' })
    // Sin token lo dice el panel una vez, no cada película.
    expect(metaLine(row(3, 0, 3), 'off')).toBeNull()
    expect(metaLine(row(0, 0), 'off')).toEqual({ tone: 'muted', text: 'Todavía sin compras' })
    expect(metaLine(row(1, 1), 'on')).toEqual({ tone: 'ok', text: 'Meta la recibió' })
    expect(metaLine(row(12, 12), 'on')).toEqual({ tone: 'ok', text: 'Meta recibió las 12' })
  })

  it('las que ya no van a salir lo dicen', () => {
    expect(metaLine({ ...row(10, 8, 0, 0), missed: 2 }, 'on')?.text).toBe(
      'Meta recibió 8 de 10 · 2 no le llegaron',
    )
  })

  it('las que faltan dicen por qué', () => {
    expect(metaLine(row(6, 2, 0, 4), 'error')?.text).toBe(
      'Meta recibió 2 de 6 · 4 esperan que se arregle el token',
    )
    expect(metaLine(row(14, 9, 4, 1), 'on')).toEqual({
      tone: 'muted',
      text: 'Meta recibió 9 de 14 · una sale en minutos · 4 son de antes del token',
    })
    expect(metaLine(row(5, 3, 1, 1), 'error')).toEqual({
      tone: 'warn',
      text: 'Meta recibió 3 de 5 · una espera que se arregle el token · una es de antes del token',
    })
  })
})
