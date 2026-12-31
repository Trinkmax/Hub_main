import 'server-only'
import { createClient } from '@/lib/supabase/server'
import type { TenantRole } from '@/lib/tenant/types'
import {
  type BoardField,
  type BoardGroup,
  type BoardTask,
  type FieldOption,
  memberName,
  type TeamMember,
} from './board'
import { GROUP_VISIBILITIES, isGroupColor, isTaskStatus } from './constants'
import { SIGNED_URL_SECONDS, TASK_FILES_BUCKET } from './files'
import { isNoticeKind, type NoticeRow } from './notices'
import { parseRich, type RichSegment } from './rich'

export type { BoardField, BoardGroup, BoardTask, TeamMember } from './board'

/**
 * Cuántas de «Completados» trae el tablero. Lo demás viene entero; lo completado se acumula mes a
 * mes y para mirarlo alcanza con lo último. El total real viaja aparte.
 */
const ARCHIVED_LIMIT = 300

// ──────────────────────────────────────────────
// Filas → tablero (las usan también las acciones)
// ──────────────────────────────────────────────

export const GROUP_COLUMNS = 'id, name, color, position, columns, visibility'

export type GroupRow = {
  id: string
  name: string
  color: string
  position: number | string
  columns: unknown
  visibility: string
}

/** Un objeto json con solo los valores del tipo esperado. */
function pickValues<T>(value: unknown, is: (item: unknown) => item is T): Record<string, T> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, T] => is(entry[1])),
  )
}
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isString = (value: unknown): value is string => typeof value === 'string'

export function toBoardGroup(row: GroupRow): BoardGroup {
  return {
    id: row.id,
    name: row.name,
    color: isGroupColor(row.color) ? row.color : 'forest',
    position: Number(row.position) || 0,
    columns: pickValues(row.columns, isBoolean),
    visibility: GROUP_VISIBILITIES.find((visibility) => visibility === row.visibility) ?? 'team',
  }
}

type FieldRow = { id: string; name: string; options: unknown; position: number | string }

function toBoardField(row: FieldRow): BoardField {
  const options = Array.isArray(row.options) ? (row.options as unknown[]) : []
  return {
    id: row.id,
    name: row.name,
    position: Number(row.position) || 0,
    options: options.flatMap((option): FieldOption[] => {
      const { id, label, color } = (option ?? {}) as Partial<Record<keyof FieldOption, unknown>>
      if (!isString(id) || !isString(label)) return []
      return [{ id, label, color: isGroupColor(color) ? color : 'slate' }]
    }),
  }
}

/** Lo propio de la tarea, sin lo que cuelga de ella. */
export const TASK_COLUMNS = [
  'id',
  'group_id',
  'title',
  'status',
  'due_date',
  'notes',
  'position',
  'fields',
  'created_by',
  'created_at',
  'completed_at',
  'archived_at',
  'updated_at',
].join(', ')

/**
 * Las tareas con sus personas y la cantidad de actualizaciones y archivos, en un solo viaje. Los
 * `!fk` desambiguan: `marketing_task_files` también cuelga de las actualizaciones y PostgREST
 * vería dos caminos.
 */
const TASK_WITH_COUNTS = [
  TASK_COLUMNS,
  'people:marketing_task_people!mtp_task_same_tenant(user_id, role)',
  'updates:marketing_task_updates!mtu_task_same_tenant(count)',
  'files:marketing_task_files!mtf_task_same_tenant(count)',
].join(', ')

export type TaskRow = {
  id: string
  group_id: string
  title: string
  status: string
  due_date: string | null
  notes: string | null
  position: number | string
  fields: unknown
  created_by: string | null
  created_at: string
  completed_at: string | null
  archived_at: string | null
  updated_at: string
  people?: Array<{ user_id: string; role: string }> | null
  updates?: Array<{ count: number }> | null
  files?: Array<{ count: number }> | null
}

export function toBoardTask(row: TaskRow): BoardTask | null {
  if (!isTaskStatus(row.status)) return null
  const people = row.people ?? []
  return {
    id: row.id,
    groupId: row.group_id,
    title: row.title,
    status: row.status,
    dueDate: row.due_date,
    notes: row.notes,
    position: Number(row.position) || 0,
    responsibleIds: people.filter((p) => p.role === 'responsible').map((p) => p.user_id),
    involvedIds: people.filter((p) => p.role === 'involved').map((p) => p.user_id),
    fields: pickValues(row.fields, isString),
    updatesCount: row.updates?.[0]?.count ?? 0,
    filesCount: row.files?.[0]?.count ?? 0,
    createdBy: row.created_by,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    archivedAt: row.archived_at,
    updatedAt: row.updated_at,
  }
}

