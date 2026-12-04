// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tutorial, TutorialsData, TutorialsManage } from '@/lib/tutorials/types'

/**
 * Tutoriales en el primer paint (SSR): lo primero que ve un mozo es cuántos le faltan y el que sigue; el link que se manda
 * abre derecho ese video; y lo de cargar, ordenar y ver quién falta le aparece solo a un dueño.
 */

const url = vi.hoisted(() => ({ search: '', pathname: '/hub/tutoriales' }))

vi.mock('next/navigation', () => ({
  usePathname: () => url.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(url.search),
}))
vi.mock('@/lib/tutorials/actions', () => ({
  deleteTutorial: vi.fn(),
  lookupTutorialVideo: vi.fn(),
  markTutorialSeen: vi.fn(async () => ({ ok: true })),
  reorderTutorials: vi.fn(),
  saveTutorial: vi.fn(),
  setTutorialPublished: vi.fn(),
}))

const { TutorialsGallery } = await import('@/components/tutorials/tutorials-gallery')
const { TutorialsBoard } = await import('@/components/tutorials/tutorials-board')

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const MOZO = 'r-mozo'
const COBRAR = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const PEDIR = '0f8fad5b-d9cb-469f-a165-70867728950e'
const RESERVAR = '11111111-1111-4111-8111-111111111111'

const tutorial = (id: string, title: string, over: Partial<Tutorial> = {}): Tutorial => ({
  id,
  title,
  description: null,
  videoId: 'dQw4w9WgXcQ',
  vertical: false,
  section: 'salon',
  forEveryone: true,
  roleIds: [],
  position: 1,
  published: true,
  createdAt: '2026-12-04T12:00:00Z',
  ...over,
})

const LIST = [
  tutorial(PEDIR, 'Cómo tomar un pedido'),
  tutorial(COBRAR, 'Cómo cobrar una mesa', { position: 2, forEveryone: false, roleIds: [MOZO] }),
  tutorial(RESERVAR, 'Cómo cargar una reserva', {
    section: 'reservas',
    description: 'Desde la lista o desde el calendario.',
  }),
]
const seenAt = { openedAt: '2026-12-04T10:00:00Z', finishedAt: '2026-12-04T10:05:00Z' }

const data = (over: Partial<TutorialsData> = {}): TutorialsData => ({
  tutorials: LIST,
  seen: {},
  owner: false,
  manage: null,
  ...over,
})

const MANAGE: TutorialsManage = {
  roles: [{ id: MOZO, name: 'Mozo', color: '#3d6ea8' }],
  people: [
    { userId: 'nacho', name: 'Nacho', owner: true, roleIds: [] },
    { userId: 'joel', name: 'Joel', owner: false, roleIds: [MOZO] },
    { userId: 'flor', name: 'Flor', owner: false, roleIds: [] },
  ],
  views: [{ tutorialId: PEDIR, userId: 'joel', ...seenAt }],
  viewsOk: true,
}

const SHARE = 'https://hubbar.com.ar/hub/tutoriales'

const gallery = (over: Partial<TutorialsData> = {}, inSalon = false) =>
  renderToString(
    createElement(TutorialsGallery, { slug: 'hub', data: data(over), shareBase: SHARE, inSalon }),
  )
const board = (over: Partial<TutorialsData> = {}, manage = MANAGE) =>
  renderToString(
    createElement(TutorialsBoard, {
      slug: 'hub',
      data: data({ owner: true, manage, ...over }),
      manage,
      shareBase: SHARE,
    }),
  )

beforeEach(() => {
  url.search = ''
  url.pathname = '/hub/tutoriales'
})

describe('un mozo', () => {
  it('lo primero: cuántos le faltan, y el que sigue listo para ver', () => {
    const html = gallery({ seen: { [PEDIR]: seenAt } })
    expect(text(html)).toMatch(/Tutoriales Te faltan 2 de 3 Seguí con Cómo cobrar una mesa Ver /)
    expect(html).toContain(`href="/hub/tutoriales?v=${COBRAR}"`)
  })

  it('si todavía no vio ninguno, por dónde empezar', () => {
    expect(text(gallery())).toMatch(/Te faltan 3 Empezá por Cómo tomar un pedido/)
  })

  it('después todos, por tema, con la miniatura y cuáles ya vio', () => {
    const html = gallery({ seen: { [PEDIR]: seenAt } })
    const t = text(html)
    expect(t).toMatch(/Salón Cómo tomar un pedido Visto Cómo cobrar una mesa Te falta/)
    expect(t).toMatch(/Reservas Cómo cargar una reserva Te falta/)
    expect(html).toContain('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')
  })

  it('abrirlo no es verlo: sigue faltando', () => {
    expect(text(gallery({ seen: { [PEDIR]: { ...seenAt, finishedAt: null } } }))).toContain(
      'Te faltan 3',
    )
  })

  it('con todo visto lo dice, y los puede volver a mirar', () => {
    const t = text(gallery({ seen: { [PEDIR]: seenAt, [COBRAR]: seenAt, [RESERVAR]: seenAt } }))
    expect(t).toContain('Ya viste todos')
    expect(t).not.toContain('Te falta')
    expect(t).toContain('Cómo cobrar una mesa')
  })

  it('con uno solo, la tarjeta de arriba ya es la lista', () => {
    const t = text(gallery({ tutorials: LIST.slice(0, 1) }))
    expect(t).toContain('Te falta 1')
    expect(t.match(/Cómo tomar un pedido/g)).toHaveLength(1)
  })

  it('sin ninguno para su rol, no es un error', () => {
    expect(text(gallery({ tutorials: [] }))).toContain('Todavía no hay videos para vos')
  })

  it('nada de administrar', () => {
    const t = text(gallery())
    for (const owners of ['Agregar video', 'A la vista', 'Lo vio', 'Todos los']) {
      expect(t).not.toContain(owners)
    }
  })

  it('en el salón el título ya está en la barra de arriba', () => {
    url.pathname = '/hub/salon/tutoriales'
    const html = gallery({}, true)
    expect(html).not.toContain('<h1')
    expect(html).toContain(`href="/hub/salon/tutoriales?v=${PEDIR}"`)
  })
})

