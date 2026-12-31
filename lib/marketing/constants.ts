/**
 * Catálogo del tablero de tareas. Las claves viven en la base (enum
 * `marketing_task_status`, check `mtg_color`); los textos y los colores, acá. Fuente
 * ÚNICA: el tablero, el panel de la tarea, Tex y los tests importan de este archivo.
 *
 * Los colores y las palabras son los del tablero que armaron los socios (31/12/2026):
 * «asi como lo ves en el sistema». Van en hexadecimal y no como tokens del tema porque
 * son datos (el color de un estado, de un grupo o de una opción es el mismo en claro y
 * en oscuro); lo que sí cambia con el tema está en `tareas/_components/board.css`.
 */

/** Un fondo con la letra que se lee encima (los pares pasan AA). */
export type Paint = { readonly bg: string; readonly fg: string }

// ──────────────────────────────────────────────
// Estados
// ──────────────────────────────────────────────

/** En el orden en que aparecen en el menú (teclas 1 a 6). */
export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'blocked',
  'done',
  'backlog',
  'waiting_feedback',
] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value)
}

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'Por hacer',
  in_progress: 'En curso',
  blocked: 'Interrumpido',
  done: 'Listo',
  backlog: 'Backlog',
  waiting_feedback: 'Esperando feedback',
}

export const STATUS_PAINT: Record<TaskStatus, Paint> = {
  todo: { bg: '#d6333a', fg: '#ffffff' },
  in_progress: { bg: '#f2c03e', fg: '#111111' },
  blocked: { bg: '#c2560f', fg: '#ffffff' },
  done: { bg: '#0c8560', fg: '#ffffff' },
  backlog: { bg: '#d3d7d4', fg: '#111111' },
  waiting_feedback: { bg: '#3763b8', fg: '#ffffff' },
}

/** Las columnas del Kanban, de izquierda a derecha: el camino que hace una tarea. */
export const KANBAN_ORDER: readonly TaskStatus[] = [
  'todo',
  'in_progress',
  'waiting_feedback',
  'blocked',
  'done',
  'backlog',
]

// ──────────────────────────────────────────────
// Grupos
// ──────────────────────────────────────────────

/** La paleta de los grupos y de las opciones de una columna (la misma lista que el check `mtg_color`). */
export const GROUP_COLORS = [
  'forest',
  'sky',
  'coral',
  'amber',
  'violet',
  'rose',
  'teal',
  'slate',
  'aqua',
] as const
export type GroupColor = (typeof GROUP_COLORS)[number]

export function isGroupColor(value: unknown): value is GroupColor {
  return typeof value === 'string' && (GROUP_COLORS as readonly string[]).includes(value)
}

export const GROUP_COLOR_LABELS: Record<GroupColor, string> = {
  forest: 'Verde',
  sky: 'Azul',
  coral: 'Rojo',
  amber: 'Naranja',
  violet: 'Violeta',
  rose: 'Rosa',
  teal: 'Petróleo',
  slate: 'Gris',
  aqua: 'Celeste',
}

export const GROUP_PAINT: Record<GroupColor, Paint> = {
  forest: { bg: '#0a7f69', fg: '#ffffff' },
  sky: { bg: '#3763b8', fg: '#ffffff' },
  coral: { bg: '#c4303a', fg: '#ffffff' },
  amber: { bg: '#b9550f', fg: '#ffffff' },
  violet: { bg: '#7a4fd0', fg: '#ffffff' },
  rose: { bg: '#c0386c', fg: '#ffffff' },
  teal: { bg: '#0e7580', fg: '#ffffff' },
  slate: { bg: '#5f6763', fg: '#ffffff' },
  aqua: { bg: '#5cc8f5', fg: '#06201a' },
}

/** Quién ve un grupo: los que tienen el permiso de Tareas, o solo los socios. Lo cuida la base. */
export const GROUP_VISIBILITIES = ['team', 'owners'] as const
export type GroupVisibility = (typeof GROUP_VISIBILITIES)[number]

