'use client'

import {
  addTaskLink,
  deleteTaskFile,
  editTaskUpdate,
  postTaskUpdate,
} from '@/lib/marketing/actions'
import { fileIdOf, linkLabel, type TaskFileKind, taskFileKind } from '@/lib/marketing/files'
import type { TaskFileRow, TaskUpdateRow } from '@/lib/marketing/queries'
import { MESSAGE_MAX, type RichSegment, richOf, richToText } from '@/lib/marketing/rich'
import type { TaskLinkInput, UploadedTaskFile } from '@/lib/marketing/schemas'
import type { Outcome } from './commands'
import { discardUploads, uploadTaskFiles } from './upload'

/** Una imagen adentro del texto. Con `file` es nueva; sin él, ya estaba guardada. */
export type DraftImage = { id: string; name: string; src: string; file?: File }

/** Lo que va abajo del texto: un archivo nuevo, un link nuevo o algo que ya estaba. */
export type DraftAttachment = {
  id: string
  name: string
  kind: TaskFileKind
  file?: File
  link?: TaskLinkInput
}

/** Un mensaje a medio escribir. */
export type Draft = {
  segments: RichSegment[]
  images: DraftImage[]
  attachments: DraftAttachment[]
}

export function isEmptyDraft(draft: Draft): boolean {
  return draft.segments.length === 0 && draft.attachments.length === 0
}

export function hasUploads(draft: Draft): boolean {
  return [...draft.images, ...draft.attachments].some((item) => item.file)
}

export function linkAttachment(url: string, name: string): DraftAttachment {
  const title = name || linkLabel(url)
  return { id: crypto.randomUUID(), name: title, kind: 'link', link: { url, title } }
}

const isInline = (file: TaskFileRow) =>
  taskFileKind(file.kind, file.mimeType) === 'image' && Boolean(file.thumbUrl ?? file.url)

/** Un mensaje publicado, para volver a editarlo. */
export function draftOf(update: TaskUpdateRow): Draft {
  const images = update.files.filter(isInline)
  const segments = richOf(update).filter(
    (segment) => !('i' in segment) || images.some((image) => image.id === segment.i),
  )
  const placed = new Set(segments.flatMap((segment) => ('i' in segment ? [segment.i] : [])))
  return {
    segments: [
      ...segments,
      // Las que se mandaron sin ubicarlas en el texto van al final.
      ...images.filter((image) => !placed.has(image.id)).map((image) => ({ i: image.id })),
    ],
    images: images.map((image) => ({
      id: image.id,
      name: image.name,
      src: image.thumbUrl ?? image.url ?? '',
    })),
    attachments: update.files
      .filter((file) => !isInline(file))
      .map((file) => ({
        id: file.id,
        name: file.name,
        kind: taskFileKind(file.kind, file.mimeType),
      })),
  }
}

type Target = {
  slug: string
  taskId: string
  nameOf: (userId: string) => string
}

type Ready = {
  body: string
  rich: RichSegment[]
  files: UploadedTaskFile[]
  links: TaskLinkInput[]
}

/** Sube lo nuevo y deja el mensaje como lo espera la acción. Si algo no sube, no se publica nada. */
async function prepare(
  { slug, taskId, nameOf }: Target,
  draft: Draft,
): Promise<{ ok: true; data: Ready } | { ok: false; message: string }> {
  const used = new Set(draft.segments.flatMap((segment) => ('i' in segment ? [segment.i] : [])))
  const pending = [
    ...draft.images.filter((image) => used.has(image.id)),
    ...draft.attachments,
  ].flatMap(({ id, file }) => (file ? [{ id, file }] : []))
  const body = richToText(draft.segments, nameOf)
  if (body.length > MESSAGE_MAX) {
    return { ok: false, message: 'El mensaje es demasiado largo. Dividilo en dos.' }
  }

  const savedIds = new Map<string, string>()
  const files: UploadedTaskFile[] = []
  if (pending.length > 0) {
    const { stored, failed } = await uploadTaskFiles(
      slug,
      taskId,
      pending.map((item) => item.file),
    )
    const [first] = failed
    if (first) {
      await discardUploads([...stored.values()].map((file) => file.path))
      return {
        ok: false,
        message: `No se pudo subir ${first.name}: ${first.message} Tu texto sigue acá.`,
      }
    }
    for (const { id, file } of pending) {
      const saved = stored.get(file)
      const savedId = saved && fileIdOf(saved.path)
      if (!saved || !savedId) continue
      files.push(saved)
      savedIds.set(id, savedId)
    }
  }

  return {
    ok: true,
    data: {
      body,
      rich: draft.segments.map((segment) =>
        'i' in segment ? { i: savedIds.get(segment.i) ?? segment.i } : segment,
      ),
      files,
      links: draft.attachments.flatMap(({ link }) => link ?? []),
    },
  }
}

export async function publishDraft(
  target: Target,
  draft: Draft,
  message: { id: string; parentId: string | null },
): Promise<Outcome> {
  const ready = await prepare(target, draft)
  if (!ready.ok) return ready
  const result = await postTaskUpdate(target.slug, {
    ...ready.data,
    taskId: target.taskId,
    id: message.id,
    parentId: message.parentId ?? undefined,
  })
  return result.ok ? { ok: true } : result
}

/** Guarda un mensaje editado; lo que se le quitó, se borra. */
export async function saveDraft(
  target: Target,
  draft: Draft,
  original: TaskUpdateRow,
): Promise<Outcome> {
  const ready = await prepare(target, draft)
  if (!ready.ok) return ready
  const result = await editTaskUpdate(target.slug, { id: original.id, ...ready.data })
  if (!result.ok) return result

  const kept = new Set([
    ...draft.segments.flatMap((segment) => ('i' in segment ? [segment.i] : [])),
    ...draft.attachments.map((attachment) => attachment.id),
  ])
  for (const file of original.files) {
    if (kept.has(file.id)) continue
    const removed = await deleteTaskFile(target.slug, file.id)
    if (!removed.ok) return removed
  }
  return { ok: true }
}

export async function saveLink(
  { slug, taskId }: Pick<Target, 'slug' | 'taskId'>,
  link: TaskLinkInput,
): Promise<Outcome> {
  return addTaskLink(slug, { taskId, ...link })
}
