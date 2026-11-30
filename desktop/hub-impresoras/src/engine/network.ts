/**
 * La red del bar: buscar comanderas y mandarles los tiques.
 *
 * Las térmicas en red atienden en el puerto 9100 y entienden ESC/POS: se abre una conexión, se mandan
 * los bytes y se cierra. Viene del programa de la ventana negra (`scripts/hub-impresoras/main.ts`), con lo
 * que se aprendió en HUB el 27/11: UN tique por conexión y una pausa antes del siguiente.
 */
import net from 'node:net'
import os from 'node:os'
import { PRINTER_PORT } from './config'

/** ¿Hay algo escuchando en ese puerto? */
export function probe(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    const done = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

export type LocalNetwork = { prefix: string; self: string }

/** Las redes de esta compu (las de tipo casa u oficina: 192.168.x.x, 10.x.x.x, 172.16–31.x.x). */
export function localNetworks(): LocalNetwork[] {
  const out: LocalNetwork[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      const parts = entry.address.split('.')
      if (parts.length !== 4) continue
      const [a, b] = parts.map(Number) as [number, number]
      const privateNet = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
      if (!privateNet) continue
      const prefix = parts.slice(0, 3).join('.')
      if (!out.some((known) => known.prefix === prefix)) out.push({ prefix, self: entry.address })
    }
  }
  return out
}

export type ScanProgress = { done: number; total: number; found: string[] }

/** Una dirección para ordenar: 192.168.0.9 antes que 192.168.0.10. */
export function hostOrder(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let index = 0; index < 4; index++) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0)
    if (diff !== 0) return Number.isNaN(diff) ? a.localeCompare(b) : diff
  }
  return 0
}

/**
 * Todo lo que atiende en el 9100 en las redes de esta compu. Tarda unos 5 segundos por red. `extra`
 * suma direcciones con su puerto («127.0.0.1:9101»): las impresoras de mentira para probar.
 */
export async function scanNetwork(
  onProgress?: (progress: ScanProgress) => void,
  extra: readonly string[] = [],
  includeLocal = true,
): Promise<{ networks: string[]; found: { host: string; port: number }[] }> {
  const networks = includeLocal ? localNetworks() : []
  const targets: { host: string; port: number }[] = []
  for (const { prefix, self } of networks) {
    for (let last = 1; last <= 254; last++) {
      const host = `${prefix}.${last}`
      if (host !== self) targets.push({ host, port: PRINTER_PORT })
    }
  }
  for (const value of extra) {
    const [host, portText] = value.split(':')
    if (host) targets.push({ host, port: Number(portText) || PRINTER_PORT })
  }
  const found: { host: string; port: number }[] = []
  const queue = [...targets]
  let done = 0
  let lastReport = 0
  const report = (force = false) => {
    const now = Date.now()
    if (!onProgress || (!force && now - lastReport < 120)) return
    lastReport = now
    onProgress({
      done,
      total: targets.length,
      found: found.map((item) =>
        item.port === PRINTER_PORT ? item.host : `${item.host}:${item.port}`,
      ),
    })
  }
  const worker = async () => {
    for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
      if (await probe(target.host, target.port, 1_500)) {
        found.push(target)
        report(true)
      }
      done++
      report()
    }
  }
  await Promise.all(Array.from({ length: 96 }, worker))
  report(true)
  found.sort((a, b) => hostOrder(a.host, b.host) || a.port - b.port)
  return { networks: networks.map((network) => `${network.prefix}.x`), found }
}

/**
 * Le manda UN tique a una impresora. Resuelve cuando los bytes salieron de esta compu y la conexión se
 * cerró (si la impresora no tiene papel, eso no se sabe por acá).
 *
 * Lo que mande la impresora (algunas avisan su estado) se lee y se descarta: con datos sin leer, al cerrar
 * Windows corta la conexión de golpe y la impresora puede quedarse con el tique a medias.
 */
export function transmit(host: string, port: number, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port })
    let sent = false
    let done = false
    const finish = (error?: Error) => {
      if (done) return
      done = true
      clearTimeout(hard)
      socket.destroy()
      if (error && !sent) reject(error)
      else resolve()
    }
    // Pase lo que pase con la impresora, nunca más que esto por tique.
    const hard = setTimeout(() => finish(new Error('no contesta')), 30_000)
    socket.setNoDelay(true)
    socket.setTimeout(8_000, () => finish(new Error('no contesta')))
    socket.on('error', (error) => finish(error))
    socket.on('data', () => undefined)
    socket.on('close', () => finish())
    socket.once('connect', () => {
      socket.write(Buffer.from(bytes), (error) => {
        if (error) return finish(error)
        sent = true
        socket.end()
        // Casi todas cierran solas cuando terminaron de recibir; si no, se cierra a los 2,5 segundos.
        setTimeout(() => finish(), 2_500).unref()
      })
    })
  })
}

/**
 * Cuánto esperar después de un tique antes de mandar el siguiente a la MISMA impresora: que lo termine de
 * recibir, lo imprima y lo corte. Dos tiques pegados trababan la comandera de HUB (27/11).
 */
export function pauseAfter(pauseMs: number | undefined, bytes: number): number {
  if (typeof pauseMs === 'number' && pauseMs > 0) return pauseMs
  // Con tope: la factura lleva el QR de ARCA como imagen (pesa, pero se imprime en un segundo) y la barra no
  // puede quedarse esperando entre una comanda y la siguiente.
  return Math.min(8_000, 2_000 + Math.ceil(bytes / 1024) * 700)
}

/** Un error de red en castellano, para mostrar. */
export function networkError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ECONNREFUSED') return 'rechazó la conexión'
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'no se la encuentra en la red'
  if (code === 'ETIMEDOUT') return 'no contesta'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'no existe esa dirección'
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'cortó la conexión'
  const message = error instanceof Error ? error.message : ''
  return message || 'no contesta'
}

/** IPv4 escrita a mano: «192.168.0.50» o «192.168.0.50:9100». */
export function parseHostInput(value: string): { host: string; port: number } | null {
  const trimmed = value.trim()
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(trimmed)
  if (!match) return null
  const host = match[1] as string
  if (host.split('.').some((part) => Number(part) > 255)) return null
  const port = match[2] ? Number(match[2]) : PRINTER_PORT
  if (port < 1 || port > 65535) return null
  return { host, port }
}
