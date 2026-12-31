'use client'

import type { Notice, NoticeContext } from '@/lib/marketing/notices'
import { noticeText, timeAgo } from '@/lib/marketing/notices'
import { formatMoment } from '@/lib/marketing/week'
import { cn } from '@/lib/utils'
import { Avatar } from './avatar'
import { Floating } from './floating'

const SHOWN = 100

/** La campanita: lo que otros hicieron con lo de uno, lo último arriba. */
export function BellPanel({
  anchor,
  notices,
  context,
  onOpen,
  onReadAll,
  onClose,
}: {
  anchor: HTMLElement
  notices: readonly Notice[]
  context: NoticeContext
  onOpen: (notice: Notice) => void
  onReadAll: () => void
  onClose: () => void
}) {
  const now = Date.now()
  return (
    <Floating
      anchor={anchor}
      className="ntf"
      label="Notificaciones"
      step=""
      below
      onClose={onClose}
    >
      <div className="nh">
        <h2>Notificaciones</h2>
        {notices.some((notice) => notice.unread) ? (
          <button type="button" className="x" onClick={onReadAll}>
            Marcar leídas
          </button>
        ) : null}
        <button type="button" className="btn" onClick={onClose}>
          Cerrar
        </button>
      </div>
      {notices.length === 0 ? (
        <p className="mut">
          Todavía no tenés notificaciones. Te avisamos cuando te etiqueten o cambie una tarea tuya.
        </p>
      ) : (
        notices.slice(0, SHOWN).map((notice) => (
          <button
            key={notice.id}
            type="button"
            className={cn('ni', notice.unread && 'new')}
            onClick={() => onOpen(notice)}
          >
            <Avatar id={notice.first.actorId} />
            <span>
              {noticeText(notice, context).map((part, index) =>
                part.strong ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: las partes de una frase
                  <b key={index}>{part.text}</b>
                ) : (
                  part.text
                ),
              )}
              {notice.first.excerpt ? <q>{notice.first.excerpt}</q> : null}
              <small>{timeAgo(notice.first.createdAt, now, formatMoment)}</small>
            </span>
            <i />
          </button>
        ))
      )}
    </Floating>
  )
}
