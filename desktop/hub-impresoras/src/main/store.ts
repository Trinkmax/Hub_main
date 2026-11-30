/**
 * Lo que HUB Impresoras guarda en la compu, en su carpeta de datos (en Windows,
 * `%APPDATA%\HUB Impresoras`). Sobrevive a las actualizaciones y a desinstalar (al reinstalar sigue todo).
 *
 *   config.json   bar, sucursal y comanderas
 *   impresos.json lo que ya imprimió cada comandera (para no repetir ni saltear)
 *   sesion.dat    la sesión de la cuenta de la cocina, cifrada con la cuenta de Windows
 *   ajustes.json  arrancar con la compu, no dormirse, etc.
 *   registro/     lo que va pasando, para cuando algo falla
 */
import fs from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { type PrintedLog, parsePrinted } from '@/lib/pos/print/station'
import { type AgentConfig, parseConfig } from '../engine/config'

export type AppSettings = {
  autostart: boolean
  keepAwake: boolean
  accentsChecked: boolean
  trayHintShown: boolean
}

const DEFAULT_SETTINGS: AppSettings = {
  autostart: true,
  keepAwake: true,
  accentsChecked: false,
  trayHintShown: false,
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Escribe sin dejar el archivo a medias si se corta la luz justo ahí. En Windows un antivirus puede tener
 * el archivo tomado un instante: se reintenta.
 */
function writeFileSafe(file: string, content: string | Buffer) {
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, content, { mode: 0o600 })
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temp, file)
      return
    } catch (error) {
      if (attempt >= 4) throw error
      // Una espera corta y sincrónica: es un archivo chico.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1))
    }
  }
}

export class Store {
  readonly dir: string
  /** En la Mac de desarrollo no se cifra: el llavero de macOS pediría permiso en pantalla. */
  private readonly encrypt: boolean

  constructor(dir = app.getPath('userData'), encrypt = true) {
    this.dir = dir
    this.encrypt = encrypt
    fs.mkdirSync(dir, { recursive: true })
  }

  private file(name: string) {
    return path.join(this.dir, name)
  }

  get logDir() {
    return this.file('registro')
  }

  readConfig(): AgentConfig | null {
    const raw = readJson(this.file('config.json'))
    if (raw === null) return null
    const config = parseConfig(raw)
    if (!config) {
      // No se pisa: se guarda aparte por si hay que mirarlo.
      try {
        fs.copyFileSync(this.file('config.json'), this.file(`config-roto-${Date.now()}.json`))
      } catch {
        // si no se puede copiar, igual se configura de nuevo
      }
    }
    return config
  }

  writeConfig(config: AgentConfig) {
    writeFileSafe(this.file('config.json'), JSON.stringify(config, null, 2))
  }

  clearConfig() {
    fs.rmSync(this.file('config.json'), { force: true })
  }

  readPrinted(): Record<string, PrintedLog> {
    const raw = readJson(this.file('impresos.json'))
    const out: Record<string, PrintedLog> = {}
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
    for (const [id, log] of Object.entries(raw as Record<string, unknown>)) {
      out[id] = parsePrinted(log)
    }
    return out
  }

  writePrinted(all: Record<string, PrintedLog>) {
    writeFileSafe(this.file('impresos.json'), JSON.stringify(all))
  }

  readSettings(): AppSettings {
    const raw = readJson(this.file('ajustes.json')) as Partial<AppSettings> | null
    return {
      autostart: typeof raw?.autostart === 'boolean' ? raw.autostart : DEFAULT_SETTINGS.autostart,
      keepAwake: typeof raw?.keepAwake === 'boolean' ? raw.keepAwake : DEFAULT_SETTINGS.keepAwake,
      accentsChecked: raw?.accentsChecked === true,
      trayHintShown: raw?.trayHintShown === true,
    }
  }

  writeSettings(settings: AppSettings) {
    writeFileSafe(this.file('ajustes.json'), JSON.stringify(settings, null, 2))
  }

  /** La sesión, cifrada con la cuenta de Windows (DPAPI). Si no se puede cifrar, queda solo para este usuario. */
  readSession(): Record<string, string> {
    let text: string | null = null
    try {
      const raw = fs.readFileSync(this.file('sesion.dat'))
      const head = raw.subarray(0, 6).toString('utf8')
      if (head === 'cifra:') text = safeStorage.decryptString(raw.subarray(6))
      else if (head === 'plano:') text = raw.subarray(6).toString('utf8')
    } catch {
      return {}
    }
    try {
      const value = JSON.parse(text ?? '{}') as unknown
      const out: Record<string, string> = {}
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
          if (typeof item === 'string') out[key] = item
        }
      }
      return out
    } catch {
      return {}
    }
  }

  writeSession(record: Record<string, string>) {
    const json = JSON.stringify(record)
    const content =
      this.encrypt && safeStorage.isEncryptionAvailable()
        ? Buffer.concat([Buffer.from('cifra:'), safeStorage.encryptString(json)])
        : Buffer.from(`plano:${json}`)
    writeFileSafe(this.file('sesion.dat'), content)
  }

  clearSession() {
    fs.rmSync(this.file('sesion.dat'), { force: true })
  }
}

/** Un registro de lo que pasa, en archivos de hasta 2 MB (quedan los tres últimos). Sin datos de clientes. */
export class Logger {
  private readonly file: string

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true })
    this.file = path.join(dir, 'hub-impresoras.log')
  }

  write(level: 'info' | 'warn' | 'error', message: string) {
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}\n`
    try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > 2 * 1024 * 1024) {
        for (let index = 2; index >= 1; index--) {
          const from = index === 1 ? this.file : `${this.file}.${index - 1}`
          if (fs.existsSync(from)) fs.renameSync(from, `${this.file}.${index}`)
        }
      }
      fs.appendFileSync(this.file, line)
    } catch {
      // sin registro se sigue imprimiendo igual
    }
    if (!app.isPackaged) process.stdout.write(line)
  }
}
