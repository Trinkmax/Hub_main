/**
 * Plantillas del plano — lo PURO (testeado en `tests/lib/floor-plan-templates.test.ts`).
 *
 * Nacho, 29/11/2026: «en el salón, cuando editan, que puedan guardar plantillas de disposición de sectores y
 * del bar completo (todos los sectores juntos en una general del bar)». Una plantilla es una foto de cómo está
 * dibujado un sector o toda la sucursal; usarla deja todo así otra vez (`fp_apply_template`). Antes de usar
 * una, la base guarda sola cómo estaba (`kind = 'auto'`): siempre se puede volver.
 */

export type TemplateKind = 'saved' | 'auto'

export type PlanTemplate = {
  id: string
  name: string
  kind: TemplateKind
  /** `null` = toda la sucursal. */
  area_id: string | null
  tables_count: number
  seats_count: number
  created_by_name: string | null
  created_at: string
  updated_at: string
}

export type ApplyResult = {
  tables: number
  seats: number
  /** Mesas que ya no existían y se volvieron a crear. */
  created: number
  /** Mesas que la plantilla saca del plano (sin gente): quedan apagadas. */
  turned_off: number
  /** Números de las mesas con gente que la plantilla no tiene: quedaron donde estaban. */
  kept_busy: string[]
  /** La foto de cómo estaba antes: usarla deshace. */
  undo_id: string | null
}

export const TEMPLATE_NAME_MAX = 60

/** «Salón · 29/11» o «Cerro · 29/11»: lo que se propone como nombre al guardar. */
export function suggestTemplateName(place: string, now: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    timeZone,
  }).format(now)
  return `${place.trim()} · ${day}`.slice(0, TEMPLATE_NAME_MAX)
}

/** «8 mesas · 32 lugares». */
export function templateSize(tables: number, seats: number): string {
  const t = `${tables} ${tables === 1 ? 'mesa' : 'mesas'}`
  const s = `${seats} ${seats === 1 ? 'lugar' : 'lugares'}`
  return `${t} · ${s}`
}

/** De qué es la plantilla: el nombre del sector, o «Todo el local». */
export function templateScope(
  template: Pick<PlanTemplate, 'area_id'>,
  areaNames: Readonly<Record<string, string>>,
): string {
  if (template.area_id === null) return 'Todo el local'
  return areaNames[template.area_id] ?? 'Un sector que ya no está'
}

/** «Las mesas 12 y 14 tienen gente: quedaron donde estaban.» */
export function busyNote(labels: readonly string[]): string | null {
  if (labels.length === 0) return null
  if (labels.length === 1) return `La mesa ${labels[0]} tiene gente: quedó donde estaba.`
  const list = `${labels.slice(0, -1).join(', ')} y ${labels.at(-1)}`
  return `Las mesas ${list} tienen gente: quedaron donde estaban.`
}

/** Guardadas primero (la más nueva arriba); después, las automáticas para volver atrás. */
export function sortTemplates<T extends Pick<PlanTemplate, 'kind' | 'updated_at'>>(
  rows: readonly T[],
): {
  saved: T[]
  auto: T[]
} {
  const byNewest = (a: T, b: T) => b.updated_at.localeCompare(a.updated_at)
  return {
    saved: rows.filter((row) => row.kind === 'saved').sort(byNewest),
    auto: rows.filter((row) => row.kind === 'auto').sort(byNewest),
  }
}

const ERRORS: Readonly<Record<string, string>> = {
  owner_required: 'Las plantillas las usan el dueño y la caja.',
  name_required: 'Ponele un nombre a la plantilla.',
  template_not_found: 'Esa plantilla ya no existe.',
  area_not_found: 'Ese sector ya no existe: usá una plantilla de todo el local.',
  branch_not_found: 'No encontré la sucursal.',
  sector_name_taken:
    'Hay otro sector que se llama igual que uno de la plantilla: cambiale el nombre y probá de nuevo.',
}

/** El error de la base, dicho para quien está en el salón. */
export function templateErrorMessage(message: string | null | undefined): string {
  const text = message ?? ''
  const key = Object.keys(ERRORS).find((code) => text.includes(code))
  return key ? (ERRORS[key] as string) : 'No se pudo completar. Probá de nuevo.'
}
