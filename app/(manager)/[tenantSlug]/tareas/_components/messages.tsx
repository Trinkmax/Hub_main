'use client'

import { Reply, ThumbsUp } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { setTaskUpdateDeleted, setUpdateLike } from '@/lib/marketing/actions'
import { firstName, type TeamMember, teamOf } from '@/lib/marketing/board'
import { opensInViewer, taskFileKind } from '@/lib/marketing/files'
import type { TaskDetail, TaskFileRow, TaskUpdateRow } from '@/lib/marketing/queries'
import { linkify, mentionLabel, messageBlocks, richOf, richToText } from '@/lib/marketing/rich'
import { formatMoment } from '@/lib/marketing/week'
import { cn } from '@/lib/utils'
import { Avatar } from './avatar'
import { isPhone, useBoard } from './board-context'
import type { Say } from './commands'
import { Composer, type ComposerHandle } from './composer'
import { type Draft, draftOf, publishDraft, saveDraft } from './draft'
import { FileIcon } from './file-icon'
import type { DetailState } from './use-task-detail'

/** Lo que cada uno dejó a medio escribir, por tarea y campo. Vive mientras la pantalla esté abierta. */
export type Drafts = {
  get: (key: string) => Draft | null
  set: (key: string, draft: Draft | null) => void
}

export type MessagesProps = {
  taskId: string
  groupId: string
  state: DetailState
  drafts: Drafts
  say: Say
  onView: (file: TaskFileRow) => void
  composer: React.Ref<ComposerHandle>
}

