import { z } from 'zod'

/**
 * El menú a elegir de un evento (Navidad y Año Nuevo, pedido de Nacho del 14/12/2026; docs/reservas.md › «El menú de
 * cada comensal»).
 *
 * «Para Navidad y Año Nuevo vamos a tener menús que incluyen entrada y plato principal. Postre y mesa dulce son
 * iguales para todos. Al tomar la reserva tiene que pedir el menú de cada comensal, y uno puede elegir la entrada de un
 * menú y el principal de otro.» Y un socio, por audio: «elegís el menú de Navidad, ponés 5 y tenés que elegir 5
 * entradas, 5 platos principales… así queda todo ahí y podés sacar el total».
 *
 * Por eso el menú no se elige entero: se elige **paso por paso**. Cada paso que se elige (Entrada, Principal) tiene sus
 * platos, y la reserva reparte su gente entre ellos: 3 Vitel toné y 2 Pincho de tofu; 2 Arrollado, 1 Bife y 2 Zucchini.
 * Así cualquiera mezcla la entrada de un menú con el principal de otro, y la cocina suma platos, que es lo que cocina.
 * Lo que es igual para todos (postre, mesa dulce) no se elige: se lista y la cocina lo cuenta por persona.
 *
 * El menú es del FORMATO (`scheduled_event_templates.menu`): «Cena de Navidad» sirve para las dos sucursales. La
 * reserva guarda su reparto en `salon_reservations.menu_choices`, con el nombre de cada paso y de cada plato tal como
 * estaban al guardarla: si después alguien cambia el menú, la reserva se sigue leyendo sola (el chip de la lista no
 * necesita el menú para decir qué come la mesa).
 *
 * PURO: lo usan el formulario, las Server Actions, las pantallas que leen reservas y las pruebas.
 */

// ── Límites ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pasos que se eligen (Entrada, Principal…). Más de cuatro ya no es un menú de una noche. */
export const MENU_MAX_COURSES = 4
/** Platos por paso. */
export const MENU_MAX_OPTIONS = 8
/** Lo que va para todos (postre, mesa dulce, brindis…). */
export const MENU_MAX_INCLUDED = 6
export const MENU_NAME_MAX = 60
export const MENU_DETAIL_MAX = 200
/** Las personas de una reserva (el mismo tope que `estimated_guests`). */
export const MENU_MAX_GUESTS = 99

// ── Tipos ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type EventMenuOption = { id: string; name: string; detail: string | null }
export type EventMenuCourse = { id: string; name: string; options: EventMenuOption[] }
export type EventMenuIncluded = { id: string; name: string; detail: string | null }

/** El menú de un formato. `null` en la base = el formato no tiene menú a elegir. */
export type EventMenu = {
  /** Lo que cada uno elige: un plato de cada paso. */
  courses: EventMenuCourse[]
  /** Lo que va para todos y no se elige. */
  included: EventMenuIncluded[]
}

/**
 * Un renglón del reparto de una reserva: cuántas personas comen tal plato en tal paso. Con los nombres de cuando se
 * guardó (`course`, `dish`), para leerla sin el menú.
 */
export type MenuPick = {
  course_id: string
  option_id: string
  qty: number
  course: string
  dish: string
}

/** Lo que manda el formulario: solo ids y cantidades (los nombres los pone el servidor, del menú). */
export type MenuPickInput = { course_id: string; option_id: string; qty: number }

// ── Esquemas ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Los ids de pasos y platos: los arma el editor (uuid) y no cambian al renombrar. */
const menuIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9_-]+$/, 'Id inválido')

const nameSchema = (what: string) =>
  z
    .string()
    .transform((v) => v.trim().replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(1, `Ponele nombre a ${what}.`)
        .max(MENU_NAME_MAX, `Máximo ${MENU_NAME_MAX} letras.`),
    )

const detailSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => {
    const cleaned = (v ?? '').trim().replace(/\s+/g, ' ')
    return cleaned === '' ? null : cleaned
  })
  .pipe(z.union([z.string().max(MENU_DETAIL_MAX, `Máximo ${MENU_DETAIL_MAX} letras.`), z.null()]))

