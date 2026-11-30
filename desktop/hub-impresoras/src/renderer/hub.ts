/**
 * La ventana habla con el proceso principal solo por `window.hub` (ver `src/preload/index.ts`).
 */
import { useEffect, useState } from 'react'
import type { HubApi, StationView, TicketView, UiState } from '../shared/api'

export const hub = (window as unknown as { hub: HubApi }).hub

/** El estado entero, al día: lo manda el proceso principal cada vez que algo cambia. */
export function useHubState(): UiState | null {
  const [state, setState] = useState<UiState | null>(null)
  useEffect(() => {
    let alive = true
    const stop = hub.onState((next) => {
      if (alive) setState(next)
    })
    void hub.getState().then((first) => {
      if (alive) setState((current) => current ?? first)
    })
    return () => {
      alive = false
      stop()
    }
  }, [])
  return state
}

/** Un reloj que avanza solo (para «hace 2 minutos»). */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

export function timeOf(ms: number): string {
  return new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms))
}

/** «recién», «hace 4 min», «hace 2 h», «ayer 21:40». */
export function ago(ms: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 45) return 'recién'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 12) return `hace ${hours} h`
  const day = new Date(ms)
  const today = new Date(now)
  const sameDay = day.toDateString() === today.toDateString()
  return sameDay ? `a las ${timeOf(ms)}` : `el ${day.getDate()}/${day.getMonth() + 1} ${timeOf(ms)}`
}

export function stationsOf(all: readonly StationView[], ids: readonly string[]): StationView[] {
  return ids
    .map((id) => all.find((station) => station.id === id))
    .filter((station): station is StationView => Boolean(station))
}

export function stationsLabel(all: readonly StationView[], ids: readonly string[]): string {
  return stationsOf(all, ids)
    .map((station) => station.name)
    .join(' + ')
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

const KIND_LABEL: Record<TicketView['kind'], string> = {
  comanda: 'Comanda',
  cuenta: 'Cuenta',
  factura: 'Factura',
  prueba: 'Prueba',
  numero: 'Número',
  reimpresion: 'Reimpresión',
}

export function kindLabel(kind: TicketView['kind']): string {
  return KIND_LABEL[kind]
}

/** La dirección como se lee: sin el puerto si es el de siempre. */
export function addressOf(host: string, port: number): string {
  return port === 9100 ? host : `${host}:${port}`
}