/** «Actualizaciones»: escribir arriba y, abajo, lo último primero, cada una con sus respuestas. */
export function Messages({ taskId, groupId, state, drafts, say, onView, composer }: MessagesProps) {
  const { slug, me, nameOf, team, groups } = useBoard()
  const { detail, problem, reload, mutate } = state
  const [replying, setReplying] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const target = { slug, taskId, nameOf }
  // Al que no ve el grupo no se lo etiqueta: el aviso no le llegaría.
  const people = useMemo(
    () =>
      teamOf(
        groups.find((group) => group.id === groupId),
        team,
      ),
    [groups, groupId, team],
  )

  async function publish(draft: Draft, parentId: string | null): Promise<boolean> {
    const id = crypto.randomUUID()
    const row: TaskUpdateRow = {
      id,
      parentId,
      authorId: me,
      body: richToText(draft.segments, nameOf),
      rich: draft.segments,
      createdAt: new Date().toISOString(),
      edited: false,
      likedBy: [],
      files: [],
    }
    const waits = draft.images.length > 0 || draft.attachments.length > 0
    return mutate(
      (current) => (waits ? current : { ...current, updates: [row, ...current.updates] }),
      () => publishDraft(target, draft, { id, parentId }),
    )
  }

  function remove(update: TaskUpdateRow) {
    if (!detail) return
    const gone = detail.updates.filter(
      (item) => item.id === update.id || item.parentId === update.id,
    )
    const files = detail.files.filter((file) => gone.some((item) => item.id === file.updateId))
    const without = (current: TaskDetail): TaskDetail => ({
      ...current,
      updates: current.updates.filter((item) => !gone.includes(item)),
      files: current.files.filter((file) => !files.includes(file)),
    })
    const back = (current: TaskDetail): TaskDetail => ({
      ...current,
      updates: [...without(current).updates, ...gone].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
      files: [...without(current).files, ...files],
    })
    void mutate(without, () => setTaskUpdateDeleted(slug, { id: update.id, deleted: true }))
    say(gone.length > 1 ? 'Actualización y respuestas borradas.' : 'Mensaje borrado.', {
      label: 'Deshacer',
      run: () =>
        void mutate(back, () => setTaskUpdateDeleted(slug, { id: update.id, deleted: false })),
    })
  }

  function like(update: TaskUpdateRow) {
    const on = !update.likedBy.includes(me)
    void mutate(
      (current) => ({
        ...current,
        updates: current.updates.map((item) =>
          item.id === update.id
            ? {
                ...item,
                likedBy: on ? [...item.likedBy, me] : item.likedBy.filter((id) => id !== me),
              }
            : item,
        ),
      }),
      () => setUpdateLike(slug, { updateId: update.id, on }),
    )
  }

  /** Un mensaje: se lee o, si es el que se está editando, lleva el editor en su lugar. */
  const message = (update: TaskUpdateRow) =>
    editing === update.id ? (
      <>
        <MessageHead update={update} />
        <Composer
          variant="edt"
          people={people}
          label="Editar mensaje"
          placeholder="Escribí el mensaje"
          action="Guardar"
          busyLabel="Guardando…"
          initial={draftOf(update)}
          autoFocus
          say={say}
          onCancel={() => setEditing(null)}
          onSubmit={async (draft) => {
            const ok = await mutate(
              (current) => current,
              () => saveDraft(target, draft, update),
            )
            if (ok) {
              setEditing(null)
              say('Actualización editada.')
            }
            return ok
          }}
        />
      </>
    ) : (
      <>
        <MessageHead
          update={update}
          onEdit={update.authorId === me ? () => setEditing(update.id) : undefined}
          onDelete={update.authorId === me ? () => remove(update) : undefined}
        />
        <MessageBody update={update} onView={onView} />
      </>
    )

  const updates = detail?.updates ?? []
  const top = updates.filter((update) => update.parentId === null)

  return (
    <>
      <Composer
        ref={composer}
        variant="main"
        people={people}
        label="Nueva actualización"
        placeholder="Escribí una actualización y etiquetá a otros con @"
        action="Publicar"
        busyLabel="Subiendo…"
        initial={drafts.get(taskId)}
        autoFocus={!isPhone()}
        say={say}
        onChange={(draft) => drafts.set(taskId, draft)}
        onSubmit={(draft) => publish(draft, null)}
      />

      {problem && !detail ? (
        <p className="mut">
          {problem}{' '}
          <button type="button" className="x" onClick={reload}>
            Probar de nuevo
          </button>
        </p>
      ) : !detail ? (
        <p className="mut" aria-live="polite">
          Trayendo las actualizaciones…
        </p>
      ) : top.length === 0 ? (
        <p className="mut">
          Nadie escribió todavía. Contá en qué quedó la tarea para que el resto lo vea.
        </p>
      ) : null}

      <div className="hilo">
        {top.map((update) => {
          const replies = updates
            .filter((item) => item.parentId === update.id)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          const draftKey = `${taskId}:${update.id}`
          const open = replies.length > 0 || replying === update.id || drafts.get(draftKey) !== null
          return (
            <article key={update.id} className="u" data-u={update.id}>
              <div className="ub">{message(update)}</div>
              <div className="ua">
                <LikeButton update={update} onLike={() => like(update)} />
                <button type="button" className="lk" onClick={() => setReplying(update.id)}>
                  <Reply aria-hidden />
                  Responder
                </button>
              </div>
              {replies.length > 0 ? (
                <div className="ur">
                  {replies.map((reply) => (
                    <div key={reply.id} className="rp" data-u={reply.id}>
                      <Avatar id={reply.authorId ?? ''} />
                      <div className="rb">{message(reply)}</div>
                      <div className="rl">
                        <LikeButton update={reply} onLike={() => like(reply)} />
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {open ? (
                <ReplyComposer
                  people={people}
                  asked={replying === update.id}
                  initial={drafts.get(draftKey)}
                  say={say}
                  onChange={(draft) => drafts.set(draftKey, draft)}
                  onSubmit={(draft) => publish(draft, update.id)}
                />
              ) : null}
            </article>
          )
        })}
      </div>
    </>
  )
}

function ReplyComposer({
  people,
  asked,
  initial,
  say,
  onChange,
  onSubmit,
}: {
  people: readonly TeamMember[]
  /** Se tocó «Responder»: el cursor va acá. */
  asked: boolean
  initial: Draft | null
  say: Say
  onChange: (draft: Draft | null) => void
  onSubmit: (draft: Draft) => Promise<boolean>
}) {
  const composer = useRef<ComposerHandle>(null)
  useEffect(() => {
    if (asked) composer.current?.focus()
  }, [asked])
  return (
    <Composer
      ref={composer}
      variant="rc"
      people={people}
      label="Responder"
      placeholder="Escribí una respuesta y etiquetá con @"
      action="Responder"
      busyLabel="Subiendo…"
      initial={initial}
      say={say}
      onChange={onChange}
      onSubmit={onSubmit}
    />
  )
}

function MessageHead({
  update,
  onEdit,
  onDelete,
}: {
  update: TaskUpdateRow
  onEdit?: () => void
  onDelete?: () => void
}) {
  const { nameOf } = useBoard()
  const isReply = update.parentId !== null
  return (
    <div className="uh">
      {isReply ? null : <Avatar id={update.authorId ?? ''} />}
      <b>{nameOf(update.authorId ?? '')}</b>
      <span className="sm mut">
        {formatMoment(update.createdAt)}
        {update.edited ? ' (editado)' : ''}
      </span>
      {onEdit && onDelete ? (
        <span className="ops">
          <button type="button" className="x" onClick={onEdit}>
            Editar
          </button>
          <button type="button" className="x" onClick={onDelete}>
            Borrar
          </button>
        </span>
      ) : null}
    </div>
  )
}

function MessageBody({
  update,
  onView,
}: {
  update: TaskUpdateRow
  onView: (file: TaskFileRow) => void
}) {
  const { me, nameOf } = useBoard()
  const blocks = messageBlocks(richOf(update))
  const placed = new Set(blocks.flatMap((block) => (block.kind === 'image' ? [block.id] : [])))

  return (
    <>
      {blocks.map((block, index) => {
        if (block.kind === 'image') {
          const file = update.files.find((item) => item.id === block.id)
          return file ? <AttachedFile key={block.id} file={file} onView={onView} /> : null
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: los párrafos no cambian de lugar
          <p key={index}>
            {block.segments.map((segment, part) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: ídem
              <Fragment key={part}>
                {'m' in segment ? (
                  <span className={cn('at', segment.m === me && 'me')}>
                    @{mentionLabel(segment.m, nameOf)}
                  </span>
                ) : (
                  <Linked text={segment.x} />
                )}
              </Fragment>
            ))}
          </p>
        )
      })}
      {update.files
        .filter((file) => !placed.has(file.id))
        .map((file) => (
          <AttachedFile key={file.id} file={file} onView={onView} />
        ))}
    </>
  )
}

/** Un texto con sus links tocables. */
function Linked({ text }: { text: string }) {
  return linkify(text).map((piece, index) =>
    piece.href ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: los pedazos no cambian de lugar
      <a key={index} href={piece.href} target="_blank" rel="noopener noreferrer">
        {piece.text}
      </a>
    ) : (
      piece.text
    ),
  )
}

/** Un archivo adentro de un mensaje: la foto se ve; el resto, un botón que lo abre. */
function AttachedFile({
  file,
  onView,
}: {
  file: TaskFileRow
  onView: (file: TaskFileRow) => void
}) {
  const kind = taskFileKind(file.kind, file.mimeType)
  if (kind === 'link') {
    return (
      <div className="f">
        <FileIcon kind="link" />
        <a href={file.url ?? '#'} target="_blank" rel="noopener noreferrer">
          {file.name}
        </a>
      </div>
    )
  }
  if (kind === 'image' && (file.thumbUrl ?? file.url)) {
    return (
      <button
        type="button"
        className="im"
        aria-label={`Ver ${file.name}`}
        onClick={() => onView(file)}
      >
        {/* biome-ignore lint/performance/noImgElement: dirección firmada y ya achicada por Supabase */}
        <img src={file.thumbUrl ?? file.url ?? ''} alt={file.name} loading="lazy" />
      </button>
    )
  }
  return (
    <button type="button" className="fh" onClick={() => onView(file)}>
      <FileIcon kind={kind} />
      {file.name}
      <span className="mut">{opensInViewer(kind) ? 'Ver' : 'Descargar'}</span>
    </button>
  )
}

function LikeButton({ update, onLike }: { update: TaskUpdateRow; onLike: () => void }) {
  const { me, nameOf } = useBoard()
  const names = update.likedBy.map((id) => firstName(nameOf(id)))
  const shown =
    names.length > 2
      ? `${names.slice(0, 2).join(', ')} y ${names.length - 2} más`
      : names.join(' y ')
  return (
    <button
      type="button"
      className="lk"
      aria-pressed={update.likedBy.includes(me)}
      title={update.likedBy.map(nameOf).join(', ') || undefined}
      onClick={onLike}
    >
      <ThumbsUp aria-hidden />
      Me gusta
      {names.length > 0 ? (
        <>
          {' '}
          <b>{names.length}</b>
          <span className="who2">{shown}</span>
        </>
      ) : null}
    </button>
  )
}
