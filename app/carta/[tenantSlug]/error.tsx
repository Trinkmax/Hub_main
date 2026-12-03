'use client'

import { RotateCw } from 'lucide-react'
import './carta.css'

/**
 * La carta no pudo abrirse (lo más común: se cortó la señal justo cuando bajaba una parte). Se recarga la
 * página entera: volver a intentar con lo que ya está en memoria repetiría la misma falla.
 */
export default function CartaError() {
  return (
    <div className="force-light">
      <div className="carta">
        <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col items-start justify-center px-6 py-16">
          <h1 className="font-serif text-[2.5rem] font-medium leading-[1.04] tracking-[-0.032em] text-balance">
            No pudimos abrir la carta.
          </h1>
          <p className="mt-3 text-[1rem] leading-[1.5] text-(--carta-soft)">
            Puede ser la señal. Probá de nuevo, o pedile la carta a quien te atiende.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="carta-press carta-focus mt-7 inline-flex h-[3.25rem] items-center gap-2.5 rounded-full bg-(--carta-green) px-7 text-[1rem] font-semibold text-(--carta-on-green)"
          >
            <RotateCw className="size-[1.125rem]" aria-hidden />
            Probar de nuevo
          </button>
        </main>
      </div>
    </div>
  )
}