const optionSchema = z.object({
  id: menuIdSchema,
  name: nameSchema('cada plato'),
  detail: detailSchema,
})
const courseSchema = z.object({
  id: menuIdSchema,
  name: nameSchema('cada paso'),
  options: z
    .array(optionSchema)
    .min(1, 'Cada paso que se elige necesita al menos un plato.')
    .max(MENU_MAX_OPTIONS, `Hasta ${MENU_MAX_OPTIONS} platos por paso.`),
})
const includedSchema = z.object({
  id: menuIdSchema,
  name: nameSchema('lo que va para todos'),
  detail: detailSchema,
})

/**
 * El menú como lo guarda el editor. Valida que los ids no se repitan (dos platos con el mismo id sumarían juntos en la
 * cocina) y que los nombres no se repitan dentro de un mismo paso (dos «Vitel toné» en la entrada no se distinguen al
 * dictarlos por teléfono).
 */
export const eventMenuSchema = z
  .object({
    courses: z
      .array(courseSchema)
      .min(1, 'El menú necesita al menos un paso para elegir (por ejemplo, el principal).')
      .max(MENU_MAX_COURSES, `Hasta ${MENU_MAX_COURSES} pasos para elegir.`),
    included: z
      .array(includedSchema)
      .max(MENU_MAX_INCLUDED, `Hasta ${MENU_MAX_INCLUDED} cosas para todos.`)
      .default([]),
  })
  .superRefine((menu, ctx) => {
    const ids = new Set<string>()
    const seen = (id: string, path: (string | number)[]) => {
      if (ids.has(id))
        ctx.addIssue({ code: 'custom', path, message: 'Hay dos cosas con el mismo id.' })
      ids.add(id)
    }
    menu.courses.forEach((course, ci) => {
      seen(course.id, ['courses', ci, 'id'])
      const names = new Set<string>()
      course.options.forEach((option, oi) => {
        seen(option.id, ['courses', ci, 'options', oi, 'id'])
        const key = foldName(option.name)
        if (names.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['courses', ci, 'options', oi, 'name'],
            message: `«${option.name}» está dos veces en ${course.name}.`,
          })
        }
        names.add(key)
      })
    })
    menu.included.forEach((item, ii) => {
      seen(item.id, ['included', ii, 'id'])
    })
  })

/** Lo que manda el formulario de la reserva. Ausente = la acción no lo toca; `null` o `[]` = sin elegir. */
export const menuChoicesField = z
  .union([
    z.null(),
    z
      .array(
        z.object({
          course_id: menuIdSchema,
          option_id: menuIdSchema,
          qty: z.coerce.number().int().min(0).max(MENU_MAX_GUESTS),
        }),
      )
      .max(MENU_MAX_COURSES * MENU_MAX_OPTIONS),
  ])
  .optional()

// ── Lectura tolerante (lo que viene de la base) ────────────────────────────────────────────────────────────────────

/**
 * El menú leído de la base, o `null` si el formato no tiene (o lo que hay no se puede leer: mejor no ofrecer nada que
 * ofrecer un menú roto). Los pasos sin platos no cuentan.
 */
export function parseEventMenu(raw: unknown): EventMenu | null {
  if (raw === null || raw === undefined) return null
  const parsed = eventMenuSchema.safeParse(raw)
  if (!parsed.success) return null
  return parsed.data
}

/** ¿El menú tiene algo para elegir? (Lo que decide si el formulario pregunta.) */
export function menuHasChoices(menu: EventMenu | null | undefined): menu is EventMenu {
  return Boolean(menu?.courses.some((c) => c.options.length > 0))
}

const pickRowSchema = z.object({
  course_id: z.string().min(1),
  option_id: z.string().min(1),
  qty: z.coerce.number().int().min(1).max(MENU_MAX_GUESTS),
  course: z.string().default(''),
  dish: z.string().default(''),
})

