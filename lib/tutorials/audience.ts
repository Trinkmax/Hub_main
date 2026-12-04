import { joinRoleNames } from '@/lib/tenant/team-roles'
import { TUTORIAL_SECTIONS, type TutorialSection } from './sections'
import type {
  Tutorial,
  TutorialPerson,
  TutorialRole,
  TutorialSeen,
  TutorialsManage,
  TutorialView,
} from './types'

/**
 * Para quiénes es cada tutorial, en qué orden se ven y qué le falta a cada uno. Puro: lo usan el servidor, la pantalla y
 * las pruebas. Quién puede leer cada uno lo decide la base (`tutorials_select`); esto muestra y, con «Ver como», repite
 * esa regla con el rol que se está mirando.
 */

type Audience = Pick<Tutorial, 'forEveryone' | 'roleIds'>

/** ¿Es de los que le tocan a alguien con esos roles? Lo mismo que la política de lectura. */
export function isForRoles(
  tutorial: Audience & Pick<Tutorial, 'published'>,
  roleIds: ReadonlyArray<string>,
): boolean {
  if (!tutorial.published) return false
  return tutorial.forEveryone || tutorial.roleIds.some((id) => roleIds.includes(id))
}

/** Solo de los dueños: ni para todos ni para un rol. */
export function isOwnersOnly(tutorial: Audience): boolean {
  return !tutorial.forEveryone && tutorial.roleIds.length === 0
}

/**
 * Los que tiene que mirar quien mira. Un dueño ve todos (los administra), pero «te faltan» cuenta los suyos: los de todos
 * y los de dueños. Al resto la base le manda solo los que le tocan.
 */
export function isOwn(tutorial: Audience & Pick<Tutorial, 'published'>, owner: boolean): boolean {
  if (!tutorial.published) return false
  return owner ? tutorial.forEveryone || isOwnersOnly(tutorial) : true
}

export function isFinished(
  id: string,
  seen: Readonly<Record<string, TutorialSeen>>,
  justFinished?: ReadonlySet<string>,
): boolean {
  return justFinished?.has(id) === true || Boolean(seen[id]?.finishedAt)
}

// ─── El orden ────────────────────────────────────────────────────────────────

const SECTION_PLACE: ReadonlyMap<TutorialSection, number> = new Map(
  TUTORIAL_SECTIONS.map((section, index) => [section.key, index]),
)

/** Por tema, en el orden del menú, y adentro como los ordenó el dueño. Es el orden de la pantalla y el de «Siguiente». */
export function sortTutorials(tutorials: ReadonlyArray<Tutorial>): Tutorial[] {
  return [...tutorials].sort(
    (a, b) =>
      (SECTION_PLACE.get(a.section) ?? 0) - (SECTION_PLACE.get(b.section) ?? 0) ||
      a.position - b.position ||
      a.createdAt.localeCompare(b.createdAt),
  )
}

export type TutorialGroup = { key: TutorialSection; label: string; tutorials: Tutorial[] }

/** Los temas que tienen algo, con los suyos. Recibe la lista ya ordenada. */
export function groupTutorials(sorted: ReadonlyArray<Tutorial>): TutorialGroup[] {
  return TUTORIAL_SECTIONS.flatMap(({ key, label }) => {
    const tutorials = sorted.filter((tutorial) => tutorial.section === key)
    return tutorials.length > 0 ? [{ key, label, tutorials }] : []
  })
}

/**
 * El que sigue después de ver uno: el primero sin ver de ahí para adelante (y si no, de antes); con todo visto, el de al
 * lado. `null` si no hay otro.
 */
export function nextTutorial(
  sorted: ReadonlyArray<Tutorial>,
  currentId: string,
  finished: (id: string) => boolean,
): Tutorial | null {
  const at = sorted.findIndex((tutorial) => tutorial.id === currentId)
  if (at < 0) return null
  const after = sorted.slice(at + 1)
  return (
    [...after, ...sorted.slice(0, at)].find((tutorial) => !finished(tutorial.id)) ??
    after[0] ??
    null
  )
}

// ─── Para quiénes, en palabras ───────────────────────────────────────────────

/** «Todos», «Solo dueños», «Mozo», «Mozo y Encargado». */
export function audienceLabel(tutorial: Audience, roles: ReadonlyArray<TutorialRole>): string {
  if (tutorial.forEveryone) return 'Todos'
  const names = roles.filter((role) => tutorial.roleIds.includes(role.id)).map((role) => role.name)
  return names.length > 0 ? joinRoleNames(names) : 'Solo dueños'
}

// ─── Quién lo vio ────────────────────────────────────────────────────────────

/**
 * A quién se espera que lo vea. En los de todo el equipo los dueños no cuentan: la pregunta es si lo vieron los mozos
 * nuevos, y nueve socios en «Falta» la taparían. En los de dueños, solo ellos.
 */
export function expectedPeople(
  tutorial: Audience,
  people: ReadonlyArray<TutorialPerson>,
): TutorialPerson[] {
  if (isOwnersOnly(tutorial)) return people.filter((person) => person.owner)
  return people.filter(
    (person) =>
      !person.owner &&
      (tutorial.forEveryone || person.roleIds.some((id) => tutorial.roleIds.includes(id))),
  )
}

export type SeenReport = {
  /** A quiénes se espera. */
  expected: number
  /** De esos, los que lo terminaron, el último primero. */
  done: Array<TutorialPerson & { view: TutorialView }>
  /** Los que faltan; los que lo abrieron y no lo terminaron, con cuándo. */
  missing: Array<TutorialPerson & { view: TutorialView | null }>
  /** Lo vieron aunque no era para ellos (un dueño, o alguien que cambió de rol). */
  others: TutorialPerson[]
}

export function seenReport(
  tutorial: Pick<Tutorial, 'id' | 'forEveryone' | 'roleIds'>,
  manage: Pick<TutorialsManage, 'people' | 'views'>,
): SeenReport {
  const views = new Map(
    manage.views.filter((view) => view.tutorialId === tutorial.id).map((v) => [v.userId, v]),
  )
  const expected = expectedPeople(tutorial, manage.people)
  const expectedIds = new Set(expected.map((person) => person.userId))
  const done: SeenReport['done'] = []
  const missing: SeenReport['missing'] = []
  for (const person of expected) {
    const view = views.get(person.userId) ?? null
    if (view?.finishedAt) done.push({ ...person, view })
    else missing.push({ ...person, view })
  }
  done.sort((a, b) => (b.view.finishedAt ?? '').localeCompare(a.view.finishedAt ?? ''))
  // Primero los que ya lo abrieron: son los que están más cerca.
  missing.sort((a, b) => Number(b.view !== null) - Number(a.view !== null))
  return {
    expected: expected.length,
    done,
    missing,
    others: manage.people.filter(
      (person) => !expectedIds.has(person.userId) && Boolean(views.get(person.userId)?.finishedAt),
    ),
  }
}

/** Lo que dice la fila: «Lo vieron 3 de 8», «Lo vio Luz» (si es la única), «Todavía nadie lo vio». */
export function seenLabel(report: SeenReport): string {
  const { expected, done } = report
  if (expected === 0) return 'Todavía no le toca a nadie'
  if (done.length === 0) return 'Todavía nadie lo vio'
  if (done.length === expected) {
    const only = done[0]
    return expected === 1 && only ? `Lo vio ${only.name}` : `Lo vieron los ${expected}`
  }
  return done.length === 1 ? `Lo vio 1 de ${expected}` : `Lo vieron ${done.length} de ${expected}`
}
