import { describe, expect, it } from 'vitest'
import {
  TITLE_MAX,
  type TutorialFormInput,
  tutorialFormSchema,
  tutorialOrderSchema,
} from '@/lib/tutorials/schemas'
import {
  TUTORIAL_SECTION_KEYS,
  TUTORIAL_SECTIONS,
  toTutorialSection,
  tutorialSectionLabel,
} from '@/lib/tutorials/sections'

const ROLE = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const form = (over: Partial<TutorialFormInput> = {}): TutorialFormInput => ({
  link: 'https://youtu.be/dQw4w9WgXcQ?si=x',
  title: '  Cómo cobrar una mesa  ',
  description: '',
  section: 'salon',
  audience: 'everyone',
  roleIds: [],
  published: true,
  ...over,
})

const errorsOf = (input: unknown) => {
  const parsed = tutorialFormSchema.safeParse(input)
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => [issue.path[0], issue.message] as const)
}

describe('el formulario de un tutorial', () => {
  it('deja el video, el nombre sin espacios de más y la explicación vacía en nada', () => {
    expect(tutorialFormSchema.parse(form())).toMatchObject({
      link: { id: 'dQw4w9WgXcQ', vertical: false },
      title: 'Cómo cobrar una mesa',
      description: null,
      section: 'salon',
    })
  })

  it('sin link, o con uno que no es de YouTube, dice qué hacer', () => {
    expect(errorsOf(form({ link: '' }))).toEqual([['link', 'Pegá el link del video.']])
    expect(errorsOf(form({ link: 'https://vimeo.com/1' }))[0]?.[1]).toContain('Compartir')
  })

  it('el nombre es como lo van a buscar: no puede faltar ni ser eterno', () => {
    expect(errorsOf(form({ title: '   ' }))).toEqual([
      ['title', 'Ponele un nombre: es como lo van a buscar.'],
    ])
    expect(errorsOf(form({ title: 'a'.repeat(TITLE_MAX + 1) }))[0]?.[0]).toBe('title')
  })

  it('«Algunos roles» pide al menos uno; «Todos» y «Solo dueños», no', () => {
    expect(errorsOf(form({ audience: 'roles' }))).toEqual([
      ['roleIds', 'Elegí al menos un rol, o «Todos».'],
    ])
    expect(errorsOf(form({ audience: 'roles', roleIds: [ROLE] }))).toEqual([])
    expect(errorsOf(form({ audience: 'owners' }))).toEqual([])
  })

  it('lo que no existe no pasa', () => {
    expect(errorsOf({ ...form(), section: 'cualquiera' })[0]?.[0]).toBe('section')
    expect(errorsOf({ ...form(), audience: 'nadie' })[0]?.[0]).toBe('audience')
    expect(errorsOf({ ...form({ audience: 'roles' }), roleIds: ['mozo'] })[0]?.[0]).toBe('roleIds')
    expect(errorsOf({ ...form(), published: 'sí' })[0]?.[0]).toBe('published')
  })
})

describe('el orden', () => {
  it('una lista de tutoriales, sin repetir y no vacía', () => {
    expect(tutorialOrderSchema.safeParse([ROLE]).success).toBe(true)
    expect(tutorialOrderSchema.safeParse([]).success).toBe(false)
    expect(tutorialOrderSchema.safeParse([ROLE, ROLE]).success).toBe(false)
    expect(tutorialOrderSchema.safeParse(['uno']).success).toBe(false)
  })
})

describe('los temas', () => {
  it('cada uno con su clave, que la base acepta, y su nombre', () => {
    expect(new Set(TUTORIAL_SECTION_KEYS).size).toBe(TUTORIAL_SECTIONS.length)
    for (const { key, label } of TUTORIAL_SECTIONS) {
      // La misma forma que pide `tutorials_section_check`.
      expect(key).toMatch(/^[a-z][a-z_]{1,23}$/)
      expect(tutorialSectionLabel(key)).toBe(label)
    }
  })

  it('una clave que este código no conoce no se pierde: cae en «Para empezar»', () => {
    expect(toTutorialSection('salon')).toBe('salon')
    expect(toTutorialSection('algo_nuevo')).toBe('general')
    expect(toTutorialSection(null)).toBe('general')
  })
})