/** El reparto guardado en una reserva. Lo que no se puede leer se ignora (nunca rompe una lista). */
export function parseMenuChoices(raw: unknown): MenuPick[] {
  if (!Array.isArray(raw)) return []
  const out: MenuPick[] = []
  for (const row of raw) {
    const parsed = pickRowSchema.safeParse(row)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

// ── El reparto de una reserva ──────────────────────────────────────────────────────────────────────────────────────

/** Cuántos de cada plato, por paso: `{ [course_id]: { [option_id]: qty } }`. Es el estado del formulario. */
export type MenuCounts = Record<string, Record<string, number>>

/** El reparto guardado, como lo edita el formulario. Lo que ya no está en el menú se deja afuera. */
export function countsFromPicks(menu: EventMenu, picks: ReadonlyArray<MenuPick>): MenuCounts {
  const counts: MenuCounts = {}
  for (const course of menu.courses) counts[course.id] = {}
  for (const pick of picks) {
    const course = menu.courses.find((c) => c.id === pick.course_id)
    if (!course?.options.some((o) => o.id === pick.option_id)) continue
    const row = counts[course.id] ?? {}
    row[pick.option_id] = (row[pick.option_id] ?? 0) + pick.qty
    counts[course.id] = row
  }
  return counts
}

/** ¿Cuántos se eligieron en un paso? */
export function chosenIn(counts: MenuCounts, courseId: string): number {
  return Object.values(counts[courseId] ?? {}).reduce((acc, n) => acc + Math.max(0, n), 0)
}

function clampGuests(guests: number): number {
  const n = Math.floor(Number(guests))
  return Number.isFinite(n) && n > 0 ? Math.min(n, MENU_MAX_GUESTS) : 0
}

/**
 * Uno más de un plato. Si el paso ya tiene a todos (`guests`), el lugar sale del plato que hace más que nadie tocaron:
 * «todos Arrollado» + dos toques en Bife + uno en Zucchini = 1 Arrollado, 2 Bife y 1 Zucchini, sin bajar primero. Las
 * excepciones salen del grueso, no de otra excepción. `history` son los platos de ese paso en el orden en que se tocaron
 * (el más viejo primero). Nunca pasa de la gente de la reserva.
 */
export function addOne(
  counts: MenuCounts,
  courseId: string,
  optionId: string,
  guests: number,
  history: ReadonlyArray<string> = [],
): MenuCounts {
  const total = clampGuests(guests)
  const row = { ...(counts[courseId] ?? {}) }
  const mine = row[optionId] ?? 0
  if (total === 0 || mine >= total) return counts
  if (chosenIn(counts, courseId) >= total) {
    const donor = pickDonor(row, optionId, history)
    if (!donor) return counts
    row[donor] = (row[donor] ?? 0) - 1
    if ((row[donor] ?? 0) <= 0) delete row[donor]
  }
  row[optionId] = mine + 1
  return { ...counts, [courseId]: row }
}

/**
 * De qué plato sale el lugar: el que hace más que nadie tocó (uno que vino guardado y no se tocó, antes que todos); entre
 * los que no se tocaron, el que más tiene.
 */
function pickDonor(
  row: Record<string, number>,
  except: string,
  history: ReadonlyArray<string>,
): string | null {
  let best: string | null = null
  let bestRecency = Number.POSITIVE_INFINITY
  let bestQty = 0
  for (const [id, qty] of Object.entries(row)) {
    if (id === except || qty <= 0) continue
    const recency = history.lastIndexOf(id)
    if (recency < bestRecency || (recency === bestRecency && qty > bestQty)) {
      best = id
      bestRecency = recency
      bestQty = qty
    }
  }
  return best
}

/** Uno menos de un plato (el lugar queda sin elegir). */
export function removeOne(counts: MenuCounts, courseId: string, optionId: string): MenuCounts {
  const row = { ...(counts[courseId] ?? {}) }
  const mine = row[optionId] ?? 0
  if (mine <= 0) return counts
  if (mine === 1) delete row[optionId]
  else row[optionId] = mine - 1
  return { ...counts, [courseId]: row }
}

/** Todos el mismo plato en ese paso. */
export function setAll(
  counts: MenuCounts,
  courseId: string,
  optionId: string,
  guests: number,
): MenuCounts {
  const total = clampGuests(guests)
  if (total === 0) return counts
  return { ...counts, [courseId]: { [optionId]: total } }
}

/** Vacía un paso. */
export function clearCourse(counts: MenuCounts, courseId: string): MenuCounts {
  return { ...counts, [courseId]: {} }
}

/**
 * Lo que manda el formulario. En el orden del menú (paso y plato), sin ceros. Sin nada elegido, `null`: la reserva
 * queda «a definir».
 */
export function picksForSave(menu: EventMenu, counts: MenuCounts): MenuPickInput[] | null {
  const out: MenuPickInput[] = []
  for (const course of menu.courses) {
    for (const option of course.options) {
      const qty = Math.max(0, Math.floor(counts[course.id]?.[option.id] ?? 0))
      if (qty > 0) out.push({ course_id: course.id, option_id: option.id, qty })
    }
  }
  return out.length > 0 ? out : null
}

// ── Cómo está el reparto ───────────────────────────────────────────────────────────────────────────────────────────

export type CourseTally = {
  course: EventMenuCourse
  /** Cuántos eligieron en este paso. */
  chosen: number
  /** Cuántos faltan elegir (0 si están todos). */
  missing: number
  /** Cuántos sobran: más platos que personas (la reserva bajó de gente). */
  extra: number
}

export type MenuState = 'complete' | 'partial' | 'empty' | 'over'

export type MenuProgress = {
  state: MenuState
  courses: CourseTally[]
  /** Suma de lo que falta en todos los pasos (2 entradas + 1 principal = 3). */
  missing: number
  extra: number
}

/**
 * Cómo viene el reparto contra la gente de la reserva. `over` manda sobre `partial` (sobran platos en un paso es un
 * error; que falten en otro, una tarea).
 */
export function menuProgress(menu: EventMenu, counts: MenuCounts, guests: number): MenuProgress {
  const total = clampGuests(guests)
  const courses: CourseTally[] = menu.courses.map((course) => {
    const chosen = chosenIn(counts, course.id)
    return {
      course,
      chosen,
      missing: Math.max(0, total - chosen),
      extra: Math.max(0, chosen - total),
    }
  })
  const missing = courses.reduce((acc, c) => acc + c.missing, 0)
  const extra = courses.reduce((acc, c) => acc + c.extra, 0)
  const anyChosen = courses.some((c) => c.chosen > 0)
  const state: MenuState =
    extra > 0 ? 'over' : missing === 0 ? 'complete' : anyChosen ? 'partial' : 'empty'
  return { state, courses, missing, extra }
}

/** «Faltan 2 entradas y 1 principal» / «Sobran 2 principales». Los nombres de los pasos van en minúscula. */
export function progressSentence(progress: MenuProgress): string | null {
  if (progress.state === 'complete') return null
  const parts = progress.courses
    .map((c) =>
      progress.state === 'over'
        ? c.extra > 0
          ? `${c.extra} ${courseNoun(c.course.name, c.extra)}`
          : null
        : c.missing > 0
          ? `${c.missing} ${courseNoun(c.course.name, c.missing)}`
          : null,
    )
    .filter((p): p is string => p !== null)
  if (parts.length === 0) return null
  const list = joinEs(parts)
  const many = progress.state === 'over' ? progress.extra : progress.missing
  return progress.state === 'over'
    ? `${many === 1 ? 'Sobra' : 'Sobran'} ${list}.`
    : `${many === 1 ? 'Falta' : 'Faltan'} ${list}.`
}

/**
 * «entrada» / «entradas», «plato principal» / «platos principales», «plato de fondo» / «platos de fondo»: en minúscula
 * y en plural hasta la primera preposición (lo que viene después no cambia).
 */
export function courseNoun(name: string, n: number): string {
  const lower = name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-AR')
  if (n === 1 || lower === '') return lower
  const words = lower.split(' ')
  let stop = false
  return words
    .map((word) => {
      if (stop || STOPWORDS.has(word)) {
        stop = true
        return word
      }
      return pluralWord(word)
    })
    .join(' ')
}

const STOPWORDS = new Set([
  'de',
  'del',
  'con',
  'sin',
  'al',
  'a',
  'en',
  'para',
  'y',
  'o',
  'la',
  'el',
])

function pluralWord(word: string): string {
  if (/[aeiouáéó]$/.test(word)) return `${word}s`
  if (/[sx]$/.test(word)) return word
  if (/z$/.test(word)) return `${word.slice(0, -1)}ces`
  // «camarón» → «camarones», «budín» → «budines»: la tilde se va con la sílaba nueva.
  const unaccented = word.replace(
    /([áéíóú])([nls])$/,
    (_, v: string, c: string) => `${UNACCENT[v] ?? v}${c}`,
  )
  return `${unaccented}es`
}

const UNACCENT: Record<string, string> = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u' }

function joinEs(parts: string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`
}

// ── Lo que valida el servidor ──────────────────────────────────────────────────────────────────────────────────────

export type MenuChoicesResolution =
  | { ok: true /** `undefined` = no tocar la columna. */; value: MenuPick[] | null | undefined }
  | { ok: false; message: string }

const STALE_MENU =
  'El menú de este evento cambió mientras cargabas la reserva. Volvé a elegir los platos.'

/**
 * Qué se guarda en `menu_choices`.
 *
 * - `requested` ausente (`undefined`): en el alta, nada; en la edición no se toca, salvo que la reserva se haya ido a
 *   un evento con otro menú (o a ninguno): ahí lo elegido era de otro menú y se vacía.
 * - `requested` `null` o vacío: sin elegir.
 * - una lista: cada plato tiene que ser de ESE menú (los nombres los pone el servidor) y ningún paso puede tener más
 *   platos que personas. Que falten no se frena acá: «lo eligen más adelante» es una respuesta válida y la pantalla ya
 *   preguntó.
 */
export function resolveMenuChoices(opts: {
  requested: ReadonlyArray<MenuPickInput> | null | undefined
  /** El menú del evento de la reserva (después del cambio). `null` sin evento o sin menú. */
  menu: EventMenu | null
  guests: number
  mode: 'create' | 'update'
  /** ¿La reserva sigue en un evento del mismo formato? (edición) */
  sameMenu?: boolean
  /** ¿Tenía algo elegido? (edición) */
  hadChoices?: boolean
}): MenuChoicesResolution {
  const { requested, menu, mode } = opts
  if (requested === undefined) {
    if (mode === 'create') return { ok: true, value: null }
    return { ok: true, value: opts.hadChoices && !opts.sameMenu ? null : undefined }
  }
  if (requested === null || requested.length === 0) return { ok: true, value: null }
  if (!menuHasChoices(menu)) return { ok: true, value: null }

  const total = clampGuests(opts.guests)
  const byOption = new Map<string, MenuPick>()
  for (const row of requested) {
    if (row.qty <= 0) continue
    const course = menu.courses.find((c) => c.id === row.course_id)
    const option = course?.options.find((o) => o.id === row.option_id)
    if (!course || !option) return { ok: false, message: STALE_MENU }
    const key = `${course.id}:${option.id}`
    const prev = byOption.get(key)
    byOption.set(key, {
      course_id: course.id,
      option_id: option.id,
      qty: (prev?.qty ?? 0) + row.qty,
      course: course.name,
      dish: option.name,
    })
  }

  const ordered: MenuPick[] = []
  for (const course of menu.courses) {
    let inCourse = 0
    for (const option of course.options) {
      const pick = byOption.get(`${course.id}:${option.id}`)
      if (!pick) continue
      inCourse += pick.qty
      ordered.push(pick)
    }
    if (inCourse > total) {
      const extra = inCourse - total
      return {
        ok: false,
        message: `Hay ${inCourse} ${courseNoun(course.name, inCourse)} para ${total} ${
          total === 1 ? 'persona' : 'personas'
        }: ${extra === 1 ? 'sobra' : 'sobran'} ${extra}.`,
      }
    }
  }
  return { ok: true, value: ordered.length > 0 ? ordered : null }
}

// ── Lo que se lee en las pantallas ─────────────────────────────────────────────────────────────────────────────────

export type ReadCourse = {
  id: string
  name: string
  /** `index`: el lugar del plato en su paso del menú (el número y el color con que se eligió). */
  dishes: Array<{ id: string; name: string; qty: number; index: number }>
  chosen: number
  missing: number
  extra: number
}

export type MenuReading = {
  /** Hay menú para esta reserva (su evento tiene, o ya tiene algo elegido). */
  has: boolean
  state: MenuState
  courses: ReadCourse[]
  missing: number
  extra: number
}

/**
 * Cómo leer el menú de una reserva en cualquier pantalla: con el menú del evento si vino (nombres al día, y lo que
 * falta en cada paso), o con lo guardado si no (el panel del salón se actualiza por Realtime sin los joins). Sin menú y
 * sin nada elegido, `has: false` y no se dibuja nada.
 */
export function readReservationMenu(opts: {
  menu: EventMenu | null | undefined
  picks: ReadonlyArray<MenuPick>
  guests: number
}): MenuReading {
  const { picks } = opts
  const menu = menuHasChoices(opts.menu) ? opts.menu : null
  const total = clampGuests(opts.guests)
  if (!menu && picks.length === 0) {
    return { has: false, state: 'empty', courses: [], missing: 0, extra: 0 }
  }

  const courses: ReadCourse[] = []
  if (menu) {
    for (const course of menu.courses) {
      const dishes: ReadCourse['dishes'] = course.options
        .map((option, index) => ({
          id: option.id,
          name: option.name,
          index,
          qty: picks
            .filter((p) => p.course_id === course.id && p.option_id === option.id)
            .reduce((acc, p) => acc + p.qty, 0),
        }))
        .filter((d) => d.qty > 0)
      // Lo elegido que ya no está en el menú (lo sacaron después) se sigue viendo con su nombre de entonces.
      let orphan = course.options.length
      for (const p of picks) {
        if (p.course_id === course.id && !course.options.some((o) => o.id === p.option_id)) {
          dishes.push({
            id: p.option_id,
            name: p.dish || 'Un plato que ya no está',
            qty: p.qty,
            index: orphan++,
          })
        }
      }
      courses.push(tallyCourse(course.id, course.name, dishes, total))
    }
  }
  // Pasos guardados que el menú ya no tiene, o todo lo guardado si el menú no vino.
  for (const p of picks) {
    if (courses.some((c) => c.id === p.course_id)) continue
    const dishes = picks
      .filter((q) => q.course_id === p.course_id)
      .map((q, index) => ({ id: q.option_id, name: q.dish || 'Plato', qty: q.qty, index }))
    courses.push(tallyCourse(p.course_id, p.course || 'Plato', dishes, total))
  }

  const missing = courses.reduce((acc, c) => acc + c.missing, 0)
  const extra = courses.reduce((acc, c) => acc + c.extra, 0)
  const anyChosen = courses.some((c) => c.chosen > 0)
  const state: MenuState =
    extra > 0 ? 'over' : missing === 0 ? 'complete' : anyChosen ? 'partial' : 'empty'
  return { has: true, state, courses, missing, extra }
}

function tallyCourse(
  id: string,
  name: string,
  dishes: ReadCourse['dishes'],
  total: number,
): ReadCourse {
  const chosen = dishes.reduce((acc, d) => acc + d.qty, 0)
  return {
    id,
    name,
    dishes,
    chosen,
    missing: Math.max(0, total - chosen),
    extra: Math.max(0, chosen - total),
  }
}

/** «Entrada: 3 Vitel toné, 2 Pincho de tofu · Principal: falta elegir». Para la planilla, Tex y los títulos. */
export function describeMenuReading(reading: MenuReading): string {
  if (!reading.has) return ''
  return reading.courses
    .map((c) => {
      const dishes = c.dishes.map((d) => `${d.qty} ${d.name}`).join(', ')
      const tail =
        c.extra > 0
          ? ` (${c.extra === 1 ? 'sobra' : 'sobran'} ${c.extra})`
          : c.missing > 0
            ? dishes
              ? ` (${c.missing === 1 ? 'falta' : 'faltan'} ${c.missing})`
              : 'falta elegir'
            : ''
      return `${c.name}: ${dishes}${tail}`
    })
    .join(' · ')
}

// ── Lo que prepara la cocina ───────────────────────────────────────────────────────────────────────────────────────

export type KitchenRow = {
  id: string
  guest_name: string
  guests: number
  table_label: string | null
  reading: MenuReading
}

export type KitchenTotals = {
  /** Personas con menú (reservas activas del evento). */
  people: number
  reservations: number
  courses: Array<{
    id: string
    name: string
    dishes: Array<{ id: string; name: string; qty: number; index: number }>
    /** Personas de las que todavía no se sabe qué comen en este paso. */
    missing: number
  }>
  /** Lo que va para todos, una vez por persona. */
  included: Array<{ id: string; name: string; detail: string | null; qty: number }>
  /** Reservas con algo por elegir (o con platos de más), para ir a completarlas. */
  pending: KitchenRow[]
  rows: KitchenRow[]
}

/**
 * Lo que hay que preparar para una fecha: platos por paso sumando todas las reservas, lo que falta saber y lo que va
 * para todos. Cuentan las reservas que siguen en pie (sin canceladas ni las que no vinieron), con su gente esperada:
 * el menú se pidió para esa cantidad.
 */
export function kitchenTotals(
  menu: EventMenu,
  reservations: ReadonlyArray<{
    id: string
    guest_name: string
    estimated_guests: number
    table_label?: string | null
    status: string
    menu_choices?: unknown
  }>,
): KitchenTotals {
  const active = reservations.filter((r) => r.status !== 'cancelled' && r.status !== 'no_show')
  const rows: KitchenRow[] = active.map((r) => ({
    id: r.id,
    guest_name: r.guest_name,
    guests: clampGuests(r.estimated_guests),
    table_label: r.table_label ?? null,
    reading: readReservationMenu({
      menu,
      picks: parseMenuChoices(r.menu_choices),
      guests: r.estimated_guests,
    }),
  }))
  const people = rows.reduce((acc, r) => acc + r.guests, 0)

  const courses = menu.courses.map((course) => {
    const dishes = new Map<string, { id: string; name: string; qty: number; index: number }>()
    course.options.forEach((option, index) => {
      dishes.set(option.id, { id: option.id, name: option.name, qty: 0, index })
    })
    let missing = 0
    for (const row of rows) {
      const read = row.reading.courses.find((c) => c.id === course.id)
      if (!read) {
        missing += row.guests
        continue
      }
      missing += read.missing
      for (const dish of read.dishes) {
        const prev = dishes.get(dish.id)
        dishes.set(dish.id, {
          id: dish.id,
          name: prev?.name ?? dish.name,
          qty: (prev?.qty ?? 0) + dish.qty,
          index: prev?.index ?? dish.index,
        })
      }
    }
    return { id: course.id, name: course.name, dishes: [...dishes.values()], missing }
  })

  return {
    people,
    reservations: rows.length,
    courses,
    included: menu.included.map((item) => ({ ...item, qty: people })),
    pending: rows.filter((r) => r.reading.state !== 'complete'),
    rows,
  }
}

// ── El editor ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** El menú con el que arranca el editor: lo que pidió el bar (entrada y principal para elegir; postre y mesa dulce para todos). */
export function starterMenu(newId: () => string): EventMenu {
  return {
    courses: [
      { id: newId(), name: 'Entrada', options: [{ id: newId(), name: '', detail: null }] },
      { id: newId(), name: 'Principal', options: [{ id: newId(), name: '', detail: null }] },
    ],
    included: [
      { id: newId(), name: 'Postre', detail: null },
      { id: newId(), name: 'Mesa dulce', detail: null },
    ],
  }
}

/** Cuántas personas eligieron cada plato o paso, en las reservas que siguen en pie: lo que no se puede sacar del menú. */
export function usageByMenuId(
  reservations: ReadonlyArray<{ status: string; menu_choices?: unknown }>,
): Map<string, number> {
  const usage = new Map<string, number>()
  for (const r of reservations) {
    if (r.status === 'cancelled' || r.status === 'no_show') continue
    for (const pick of parseMenuChoices(r.menu_choices)) {
      usage.set(pick.option_id, (usage.get(pick.option_id) ?? 0) + pick.qty)
      usage.set(pick.course_id, (usage.get(pick.course_id) ?? 0) + pick.qty)
    }
  }
  return usage
}

/**
 * Lo que el cambio saca del menú y alguien ya eligió. Renombrar se puede (el id es el mismo); sacar un plato o un paso
 * que tiene gente, no: la cocina se quedaría sin saber qué hacer con esas personas.
 */
export function removedInUse(
  before: EventMenu | null,
  after: EventMenu | null,
  usage: ReadonlyMap<string, number>,
): Array<{ name: string; qty: number }> {
  if (!before) return []
  const keptCourses = new Set(after?.courses.map((c) => c.id) ?? [])
  const keptOptions = new Set(after?.courses.flatMap((c) => c.options.map((o) => o.id)) ?? [])
  const out: Array<{ name: string; qty: number }> = []
  for (const course of before.courses) {
    if (!keptCourses.has(course.id)) {
      const qty = usage.get(course.id) ?? 0
      if (qty > 0) out.push({ name: course.name, qty })
      continue
    }
    for (const option of course.options) {
      if (keptOptions.has(option.id)) continue
      const qty = usage.get(option.id) ?? 0
      if (qty > 0) out.push({ name: option.name, qty })
    }
  }
  return out
}

/** Para comparar nombres sin que molesten mayúsculas, tildes ni espacios. */
function foldName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('es-AR')
    .replace(/\s+/g, ' ')
    .trim()
}