// ──────────────────────────────────────────────
// Columnas
// ──────────────────────────────────────────────

/**
 * Las que trae todo grupo. «Estado» está siempre; las demás se pueden esconder por grupo.
 * Las propias (`marketing_task_fields`) van pegadas a la derecha del estado.
 */
export const FIXED_COLUMNS = ['owner', 'people', 'status', 'due', 'notes', 'files'] as const
export type FixedColumn = (typeof FIXED_COLUMNS)[number]

export const COLUMN_LABELS: Record<FixedColumn, string> = {
  owner: 'Responsable',
  people: 'Involucrados',
  status: 'Estado',
  due: 'Vencimiento',
  notes: 'Notas',
  files: 'Adjuntos',
}

// ──────────────────────────────────────────────
// Personas
// ──────────────────────────────────────────────

export const TASK_PERSON_ROLES = ['responsible', 'involved'] as const
export type TaskPersonRole = (typeof TASK_PERSON_ROLES)[number]

/**
 * Cada persona tiene su color y es siempre el mismo: se la reconoce de un vistazo. Sin el gris, que
 * se lee como alguien que ya no está.
 */
export const PERSON_PAINTS: readonly Paint[] = GROUP_COLORS.filter(
  (color) => color !== 'slate',
).map((color) => GROUP_PAINT[color])

// ──────────────────────────────────────────────
// Rutina de la semana (Orgánico)
// ──────────────────────────────────────────────

/**
 * Punto de partida para la rutina semanal. NO se siembra en la migración: se
 * carga con un click desde el estado vacío y después el bar lo edita como
 * quiera (agregar, sacar, cambiar el cupo semanal).
 */
export const SUGGESTED_ROUTINES: ReadonlyArray<{
  title: string
  description: string
  slots: number
}> = [
  {
    title: 'Historia del aperitivo de la casa',
    description: 'Una vez por semana. Si hay noche temática, se puede reusar ese contenido.',
    slots: 1,
  },
  {
    title: 'Historia de Happy Hour',
    description: 'Las marcas y los tragos del 2x1, con el horario bien claro.',
    slots: 1,
  },
  {
    title: 'Historia de Happy Hour (cerveza)',
    description: 'Una vez por semana, el 2x1 de la cerveza tirada.',
    slots: 1,
  },
  {
    title: 'Historias de merienda',
    description: 'Foto, video, promoción o contenido espontáneo.',
    slots: 2,
  },
  {
    title: 'Eventos de la semana',
    description: 'Una historia con todos los eventos y promociones de la semana.',
    slots: 1,
  },
  {
    title: 'Historias de los menús del mediodía',
    description: 'Alternar todos los menús juntos, fotos de platos y variantes.',
    slots: 3,
  },
  {
    title: 'Marcar eventos agotados',
    description: 'Subir SOLD OUT cada vez que un evento se agota.',
    slots: 1,
  },
  {
    title: 'Mostrar el evento mientras sucede',
    description: 'Pedir fotos o videos a quien esté presente y subir una historia.',
    slots: 1,
  },
  {
    title: 'Promo de las primeras personas',
    description: 'Subir una vez durante la semana.',
    slots: 1,
  },
  {
    title: 'Mensaje al canal de difusión',
    description: 'Recordar promociones y eventos de la semana.',
    slots: 1,
  },
  {
    title: 'Publicar reels',
    description: 'Comida, experiencia o contenido divertido.',
    slots: 3,
  },
]

// ──────────────────────────────────────────────
// Vistas de la pantalla
// ──────────────────────────────────────────────

/** `?vista=` de /tareas: el tablero o la rutina semanal. */
export const TASK_VIEWS = ['tablero', 'rutina'] as const
export type TaskView = (typeof TASK_VIEWS)[number]

export function isTaskView(value: unknown): value is TaskView {
  return typeof value === 'string' && (TASK_VIEWS as readonly string[]).includes(value)
}
