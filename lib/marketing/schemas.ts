import { z } from 'zod'
import {
  FIXED_COLUMNS,
  GROUP_COLORS,
  GROUP_VISIBILITIES,
  TASK_PERSON_ROLES,
  TASK_STATUSES,
} from './constants'
import { MAX_FILES_PER_BATCH, MAX_TASK_FILE_BYTES } from './files'
import { MENTION_ALL, MENTION_TASK, MESSAGE_MAX } from './rich'

/**
 * Bordes del tablero de tareas. Todo lo que la pantalla le hace a una tarea (o a cuarenta) entra
 * por `taskEditsSchema`; Tex usa los de a una (`createTaskSchema`, `taskPatchSchema`…). Los textos
 * de error salen tal cual en un toast.
 */

const id = z.uuid('ID inválido')

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  }, 'Fecha inválida')

export const taskTitleSchema = z
  .string()
  .trim()
  .min(1, 'Escribí qué hay que hacer')
  .max(160, 'El título no puede superar 160 caracteres')

/** Notas: vacío → null (la DB nunca ve un string vacío disfrazado de dato). */
export const taskNotesSchema = z
  .union([z.string(), z.null()])
  .transform((value) => {
    const text = typeof value === 'string' ? value.trim() : ''
    return text.length === 0 ? null : text
  })
  .refine((value) => value === null || value.length <= 10000, 'Las notas son demasiado largas')

// ──────────────────────────────────────────────
// Tareas
// ──────────────────────────────────────────────

export const createTaskSchema = z.object({
  groupId: id,
  title: taskTitleSchema,
  where: z.enum(['top', 'bottom']).default('bottom'),
})

export const taskPatchSchema = z
  .object({
    title: taskTitleSchema.optional(),
    status: z.enum(TASK_STATUSES).optional(),
    dueDate: z.union([isoDay, z.null()]).optional(),
    notes: taskNotesSchema.optional(),
    groupId: id.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'No hay nada para cambiar',
  })

export const updateTaskSchema = z.object({
  id,
  patch: taskPatchSchema,
})

export const setTaskPeopleSchema = z.object({
  taskId: id,
  role: z.enum(TASK_PERSON_ROLES),
  userIds: z.array(id).max(20, 'Demasiadas personas'),
})

const taskEditSchema = z
  .object({
    id,
    create: z.literal(true).optional(),
    title: taskTitleSchema.optional(),
    status: z.enum(TASK_STATUSES).optional(),
    dueDate: z.union([isoDay, z.null()]).optional(),
    notes: taskNotesSchema.optional(),
    groupId: id.optional(),
    position: z.number().finite().optional(),
    archived: z.boolean().optional(),
    deleted: z.boolean().optional(),
    fields: z.record(id, z.union([id, z.null()])).optional(),
    responsibleIds: z.array(id).max(20, 'Demasiadas personas').optional(),
    involvedIds: z.array(id).max(20, 'Demasiadas personas').optional(),
  })
  .refine((edit) => !edit.create || (edit.title !== undefined && edit.groupId !== undefined), {
    message: 'A la tarea nueva le falta el nombre o el grupo',
  })

/** Una tanda: una tarea, las seleccionadas o una lista pegada. Se guardan todas o ninguna. */
export const taskEditsSchema = z.array(taskEditSchema).min(1, 'No hay nada para cambiar').max(500)

// ──────────────────────────────────────────────
// Grupos y columnas
// ──────────────────────────────────────────────

const groupNameSchema = z
  .string()
  .trim()
  .min(1, 'Ponele un nombre al grupo')
  .max(60, 'El nombre no puede superar 60 caracteres')

/** Qué columnas se ven: las fijas por su nombre, las propias por su id. */
const groupColumnsSchema = z
  .record(z.union([id, z.enum(FIXED_COLUMNS)]), z.boolean())
  .refine((columns) => Object.keys(columns).length <= 60, 'Demasiadas columnas')

export const createGroupSchema = z.object({
  id,
  name: groupNameSchema,
  color: z.enum(GROUP_COLORS),
  visibility: z.enum(GROUP_VISIBILITIES),
  columns: groupColumnsSchema.default({}),
})

export const updateGroupSchema = z
  .object({
    id,
    name: groupNameSchema.optional(),
    color: z.enum(GROUP_COLORS).optional(),
    visibility: z.enum(GROUP_VISIBILITIES).optional(),
    columns: groupColumnsSchema.optional(),
  })
  .refine(({ id: _, ...changes }) => Object.values(changes).some((value) => value !== undefined), {
    message: 'No hay nada para cambiar',
  })

export const groupPositionsSchema = z
  .array(z.object({ id, position: z.number().finite() }))
  .min(1)
  .max(100)

export const deletedSchema = z.object({ id, deleted: z.boolean() })

