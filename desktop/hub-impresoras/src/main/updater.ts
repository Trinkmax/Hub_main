/**
 * Que HUB Impresoras se actualice solo (antes había que bajar el programa de nuevo en cada compu del bar
 * cada vez que cambiaba el tique: BACKLOG, «El programa de las comanderas no se actualiza solo»).
 *
 * Cada cuatro horas mira si hay una versión nueva en la descarga de GitHub (`publish` en
 * `electron-builder.yml`), la baja en silencio y la instala:
 *   · cuando alguien toca «Actualizar ahora», o
 *   · sola, en un momento tranquilo: de 6 a 11 de la mañana y sin nada imprimiéndose hace 10 minutos.
 * Se reinicia sola en unos segundos; lo que entre en ese rato sale apenas vuelve (lo impreso queda anotado).
 */
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateView } from '../shared/api'

export type UpdaterDeps = {
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  changed: () => void
  /** ¿Está todo quieto? (nada en las filas y nada impreso hace un rato) */
  idleForMs: () => number
  /** La hora del bar (0–23). */
  localHour: () => number
  /** Antes de cerrar para instalar: soltar el candado, frenar el agente. */
  beforeInstall: () => Promise<void>
}

const CHECK_EVERY_MS = 4 * 60 * 60_000
/** Si no pudo (la compu prendió antes que internet), no espera las cuatro horas. */
const RETRY_MS = 10 * 60_000

export class Updater {
  private view: UpdateView = { state: 'idle' }
  private readonly deps: UpdaterDeps
  private readonly enabled: boolean
  private timer: NodeJS.Timeout | null = null
  private retry: NodeJS.Timeout | null = null
  private installing = false

  constructor(deps: UpdaterDeps) {
    this.deps = deps
    // Solo la app instalada de Windows se actualiza (la de desarrollo, no).
    this.enabled = app.isPackaged && process.platform === 'win32'
    if (!this.enabled) {
      this.view = { state: 'unsupported' }
      return
    }
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    // La descarga tiene siempre el mismo nombre: el «diferencial» compararía contra sí misma.
    autoUpdater.disableDifferentialDownload = true
    autoUpdater.logger = {
      info: (message?: unknown) => deps.log('info', `actualización: ${String(message)}`),
      warn: (message?: unknown) => deps.log('warn', `actualización: ${String(message)}`),
      error: (message?: unknown) => deps.log('error', `actualización: ${String(message)}`),
      debug: () => undefined,
    }
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-not-available', () => this.set({ state: 'none' }))
    autoUpdater.on('update-available', (info) =>
      this.set({ state: 'downloading', percent: 0, version: info.version ?? null }),
    )
    autoUpdater.on('download-progress', (progress) => {
      const version = this.view.state === 'downloading' ? this.view.version : null
      this.set({ state: 'downloading', percent: Math.round(progress.percent), version })
    })
    autoUpdater.on('update-downloaded', (info) => {
      this.set({ state: 'ready', version: info.version })
      deps.log('info', `Lista la versión ${info.version}: se instala en un momento tranquilo.`)
    })
    autoUpdater.on('error', (error) => {
      const message = error instanceof Error ? error.message : String(error)
      this.set({ state: 'error', message: 'No pude buscar la versión nueva (¿hay internet?).' })
      deps.log('warn', `actualización: ${message}`)
      this.retrySoon()
    })
  }

  private retrySoon() {
    if (this.retry) return
    this.retry = setTimeout(() => {
      this.retry = null
      void this.check()
    }, RETRY_MS)
    this.retry.unref()
  }

  get state(): UpdateView {
    return this.view
  }

  private set(view: UpdateView) {
    this.view = view
    this.deps.changed()
  }

  start() {
    if (!this.enabled) return
    setTimeout(() => void this.check(), 60_000).unref()
    this.timer = setInterval(() => {
      void this.check()
      this.maybeInstall()
    }, CHECK_EVERY_MS)
    // El momento tranquilo se mira más seguido.
    setInterval(() => this.maybeInstall(), 5 * 60_000).unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    if (this.retry) clearTimeout(this.retry)
  }

  async check(): Promise<void> {
    if (!this.enabled || this.installing) return
    if (this.view.state === 'downloading' || this.view.state === 'ready') return
    try {
      await autoUpdater.checkForUpdates()
    } catch {
      // el error ya llega por el evento
    }
  }

  private maybeInstall() {
    if (this.view.state !== 'ready' || this.installing) return
    const hour = this.deps.localHour()
    if (hour < 6 || hour >= 11) return
    if (this.deps.idleForMs() < 10 * 60_000) return
    this.deps.log('info', 'Instalo la versión nueva (momento tranquilo).')
    void this.install()
  }

  async install(): Promise<boolean> {
    if (this.view.state !== 'ready' || this.installing) return false
    this.installing = true
    await this.deps.beforeInstall()
    // En silencio y que vuelva a abrirse sola.
    autoUpdater.quitAndInstall(true, true)
    return true
  }
}
