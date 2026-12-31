'use client'

import { useRef, useState } from 'react'
import { deleteTaskFile, registerTaskFiles } from '@/lib/marketing/actions'
import { formatBytes, TASK_FILE_ACCEPT, taskFileKind } from '@/lib/marketing/files'
import type { TaskFileRow } from '@/lib/marketing/queries'
import { formatMoment } from '@/lib/marketing/week'
import { useBoard } from './board-context'
import type { Say } from './commands'
import { saveLink } from './draft'
import { FileIcon } from './file-icon'
import { discardUploads, uploadTaskFiles } from './upload'
import type { DetailState } from './use-task-detail'

/** «Adjuntos»: todo lo que se sumó a la tarea, suelto o adentro de un mensaje. */
export function Attachments({
  taskId,
  state,
  say,
  onView,
}: {
  taskId: string
  state: DetailState
  say: Say
  onView: (file: TaskFileRow) => void
}) {
  const { slug, me, canManage, nameOf, ui } = useBoard()
  const picker = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(0)
  const { detail, problem, reload, mutate } = state

  async function upload(files: File[]) {
    if (files.length === 0) return
    setUploading((count) => count + files.length)
    const { stored, failed } = await uploadTaskFiles(slug, taskId, files)
    if (stored.size > 0) {
      const saved = [...stored.values()]
      const ok = await mutate(
        (current) => current,
        async () => {
          const result = await registerTaskFiles(slug, { taskId, files: saved })
          return result.ok ? { ok: true } : result
        },
      )
      if (!ok) await discardUploads(saved.map((file) => file.path))
    }
    setUploading((count) => count - files.length)
    const [first] = failed
    if (first) say(`No se pudo subir ${first.name}: ${first.message}`)
  }

  return (
    <>
      <p className="mut sm">
        Acá se junta todo lo que se adjunta en las actualizaciones. Si pesa más de 50 MB, subilo a
        Drive y pegá el link.
      </p>
      <div className="act">
        <button
          type="button"
          className="btn"
          disabled={uploading > 0}
          onClick={() => picker.current?.click()}
        >
          {uploading > 0 ? 'Subiendo…' : 'Subir archivo'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() =>
            ui.dialog({
              kind: 'link',
              add: (url, name) =>
                void mutate(
                  (current) => current,
                  () => saveLink({ slug, taskId }, { url, title: name || undefined }),
                ),
            })
          }
        >
          Agregar link
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={TASK_FILE_ACCEPT}
          aria-label="Elegir archivos"
          onChange={(event) => {
            void upload([...(event.target.files ?? [])])
            event.target.value = ''
          }}
        />
      </div>

      {problem && !detail ? (
        <p className="mut">
          {problem}{' '}
          <button type="button" className="x" onClick={reload}>
            Probar de nuevo
          </button>
        </p>
      ) : detail?.files.length === 0 ? (
        <p className="mut">No hay adjuntos en esta tarea.</p>
      ) : null}

      {detail?.files.map((file) => {
        const kind = taskFileKind(file.kind, file.mimeType)
        const isLink = kind === 'link'
        return (
          <div key={file.id} className="f">
            {isLink ? (
              <span className="th">
                <FileIcon kind="link" />
              </span>
            ) : (
              <button
                type="button"
                className="th"
                aria-label={`Ver ${file.name}`}
                onClick={() => onView(file)}
              >
                {file.thumbUrl ? (
                  // biome-ignore lint/performance/noImgElement: dirección firmada y ya achicada por Supabase
                  <img src={file.thumbUrl} alt="" loading="lazy" />
                ) : (
                  <FileIcon kind={kind} />
                )}
              </button>
            )}
            <div>
              {isLink ? (
                <a className="nl" href={file.url ?? '#'} target="_blank" rel="noopener noreferrer">
                  {file.name}
                </a>
              ) : (
                <button type="button" className="nl" onClick={() => onView(file)}>
                  {file.name}
                </button>
              )}
              <div className="sm mut">
                {nameOf(file.createdBy ?? '')}, {formatMoment(file.createdAt)}
                {file.sizeBytes ? ` · ${formatBytes(file.sizeBytes)}` : ''}
              </div>
            </div>
            {canManage || file.createdBy === me ? (
              <button
                type="button"
                className="x"
                aria-label={`Quitar ${file.name}`}
                onClick={() =>
                  ui.dialog({
                    kind: 'confirm',
                    title: '¿Quitar este adjunto?',
                    text: `${file.name} se borra para todo el equipo.`,
                    action: 'Quitar',
                    run: () =>
                      void mutate(
                        (current) => ({
                          ...current,
                          files: current.files.filter((item) => item.id !== file.id),
                        }),
                        () => deleteTaskFile(slug, file.id),
                      ),
                  })
                }
              >
                Quitar
              </button>
            ) : null}
          </div>
        )
      })}
    </>
  )
}
