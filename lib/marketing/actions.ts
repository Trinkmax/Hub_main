'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { type z, uuid as zUuid } from 'zod'
import { logAudit } from '@/lib/audit'
import { createClient } from '@/lib/supabase/server'
import {
  type AccessNeed,
  RoleRequiredError,
  requireNeed,
  requireTenantAccess,
  TenantNotFoundError,
  type TenantRole,
  UnauthenticatedError,
} from '@/lib/tenant'
import { type BoardField, type BoardGroup, type BoardTask, newTaskPosition } from './board'
import { SUGGESTED_ROUTINES } from './constants'
import {
  checkTaskFile,
  cleanFileName,
  fileIdOf,
  isTaskFileMime,
  isTaskFilePath,
  linkLabel,
  SIGNED_URL_SECONDS,
  TASK_FILE_MESSAGES,
  TASK_FILES_BUCKET,
  taskFilePath,
} from './files'
import { type TaskEdit, toRpcItems } from './patches'
import { loadTaskDetail, TASK_COLUMNS, type TaskDetail, type TaskRow, toBoardTask } from './queries'
import type { RichSegment } from './rich'
import {
  addLinkSchema,
  type CreateTaskInput,
  createGroupSchema,
  createTaskSchema,
  deletedSchema,
  editUpdateSchema,
  groupPositionsSchema,
  likeSchema,
  postUpdateSchema,
  prepareUploadsSchema,
  readNoticesSchema,
  registerFilesSchema,
  routineCheckSchema,
  routineUpsertSchema,
  saveFieldSchema,
  setTaskPeopleSchema,
  type TaskLinkInput,
  type TaskPatch,
  taskEditsSchema,
  type UploadedTaskFile,
  updateGroupSchema,
  updateTaskSchema,
} from './schemas'

/**
 * Las acciones del tablero de tareas. La pantalla pinta el cambio al instante y lo manda acá; la
 * base (RLS) decide lo mismo que se chequea acá: las tareas las trabaja quien tiene el permiso; los
 * grupos, las columnas y las rutinas los arma un socio; borra una tarea un socio o quien la creó.
 *
 * Lo que se le hace a una tarea (o a cuarenta) va por `applyTaskEdits`. `createTask`, `updateTask`
 * y `setTaskPeople` son las de a una que usan Tex y HUB en Claude.
 *
 * Nada se borra en el acto (tareas, grupos, columnas, mensajes): queda marcado y se puede deshacer.
 */

export type MarketingActionState = { ok: true } | { ok: false; message: string }
export type MarketingResult<T> = { ok: true; data: T } | { ok: false; message: string }

type Auth = { tenantId: string; userId: string; role: TenantRole }

const NO_PERMISSION = 'No tenés permiso para hacer esto.'
const GONE = 'Esa tarea ya no existe. Recargá la página.'
const NO_GROUP = 'Ese grupo ya no existe. Recargá la página.'
const OWNERS_ONLY = 'Los grupos y las columnas los arma un socio.'
const NOT_SAVED = 'No pudimos guardar el cambio.'

async function authorize(slug: string, need: AccessNeed = 'tasks'): Promise<Auth | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireNeed(access, need)
    return { tenantId: access.tenant.id, userId: access.user.id, role: access.role }
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

/** Los ids que llegan sueltos del cliente también pasan por zod (CLAUDE.md §6). */
const idSchema = zUuid()

function parseId(value: unknown): string | null {
  const parsed = idSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * Toca la tarea para que los demás se enteren en vivo: un DELETE de sus hijas
 * (personas, actualizaciones, archivos) no pasa el filtro por bar de Realtime, un
 * UPDATE de la tarea sí. El `updated_at` lo pone el disparador.
 */
async function touchTask(tenantId: string, taskId: string) {
  const supabase = await createClient()
  const { error } = await supabase
    .from('marketing_tasks')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', taskId)
    .eq('tenant_id', tenantId)
  if (error) console.error('[marketing.touchTask]', error.message)
}

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Datos inválidos'
}

function revalidate(slug: string) {
  revalidatePath(`/${slug}/tareas`)
}

type DbError = { code?: string; message: string }

/** El error de la base, en palabras. Los que la migración escribe a mano ya vienen para mostrar. */
function taskErrorText(error: DbError): string {
  if (error.code === '23503') return NO_GROUP
  if (error.code === '42501') {
    return /la borra/.test(error.message)
      ? error.message
      : 'No se pudo: alguna de esas personas no ve ese grupo, o no tenés permiso.'
  }
  return NOT_SAVED
}

