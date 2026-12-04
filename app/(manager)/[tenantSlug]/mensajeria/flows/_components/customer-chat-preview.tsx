import { SquareArrowOutUpRight, Store } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * El mensaje como lo lee el cliente: entrando, en el chat del bar, con el nombre de alguien puesto. No es la burbuja verde de
 * las plantillas (esa es la del que manda): acá lo que importa es cómo le cae a quien lo recibe.
 */
export function CustomerChatPreview({
  barName,
  body,
  footer,
  button,
  hour,
  personName = 'Juan',
  className,
}: {
  barName: string
  /** Con `{{1}}` donde va el nombre. */
  body: string
  footer: string | null
  button: string | null
  /** A qué hora sale, para la hora del mensaje. */
  hour: number
  personName?: string
  className?: string
}) {
  const text = body.replace(/\{\{\s*1\s*\}\}/g, personName)
  return (
    <figure
      aria-label="Así lo lee el cliente"
      className={cn(
        'overflow-hidden rounded-2xl border border-(--wa-border) bg-(--wa-panel)',
        className,
      )}
    >
      <div className="flex items-center gap-2.5 border-b border-(--wa-border) px-3.5 py-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-(--wa-muted)/20 text-(--wa-muted)">
          <Store className="size-4.5" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-(--wa-text)">{barName}</span>
          <span className="block text-[11px] text-(--wa-muted)">Cuenta de empresa</span>
        </span>
      </div>
      <div className="wa-wallpaper px-3 py-4">
        <div className="max-w-[94%] overflow-hidden rounded-xl rounded-tl-sm bg-(--wa-bubble-in) text-(--wa-text) shadow-2xs">
          <div className="px-3 pt-2.5 pb-1.5">
            <p className="text-sm leading-[1.42] break-words whitespace-pre-wrap">
              {formatted(text)}
            </p>
            {footer ? <p className="mt-2 text-xs text-(--wa-bubble-meta)">{footer}</p> : null}
            <p className="text-right text-[11px] text-(--wa-bubble-meta) tabular-nums">
              {String(hour).padStart(2, '0')}:04
            </p>
          </div>
          {button ? (
            <p className="flex items-center justify-center gap-1.5 border-t border-(--wa-border) px-3 py-2.5 text-sm font-medium text-(--wa-accent-deep)">
              <SquareArrowOutUpRight className="size-4" aria-hidden />
              {button}
            </p>
          ) : null}
        </div>
      </div>
    </figure>
  )
}

/** Lo que WhatsApp dibuja distinto: `*negrita*` y los teléfonos, que se tocan para abrir el chat. */
const SPECIAL = /(\*[^*\n]+\*|\+\d[\d ()-]{7,}\d)/g

function formatted(text: string): ReactNode[] {
  let offset = 0
  return text.split(SPECIAL).map((part) => {
    const key = `${offset}`
    offset += part.length
    if (/^\*[^*\n]+\*$/.test(part)) {
      return <strong key={key}>{part.slice(1, -1)}</strong>
    }
    if (/^\+\d[\d ()-]{7,}\d$/.test(part)) {
      return (
        <span key={key} className="text-(--wa-accent-deep) underline underline-offset-2">
          {part}
        </span>
      )
    }
    return <span key={key}>{part}</span>
  })
}
