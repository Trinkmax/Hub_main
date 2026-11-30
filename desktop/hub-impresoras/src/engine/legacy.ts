/**
 * Pasar lo del programa de antes (la ventana negra, `node hub-impresoras.js`) a la app — PURO.
 *
 * El programa de antes guarda todo al lado del archivo: `hub-impresoras.json` (bar, sucursal, comanderas y
 * la sesión de la cuenta) y `hub-impresoras-impresos.json` (lo que ya imprimió cada comandera). Con eso la
 * app arranca imprimiendo en las mismas comanderas, sin volver a entrar y sin repetir ni saltear tiques.
 */
import { type PrintedLog, parsePrinted } from '@/lib/pos/print/station'
import { type AgentConfig, MAX_PRINTERS, type PrinterConfig, printerSchema } from './config'

export const LEGACY_CONFIG_FILE = 'hub-impresoras.json'
export const LEGACY_PRINTED_FILE = 'hub-impresoras-impresos.json'
/** El candado del programa de antes: con eso abierto, está andando (y cada tique saldría dos veces). */
export const LEGACY_LOCK_PORT = 47913

export type LegacyImport = {
  config: AgentConfig
  /** La sesión de la cuenta, tal como la guarda la librería de Supabase. */
  auth: Record<string, string>
  printed: Record<string, PrintedLog>
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** Lee la configuración del programa de antes. `null` si no es suya o está rota. */
export function legacyImport(rawConfig: unknown, rawPrinted: unknown): LegacyImport | null {
  if (typeof rawConfig !== 'object' || rawConfig === null || Array.isArray(rawConfig)) return null
  const value = rawConfig as Record<string, unknown>
  if (value.version !== 1) return null
  const tenant = value.tenant as Record<string, unknown> | undefined
  const branch = value.branch as Record<string, unknown> | undefined
  if (!tenant || typeof tenant.id !== 'string' || !tenant.id) return null
  if (!branch || typeof branch.id !== 'string' || !branch.id) return null

  const printers: PrinterConfig[] = []
  for (const raw of Array.isArray(value.printers) ? value.printers : []) {
    const parsed = printerSchema.safeParse(raw)
    if (parsed.success && !printers.some((printer) => printer.id === parsed.data.id)) {
      printers.push(parsed.data)
    }
  }

  const auth: Record<string, string> = {}
  if (typeof value.auth === 'object' && value.auth !== null && !Array.isArray(value.auth)) {
    for (const [key, item] of Object.entries(value.auth as Record<string, unknown>)) {
      if (typeof item === 'string') auth[key] = item
    }
  }

  const printed: Record<string, PrintedLog> = {}
  if (typeof rawPrinted === 'object' && rawPrinted !== null && !Array.isArray(rawPrinted)) {
    const saved = rawPrinted as Record<string, unknown>
    for (const printer of printers) printed[printer.id] = parsePrinted(saved[printer.id])
  }

  return {
    config: {
      version: 2,
      tenant: {
        id: tenant.id,
        slug: text(tenant.slug),
        name: text(tenant.name, 'Bar'),
        logoUrl: typeof tenant.logoUrl === 'string' && tenant.logoUrl ? tenant.logoUrl : null,
        timeZone: text(tenant.timeZone) || 'America/Argentina/Cordoba',
      },
      branch: { id: branch.id, name: text(branch.name, 'Sucursal') },
      codepage: value.codepage === 'ascii' ? 'ascii' : 'cp850',
      printers: printers.slice(0, MAX_PRINTERS),
      billPrinterId: null,
      stations: [],
    },
    auth,
    printed,
  }
}

/**
 * La carpeta del programa de antes según su acceso de «Inicio» (`HUB Impresoras.cmd`, lo dejaba
 * `node hub-impresoras.js instalar`): la línea `cd /d "C:\…\HUB"`.
 */
export function startupHome(cmdText: string): string | null {
  for (const line of cmdText.split(/\r?\n/)) {
    const match = /^\s*cd\s+\/d\s+"([^"]+)"\s*$/i.exec(line)
    if (match?.[1]) return match[1]
  }
  return null
}

/**
 * La carpeta del programa de antes según cómo se lo llamó: `"C:\…\node.exe" "C:\…\HUB\hub-impresoras.js"`.
 * Si se lo llamó sin la carpeta (`node hub-impresoras.js`), no se sabe: `null`.
 */
export function scriptHome(commandLine: string): string | null {
  const quoted = /"([^"]*hub-impresoras[^"]*\.js)"/i.exec(commandLine)
  const bare = /(?:^|\s)([A-Za-z]:\\[^\s"]*hub-impresoras[^\s"]*\.js)/i.exec(commandLine)
  const script = quoted?.[1] ?? bare?.[1]
  if (!script || !/^[A-Za-z]:\\/.test(script)) return null
  const cut = script.lastIndexOf('\\')
  return cut > 2 ? script.slice(0, cut) : null
}

/** Lo que se muestra antes de pasar: de qué bar es y qué comanderas tenía. */
export function legacySummary(found: LegacyImport) {
  return {
    bar: found.config.tenant.name,
    branch: found.config.branch.name,
    printers: found.config.printers.map((printer) => ({ name: printer.name, host: printer.host })),
    hasSession: Object.keys(found.auth).length > 0,
  }
}