/** Las posiciones de lo que hoy está en un grupo (para dejar algo arriba o al fondo). */
async function groupPositions(tenantId: string, groupId: string): Promise<{ position: number }[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_tasks')
    .select('position')
    .eq('tenant_id', tenantId)
    .eq('group_id', groupId)
    .is('archived_at', null)
    .is('deleted_at', null)
  if (error) console.error('[marketing.groupPositions]', error.message)
  return ((data ?? []) as Array<{ position: number | string }>).map((row) => ({
    position: Number(row.position) || 0,
  }))
}

/** Borra objetos del bucket. Si falla, solo queda un archivo huérfano: se loguea y sigue. */
async function removeObjects(paths: string[], op: string) {
  if (paths.length === 0) return
  const supabase = await createClient()
  const { error } = await supabase.storage.from(TASK_FILES_BUCKET).remove(paths)
  if (error) console.error(`[marketing.${op}.storage]`, error.message)
}

// ──────────────────────────────────────────────
// Tareas
// ──────────────────────────────────────────────

/**
 * Todo lo que la pantalla les hace a una o varias tareas: crearlas, cambiarlas, moverlas,
 * completarlas, borrarlas y deshacerlo. Va en una sola transacción: se guardan todas o ninguna, y
 * los avisos de lo que se hizo junto quedan juntos.
 */
export async function applyTaskEdits(
  slug: string,
  edits: readonly TaskEdit[],
): Promise<MarketingResult<{ applied: number }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = taskEditsSchema.safeParse(edits)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('marketing_apply_tasks', {
    p_tenant: auth.tenantId,
    p_items: toRpcItems(parsed.data),
  })
  if (error) {
    console.error('[marketing.applyTasks]', error.code, error.message)
    revalidate(slug)
    return { ok: false, message: taskErrorText(error) }
  }
  const applied = Number(data) || 0
  if (applied === 0) {
    revalidate(slug)
    return { ok: false, message: GONE }
  }

  const ids = (matches: (edit: TaskEdit) => boolean) =>
    parsed.data.filter(matches).map((edit) => edit.id)
  const trail: Array<[action: string, taskIds: string[]]> = [
    ['marketing_task.created', ids((edit) => edit.create === true)],
    [
      'marketing_task.completed',
      ids((edit) => !edit.create && (edit.status === 'done' || edit.archived === true)),
    ],
    ['marketing_task.deleted', ids((edit) => edit.deleted === true)],
    ['marketing_task.restored', ids((edit) => edit.deleted === false)],
  ]
  await Promise.all(
    trail
      .filter(([, taskIds]) => taskIds.length > 0)
      .map(([action, taskIds]) =>
        logAudit({
          tenantId: auth.tenantId,
          userId: auth.userId,
          action,
          entity: 'marketing_task',
          entityId: taskIds.length === 1 ? taskIds[0] : null,
          payload: taskIds.length === 1 ? {} : { ids: taskIds },
        }),
      ),
  )

  revalidate(slug)
  return { ok: true, data: { applied } }
}

/** Una tarea nueva en un grupo: al fondo o arriba de todo. */
export async function createTask(
  slug: string,
  input: CreateTaskInput,
): Promise<MarketingResult<{ task: BoardTask }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = createTaskSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { groupId, title, where } = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_tasks')
    .insert({
      tenant_id: auth.tenantId,
      group_id: groupId,
      title,
      status: 'todo',
      position: newTaskPosition(await groupPositions(auth.tenantId, groupId), where),
      created_by: auth.userId,
    })
    .select(TASK_COLUMNS)
    .single()

  const task = data ? toBoardTask(data as unknown as TaskRow) : null
  if (error || !task) {
    console.error('[marketing.createTask]', error?.message)
    return {
      ok: false,
      message: error?.code === '23503' ? NO_GROUP : 'No pudimos crear la tarea.',
    }
  }

  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'marketing_task.created',
    entity: 'marketing_task',
    entityId: task.id,
    payload: { group_id: groupId },
  })

  revalidate(slug)
  return { ok: true, data: { task } }
}

/**
 * Un cambio chico sobre una tarea: título, estado, vencimiento, notas o grupo.
 * Pasar a otro grupo la deja al fondo de ese grupo.
 */
export async function updateTask(
  slug: string,
  input: { id: string; patch: TaskPatch },
): Promise<MarketingActionState> {
  const parsed = updateTaskSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, patch } = parsed.data
  const edit: TaskEdit = { id, ...patch }

  if (patch.groupId !== undefined) {
    const auth = await authorize(slug)
    if (!auth) return { ok: false, message: NO_PERMISSION }
    edit.position = newTaskPosition(await groupPositions(auth.tenantId, patch.groupId), 'bottom')
  }

  const result = await applyTaskEdits(slug, [edit])
  return result.ok ? { ok: true } : result
}