// ──────────────────────────────────────────────
// El tablero
// ──────────────────────────────────────────────

export type TaskBoardData = {
  groups: BoardGroup[]
  /** Las columnas propias del bar («Sucursal»). */
  fields: BoardField[]
  tasks: BoardTask[]
  /** Todas las listas del bar, estén o no en «Completados». */
  doneTotal: number
  /** Las de «Completados» (el tablero trae solo las últimas `ARCHIVED_LIMIT`). */
  archivedTotal: number
}

/** El tablero entero de un bar. RLS manda: llama con la sesión de quien mira. */
export async function loadTaskBoard(tenantId: string): Promise<TaskBoardData> {
  const supabase = await createClient()

  // Los mensajes y archivos borrados siguen en la base (se pueden deshacer): no se cuentan.
  const tasksQuery = (count?: 'exact') =>
    supabase
      .from('marketing_tasks')
      .select(TASK_WITH_COUNTS, count ? { count } : undefined)
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .is('updates.deleted_at', null)
      .is('files.deleted_at', null)

  const [groupsRes, fieldsRes, liveRes, archivedRes] = await Promise.all([
    supabase
      .from('marketing_task_groups')
      .select(GROUP_COLUMNS)
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true }),
    supabase
      .from('marketing_task_fields')
      .select('id, name, options, position')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true }),
    tasksQuery().is('archived_at', null).order('position', { ascending: true }),
    tasksQuery('exact')
      .not('archived_at', 'is', null)
      .order('archived_at', { ascending: false })
      .limit(ARCHIVED_LIMIT),
  ])

  // Un error de lectura no puede verse como «no hay grupos» (el dueño los crearía de nuevo):
  // se corta acá y la pantalla muestra el error con «Reintentar» (tareas/error.tsx).
  const error = groupsRes.error ?? fieldsRes.error ?? liveRes.error ?? archivedRes.error
  if (error) {
    console.error('[marketing.loadBoard]', error.message)
    throw new Error('No pudimos leer el tablero de tareas.')
  }

  const toTasks = (data: unknown): BoardTask[] =>
    ((data ?? []) as TaskRow[]).flatMap((row) => toBoardTask(row) ?? [])
  const live = toTasks(liveRes.data)
  const archived = toTasks(archivedRes.data)
  const archivedTotal = archivedRes.count ?? archived.length

  return {
    groups: ((groupsRes.data ?? []) as GroupRow[]).map(toBoardGroup),
    fields: ((fieldsRes.data ?? []) as FieldRow[]).map(toBoardField),
    tasks: [...live, ...archived],
    doneTotal: live.filter((task) => task.status === 'done').length + archivedTotal,
    archivedTotal,
  }
}

/** Cuántos avisos trae la campanita. La base los guarda quince días. */
const NOTICES_LIMIT = 200

/** Los avisos de una persona, de lo último a lo primero. Si no se pueden leer, el tablero anda igual. */
export async function loadNotices(tenantId: string, userId: string): Promise<NoticeRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('marketing_task_notices')
    .select(
      'id, actor_id, task_id, task_title, update_id, kind, field_id, old_value, new_value, excerpt, read_at, created_at, update:marketing_task_updates!mtn_update_same_tenant(deleted_at)',
    )
    .eq('tenant_id', tenantId)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(NOTICES_LIMIT)
  if (error) {
    console.error('[marketing.loadNotices]', error.message)
    return []
  }

  type Raw = {
    id: string
    actor_id: string
    task_id: string
    task_title: string
    update_id: string | null
    kind: string
    field_id: string | null
    old_value: unknown
    new_value: unknown
    excerpt: string | null
    read_at: string | null
    created_at: string
    update: { deleted_at: string | null } | null
  }
  return ((data ?? []) as unknown as Raw[]).flatMap((row): NoticeRow[] => {
    // El mensaje se borró: el aviso ya no lleva a ningún lado.
    if (!isNoticeKind(row.kind) || (row.update_id && row.update?.deleted_at)) return []
    return [
      {
        id: row.id,
        actorId: row.actor_id,
        taskId: row.task_id,
        taskTitle: row.task_title,
        updateId: row.update_id,
        kind: row.kind,
        fieldId: row.field_id,
        oldValue: row.old_value,
        newValue: row.new_value,
        excerpt: row.excerpt,
        read: row.read_at !== null,
        createdAt: row.created_at,
      },
    ]
  })
}