describe('el link que se manda abre derecho ese video', () => {
  beforeEach(() => {
    url.search = `v=${COBRAR}`
  })

  it('el video, su nombre, «Ya lo vi» y el que sigue', () => {
    const html = gallery({ seen: { [PEDIR]: seenAt } })
    const t = text(html)
    expect(html).toMatch(/<h1[^>]*>Cómo cobrar una mesa<\/h1>/)
    expect(t).toContain('Todos los tutoriales')
    expect(t).toContain('Ya lo vi')
    expect(t).toMatch(/Siguiente : Cómo cargar una reserva/)
    expect(t).toContain('Copiar link')
    // En el servidor todavía no se sabe el origen: va la miniatura, no el reproductor.
    expect(html).not.toContain('<iframe')
    expect(html).toContain('aspect-video')
  })

  it('ya visto, no pide verlo de nuevo', () => {
    const t = text(gallery({ seen: { [COBRAR]: seenAt } }))
    expect(t).not.toContain('Ya lo vi')
    expect(t).toContain('Visto')
  })

  it('los demás quedan a mano, y el abierto marcado', () => {
    const html = gallery()
    expect(html).toContain('aria-current="true"')
    expect(text(html)).toContain('Viendo')
    expect(text(html)).toMatch(/Reservas .*Cómo cargar una reserva/)
  })

  it('un Short se muestra parado', () => {
    const html = gallery({
      tutorials: [tutorial(COBRAR, 'Cómo cobrar una mesa', { vertical: true })],
    })
    expect(html).toContain('aspect-[9/16]')
  })

  it('en el salón, el nombre del video no compite con el título de la barra', () => {
    const html = gallery({}, true)
    expect(html).not.toContain('<h1')
    expect(html).toMatch(/<h2[^>]*>Cómo cobrar una mesa<\/h2>/)
  })

  it('uno que no es de los suyos: lo dice y muestra los suyos', () => {
    url.search = 'v=99999999-9999-4999-8999-999999999999'
    const t = text(gallery())
    expect(t).toContain('Ese video no está entre los tuyos')
    expect(t).toContain('Te faltan 3')
  })
})

describe('un dueño, en el panel', () => {
  it('cada uno con para quiénes es, quién lo vio y su interruptor', () => {
    const html = board()
    const t = text(html)
    expect(t).toContain('Agregar video')
    expect(t).toMatch(/Cómo tomar un pedido Para: Todos Lo vio 1 de 2/)
    expect(t).toMatch(/Cómo cobrar una mesa Para: Mozo Todavía nadie lo vio/)
    expect(html).toContain('aria-label="Cómo cobrar una mesa: a la vista"')
    expect(html).toContain('aria-label="Más de Cómo cobrar una mesa"')
  })

  it('se ordenan adentro de su tema: con uno solo no hay nada para mover', () => {
    const html = board()
    expect(html).toContain('aria-label="Mover Cómo tomar un pedido"')
    expect(html).toContain('aria-label="Mover Cómo cobrar una mesa"')
    expect(html).not.toContain('aria-label="Mover Cómo cargar una reserva"')
  })

  it('los suyos que le faltan, en una línea (no los de los mozos)', () => {
    expect(text(board())).toMatch(/A vos te faltan 2: Cómo tomar un pedido/)
    expect(text(board({ seen: { [PEDIR]: seenAt } }))).toMatch(
      /A vos te falta 1: Cómo cargar una reserva/,
    )
    expect(text(board({ seen: { [PEDIR]: seenAt, [RESERVAR]: seenAt } }))).not.toContain('A vos te')
  })

  it('uno apagado lo dice, y no cuenta quién lo vio', () => {
    const off = [tutorial(PEDIR, 'Cómo tomar un pedido', { published: false })]
    const t = text(board({ tutorials: off }))
    expect(t).toContain('Apagado')
    expect(t).not.toContain('Lo vio')
  })

  it('si no se pudo leer quién los vio, no dice «nadie»', () => {
    const t = text(board({}, { ...MANAGE, views: [], viewsOk: false }))
    expect(t).not.toContain('Todavía nadie lo vio')
    expect(t).toContain('Cómo tomar un pedido')
  })

  it('sin ninguno, explica en una línea cómo se hace', () => {
    const t = text(board({ tutorials: [] }))
    expect(t).toContain('Todavía no hay tutoriales')
    expect(t).toContain('Subí el video a YouTube como «No listado»')
    expect(t.match(/Agregar video/g)).toHaveLength(1)
  })

  it('mirando uno, además sabe para quiénes es y lo puede cambiar', () => {
    url.search = `v=${COBRAR}`
    const t = text(board())
    expect(t).toContain('Ya lo vi')
    expect(t).toMatch(/Para: Mozo Todavía nadie lo vio Cambiar/)
  })
})