/** Responsables o involucrados de una tarea: deja exactamente esta lista. */
export async function setTaskPeople(
  slug: string,
  input: { taskId: string; role: 'responsible' | 'involved'; userIds: string[] },
): Promise<MarketingActionState> {
  const parsed = setTaskPeopleSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { taskId, role, userIds } = parsed.data

  const result = await applyTaskEdits(slug, [
    {
      id: taskId,
      ...(role === 'responsible' ? { responsibleIds: userIds } : { involvedIds: userIds }),
    },
  ])
  return result.ok ? { ok: true } : result
}

// ──────────────────────────────────────────────
// Grupos y columnas (solo socios)
// ──────────────────────────────────────────────

/** Al fondo de los grupos (o de las columnas) del bar. */
async function lastPosition(
  table: 'marketing_task_groups' | 'marketing_task_fields',
  tenantId: string,
): Promise<number> {
  const supabase = await createClient()
  const { data } = await supabase
    .from(table)
    .select('position')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .order('position', { ascending: false })
    .limit(1)
    .maybeSingle()
  return Number((data as { position?: number | string } | null)?.position ?? 0) || 0
}

/** Un grupo nuevo, al final. El id lo pone la pantalla, que ya lo está mostrando. */
export async function createGroup(
  slug: string,
  input: Omit<BoardGroup, 'position'>,
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = createGroupSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { error } = await supabase.from('marketing_task_groups').insert({
    ...parsed.data,
    tenant_id: auth.tenantId,
    position: (await lastPosition('marketing_task_groups', auth.tenantId)) + 1,
    created_by: auth.userId,
  })
  if (error) {
    console.error('[marketing.createGroup]', error.message)
    return { ok: false, message: 'No pudimos crear el grupo.' }
  }

  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'marketing_group.created',
    entity: 'marketing_task_group',
    entityId: parsed.data.id,
    payload: { visibility: parsed.data.visibility },
  })

  revalidate(slug)
  return { ok: true }
}

/** El nombre, el color, qué columnas muestra o quién lo ve. */
export async function updateGroup(
  slug: string,
  input: { id: string } & Partial<Omit<BoardGroup, 'id' | 'position'>>,
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = updateGroupSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, ...changes } = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_task_groups')
    .update(changes)
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .select('id')
  if (error) {
    console.error('[marketing.updateGroup]', error.message)
    return { ok: false, message: 'No pudimos guardar el grupo.' }
  }
  if (!data || data.length === 0) return { ok: false, message: NO_GROUP }

  if (changes.visibility) {
    await logAudit({
      tenantId: auth.tenantId,
      userId: auth.userId,
      action: 'marketing_group.visibility',
      entity: 'marketing_task_group',
      entityId: id,
      payload: { visibility: changes.visibility },
    })
  }

  revalidate(slug)
  return { ok: true }
}

/** Borra el grupo con sus tareas, o lo trae de vuelta con las que se fueron con él. */
export async function setGroupDeleted(
  slug: string,
  input: { id: string; deleted: boolean },
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = deletedSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, deleted } = parsed.data

  const supabase = await createClient()
  // La función trabaja por id de grupo: atado al bar de la URL, como todo lo demás.
  const { data: group } = await supabase
    .from('marketing_task_groups')
    .select('id')
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .maybeSingle()
  if (!group) return { ok: false, message: NO_GROUP }

  const { data, error } = await supabase.rpc('marketing_set_group_deleted', {
    p_group: id,
    p_deleted: deleted,
  })
  if (error) {
    console.error('[marketing.setGroupDeleted]', error.message)
    return {
      ok: false,
      message: deleted ? 'No pudimos borrar el grupo.' : 'No pudimos recuperar el grupo.',
    }
  }

  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: deleted ? 'marketing_group.deleted' : 'marketing_group.restored',
    entity: 'marketing_task_group',
    entityId: id,
    payload: { tasks: Number(data) || 0 },
  })

  revalidate(slug)
  return { ok: true }
}

