import { describe, expect, it } from 'vitest'
import {
  COMPLETED,
  firstBoardPrefs,
  parseBoardPrefs,
  parseWho,
  serializeBoardPrefs,
  serializeWho,
} from '@/lib/marketing/prefs'

const GROUP = '0b9f3f3e-3c62-4a7e-9a55-6f1f2f9d8c01'
const PERSON = 'd084cfe1-c0ce-4cf1-84c3-57b8a0b846cc'

describe('cómo dejó el tablero cada uno', () => {
  it('va y vuelve por la cookie sin perder nada', () => {
    const prefs = { kanban: true, hideDone: true, shut: [GROUP, COMPLETED] }
    expect(parseBoardPrefs(serializeBoardPrefs(prefs))).toEqual(prefs)
    const plain = { kanban: false, hideDone: false, shut: [] }
    expect(parseBoardPrefs(serializeBoardPrefs(plain))).toEqual(plain)
  })

  it('no lleva nada que haya que escapar en una cookie', () => {
    const value = serializeBoardPrefs({ kanban: true, hideDone: false, shut: [GROUP, COMPLETED] })
    expect(value).toBe(encodeURIComponent(value))
  })

  it('con algo raro en la cookie, arranca como la primera vez', () => {
    const plain = { kanban: false, hideDone: false, shut: [] }
    for (const value of [undefined, '', '..', 'x.y.z z', '"; drop', '<b>.<i>.<u>']) {
      expect(parseBoardPrefs(value)).toEqual(plain)
    }
  })

  it('la primera vez, muchas terminadas arrancan plegadas', () => {
    expect(firstBoardPrefs(undefined, 41).shut).toEqual([COMPLETED])
    expect(firstBoardPrefs(undefined, 3).shut).toEqual([])
  })

  it('y después manda lo que dejó: si las abrió, quedan abiertas', () => {
    const open = serializeBoardPrefs({ kanban: false, hideDone: false, shut: [] })
    expect(firstBoardPrefs(open, 41).shut).toEqual([])
  })
})

describe('de quién se miran las tareas', () => {
  it('las mías, las de alguien, o las dos cosas a la vez', () => {
    expect(parseWho('yo')).toEqual({ mine: true, personId: null })
    expect(parseWho(PERSON)).toEqual({ mine: false, personId: PERSON })
    expect(parseWho(`yo,${PERSON}`)).toEqual({ mine: true, personId: PERSON })
  })

  it('va y vuelve por la dirección; sin filtro, no se escribe nada', () => {
    for (const who of [
      { mine: true, personId: null },
      { mine: false, personId: PERSON },
      { mine: true, personId: PERSON },
    ]) {
      expect(parseWho(serializeWho(who))).toEqual(who)
    }
    expect(serializeWho({ mine: false, personId: null })).toBeNull()
  })

  it('algo que no es una persona se ignora', () => {
    for (const value of [null, undefined, '', 'maxi', "' or 1=1", 'yoo']) {
      expect(parseWho(value)).toEqual({ mine: false, personId: null })
    }
  })
})
