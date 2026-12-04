import { describe, expect, it } from 'vitest'
import {
  audienceLabel,
  expectedPeople,
  groupTutorials,
  isFinished,
  isForRoles,
  isOwn,
  nextTutorial,
  seenLabel,
  seenReport,
  sortTutorials,
} from '@/lib/tutorials/audience'
import type { Tutorial, TutorialPerson, TutorialRole, TutorialView } from '@/lib/tutorials/types'

/**
 * «Cada uno que le aparezcan sus videos» (Nacho Badra, 02/12/2026): para quiénes es cada tutorial, qué le falta a cada uno,
 * qué sigue, y quién lo vio para el dueño.
 */

const MOZO = 'r-mozo'
const ENCARGADO = 'r-encargado'
const COCINA = 'r-cocina'
const ROLES: TutorialRole[] = [
  { id: ENCARGADO, name: 'Encargado', color: '#b4632b' },
  { id: MOZO, name: 'Mozo', color: '#3d6ea8' },
  { id: COCINA, name: 'Cocina', color: '#9a3f38' },
]

const tutorial = (id: string, over: Partial<Tutorial> = {}): Tutorial => ({
  id,
  title: id,
  description: null,
  videoId: 'dQw4w9WgXcQ',
  vertical: false,
  section: 'salon',
  forEveryone: false,
  roleIds: [],
  position: 1,
  published: true,
  createdAt: '2026-12-04T12:00:00Z',
  ...over,
})

const person = (userId: string, over: Partial<TutorialPerson> = {}): TutorialPerson => ({
  userId,
  name: userId,
  owner: false,
  roleIds: [],
  ...over,
})

const view = (tutorialId: string, userId: string, finishedAt: string | null): TutorialView => ({
  tutorialId,
  userId,
  openedAt: '2026-12-04T10:00:00Z',
  finishedAt,
})

describe('para quiénes es', () => {
  it('los de todos, los de su rol y nada más', () => {
    const forWaiters = tutorial('mozos', { roleIds: [MOZO, ENCARGADO] })
    expect(isForRoles(forWaiters, [MOZO])).toBe(true)
    expect(isForRoles(forWaiters, [COCINA])).toBe(false)
    expect(isForRoles(forWaiters, [])).toBe(false)
    expect(isForRoles(tutorial('todos', { forEveryone: true }), [COCINA])).toBe(true)
    expect(isForRoles(tutorial('todos', { forEveryone: true }), [])).toBe(true)
    expect(isForRoles(tutorial('dueños'), [MOZO])).toBe(false)
  })

  it('quien tiene dos roles ve los de los dos', () => {
    const both = [tutorial('a', { roleIds: [MOZO] }), tutorial('b', { roleIds: [COCINA] })]
    expect(both.filter((t) => isForRoles(t, [MOZO, COCINA]))).toHaveLength(2)
  })

  it('uno apagado no le aparece a nadie, ni el de todos', () => {
    expect(isForRoles(tutorial('apagado', { forEveryone: true, published: false }), [MOZO])).toBe(
      false,
    )
  })

  it('a un dueño le faltan los suyos: los de todos y los de dueños, no los de la cocina', () => {
    const list = [
      tutorial('todos', { forEveryone: true }),
      tutorial('dueños'),
      tutorial('cocina', { roleIds: [COCINA] }),
      tutorial('apagado', { forEveryone: true, published: false }),
    ]
    expect(list.filter((t) => isOwn(t, true)).map((t) => t.id)).toEqual(['todos', 'dueños'])
    // Al resto la base ya le manda solo los que le tocan.
    expect(isOwn(tutorial('x', { roleIds: [MOZO] }), false)).toBe(true)
  })

  it('en palabras', () => {
    expect(audienceLabel(tutorial('a', { forEveryone: true, roleIds: [MOZO] }), ROLES)).toBe(
      'Todos',
    )
    expect(audienceLabel(tutorial('a', { roleIds: [MOZO, ENCARGADO] }), ROLES)).toBe(
      'Encargado y Mozo',
    )
    expect(audienceLabel(tutorial('a', { roleIds: [MOZO] }), ROLES)).toBe('Mozo')
    expect(audienceLabel(tutorial('a'), ROLES)).toBe('Solo dueños')
    // Un rol que se borró: hoy lo ven solo los dueños.
    expect(audienceLabel(tutorial('a', { roleIds: ['r-borrado'] }), ROLES)).toBe('Solo dueños')
  })
})

describe('el orden de la pantalla', () => {
  const list = [
    tutorial('reservas-1', { section: 'reservas', position: 1 }),
    tutorial('salon-2', { position: 2 }),
    tutorial('salon-1', { position: 1 }),
    tutorial('general-1', { section: 'general', position: 9 }),
    tutorial('salon-2-despues', { position: 2, createdAt: '2026-12-05T12:00:00Z' }),
  ]

  it('por tema, como el menú; adentro, como los ordenó el dueño', () => {
    expect(sortTutorials(list).map((t) => t.id)).toEqual([
      'general-1',
      'salon-1',
      'salon-2',
      'salon-2-despues',
      'reservas-1',
    ])
  })

  it('en grupos, solo los temas que tienen algo', () => {
    expect(groupTutorials(sortTutorials(list)).map((g) => [g.label, g.tutorials.length])).toEqual([
      ['Para empezar', 1],
      ['Salón', 3],
      ['Reservas', 1],
    ])
  })

  it('no toca la lista que recibe', () => {
    const copy = [...list]
    sortTutorials(list)
    expect(list).toEqual(copy)
  })
})

