/**
 * La comandera dibujada: el cuerpo de la impresora con su luz y, saliendo por la ranura, el último tique
 * que imprimió (dibujado con el mismo código que arma el papel, `lib/pos/print/html.ts`).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PrinterState } from '../../shared/api'
import { hub } from '../hub'

/** Ancho del tique en pantalla a escala 1 (72 mm que imprime el cabezal). */
const TICKET_PX = 274

const OVERRIDES = `
html, body { background: transparent !important; }
body { margin: 0 !important; overflow: hidden !important; }
.ticket { margin: 0 !important; box-shadow: none !important; background: transparent !important; }
::-webkit-scrollbar { display: none; }
`

const cache = new Map<string, string>()

/** El HTML del tique (se pide una vez por tique). */
export function useTicketHtml(ticketId: string | null): string | null {
  const [html, setHtml] = useState<string | null>(() =>
    ticketId ? (cache.get(ticketId) ?? null) : null,
  )
  useEffect(() => {
    if (!ticketId) {
      setHtml(null)
      return
    }
    const cached = cache.get(ticketId)
    if (cached) {
      setHtml(cached)
      return
    }
    let alive = true
    void hub.ticketPreview({ ticketId }).then((result) => {
      if (!alive || !result.ok) return
      cache.set(ticketId, result.data.html)
      if (cache.size > 80) cache.delete(cache.keys().next().value as string)
      setHtml(result.data.html)
    })
    return () => {
      alive = false
    }
  }, [ticketId])
  return html
}

export function useSampleHtml(): string | null {
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void hub.samplePreview().then((result) => {
      if (alive && result.ok) setHtml(result.data.html)
    })
    return () => {
      alive = false
    }
  }, [])
  return html
}

/** El tique a escala, en un marco sin scripts. */
export function TicketFrame({ html, width }: { html: string; width: number }) {
  const ref = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(640)
  const scale = width / TICKET_PX
  const doc = useMemo(() => html.replace('</head>', `<style>${OVERRIDES}</style></head>`), [html])
  const measure = () => {
    const body = ref.current?.contentDocument?.body
    if (body) setHeight(Math.max(120, Math.ceil(body.scrollHeight)))
  }
  return (
    <div className="ticket-frame" style={{ width, height: Math.ceil(height * scale) }}>
      <iframe
        ref={ref}
        title="Tique"
        aria-hidden
        tabIndex={-1}
        sandbox="allow-same-origin"
        srcDoc={doc}
        onLoad={() => {
          measure()
          // Las imágenes (el logo) pueden llegar después.
          setTimeout(measure, 400)
        }}
        style={{
          width: TICKET_PX,
          height,
          transform: `scale(${scale})`,
          transformOrigin: '0 0',
        }}
      />
    </div>
  )
}

const STATE_LABEL: Record<PrinterState, string> = {
  unknown: 'Sin probar',
  ready: 'Lista',
  printing: 'Imprimiendo',
  error: 'No responde',
}

export function PrinterArt({
  state,
  ticketId,
  html,
  size = 'md',
  label,
  feeding = false,
}: {
  state: PrinterState
  /** El último tique (sale por la ranura). */
  ticketId?: string | null
  /** O un tique ya armado (la prueba de muestra). */
  html?: string | null
  size?: 'sm' | 'md' | 'lg'
  label?: string
  feeding?: boolean
}) {
  const fetched = useTicketHtml(html ? null : (ticketId ?? null))
  const ticket = html ?? fetched
  const paperWidth = size === 'lg' ? 210 : size === 'sm' ? 92 : 148
  return (
    <div className={`art art-${size} art-${state}`} aria-hidden>
      <div className="art-stage">
        <div
          className={['art-paper', ticket ? 'has-ticket' : 'is-blank', feeding ? 'is-feeding' : '']
            .filter(Boolean)
            .join(' ')}
          key={ticketId ?? (html ? 'sample' : 'blank')}
        >
          {ticket ? (
            <TicketFrame html={ticket} width={paperWidth} />
          ) : (
            <div className="paper-blank">
              <span />
              <span />
              <span />
            </div>
          )}
        </div>
      </div>
      <div className="art-body">
        <span className="art-slot" />
        <span className="art-brand">HUB!</span>
        <span className="art-status">
          <span className="art-led" />
          {size !== 'sm' ? <span className="art-state">{label ?? STATE_LABEL[state]}</span> : null}
        </span>
      </div>
    </div>
  )
}
