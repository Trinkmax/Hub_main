import './_components/board.css'

import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'

/** El tablero mientras carga, con su forma: la franja de arriba y dos grupos. */
export default function Loading() {
  return (
    <div className={cn(posFont.variable, 'tablero pantalla')} aria-busy="true">
      <div className="hdr">
        <div className="top">
          <div>
            <h1>Tareas</h1>
            <p className="sum">Cargando tareas…</p>
          </div>
          <div className="bar" aria-hidden>
            {[52, 124, 118, 132, 148].map((width) => (
              <span key={width} className="pill" style={{ width }} />
            ))}
          </div>
        </div>
      </div>
      <div className="cuerpo" aria-hidden>
        {[4, 3].map((rows) => (
          <div key={rows} className="g hueso">
            {Array.from({ length: rows + 1 }, (_, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: renglones de mentira, siempre los mismos
              <span key={row} style={{ width: row === 0 ? 160 : `${62 - row * 7}%` }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
