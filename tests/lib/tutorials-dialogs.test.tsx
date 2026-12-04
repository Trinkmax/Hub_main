// @vitest-environment node
import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { seenReport } from '@/lib/tutorials/audience'
import type { Tutorial, TutorialPerson, TutorialView } from '@/lib/tutorials/types'

/**
 * Los dos diálogos del dueño: cargar (o cambiar) un video, y quién lo vio. Radix los dibuja en un portal, que en el servidor
 * no existe: acá van en línea para mirar lo que dicen.
 */

vi.mock('@/components/ui/dialog', () => {
  const inline = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Dialog: inline,
    DialogContent: inline,
    DialogDescription: inline,
    DialogFooter: inline,
    DialogHeader: inline,
    DialogTitle: inline,
  }
})
vi.mock('@/lib/tutorials/actions', () => ({ lookupTutorialVideo: vi.fn(), saveTutorial: vi.fn() }))

const { TutorialForm } = await import('@/components/tutorials/tutorial-form')
const { SeenDialog } = await import('@/components/tutorials/seen-dialog')

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')

const MOZO = 'r-mozo'
const COCINA = 'r-cocina'
const ROLES = [
  { id: MOZO, name: 'Mozo', color: '#3d6ea8' },
  { id: COCINA, name: 'Cocina', color: '#9a3f38' },
]
const VIDEO: Tutorial = {
  id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  title: 'Cómo cobrar una mesa',
  description: 'Con efectivo, tarjeta o partida.',
  videoId: 'dQw4w9WgXcQ',
  vertical: false,
  section: 'salon',
  forEveryone: false,
  roleIds: [MOZO],
  position: 1,
  published: true,
  createdAt: '2026-12-04T12:00:00Z',
}

const form = (tutorial: Tutorial | null) =>
  renderToString(
    createElement(TutorialForm, {
      slug: 'hub',
      tutorial,
      roles: ROLES,
      shareBase: 'https://hubbar.com.ar/hub/tutoriales',
      onClose: vi.fn(),
    }),
  )

/** Cuál de «Todos», «Algunos roles» y «Solo dueños» está elegido. */
const chosenAudience = (html: string) =>
  /<input type="radio"[^>]*\schecked=""[^>]*\svalue="(\w+)"/.exec(html)?.[1]

describe('cargar un video', () => {
  it('uno nuevo: explica cómo subirlo, para todos y a la vista', () => {
    const html = form(null)
    const t = text(html)
    expect(t).toContain('Agregar un tutorial')
    expect(t).toContain('Subí el video a YouTube como «No listado», copiá el link y pegalo acá.')
    expect(chosenAudience(html)).toBe('everyone')
    // Con «Todos» no se eligen roles.
    expect(t).not.toContain('Cocina')
    expect(html).not.toContain('i.ytimg.com')
  })

  it('cambiar uno: arranca con lo guardado, y el link escrito como siempre', () => {
    const html = form(VIDEO)
    const t = text(html)
    expect(t).toContain('Cambiar el tutorial')
    expect(html).toContain('value="https://www.youtube.com/watch?v=dQw4w9WgXcQ"')
    expect(html).toContain('value="Cómo cobrar una mesa"')
    expect(t).toContain('Con efectivo, tarjeta o partida.')
    expect(html).toContain('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')
    expect(chosenAudience(html)).toBe('roles')
    // Los roles, con el suyo prendido.
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Mozo/)
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?Cocina/)
    // Es el mismo video: no hay nada que volver a ver.
    expect(t).not.toContain('Es otro video')
  })

  it('uno sin roles es de los dueños', () => {
    const html = form({ ...VIDEO, roleIds: [] })
    expect(chosenAudience(html)).toBe('owners')
  })
})

describe('quién lo vio', () => {
  const person = (userId: string, name: string, over: Partial<TutorialPerson> = {}) => ({
    userId,
    name,
    owner: false,
    roleIds: [MOZO],
    ...over,
  })
  const people = [
    person('joel', 'Joel'),
    person('cande', 'Cande'),
    person('tomi', 'Tomi'),
    person('piojo', 'Piojo', { owner: true, roleIds: [] }),
  ]
  const view = (userId: string, finishedAt: string | null): TutorialView => ({
    tutorialId: VIDEO.id,
    userId,
    // Las 22:30 del 3 en Córdoba: la fecha es la del bar, no la de UTC.
    openedAt: '2026-12-04T01:30:00Z',
    finishedAt,
  })
  const dialog = (views: TutorialView[]) =>
    text(
      renderToString(
        createElement(SeenDialog, {
          tutorial: VIDEO,
          report: seenReport(VIDEO, { people, views }),
          shareUrl: `https://hubbar.com.ar/hub/tutoriales?v=${VIDEO.id}`,
          onClose: vi.fn(),
        }),
      ),
    )

  it('los que faltan primero, con el link a mano para mandárselo', () => {
    const t = dialog([view('joel', '2026-12-04T01:35:00Z'), view('cande', null)])
    expect(t).toMatch(
      /Cómo cobrar una mesa Faltan 2 personas\. Faltan Cande Lo empezó el 03\/12 Tomi/,
    )
    expect(t).toContain('Copiar el link para mandárselo')
    expect(t).toMatch(/Lo vieron Joel 03\/12/)
  })

  it('un dueño que lo miró se nombra aparte', () => {
    expect(dialog([view('piojo', '2026-12-04T01:35:00Z')])).toContain('También lo vio Piojo.')
  })

  it('cuando lo vieron todos no queda nada que mandar', () => {
    const at = '2026-12-04T01:35:00Z'
    const t = dialog([view('joel', at), view('cande', at), view('tomi', at)])
    expect(t).toContain('Lo vieron todos los que lo tienen que ver.')
    expect(t).not.toContain('Copiar el link')
  })
})