export const saveFieldSchema = z.object({
  id,
  name: z
    .string()
    .trim()
    .min(1, 'Ponele un nombre a la columna')
    .max(40, 'El nombre no puede superar 40 caracteres'),
  options: z
    .array(
      z.object({
        id,
        label: z.string().trim().min(1).max(40, 'Una opción no puede superar 40 caracteres'),
        color: z.enum(GROUP_COLORS),
      }),
    )
    .min(1, 'Escribí al menos una opción')
    .max(30, 'Hasta 30 opciones'),
  /** Al crearla desde un grupo, se prende ahí. */
  groupId: id.optional(),
})

// ──────────────────────────────────────────────
// Actualizaciones y archivos
// ──────────────────────────────────────────────

export const updateBodySchema = z
  .string()
  .max(MESSAGE_MAX, 'La actualización es demasiado larga')
  .transform((value) => value.trim())

/** Texto, etiquetas e imágenes (ver `rich.ts`). El texto plano viaja al lado, en `body`. */
const richSchema = z
  .array(
    z.union([
      z.strictObject({ x: z.string().max(MESSAGE_MAX) }),
      z.strictObject({ m: z.union([id, z.enum([MENTION_TASK, MENTION_ALL])]) }),
      z.strictObject({ i: id }),
    ]),
  )
  .max(400, 'La actualización es demasiado larga')

const uploadedFileSchema = z.object({
  path: z.string().min(1).max(200),
  fileName: z.string().min(1).max(400),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().min(1).max(MAX_TASK_FILE_BYTES),
})

export type UploadedTaskFile = z.infer<typeof uploadedFileSchema>

/**
 * Un link al material. Solo http/https: un `javascript:` acá terminaría en un `<a href>` del
 * panel.
 */
const linkSchema = z.object({
  url: z
    .string()
    .trim()
    .regex(/^https?:\/\/\S+$/i, 'El link tiene que empezar con http:// o https://')
    .max(2000, 'El link es demasiado largo'),
  title: z
    .string()
    .trim()
    .max(160, 'El nombre es demasiado largo')
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
})

export type TaskLinkInput = z.input<typeof linkSchema>

const linksSchema = z.array(linkSchema).max(MAX_FILES_PER_BATCH).default([])

export const postUpdateSchema = z
  .object({
    taskId: id,
    body: updateBodySchema,
    files: z.array(uploadedFileSchema).max(MAX_FILES_PER_BATCH).default([]),
    links: linksSchema,
    /** El id lo pone la pantalla: así lo muestra antes de que conteste el servidor. */
    id: id.optional(),
    parentId: id.optional(),
    rich: richSchema.optional(),
  })
  .refine((value) => value.body.length + value.files.length + value.links.length > 0, {
    message: 'Escribí algo o sumá un archivo',
  })

export const editUpdateSchema = z.object({
  id,
  body: updateBodySchema,
  rich: richSchema,
  /** Lo que se sumó al editar. */
  files: z.array(uploadedFileSchema).max(MAX_FILES_PER_BATCH).default([]),
  links: linksSchema,
})

export const likeSchema = z.object({ updateId: id, on: z.boolean() })

/** `null`: todas. */
export const readNoticesSchema = z.array(id).min(1).max(500).nullable()

export const prepareUploadsSchema = z.object({
  taskId: id,
  files: z
    .array(
      z.object({
        fileName: z.string().min(1).max(400),
        mimeType: z.string().min(1).max(120),
        sizeBytes: z.number().int().min(1).max(MAX_TASK_FILE_BYTES),
      }),
    )
    .min(1)
    .max(MAX_FILES_PER_BATCH),
})

export const registerFilesSchema = z.object({
  taskId: id,
  files: z.array(uploadedFileSchema).min(1).max(MAX_FILES_PER_BATCH),
})

export const addLinkSchema = linkSchema.extend({ taskId: id })

// ──────────────────────────────────────────────
// Rutina de la semana (Orgánico)
// ──────────────────────────────────────────────

/** `'' | null | undefined` → null; cualquier otra cosa → string recortado. */
const optionalText = z.union([z.string(), z.null(), z.undefined()]).transform((value) => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length === 0 ? null : text
})

export const routineUpsertSchema = z.object({
  id: z.uuid('ID inválido').nullable().optional(),
  title: z
    .string()
    .trim()
    .min(1, 'Poné un nombre')
    .max(160, 'El nombre no puede superar 160 caracteres'),
  description: optionalText.refine(
    (value) => value === null || value.length <= 400,
    'No puede superar 400 caracteres',
  ),
  slots: z.coerce
    .number()
    .int('Tiene que ser un número entero')
    .min(1, 'Al menos 1 vez por semana')
    .max(14, 'Máximo 14 veces por semana'),
})

export const routineCheckSchema = z.object({
  routine_id: z.uuid('ID inválido'),
  week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Semana inválida'),
  slot: z.coerce.number().int().min(0).max(13),
  done: z.boolean(),
})

export type CreateTaskInput = z.input<typeof createTaskSchema>
export type TaskPatch = z.input<typeof taskPatchSchema>
export type RoutineUpsert = z.infer<typeof routineUpsertSchema>
export type RoutineCheck = z.infer<typeof routineCheckSchema>