/** Mover un grupo: solo las posiciones que cambian. */
export async function moveGroups(
  slug: string,
  input: ReadonlyArray<{ id: string; position: number }>,
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = groupPositionsSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const results = await Promise.all(
    parsed.data.map(({ id, position }) =>
      supabase
        .from('marketing_task_groups')
        .update({ position })
        .eq('id', id)
        .eq('tenant_id', auth.tenantId),
    ),
  )
  const failed = results.find((result) => result.error)
  if (failed?.error) {
    console.error('[marketing.moveGroups]', failed.error.message)
    revalidate(slug)
    return { ok: false, message: 'No pudimos mover el grupo.' }
  }

  revalidate(slug)
  return { ok: true }
}

/** Crea o cambia una columna propia («Sucursal»). La que nace en un grupo queda prendida ahí. */
export async function saveField(
  slug: string,
  input: Omit<BoardField, 'position'> & { groupId?: string },
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = saveFieldSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, name, options, groupId } = parsed.data

  const supabase = await createClient()
  const { data: updated, error: updateError } = await supabase
    .from('marketing_task_fields')
    .update({ name, options })
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .select('id')
  if (updateError) {
    console.error('[marketing.saveField.update]', updateError.message)
    return { ok: false, message: 'No pudimos guardar la columna.' }
  }

  if (!updated || updated.length === 0) {
    const { error } = await supabase.from('marketing_task_fields').insert({
      id,
      tenant_id: auth.tenantId,
      name,
      options,
      position: (await lastPosition('marketing_task_fields', auth.tenantId)) + 1,
      created_by: auth.userId,
    })
    if (error) {
      console.error('[marketing.saveField.insert]', error.message)
      return { ok: false, message: 'No pudimos crear la columna.' }
    }
  }

  if (groupId) {
    const { data: group } = await supabase
      .from('marketing_task_groups')
      .select('columns')
      .eq('id', groupId)
      .eq('tenant_id', auth.tenantId)
      .maybeSingle()
    const columns = (group as { columns: Record<string, boolean> } | null)?.columns
    const { error } = await supabase
      .from('marketing_task_groups')
      .update({ columns: { ...columns, [id]: true } })
      .eq('id', groupId)
      .eq('tenant_id', auth.tenantId)
    if (error) {
      console.error('[marketing.saveField.show]', error.message)
      revalidate(slug)
      return { ok: false, message: 'La columna se creó. Prendela desde «Columnas» del grupo.' }
    }
  }

  revalidate(slug)
  return { ok: true }
}

/** Borra una columna propia, o la trae de vuelta: cada tarea conserva lo que tenía puesto. */
export async function setFieldDeleted(
  slug: string,
  input: { id: string; deleted: boolean },
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: OWNERS_ONLY }

  const parsed = deletedSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, deleted } = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_task_fields')
    .update({
      deleted_at: deleted ? new Date().toISOString() : null,
      deleted_by: deleted ? auth.userId : null,
    })
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .select('id')
  if (error) {
    console.error('[marketing.setFieldDeleted]', error.message)
    return { ok: false, message: 'No pudimos guardar el cambio en la columna.' }
  }
  if (!data || data.length === 0) return { ok: false, message: 'Esa columna ya no existe.' }

  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: deleted ? 'marketing_field.deleted' : 'marketing_field.restored',
    entity: 'marketing_task_field',
    entityId: id,
    payload: {},
  })

  revalidate(slug)
  return { ok: true }
}

// ──────────────────────────────────────────────
// El panel: actualizaciones y archivos
// ──────────────────────────────────────────────

export async function getTaskDetail(
  slug: string,
  rawTaskId: string,
): Promise<MarketingResult<TaskDetail>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }
  const taskId = parseId(rawTaskId)
  if (!taskId) return { ok: false, message: GONE }
  const detail = await loadTaskDetail(auth.tenantId, taskId)
  if (detail === 'error') {
    return { ok: false, message: 'No pudimos traer las actualizaciones. Probá de nuevo.' }
  }
  if (!detail) return { ok: false, message: GONE }
  return { ok: true, data: detail }
}

/** Valida que cada archivo ya subido sea de ESA tarea de ESE bar y de un tipo que entra. */
function validUploads(
  files: ReadonlyArray<UploadedTaskFile>,
  tenantId: string,
  taskId: string,
): UploadedTaskFile[] | null {
  for (const file of files) {
    if (!isTaskFileMime(file.mimeType)) return null
    if (!isTaskFilePath(file.path, tenantId, taskId, file.mimeType)) return null
  }
  return [...files]
}

type InsertFilesResult = 'ok' | 'duplicate' | 'error'