/**
 * La gente asignable. Sale del RPC `get_marketing_team` porque los nombres están
 * repartidos entre `auth.users` (inaccesible vía PostgREST) y
 * `reservation_managers`. Todos los que tienen el permiso de Tareas.
 */
export async function listMarketingTeam(tenantId: string): Promise<TeamMember[]> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_marketing_team', { p_tenant: tenantId })

  if (error) {
    console.error('[marketing.listTeam]', error.message)
    return []
  }

  return ((data ?? []) as Array<{ member_id: string; member_name: string; member_role: string }>)
    .filter((row) => typeof row.member_id === 'string')
    .map((row) => ({
      id: row.member_id,
      name: memberName(row.member_name ?? ''),
      role: row.member_role as TenantRole,
    }))
}

// ──────────────────────────────────────────────
// El panel de una tarea
// ──────────────────────────────────────────────

export type TaskFileRow = {
  id: string
  kind: 'file' | 'link'
  name: string
  /** Archivo: URL firmada para verlo (1 h). Link: el link. Null si no se pudo firmar. */
  url: string | null
  /** La foto más liviana (Supabase la achica). */
  thumbUrl: string | null
  mimeType: string | null
  sizeBytes: number | null
  updateId: string | null
  createdBy: string | null
  createdAt: string
}

export type TaskUpdateRow = {
  id: string
  /** El mensaje que responde (un solo nivel). */
  parentId: string | null
  authorId: string | null
  /** En texto plano. */
  body: string
  /** Con sus etiquetas e imágenes; `null` en los de antes y en los de Tex. */
  rich: RichSegment[] | null
  createdAt: string
  edited: boolean
  /** A quiénes les gusta. */
  likedBy: string[]
  files: TaskFileRow[]
}

export type TaskDetail = {
  taskId: string
  updates: TaskUpdateRow[]
  /** Todos los adjuntos de la tarea (los de los mensajes también), lo último arriba. */
  files: TaskFileRow[]
}

const THUMB_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'])

/**
 * El detalle de una tarea para el panel. `null` = la tarea ya no está; `'error'` = no se pudo
 * leer (la pantalla ofrece reintentar en vez de decir «no hay nada»).
 */
