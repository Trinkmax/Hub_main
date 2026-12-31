/**
 * Cómo dejó el tablero cada uno: la vista, si oculta las listas y qué grupos tiene plegados. Va en
 * una cookie (y no en el navegador nada más) para que el servidor ya dibuje la pantalla así y no
 * pegue un salto al cargar.
 */

export type BoardPrefs = {
  kanban: boolean
  hideDone: boolean
  /** Los grupos plegados (y `completados`). */
  shut: string[]
}

export const BOARD_PREFS_COOKIE = 'hub_tareas'

/** El id que lleva «Completados» donde los demás llevan el del grupo. */
export const COMPLETED = 'completados'

/** Con más terminadas que esto, «Completados» arranca plegado (el primer día, sin cookie). */
const LONG_COMPLETED = 10

const SHUT_MAX = 40
const SHUT_ID = /^[0-9a-z-]{1,36}$/i

export function parseBoardPrefs(value: string | undefined): BoardPrefs {
  const [view = '', done = '', shut = ''] = (value ?? '').split('.')
  return {
    kanban: view === 'k',
    hideDone: done === 'o',
    shut: shut
      .split('_')
      .filter((id) => SHUT_ID.test(id))
      .slice(0, SHUT_MAX),
  }
}

/**
 * Cómo se ve la primera vez: con muchas terminadas, «Completados» va plegado, así lo que está abajo
 * (agregar un grupo, la rutina) no queda a dos pantallas. Después manda lo que dejó cada uno.
 */
export function firstBoardPrefs(value: string | undefined, completed: number): BoardPrefs {
  const prefs = parseBoardPrefs(value)
  return value === undefined && completed > LONG_COMPLETED ? { ...prefs, shut: [COMPLETED] } : prefs
}

/** Sin comas, comillas ni espacios: así viaja en la cookie sin escapar nada. */
export function serializeBoardPrefs(prefs: BoardPrefs): string {
  return [
    prefs.kanban ? 'k' : 't',
    prefs.hideDone ? 'o' : 'v',
    prefs.shut.slice(-SHUT_MAX).join('_'),
  ].join('.')
}

/** De quién son las tareas que se miran. Los dos filtros se suman: las mías con esa persona. */
export type WhoFilter = { mine: boolean; personId: string | null }

const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** El `?persona=` de la dirección: `yo`, el id de alguien, o los dos (`yo,<id>`). */
export function parseWho(value: string | null | undefined): WhoFilter {
  const parts = (value ?? '').split(',')
  return {
    mine: parts.includes('yo'),
    personId: parts.find((part) => PERSON_ID.test(part)) ?? null,
  }
}

export function serializeWho({ mine, personId }: WhoFilter): string | null {
  return [mine ? 'yo' : null, personId].filter(Boolean).join(',') || null
}