async function insertFileRows(
  auth: Auth,
  taskId: string,
  updateId: string | null,
  files: ReadonlyArray<UploadedTaskFile>,
): Promise<InsertFilesResult> {
  if (files.length === 0) return 'ok'
  const supabase = await createClient()
  const { error } = await supabase.from('marketing_task_files').insert(
    files.map((file) => ({
      // El mismo uuid de la ruta: una imagen se nombra en el mensaje antes de registrarla.
      id: fileIdOf(file.path) ?? randomUUID(),
      tenant_id: auth.tenantId,
      task_id: taskId,
      update_id: updateId,
      kind: 'file',
      storage_path: file.path,
      file_name: cleanFileName(file.fileName),
      mime_type: file.mimeType,
      size_bytes: file.sizeBytes,
      created_by: auth.userId,
    })),
  )
  if (error) {
    console.error('[marketing.insertFiles]', error.message)
    // 23505: una de esas rutas ya está registrada, o sea que el objeto es de otro archivo.
    return error.code === '23505' ? 'duplicate' : 'error'
  }
  return 'ok'
}

function linkRow(auth: Auth, taskId: string, updateId: string | null, link: TaskLinkInput) {
  return {
    tenant_id: auth.tenantId,
    task_id: taskId,
    update_id: updateId,
    kind: 'link',
    url: link.url,
    file_name: (link.title ?? linkLabel(link.url)).slice(0, 160),
    created_by: auth.userId,
  }
}

/** Los links que van con un mensaje. Devuelve si se guardaron. */
async function insertLinkRows(
  auth: Auth,
  taskId: string,
  updateId: string,
  links: ReadonlyArray<TaskLinkInput>,
): Promise<boolean> {
  if (links.length === 0) return true
  const supabase = await createClient()
  const { error } = await supabase
    .from('marketing_task_files')
    .insert(links.map((link) => linkRow(auth, taskId, updateId, link)))
  if (error) console.error('[marketing.insertLinks]', error.message)
  return !error
}

/**
 * Si el registro falla, lo que quien llama acaba de subir se borra (el bucket solo le deja
 * borrar lo suyo). Si falló porque la ruta ya era de otro archivo, no se toca nada.
 */
async function cleanupAfter(
  result: InsertFilesResult,
  files: ReadonlyArray<UploadedTaskFile>,
  op: string,
) {
  if (result !== 'error') return
  await removeObjects(
    files.map((file) => file.path),
    op,
  )
}

/**
 * Antes de subir: el servidor valida tipo y peso y da las rutas. El archivo va
 * después directo del navegador al bucket con la sesión de la persona (una
 * Server Action no puede llevar un video), y al final se registra.
 */
export async function prepareTaskUploads(
  slug: string,
  input: {
    taskId: string
    files: Array<{ fileName: string; mimeType: string; sizeBytes: number }>
  },
): Promise<MarketingResult<{ uploads: Array<{ path: string; mimeType: string }> }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = prepareUploadsSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { data: task } = await supabase
    .from('marketing_tasks')
    .select('id')
    .eq('tenant_id', auth.tenantId)
    .eq('id', parsed.data.taskId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!task) return { ok: false, message: GONE }

  const uploads: Array<{ path: string; mimeType: string }> = []
  for (const file of parsed.data.files) {
    const check = checkTaskFile({ name: file.fileName, type: file.mimeType, size: file.sizeBytes })
    if (!check.ok)
      return { ok: false, message: `${cleanFileName(file.fileName)}: ${check.message}` }
    uploads.push({
      path: taskFilePath(auth.tenantId, parsed.data.taskId, randomUUID(), check.extension),
      mimeType: check.mimeType,
    })
  }
  return { ok: true, data: { uploads } }
}

/** Registra archivos ya subidos a «Adjuntos» (los de una actualización van con ella). */
export async function registerTaskFiles(
  slug: string,
  input: { taskId: string; files: UploadedTaskFile[] },
): Promise<MarketingResult<{ saved: number }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = registerFilesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const files = validUploads(parsed.data.files, auth.tenantId, parsed.data.taskId)
  if (!files) return { ok: false, message: TASK_FILE_MESSAGES.upload }

  const inserted = await insertFileRows(auth, parsed.data.taskId, null, files)
  if (inserted !== 'ok') {
    await cleanupAfter(inserted, files, 'registerFiles')
    return { ok: false, message: 'No pudimos guardar los archivos.' }
  }

  revalidate(slug)
  return { ok: true, data: { saved: files.length } }
}

