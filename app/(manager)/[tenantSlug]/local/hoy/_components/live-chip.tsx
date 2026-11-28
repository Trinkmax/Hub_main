'use client'

import { useEffect, useState } from 'react'
import type { LiveStatus } from '@/lib/pos/use-poke'
import { agoWords } from './words'

/**
 * Cómo está la pantalla: en vivo (con cuánto hace que se leyó), conectando, sin conexión, o un día
 * que ya cerró. Es lo único que late cada segundo: el resto del tablero cambia solo cuando cambian
 * los números.
 */
export function LiveChip({
  isToday,
  channel,
  loadedAt,
  problem,
}: {
  isToday: boolean
  channel: LiveStatus
  loadedAt: number
  /** La última lectura falló (con qué decirlo). */
  problem: string | null
}) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!isToday) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isToday])

  if (!isToday) {
    return (
      <span
        data-tone="muted"
        className="adm-status inline-flex h-7 items-center gap-2 rounded-full border px-3 text-xs font-medium"
      >
        <span aria-hidden className="size-2 rounded-full bg-(--adm-tone)" />
        Así cerró el día
      </span>
    )
  }

  const ago = now === null ? null : agoWords(now - loadedAt)
  const tone = problem || channel === 'offline' ? 'warn' : channel === 'live' ? 'ok' : 'muted'
  const words =
    problem !== null
      ? 'No se pudo actualizar'
      : channel === 'offline'
        ? 'Sin conexión, reintentando'
        : channel === 'live'
          ? 'En vivo'
          : 'Conectando'

  return (
    <span
      data-tone={tone}
      className="adm-status inline-flex h-7 items-center gap-2 rounded-full border px-3 text-xs font-medium"
      title={problem ?? undefined}
      data-testid="hoy-en-vivo"
    >
      <span aria-hidden className="relative flex size-2">
        {tone === 'ok' ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-(--adm-tone) opacity-70 motion-reduce:animate-none" />
        ) : null}
        <span className="relative inline-flex size-2 rounded-full bg-(--adm-tone)" />
      </span>
      {words}
      {ago ? <span className="font-normal opacity-80">· {ago}</span> : null}
    </span>
  )
}