export async function loadTaskDetail(
  tenantId: string,
  taskId: string,
): Promise<TaskDetail | null | 'error'> {
  const supabase = await createClient()

  const [taskRes, updatesRes, filesRes] = await Promise.all([
    supabase
      .from('marketing_tasks')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('id', taskId)
      .is('deleted_at', null)
      .maybeSingle(),
    supabase
      .from('marketing_task_updates')
      .select(
        'id, parent_id, author_id, body, rich, created_at, edited_at, likes:marketing_task_update_likes!mtul_update_same_tenant(user_id)',
      )
      .eq('tenant_id', tenantId)
      .eq('task_id', taskId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(300),
    supabase
      .from('marketing_task_files')
      .select(
        'id, kind, storage_path, url, file_name, mime_type, size_bytes, update_id, created_by, created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('task_id', taskId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(300),
  ])

  if (taskRes.error || updatesRes.error || filesRes.error) {
    console.error(
      '[marketing.detail]',
      taskRes.error?.message ?? updatesRes.error?.message ?? filesRes.error?.message,
    )
    return 'error'
  }
  if (!taskRes.data) return null

  type FileRaw = {
    id: string
    kind: 'file' | 'link'
    storage_path: string | null
    url: string | null
    file_name: string
    mime_type: string | null
    size_bytes: number | string | null
    update_id: string | null
    created_by: string | null
    created_at: string
  }
  const rawFiles = (filesRes.data ?? []) as FileRaw[]

  // Una sola firma para todos los archivos; las miniaturas, una por foto.
  const bucket = supabase.storage.from(TASK_FILES_BUCKET)
  const paths = rawFiles.flatMap((file) => (file.storage_path ? [file.storage_path] : []))
  const signedByPath = new Map<string, string>()
  const thumbByPath = new Map<string, string>()
  if (paths.length > 0) {
    const [signed, thumbs] = await Promise.all([
      bucket.createSignedUrls(paths, SIGNED_URL_SECONDS),
      Promise.all(
        rawFiles
          .filter((file) => file.storage_path && THUMB_MIMES.has(file.mime_type ?? ''))
          .map(async (file) => {
            const path = file.storage_path as string
            const res = await bucket.createSignedUrl(path, SIGNED_URL_SECONDS, {
              // Entera (sin `contain` recorta los costados): la misma sirve chica en la lista y ancha
              // adentro de un mensaje.
              transform: { width: 960, resize: 'contain', quality: 75 },
            })
            return res.data?.signedUrl ? ([path, res.data.signedUrl] as const) : null
          }),
      ),
    ])
    if (signed.error) console.error('[marketing.detail.sign]', signed.error.message)
    for (const item of signed.data ?? []) {
      if (item.path && item.signedUrl) signedByPath.set(item.path, item.signedUrl)
    }
    for (const entry of thumbs) if (entry) thumbByPath.set(entry[0], entry[1])
  }

  const files: TaskFileRow[] = rawFiles.map((file) => ({
    id: file.id,
    kind: file.kind,
    name: file.file_name,
    url:
      file.kind === 'link'
        ? file.url
        : file.storage_path
          ? (signedByPath.get(file.storage_path) ?? null)
          : null,
    thumbUrl: file.storage_path ? (thumbByPath.get(file.storage_path) ?? null) : null,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes === null ? null : Number(file.size_bytes),
    updateId: file.update_id,
    createdBy: file.created_by,
    createdAt: file.created_at,
  }))

  const filesByUpdate = new Map<string, TaskFileRow[]>()
  for (const file of files) {
    if (!file.updateId) continue
    const list = filesByUpdate.get(file.updateId)
    if (list) list.push(file)
    else filesByUpdate.set(file.updateId, [file])
  }

  type UpdateRaw = {
    id: string
    parent_id: string | null
    author_id: string | null
    body: string
    rich: unknown
    created_at: string
    edited_at: string | null
    likes: Array<{ user_id: string }> | null
  }
  const updates: TaskUpdateRow[] = ((updatesRes.data ?? []) as unknown as UpdateRaw[]).map(
    (row) => ({
      id: row.id,
      parentId: row.parent_id,
      authorId: row.author_id,
      body: row.body,
      rich: parseRich(row.rich),
      createdAt: row.created_at,
      edited: row.edited_at !== null,
      likedBy: (row.likes ?? []).map((like) => like.user_id),
      files: (filesByUpdate.get(row.id) ?? []).slice().reverse(),
    }),
  )

  return { taskId, updates, files }
}

// ──────────────────────────────────────────────
// Rutina de la semana (Orgánico)
// ──────────────────────────────────────────────

export type RoutineRow = {
  id: string
  title: string
  description: string | null
  slots: number
  position: number
  /** Índices de slot ya tildados en la semana pedida. */
  doneSlots: number[]
}

/** El checklist orgánico de UNA semana, con los tildes ya cruzados. */
export async function listRoutinesForWeek(
  tenantId: string,
  weekStart: string,
): Promise<RoutineRow[]> {
  const supabase = await createClient()

  const [routinesRes, checksRes] = await Promise.all([
    supabase
      .from('marketing_routines')
      .select('id, title, description, slots, position')
      .eq('tenant_id', tenantId)
      .eq('active', true)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true }),
    supabase
      .from('marketing_routine_checks')
      .select('routine_id, slot')
      .eq('tenant_id', tenantId)
      .eq('week_start', weekStart),
  ])

  if (routinesRes.error) {
    console.error('[marketing.listRoutines]', routinesRes.error.message)
    return []
  }
  if (checksRes.error) {
    console.error('[marketing.listRoutineChecks]', checksRes.error.message)
  }

  const bySlot = new Map<string, number[]>()
  for (const check of (checksRes.data ?? []) as Array<{ routine_id: string; slot: number }>) {
    const list = bySlot.get(check.routine_id)
    if (list) list.push(check.slot)
    else bySlot.set(check.routine_id, [check.slot])
  }

  return ((routinesRes.data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    description: (row.description as string | null) ?? null,
    slots: row.slots as number,
    position: row.position as number,
    doneSlots: bySlot.get(row.id as string) ?? [],
  }))
}