/** Una actualización o una respuesta: texto (con etiquetas e imágenes) y archivos ya subidos. */
export async function postTaskUpdate(
  slug: string,
  input: {
    taskId: string
    body: string
    files?: UploadedTaskFile[]
    links?: TaskLinkInput[]
    id?: string
    parentId?: string
    rich?: RichSegment[]
  },
): Promise<MarketingResult<{ updateId: string }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = postUpdateSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { taskId, body, parentId, rich } = parsed.data

  const files = validUploads(parsed.data.files, auth.tenantId, taskId)
  if (!files) return { ok: false, message: TASK_FILE_MESSAGES.upload }

  const supabase = await createClient()
  const updateId = parsed.data.id ?? randomUUID()
  const { error } = await supabase.from('marketing_task_updates').insert({
    id: updateId,
    tenant_id: auth.tenantId,
    task_id: taskId,
    author_id: auth.userId,
    parent_id: parentId ?? null,
    body,
    rich: rich && rich.length > 0 ? rich : null,
  })

  if (error) {
    console.error('[marketing.postUpdate]', error.message)
    await cleanupAfter('error', files, 'postUpdate')
    if (error.code === '23503') return { ok: false, message: GONE }
    // P0002: el mensaje que respondía se borró mientras escribía. La base ya lo dice en palabras.
    if (error.code === 'P0002') return { ok: false, message: error.message }
    return { ok: false, message: 'No pudimos publicar la actualización.' }
  }

  const [saved, linked] = await Promise.all([
    insertFileRows(auth, taskId, updateId, files),
    insertLinkRows(auth, taskId, updateId, parsed.data.links),
  ])
  if (saved !== 'ok' || !linked) {
    // Entero o nada: el mensaje vuelve al campo, y publicarlo de nuevo no lo repite.
    const { error: undoError } = await supabase.rpc('marketing_set_update_deleted', {
      p_update: updateId,
      p_deleted: true,
    })
    if (undoError) console.error('[marketing.postUpdate.undo]', undoError.message)
    await cleanupAfter(saved, files, 'postUpdate.files')
    revalidate(slug)
    return { ok: false, message: 'No pudimos guardar los adjuntos. Probá publicar de nuevo.' }
  }

  revalidate(slug)
  return { ok: true, data: { updateId } }
}

export async function editTaskUpdate(
  slug: string,
  input: {
    id: string
    body: string
    rich: RichSegment[]
    files?: UploadedTaskFile[]
    links?: TaskLinkInput[]
  },
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = editUpdateSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { id, body, rich } = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_task_updates')
    .update({ body, rich })
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .eq('author_id', auth.userId)
    .is('deleted_at', null)
    .select('task_id')
  if (error) {
    console.error('[marketing.editUpdate]', error.message)
    return { ok: false, message: 'No pudimos guardar la actualización.' }
  }
  const taskId = ((data ?? []) as Array<{ task_id: string }>)[0]?.task_id
  if (!taskId) return { ok: false, message: 'Solo quien la escribió puede editarla.' }

  const files = validUploads(parsed.data.files, auth.tenantId, taskId)
  const [saved, linked] = await Promise.all([
    files ? insertFileRows(auth, taskId, id, files) : ('error' as const),
    insertLinkRows(auth, taskId, id, parsed.data.links),
  ])
  if (saved !== 'ok' || !linked) {
    await cleanupAfter(saved, files ?? [], 'editUpdate.files')
    revalidate(slug)
    return { ok: false, message: 'Se guardó el texto, pero no los adjuntos nuevos.' }
  }

  revalidate(slug)
  return { ok: true }
}

/** Borra un mensaje con sus respuestas y adjuntos, o los trae de vuelta. */
export async function setTaskUpdateDeleted(
  slug: string,
  input: { id: string; deleted: boolean },
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = deletedSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { error } = await supabase.rpc('marketing_set_update_deleted', {
    p_update: parsed.data.id,
    p_deleted: parsed.data.deleted,
  })
  if (error) {
    if (error.code === 'P0002' || error.code === '42501') {
      return { ok: false, message: error.message }
    }
    console.error('[marketing.setUpdateDeleted]', error.message)
    return { ok: false, message: NOT_SAVED }
  }

  revalidate(slug)
  return { ok: true }
}

/** «Me gusta»: cada uno pone y saca el suyo. */
export async function setUpdateLike(
  slug: string,
  input: { updateId: string; on: boolean },
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = likeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const { updateId, on } = parsed.data

  const supabase = await createClient()
  const likes = supabase.from('marketing_task_update_likes')
  const { error } = on
    ? await likes.insert({ tenant_id: auth.tenantId, update_id: updateId, user_id: auth.userId })
    : await likes
        .delete()
        .eq('tenant_id', auth.tenantId)
        .eq('update_id', updateId)
        .eq('user_id', auth.userId)
  // 23505: ya le gustaba (dos toques, dos pantallas). Quedó como se pidió.
  if (error && error.code !== '23505') {
    console.error('[marketing.like]', error.message)
    return { ok: false, message: NOT_SAVED }
  }
  return { ok: true }
}

