'use client'

import './_components/board.css'

import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'

/** Si el tablero no se pudo leer (o algo se rompió adentro): qué pasó y cómo seguir, con el menú a mano. */
export default function TareasError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className={cn(posFont.variable, 'tablero pantalla')}>
      <header className="hdr">
        <div className="top">
          <div>
            <h1>Tareas</h1>
          </div>
        </div>
      </header>
      <div className="cuerpo">
        <div className="vacio">
          <h2>No se pueden mostrar las tareas</h2>
          <p>Puede ser la conexión. Lo que ya estaba guardado no se perdió.</p>
          <button type="button" className="btn k" onClick={reset}>
            Probar de nuevo
          </button>
        </div>
      </div>
    </div>
  )
}