describe('el que sigue', () => {
  const list = ['a', 'b', 'c', 'd'].map((id) => tutorial(id))
  const seen =
    (...ids: string[]) =>
    (id: string) =>
      ids.includes(id)

  it('el primero sin ver de ahí para adelante', () => {
    expect(nextTutorial(list, 'a', seen('a'))?.id).toBe('b')
    expect(nextTutorial(list, 'a', seen('a', 'b'))?.id).toBe('c')
  })

  it('si de ahí para adelante no queda ninguno, el que quedó atrás', () => {
    expect(nextTutorial(list, 'd', seen('a', 'c', 'd'))?.id).toBe('b')
  })

  it('con todo visto, el de al lado; en el último, ninguno', () => {
    const all = seen('a', 'b', 'c', 'd')
    expect(nextTutorial(list, 'b', all)?.id).toBe('c')
    expect(nextTutorial(list, 'd', all)).toBeNull()
  })

  it('uno que no está en la lista no tiene siguiente', () => {
    expect(nextTutorial(list, 'x', seen())).toBeNull()
    expect(nextTutorial([], 'a', seen())).toBeNull()
  })
})

describe('ya lo vio', () => {
  it('terminado en la base, o recién', () => {
    const open = { openedAt: '2026-12-04T10:00:00Z', finishedAt: null }
    const done = { openedAt: '2026-12-04T10:00:00Z', finishedAt: '2026-12-04T10:05:00Z' }
    expect(isFinished('a', { a: done })).toBe(true)
    // Abrirlo no es verlo.
    expect(isFinished('a', { a: open })).toBe(false)
    expect(isFinished('a', { a: open }, new Set(['a']))).toBe(true)
    expect(isFinished('b', { a: done })).toBe(false)
  })
})

describe('quién lo vio, para el dueño', () => {
  const people = [
    person('piojo', { owner: true }),
    person('nacho', { owner: true }),
    person('joel', { roleIds: [MOZO] }),
    person('male', { roleIds: [ENCARGADO, 'r-contenido'] }),
    person('flor', { roleIds: [COCINA] }),
  ]

  it('en los de todo el equipo no se espera a los dueños; en los de dueños, solo a ellos', () => {
    const ids = (t: Tutorial) => expectedPeople(t, people).map((p) => p.userId)
    expect(ids(tutorial('todos', { forEveryone: true }))).toEqual(['joel', 'male', 'flor'])
    expect(ids(tutorial('salón', { roleIds: [MOZO, ENCARGADO] }))).toEqual(['joel', 'male'])
    expect(ids(tutorial('dueños'))).toEqual(['piojo', 'nacho'])
  })

  it('separa quién lo terminó, quién lo empezó y quién no lo abrió', () => {
    const t = tutorial('salón', { forEveryone: true })
    const report = seenReport(t, {
      people,
      views: [
        view('salón', 'joel', '2026-12-04T10:05:00Z'),
        view('salón', 'flor', null),
        // Un dueño lo miró: se dice, pero no cuenta en la cuenta.
        view('salón', 'piojo', '2026-12-04T11:00:00Z'),
        view('otro', 'male', '2026-12-04T11:00:00Z'),
      ],
    })
    expect(report.expected).toBe(3)
    expect(report.done.map((p) => p.userId)).toEqual(['joel'])
    // Primero la que ya lo empezó.
    expect(report.missing.map((p) => [p.userId, p.view !== null])).toEqual([
      ['flor', true],
      ['male', false],
    ])
    expect(report.others.map((p) => p.userId)).toEqual(['piojo'])
    expect(seenLabel(report)).toBe('Lo vio 1 de 3')
  })

  it('quien lo vio último va primero', () => {
    const t = tutorial('a', { forEveryone: true })
    const { done } = seenReport(t, {
      people,
      views: [view('a', 'joel', '2026-12-04T10:05:00Z'), view('a', 'flor', '2026-12-05T10:05:00Z')],
    })
    expect(done.map((p) => p.userId)).toEqual(['flor', 'joel'])
  })

  it('lo que dice la fila', () => {
    const label = (t: Tutorial, views: TutorialView[]) =>
      seenLabel(seenReport(t, { people, views }))
    const everyone = tutorial('a', { forEveryone: true })
    const kitchen = tutorial('a', { roleIds: [COCINA] })
    const at = '2026-12-04T10:05:00Z'
    expect(label(everyone, [])).toBe('Todavía nadie lo vio')
    expect(label(everyone, [view('a', 'joel', at), view('a', 'flor', at)])).toBe('Lo vieron 2 de 3')
    expect(
      label(
        everyone,
        ['joel', 'male', 'flor'].map((id) => view('a', id, at)),
      ),
    ).toBe('Lo vieron los 3')
    expect(label(kitchen, [view('a', 'flor', at)])).toBe('Lo vio flor')
    expect(label(tutorial('a', { roleIds: ['r-sin-gente'] }), [])).toBe(
      'Todavía no le toca a nadie',
    )
  })
})