/** Marca leídos esos avisos (`null`: todos los míos). */
export async function readNotices(
  slug: string,
  rawIds: string[] | null,
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = readNoticesSchema.safeParse(rawIds)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const mine = supabase
    .from('marketing_task_notices')
    .update({ read_at: new Date().toISOString() })
    .eq('tenant_id', auth.tenantId)
    .eq('user_id', auth.userId)
    .is('read_at', null)
  const { error } = await (parsed.data ? mine.in('id', parsed.data) : mine)
  if (error) {
    console.error('[marketing.readNotices]', error.message)
    return { ok: false, message: NOT_SAVED }
  }

  revalidate(slug)
  return { ok: true }
}

export async function addTaskLink(
  slug: string,
  input: { taskId: string; url: string; title?: string },
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = addLinkSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { error } = await supabase
    .from('marketing_task_files')
    .insert(linkRow(auth, parsed.data.taskId, null, parsed.data))
  if (error) {
    console.error('[marketing.addLink]', error.message)
    return { ok: false, message: error.code === '23503' ? GONE : 'No pudimos guardar el link.' }
  }

  revalidate(slug)
  return { ok: true }
}

export async function deleteTaskFile(slug: string, rawId: string): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }
  const id = parseId(rawId)
  if (!id) return { ok: false, message: 'Ese archivo ya no está.' }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_task_files')
    .delete()
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .select('storage_path, task_id')
  if (error) {
    console.error('[marketing.deleteFile]', error.message)
    return { ok: false, message: 'No pudimos sacar el archivo.' }
  }
  if (!data || data.length === 0) {
    return { ok: false, message: 'Solo quien lo subió o un socio puede sacarlo.' }
  }

  const rows = (data ?? []) as Array<{ storage_path: string | null; task_id: string }>
  await removeObjects(
    rows.flatMap((file) => (file.storage_path ? [file.storage_path] : [])),
    'deleteFile',
  )
  const taskId = rows[0]?.task_id
  if (taskId) await touchTask(auth.tenantId, taskId)

  revalidate(slug)
  return { ok: true }
}

/** Un link firmado para bajar el archivo con su nombre de verdad (no el uuid del bucket). */
export async function getTaskFileDownloadUrl(
  slug: string,
  rawId: string,
): Promise<MarketingResult<{ url: string }>> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }
  const id = parseId(rawId)
  if (!id) return { ok: false, message: 'Ese archivo ya no está.' }

  const supabase = await createClient()
  const { data } = await supabase
    .from('marketing_task_files')
    .select('storage_path, file_name')
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)
    .maybeSingle()
  const file = data as { storage_path: string | null; file_name: string } | null
  if (!file?.storage_path) return { ok: false, message: 'Ese archivo ya no está.' }

  const signed = await supabase.storage
    .from(TASK_FILES_BUCKET)
    .createSignedUrl(file.storage_path, SIGNED_URL_SECONDS, { download: file.file_name })
  if (signed.error || !signed.data?.signedUrl) {
    console.error('[marketing.downloadUrl]', signed.error?.message)
    return { ok: false, message: 'No pudimos preparar la descarga.' }
  }
  return { ok: true, data: { url: signed.data.signedUrl } }
}

// ──────────────────────────────────────────────
// Rutina de la semana (Orgánico)
// ──────────────────────────────────────────────

/**
 * Tildar = insertar la fila; destildar = borrarla. El `upsert` con
 * `ignoreDuplicates` hace el tilde idempotente: dos toques rápidos en el mismo
 * casillero no rompen el unique (routine_id, week_start, slot).
 */
export async function toggleRoutineCheck(
  slug: string,
  input: { routineId: string; weekStart: string; slot: number; done: boolean },
): Promise<MarketingActionState> {
  const auth = await authorize(slug)
  if (!auth) return { ok: false, message: NO_PERMISSION }

  const parsed = routineCheckSchema.safeParse({
    routine_id: input.routineId,
    week_start: input.weekStart,
    slot: input.slot,
    done: input.done,
  })
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()

  if (parsed.data.done) {
    const { error } = await supabase.from('marketing_routine_checks').upsert(
      {
        tenant_id: auth.tenantId,
        routine_id: parsed.data.routine_id,
        week_start: parsed.data.week_start,
        slot: parsed.data.slot,
        completed_by: auth.userId,
      },
      { onConflict: 'routine_id,week_start,slot', ignoreDuplicates: true },
    )
    if (error) {
      console.error('[marketing.checkRoutine]', error.message)
      return { ok: false, message: 'No pudimos marcar la rutina.' }
    }
  } else {
    const { error } = await supabase
      .from('marketing_routine_checks')
      .delete()
      .eq('tenant_id', auth.tenantId)
      .eq('routine_id', parsed.data.routine_id)
      .eq('week_start', parsed.data.week_start)
      .eq('slot', parsed.data.slot)
    if (error) {
      console.error('[marketing.uncheckRoutine]', error.message)
      return { ok: false, message: 'No pudimos desmarcar la rutina.' }
    }
  }

  revalidate(slug)
  return { ok: true }
}

export async function saveRoutine(
  slug: string,
  _prev: MarketingActionState,
  formData: FormData,
): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: 'La rutina la arma un socio.' }

  const parsed = routineUpsertSchema.safeParse({
    id: formData.get('id'),
    title: formData.get('title'),
    description: formData.get('description'),
    slots: formData.get('slots'),
  })
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }

  const supabase = await createClient()
  const { id, ...fields } = parsed.data

  if (id) {
    const { error } = await supabase
      .from('marketing_routines')
      .update(fields)
      .eq('id', id)
      .eq('tenant_id', auth.tenantId)
    if (error) {
      console.error('[marketing.updateRoutine]', error.message)
      return { ok: false, message: 'No pudimos guardar la rutina.' }
    }

    // Bajar el cupo (3 → 1) dejaba tildes en slots que ya no se dibujan: no se
    // podían destildar desde la UI, contaban como hechos y reaparecían si el
    // cupo volvía a subir en la misma semana.
    const { error: pruneError } = await supabase
      .from('marketing_routine_checks')
      .delete()
      .eq('tenant_id', auth.tenantId)
      .eq('routine_id', id)
      .gte('slot', fields.slots)
    if (pruneError) {
      console.error('[marketing.pruneRoutineChecks]', pruneError.message)
    }
  } else {
    // Al fondo de la lista: el orden lo define quien la crea, no el alfabeto.
    const { data: last } = await supabase
      .from('marketing_routines')
      .select('position')
      .eq('tenant_id', auth.tenantId)
      .order('position', { ascending: false })
      .limit(1)
      .maybeSingle()

    const { error } = await supabase.from('marketing_routines').insert({
      tenant_id: auth.tenantId,
      ...fields,
      position: ((last?.position as number | undefined) ?? 0) + 1,
    })
    if (error) {
      console.error('[marketing.createRoutine]', error.message)
      return { ok: false, message: 'No pudimos crear la rutina.' }
    }
  }

  revalidate(slug)
  return { ok: true }
}

export async function deleteRoutine(slug: string, rawId: string): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: 'La rutina la arma un socio.' }
  const id = parseId(rawId)
  if (!id) return { ok: false, message: 'Esa rutina ya no está.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('marketing_routines')
    .delete()
    .eq('id', id)
    .eq('tenant_id', auth.tenantId)

  if (error) {
    console.error('[marketing.deleteRoutine]', error.message)
    return { ok: false, message: 'No pudimos eliminar la rutina.' }
  }

  revalidate(slug)
  return { ok: true }
}

/**
 * Carga el checklist sugerido de una. Es el estado vacío de la rutina: en vez
 * de una pantalla en blanco, una base razonable que después se edita. No hace
 * nada si ya hay rutinas (un doble click no duplica todo).
 */
export async function seedSuggestedRoutines(slug: string): Promise<MarketingActionState> {
  const auth = await authorize(slug, 'owner')
  if (!auth) return { ok: false, message: 'La rutina la arma un socio.' }

  const supabase = await createClient()
  const { count, error: countError } = await supabase
    .from('marketing_routines')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', auth.tenantId)

  if (countError) {
    console.error('[marketing.seedRoutines.count]', countError.message)
    return { ok: false, message: 'No pudimos cargar el checklist.' }
  }
  if ((count ?? 0) > 0) return { ok: true }

  const { error } = await supabase.from('marketing_routines').insert(
    SUGGESTED_ROUTINES.map((routine, index) => ({
      tenant_id: auth.tenantId,
      title: routine.title,
      description: routine.description,
      slots: routine.slots,
      position: index,
    })),
  )

  if (error) {
    console.error('[marketing.seedRoutines]', error.message)
    return { ok: false, message: 'No pudimos cargar el checklist.' }
  }

  revalidate(slug)
  return { ok: true }
}
