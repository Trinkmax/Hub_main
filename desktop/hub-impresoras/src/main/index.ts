/**
 * HUB Impresoras — la app de Windows que imprime las comandas en las comanderas del bar.
 *
 * Pedido de Nacho (30/11/2026): «quiero que hagas lo que prende la comandera hoy en día que se tira en el
 * cmd de la compu… que sea un ejecutable con una UI bonita, que se puedan gestionar y agregar las
 * comanderas desde ahí». Reemplaza al programa de la ventana negra (`scripts/hub-impresoras/main.ts`):
 * mismo motor (`src/engine`), con ventana, ícono al lado del reloj, arranque solo con Windows y
 * actualización sola.
 *
 * Este archivo es el proceso principal: guarda la configuración, maneja la cuenta, arranca el que imprime
 * (`PrintAgent`) y le cuenta a la ventana qué pasa. La ventana pide todo por `window.hub` (preload) y lo
 * que manda se valida con zod acá.
 */
import fs from 'node:fs'
import type net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import {
  app,
  BrowserWindow,
  dialog,
  session as electronSession,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  shell,
  Tray,
} from 'electron'
import { z } from 'zod'
import { renderPrintJob } from '@/lib/pos/print/html'
import { PrintAgent } from '../engine/agent'
import {
  type AgentConfig,
  billPrinterOf,
  type PrinterInput,
  removePrinter,
  type StationInfo,
  sameStations,
  stationsFrom,
  upsertPrinter,
} from '../engine/config'
import { type LegacyImport, legacySummary } from '../engine/legacy'
import { probe, scanNetwork } from '../engine/network'
import {
  createAgentClient,
  isNetworkError,
  listPlaces,
  loginError,
  type Place,
  readQueue,
  storedAccount,
} from '../engine/supabase'
import { logoAddress, testDoc } from '../engine/tickets'
import {
  type ActionResult,
  type Channel,
  type LegacyView,
  type PrinterView,
  SCAN_EVENT,
  type ScanResult,
  STATE_EVENT,
  type TicketView,
  type UiState,
} from '../shared/api'
import {
  findLegacyConfig,
  hasStartupCmd,
  type LegacyFound,
  readLegacyDir,
  removeStartupCmd,
  stopLegacy,
  takeLegacyLock,
  waitForLegacyLock,
} from './legacy'
import { type AppSettings, Logger, Store } from './store'
import { Updater } from './updater'

declare const __HUB_SUPABASE_URL__: string
declare const __HUB_SUPABASE_ANON_KEY__: string
declare const __HUB_APP_URL__: string
declare const __HUB_VERSION__: string

const SUPABASE_URL = __HUB_SUPABASE_URL__
const SUPABASE_ANON_KEY = __HUB_SUPABASE_ANON_KEY__
const APP_URL = __HUB_APP_URL__
const VERSION = __HUB_VERSION__
const APP_ID = 'ar.com.hubbar.impresoras'
const DEV = !app.isPackaged
/** Impresoras de mentira para probar en desarrollo: «127.0.0.1:9101,127.0.0.1:9102». */
const DEV_SCAN = DEV ? (process.env.HUB_IMPRESORAS_EXTRA ?? '').split(',').filter(Boolean) : []
/** Para probar sin tocar la red de la oficina: solo las de mentira. */
const DEV_SCAN_ONLY = DEV && process.env.HUB_IMPRESORAS_EXTRA_ONLY === '1'
/** Para probar en desarrollo sin ventana ni ícono (capturas por `HUB_IMPRESORAS_SCRIPT`). */
const HEADLESS = DEV && process.env.HUB_IMPRESORAS_HEADLESS === '1'
const SCALE = HEADLESS ? Number(process.env.HUB_IMPRESORAS_SCALE) || 1 : 1
/** Cada cuánto se mira que el que imprime esté prendido. */
const KEEP_ON_MS = 5_000
const BG = '#f5eedd'
const INK = '#20473a'

if (DEV && process.env.HUB_IMPRESORAS_DATA) app.setPath('userData', process.env.HUB_IMPRESORAS_DATA)
app.setName('HUB Impresoras')
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)

// ─── Una sola copia ──────────────────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => controller?.showWindow())
  app.whenReady().then(() => {
    const created = new Controller()
    controller = created
    // Los pedidos de la ventana: uno por canal, con nombre fijo. Antes de abrirla.
    for (const [channel, handler] of Object.entries(created.handlers())) {
      ipcMain.handle(`hub:${channel}`, async (_event, payload: unknown) => {
        try {
          return await handler(payload)
        } catch (error) {
          created.log('error', `pedido ${channel}: ${errorText(error)}`)
          return fail(`Algo falló: ${errorText(error)}`)
        }
      })
    }
    void created.start()
  })
}

let controller: Controller | null = null

app.on('window-all-closed', () => {
  // Sigue andando al lado del reloj: las comandas no dependen de la ventana.
})

// ─── Validación de lo que manda la ventana ───────────────────────────────────

const loginInput = z.object({
  email: z.string().trim().email('Escribí un mail válido').max(200),
  password: z.string().min(1, 'Escribí la contraseña').max(200),
})
const placeInput = z.object({ tenantId: z.string().min(1), branchId: z.string().min(1) })
const hostInput = z.object({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/),
  port: z.number().int().min(1).max(65535),
})
const identifyInput = hostInput.extend({ number: z.number().int().min(1).max(999) })
const idInput = z.object({ id: z.string().min(1).max(200) })
const reprintInput = z.object({
  ticketId: z.string().min(1).max(400),
  printerId: z.string().min(1).max(200).optional(),
})
const previewInput = z.object({ ticketId: z.string().min(1).max(400) })
const settingsInput = z.object({
  codepage: z.enum(['cp850', 'ascii']).optional(),
  autostart: z.boolean().optional(),
  keepAwake: z.boolean().optional(),
  billPrinterId: z.string().min(1).max(200).nullable().optional(),
  accentsChecked: z.boolean().optional(),
})

const fail = (message: string): ActionResult<never> => ({ ok: false, message })
const STARTING = 'Todavía estoy arrancando. Esperá unos segundos y probá de nuevo.'
const done = { ok: true } as const

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Los íconos van fuera del paquete (`asarUnpack`): Windows los lee como archivos sueltos. */
function asset(name: string) {
  return path
    .join(__dirname, 'assets', name)
    .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
}

// ─── El controlador ──────────────────────────────────────────────────────────

class Controller {
  private readonly store = new Store(undefined, app.isPackaged || process.platform === 'win32')
  private readonly logger = new Logger(this.store.logDir)
  private settings: AppSettings = this.store.readSettings()
  private config: AgentConfig | null = this.store.readConfig()
  private sessionRecord: Record<string, string> = this.store.readSession()
  private supabase: SupabaseClient = this.newClient()
  private account: { id: string; email: string } | null = null
  private agent: PrintAgent | null = null
  private lock: net.Server | null = null
  private legacy: LegacyView | null = null
  private legacyFound: LegacyFound | null = null
  /** Mientras se cierra el programa de antes desde la ventana, el vigía no toma el candado. */
  private migrating = false
  /** Se está cambiando la cuenta o la sucursal: el que imprime arranca recién cuando termina. */
  private changing = 0
  private loading = true
  private win: BrowserWindow | null = null
  private tray: Tray | null = null
  private trayKey = ''
  private pushTimer: NodeJS.Timeout | null = null
  private keepAwakeId: number | null = null
  private quitting = false
  private readonly notified = new Map<string, number>()
  private readonly updater = new Updater({
    log: (level, message) => this.log(level, message),
    changed: () => this.push(),
    idleForMs: () => this.idleForMs(),
    localHour: () => this.localHour(),
    beforeInstall: async () => {
      this.quitting = true
      await this.agent?.stop()
      this.lock?.close()
    },
  })

  // ─── Arranque ──────────────────────────────────────────────────────────────

  async start() {
    this.log('info', `HUB Impresoras ${VERSION} arranca (${process.platform}).`)
    this.secure()
    Menu.setApplicationMenu(DEV && process.platform === 'darwin' ? this.devMenu() : null)
    if (HEADLESS) app.dock?.hide()
    else this.createTray()
    // Al prender la compu (`--oculto`) o después de actualizarse (`--updated`): solo al lado del reloj.
    const hidden = process.argv.includes('--oculto') || process.argv.includes('--updated')
    if (!hidden) this.showWindow()

    this.lock = await takeLegacyLock()
    const legacyRunning = this.lock === null
    const legacyAutostart = hasStartupCmd()
    if (legacyRunning || !this.config) {
      this.legacyFound = findLegacyConfig()
    }
    this.legacy = this.legacyView(legacyRunning, legacyAutostart)
    if (legacyRunning) {
      this.log('warn', 'El programa de antes está abierto: espero para no imprimir dos veces.')
      this.watchLegacyLock()
    }

    await this.loadAccount()
    this.loading = false
    // Antes que lo que sigue: si algo de eso falla, las comandas salen igual.
    setInterval(() => void this.keepAgentOn(), KEEP_ON_MS)
    this.applyAutostart()

    // Con la app ya configurada, el acceso viejo de «Inicio» solo molesta: se saca solo.
    if (!legacyRunning && legacyAutostart && this.config && this.account) {
      await this.cleanLegacyStartup()
    }

    if (this.phase() !== 'running' && hidden) this.showWindow()
    await this.startAgentIfReady()
    this.updater.start()

    powerMonitor.on('resume', () => {
      this.log('info', 'La compu volvió de la suspensión: leo la cocina.')
      this.agent?.poke()
    })
    app.on('before-quit', () => {
      this.quitting = true
    })
    this.push()
    if (DEV && process.env.HUB_IMPRESORAS_SCRIPT)
      void this.devScript(process.env.HUB_IMPRESORAS_SCRIPT)
  }

  private secure() {
    const session = electronSession.defaultSession
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    app.on('web-contents-created', (_event, contents) => {
      contents.on('will-navigate', (event) => event.preventDefault())
      contents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) void shell.openExternal(url)
        return { action: 'deny' }
      })
    })
  }

  private devMenu() {
    return Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ])
  }

  log(level: 'info' | 'warn' | 'error', message: string) {
    this.logger.write(level, message)
  }

  // ─── La cuenta ─────────────────────────────────────────────────────────────

  private newClient(): SupabaseClient {
    const client = createAgentClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      getItem: (key) => this.sessionRecord[key] ?? null,
      setItem: (key, value) => {
        this.sessionRecord = { ...this.sessionRecord, [key]: value }
        this.saveSession()
      },
      removeItem: (key) => {
        const { [key]: _gone, ...rest } = this.sessionRecord
        this.sessionRecord = rest
        this.saveSession()
      },
    })
    client.auth.onAuthStateChange((event, session) => {
      // Sin llamar a la librería desde acá adentro (se traba): solo anotar y avisar.
      // Sin sesión y sin que se haya cerrado, es que no pudo renovarla (no hay internet): sigue la guardada.
      if (session || event === 'SIGNED_OUT') this.useSession(session)
      if (event === 'SIGNED_OUT' && this.config) {
        this.log('warn', 'La cuenta de la cocina se desconectó.')
        this.agent?.setAuthLost(true)
        this.notify(
          'auth',
          'La cuenta de la cocina se desconectó',
          'Abrí HUB Impresoras y entrá de nuevo para que sigan saliendo las comandas.',
        )
      }
      this.push()
    })
    return client
  }

  private saveSession() {
    try {
      if (Object.keys(this.sessionRecord).length === 0) this.store.clearSession()
      else this.store.writeSession(this.sessionRecord)
    } catch (error) {
      this.log('error', `No pude guardar la sesión: ${errorText(error)}`)
    }
  }

  private useSession(session: Session | null) {
    this.useAccount(session?.user ?? null)
  }

  private useAccount(user: { id: string; email?: string | null } | null) {
    this.account = user ? { id: user.id, email: user.email ?? 'cuenta de la cocina' } : null
  }

  /**
   * De quién es la cuenta. Si la compu prende antes que internet (se levanta la térmica y el router tarda más
   * que ella), la sesión vencida no se puede renovar todavía y la librería contesta «no hay sesión». No es
   * que falte entrar: está guardada, y se renueva sola apenas haya internet.
   */
  private async loadAccount() {
    try {
      const { data } = await this.supabase.auth.getSession()
      if (data.session) {
        this.useSession(data.session)
        return
      }
    } catch (error) {
      this.log('warn', `No pude leer la sesión: ${errorText(error)}`)
    }
    this.useAccount(storedAccount(this.sessionRecord))
    if (this.account) {
      this.log('warn', 'Sin internet para renovar la sesión: sigo con la guardada y lo reintento.')
    }
  }

  // ─── Qué pantalla ──────────────────────────────────────────────────────────

  private phase(): UiState['phase'] {
    if (this.loading) return 'loading'
    if (this.lock === null) return 'legacy'
    if (!this.config || !this.account) return 'setup'
    return 'running'
  }

  private async startAgentIfReady() {
    if (this.phase() !== 'running' || !this.config) {
      this.applyKeepAwake()
      return
    }
    if (this.agent) return
    const agent = new PrintAgent(this.config, {
      supabase: this.supabase,
      appUrl: APP_URL,
      printed: {
        load: () => this.store.readPrinted(),
        save: (all) => this.store.writePrinted(all),
      },
    })
    agent.on('change', () => {
      this.push()
      this.watchProblems()
    })
    agent.on('log', (entry) => this.log(entry.level, entry.message))
    agent.on('stations', (stations) => this.useStations(stations))
    this.agent = agent
    await agent.start()
    this.log(
      'info',
      `Imprimiendo para ${this.config.tenant.name} · ${this.config.branch.name} (${this.config.printers.length} comanderas).`,
    )
    this.applyKeepAwake()
  }

  /**
   * Si tendría que estar imprimiendo y el que imprime está apagado, se prende. El 30/12/2026, en el Cerro,
   * la cuenta apareció un rato después de abrir (lo más probable: la compu prendió antes que internet),
   * nadie lo arrancó y en todo el día no salió una sola comanda, con la ventana en «Conectando con HUB».
   */
  private async keepAgentOn() {
    if (this.agent || this.changing > 0 || this.quitting || this.phase() !== 'running') return
    this.log('warn', 'El que imprime estaba apagado: lo prendo.')
    try {
      await this.startAgentIfReady()
    } catch (error) {
      this.log('error', `No pude prender el que imprime: ${errorText(error)}`)
    }
    this.push()
  }

  /** Lo que cambia la cuenta o la sucursal, sin que el que imprime arranque en el medio con lo de antes. */
  private async change<T>(work: () => Promise<T>): Promise<T> {
    this.changing++
    try {
      return await work()
    } finally {
      this.changing--
    }
  }

  private async stopAgent() {
    const agent = this.agent
    this.agent = null
    if (agent) {
      agent.removeAllListeners()
      await agent.stop()
    }
    this.applyKeepAwake()
  }

  private useStations(stations: StationInfo[]) {
    if (!this.config || sameStations(this.config.stations, stations)) return
    this.saveConfig({ ...this.config, stations })
  }

  private saveConfig(config: AgentConfig) {
    this.config = config
    this.store.writeConfig(config)
    this.agent?.setConfig(config)
    this.push()
  }

  // ─── El programa de antes ──────────────────────────────────────────────────

  private legacyView(running: boolean, autostart: boolean): LegacyView | null {
    const found = this.legacyFound
    if (!running && !found) return null
    return {
      running,
      autostart,
      found: found ? { path: found.dir, ...legacySummary(found.data) } : null,
    }
  }

  /**
   * Si alguien cierra la ventana negra a mano (y no toca nada acá), la app sigue sola apenas el de antes
   * suelta el candado: con su configuración, imprime; sin, queda en la bienvenida con lo encontrado.
   */
  private watchLegacyLock() {
    const timer = setInterval(() => {
      if (this.lock) {
        clearInterval(timer)
        return
      }
      if (this.migrating) return
      void takeLegacyLock().then(async (server) => {
        if (!server) return
        if (this.lock || this.migrating) {
          server.close()
          return
        }
        clearInterval(timer)
        this.lock = server
        this.log('info', 'El programa de antes se cerró: sigo yo.')
        if (!this.config && !this.legacyFound) this.legacyFound = findLegacyConfig()
        this.legacy = this.legacyView(false, hasStartupCmd())
        await this.startAgentIfReady()
        this.push()
      })
    }, 5_000)
  }

  /** Cierra el de antes y toma su candado. */
  private async takeOverLegacy(): Promise<ActionResult> {
    let homes: string[] = []
    if (!this.lock) {
      this.migrating = true
      try {
        const result = await stopLegacy()
        homes = result.homes
        this.log(
          'info',
          `Cerré el programa de antes (${result.stopped} ${result.stopped === 1 ? 'proceso' : 'procesos'}).`,
        )
      } catch (error) {
        this.log('warn', `No pude cerrar el programa de antes: ${errorText(error)}`)
      }
      try {
        this.lock = this.lock ?? (await waitForLegacyLock(8_000))
      } finally {
        this.migrating = false
      }
      if (!this.lock) {
        return fail(
          'No pude cerrar el programa de antes. Cerrá la ventana negra de HUB Impresoras (la X de arriba a la derecha) y tocá «Reintentar».',
        )
      }
    }
    try {
      if (removeStartupCmd(path.join(this.store.dir, 'programa-de-antes'))) {
        this.log('info', 'Saqué el acceso de «Inicio» del programa de antes (quedó guardado).')
      }
    } catch (error) {
      this.log(
        'warn',
        `No pude sacar el acceso de «Inicio» del programa de antes: ${errorText(error)}`,
      )
    }
    if (homes.length > 0) {
      const found = findLegacyConfig(homes)
      if (found) this.legacyFound = found
    }
    return done
  }

  private async importLegacy(data: LegacyImport): Promise<void> {
    const before = this.config
    const config: AgentConfig = {
      ...data.config,
      stations: before?.tenant.id === data.config.tenant.id ? before.stations : [],
    }
    // Lo ya impreso, para no repetir lo que el de antes acaba de imprimir.
    const printed = { ...this.store.readPrinted(), ...data.printed }
    this.store.writePrinted(printed)
    if (Object.keys(data.auth).length > 0) {
      await this.stopAgent()
      this.supabase.auth.stopAutoRefresh().catch(() => undefined)
      this.sessionRecord = { ...data.auth }
      this.saveSession()
      this.supabase = this.newClient()
      await this.loadAccount()
      // La sesión vieja puede estar vencida: se prueba de verdad.
      if (this.account) {
        try {
          await readQueue(this.supabase, config.branch.id)
        } catch (error) {
          if (!isNetworkError(errorText(error))) {
            this.log('warn', `La sesión del programa de antes no sirve: ${errorText(error)}`)
            await this.supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
            this.account = null
          }
        }
      }
    }
    this.config = config
    this.store.writeConfig(config)
    this.legacy = null
    this.legacyFound = null
    this.log(
      'info',
      `Traje la configuración de antes: ${config.tenant.name} · ${config.branch.name}, ${config.printers.length} comanderas.`,
    )
  }

  private async cleanLegacyStartup() {
    try {
      await stopLegacy()
      if (removeStartupCmd(path.join(this.store.dir, 'programa-de-antes'))) {
        this.log('info', 'Saqué el acceso de «Inicio» del programa de antes (quedó guardado).')
      }
    } catch (error) {
      this.log('warn', `No pude sacar el programa de antes de «Inicio»: ${errorText(error)}`)
    }
  }

  // ─── La ventana ────────────────────────────────────────────────────────────

  showWindow() {
    if (this.win && !this.win.isDestroyed()) {
      if (HEADLESS) return
      if (this.win.isMinimized()) this.win.restore()
      this.win.show()
      this.win.focus()
      return
    }
    const isWin = process.platform === 'win32'
    const win = new BrowserWindow({
      width: Number(process.env.HUB_IMPRESORAS_WIDTH) * SCALE || 1180 * SCALE,
      height: Number(process.env.HUB_IMPRESORAS_HEIGHT) * SCALE || 760 * SCALE,
      minWidth: 860,
      minHeight: 600,
      show: false,
      backgroundColor: BG,
      title: 'HUB Impresoras',
      icon: isWin ? asset('icon.ico') : asset('icon.png'),
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
      ...(isWin ? { titleBarOverlay: { color: BG, symbolColor: INK, height: 52 } } : {}),
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 18 } } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        ...(HEADLESS ? { offscreen: true } : {}),
      },
    })
    win.once('ready-to-show', () => {
      if (HEADLESS) return
      win.show()
      win.focus()
    })
    if (SCALE !== 1)
      win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(SCALE))
    win.on('close', (event) => {
      if (this.quitting) return
      // Cerrar la ventana no corta la impresión: queda al lado del reloj.
      event.preventDefault()
      win.hide()
      if (!this.settings.trayHintShown && this.phase() === 'running') {
        this.settings = { ...this.settings, trayHintShown: true }
        this.store.writeSettings(this.settings)
        this.notify(
          'bandeja',
          'HUB Impresoras sigue imprimiendo',
          'La encontrás al lado del reloj. Para cerrarla del todo: clic derecho › Salir.',
          true,
        )
      }
      // Sin ventana gasta menos: se arma de nuevo al abrirla.
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isVisible()) win.destroy()
      }, 2_000)
    })
    win.on('closed', () => {
      if (this.win === win) this.win = null
    })
    void win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
    this.win = win
  }

  private uiState(): UiState {
    const config = this.config
    const snapshot = this.agent?.snapshot() ?? null
    const stations = (config?.stations ?? []).map((station) => ({
      id: station.id,
      name: station.name,
      color: station.color,
      icon: station.icon ?? null,
      kind: station.kind ?? null,
    }))
    const drink = new Set(stations.filter((s) => s.kind === 'drink').map((s) => s.id))
    const billId = config ? (billPrinterOf(config, drink)?.id ?? null) : null
    const statuses = new Map((snapshot?.printers ?? []).map((status) => [status.id, status]))
    const printers: PrinterView[] = (config?.printers ?? []).map((printer) => {
      const status = statuses.get(printer.id)
      return {
        id: printer.id,
        name: printer.name,
        host: printer.host,
        port: printer.port,
        stations: printer.stations,
        split: printer.split,
        copies: printer.copies,
        paper: printer.paper,
        bills: printer.id === billId,
        state: status?.state ?? 'unknown',
        queue: status?.queue ?? 0,
        lastOkAt: status?.lastOkAt ?? null,
        lastError: status?.lastError ?? null,
        errorSince: status?.errorSince ?? null,
        lastTicketId: status?.lastTicketId ?? null,
      }
    })
    const names = new Map(printers.map((printer) => [printer.id, printer.name]))
    const recent: TicketView[] = (snapshot?.recent ?? []).slice(0, 80).map((record) => ({
      id: record.id,
      printerId: record.printerId,
      printerName: names.get(record.printerId) ?? 'Comandera que ya no está',
      kind: record.kind,
      title: record.title,
      station: record.station,
      status: record.status,
      at: record.at,
      doneAt: record.doneAt,
      error: record.error,
    }))
    return {
      phase: this.phase(),
      version: VERSION,
      platform: process.platform,
      account: this.account?.email ?? null,
      place: config
        ? {
            tenantId: config.tenant.id,
            tenantName: config.tenant.name,
            branchId: config.branch.id,
            branchName: config.branch.name,
            logoUrl: logoAddress(config.tenant.logoUrl, APP_URL),
          }
        : null,
      codepage: config?.codepage ?? 'cp850',
      autostart: this.settings.autostart,
      keepAwake: this.settings.keepAwake,
      accentsChecked: this.settings.accentsChecked,
      connection: snapshot?.connection ?? 'connecting',
      lastReadAt: snapshot?.lastReadAt ?? null,
      serverOffsetMs: snapshot?.serverOffsetMs ?? 0,
      stations,
      printers,
      recent,
      todayCount: snapshot?.todayCount ?? 0,
      logoProblem: snapshot?.logoProblem ?? null,
      legacy: this.legacy,
      update: this.updater.state,
      legacyStartup: hasStartupCmd(),
    }
  }

  push() {
    if (this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      const state = this.uiState()
      this.updateTray(state)
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send(STATE_EVENT, state)
    }, 80)
  }

  // ─── Al lado del reloj ─────────────────────────────────────────────────────

  private trayImage(alert: boolean) {
    if (process.platform === 'win32')
      return nativeImage.createFromPath(asset(alert ? 'tray-alert.ico' : 'tray.ico'))
    return nativeImage.createFromPath(asset(alert ? 'trayAlertTemplate.png' : 'trayTemplate.png'))
  }

  private createTray() {
    this.tray = new Tray(this.trayImage(false))
    this.tray.setToolTip('HUB Impresoras')
    this.tray.on('click', () => this.showWindow())
    this.tray.on('double-click', () => this.showWindow())
    this.updateTray(null)
  }

  private updateTray(state: UiState | null) {
    if (!this.tray) return
    const problems = (state?.printers ?? []).filter((printer) => printer.state === 'error')
    const connection = state?.connection
    const alert =
      state?.phase === 'legacy' ||
      (state?.phase === 'running' &&
        (problems.length > 0 || connection === 'auth' || connection === 'offline'))
    let tip = 'HUB Impresoras'
    if (state?.phase === 'running') {
      if (connection === 'auth') tip += ' · Hay que entrar de nuevo'
      else if (connection === 'offline') tip += ' · Sin internet'
      else if (connection === 'connecting') tip += ' · Conectando…'
      else if (problems.length > 0)
        tip += ` · ${problems.map((p) => p.name).join(', ')} no responde`
      else tip += ` · ${state.printers.length} comanderas listas`
    } else if (state?.phase === 'setup') tip += ' · Falta configurar'
    const key = `${alert}|${tip}`
    if (key === this.trayKey) return
    this.trayKey = key
    this.tray.setImage(this.trayImage(alert))
    this.tray.setToolTip(tip)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Abrir HUB Impresoras', click: () => this.showWindow() },
        {
          label: 'Imprimir una prueba en todas',
          enabled: state?.phase === 'running' && (state?.printers.length ?? 0) > 0,
          click: () => void this.testAll(),
        },
        { type: 'separator' },
        { label: 'Salir…', click: () => void this.askQuit() },
      ]),
    )
  }

  private async askQuit() {
    if (this.phase() !== 'running') {
      this.quit()
      return
    }
    const options = {
      type: 'warning' as const,
      buttons: ['Seguir imprimiendo', 'Salir igual'],
      defaultId: 0,
      cancelId: 0,
      title: 'Salir de HUB Impresoras',
      message: 'Si salís, las comandas dejan de imprimirse.',
      detail: 'Vuelve a arrancar sola al prender la compu, o abriéndola desde el menú Inicio.',
    }
    const parent = this.win && !this.win.isDestroyed() && this.win.isVisible() ? this.win : null
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
    if (response === 1) this.quit()
  }

  private quit() {
    this.quitting = true
    void this.stopAgent().finally(() => {
      this.lock?.close()
      this.tray?.destroy()
      app.quit()
    })
  }

  private notify(key: string, title: string, body: string, always = false) {
    if (HEADLESS || !Notification.isSupported()) return
    const last = this.notified.get(key) ?? 0
    if (!always && Date.now() - last < 30 * 60_000) return
    this.notified.set(key, Date.now())
    const note = new Notification({ title, body, icon: asset('icon.png'), silent: false })
    note.on('click', () => this.showWindow())
    note.show()
  }

  /** Un aviso por cada comandera que deja de contestar más de un minuto (no uno por intento). */
  private watchProblems() {
    const snapshot = this.agent?.snapshot()
    if (!snapshot || !this.config) return
    for (const status of snapshot.printers) {
      const printer = this.config.printers.find((item) => item.id === status.id)
      if (!printer) continue
      const key = `caida:${status.id}`
      if (
        status.state === 'error' &&
        status.errorSince &&
        Date.now() - status.errorSince > 60_000
      ) {
        this.notify(
          key,
          `La comandera ${printer.name} no responde`,
          '¿Está prendida, con papel y en el WiFi? Los pedidos salen solos apenas vuelva.',
        )
      } else if (status.state !== 'error') {
        this.notified.delete(key)
      }
    }
  }

  // ─── Ajustes de la compu ───────────────────────────────────────────────────

  private applyAutostart() {
    if (DEV || process.platform !== 'win32') return
    app.setLoginItemSettings({
      openAtLogin: this.settings.autostart,
      path: process.execPath,
      args: ['--oculto'],
      name: 'HUB Impresoras',
    })
  }

  /** Si la compu se duerme, no imprime: mientras imprime, que no se duerma (la pantalla sí puede apagarse). */
  private applyKeepAwake() {
    const want = this.settings.keepAwake && this.phase() === 'running'
    if (want && this.keepAwakeId === null) {
      this.keepAwakeId = powerSaveBlocker.start('prevent-app-suspension')
    } else if (!want && this.keepAwakeId !== null) {
      powerSaveBlocker.stop(this.keepAwakeId)
      this.keepAwakeId = null
    }
  }

  private idleForMs(): number {
    const snapshot = this.agent?.snapshot()
    if (!snapshot) return Number.POSITIVE_INFINITY
    if (snapshot.printers.some((printer) => printer.queue > 0 || printer.state === 'printing'))
      return 0
    const last = Math.max(0, ...snapshot.recent.map((record) => record.doneAt ?? record.at))
    return Date.now() - last
  }

  private localHour(): number {
    try {
      return Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: this.config?.tenant.timeZone ?? 'America/Argentina/Cordoba',
          hour: 'numeric',
          hourCycle: 'h23',
        }).format(new Date()),
      )
    } catch {
      return new Date().getHours()
    }
  }

  private serverNow(): number {
    return Date.now() + (this.agent?.snapshot().serverOffsetMs ?? 0)
  }

  // ─── Lo que pide la ventana ────────────────────────────────────────────────

  handlers(): Record<Channel, (payload: unknown) => Promise<unknown>> {
    return {
      getState: async () => this.uiState(),
      login: (payload) => this.change(() => this.login(payload)),
      logout: () => this.change(() => this.logout()),
      listPlaces: () => this.places(),
      choosePlace: (payload) => this.change(() => this.choosePlace(payload)),
      scan: () => this.scan(),
      checkHost: (payload) => this.checkHost(payload),
      identify: (payload) => this.identify(payload),
      savePrinter: (payload) => this.savePrinter(payload),
      removePrinter: (payload) => this.removePrinterAction(payload),
      testPrinter: (payload) => this.testPrinter(payload),
      testAll: () => this.testAll(),
      reprint: (payload) => this.reprint(payload),
      ticketPreview: (payload) => this.ticketPreview(payload),
      samplePreview: () => this.samplePreview(),
      setSettings: (payload) => this.setSettings(payload),
      legacyMigrate: () => this.change(() => this.legacyMigrate()),
      legacyFresh: () => this.change(() => this.legacyFresh()),
      legacyPick: () => this.change(() => this.legacyPick()),
      legacyRemoveStartup: () => this.legacyRemoveStartup(),
      checkUpdate: async () => {
        await this.updater.check()
        return done
      },
      installUpdate: async () =>
        (await this.updater.install()) ? done : fail('Todavía no hay una versión nueva lista.'),
      openLogs: async () => {
        await shell.openPath(this.store.logDir)
        return done
      },
      openPanel: async () => {
        await shell.openExternal(APP_URL)
        return done
      },
      quit: async () => {
        this.quit()
        return done
      },
    }
  }

  private async login(payload: unknown): Promise<ActionResult> {
    const parsed = loginInput.safeParse(payload)
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Revisá los datos')
    const { data, error } = await this.supabase.auth.signInWithPassword(parsed.data)
    if (error || !data.session) {
      this.log('warn', `No pudo entrar (${error?.message ?? 'sin sesión'}).`)
      return fail(loginError(error?.message ?? ''))
    }
    this.useSession(data.session)
    if (this.config) {
      try {
        await readQueue(this.supabase, this.config.branch.id)
      } catch (readError) {
        const message = errorText(readError)
        if (!isNetworkError(message)) {
          await this.supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
          this.account = null
          this.push()
          return fail(
            `Esta cuenta no puede ver la cocina de ${this.config.branch.name}. Entrá con la cuenta de la cocina de ${this.config.tenant.name}.`,
          )
        }
      }
    }
    this.log('info', 'Entró la cuenta de la cocina.')
    this.agent?.setAuthLost(false)
    await this.startAgentIfReady()
    this.push()
    return done
  }

  private async logout(): Promise<ActionResult> {
    await this.stopAgent()
    await this.supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
    this.sessionRecord = {}
    this.saveSession()
    this.account = null
    this.log('info', 'Se cerró la sesión de la cuenta.')
    this.push()
    return done
  }

  private placesCache: Place[] = []

  private async places(): Promise<ActionResult<Place[]>> {
    if (!this.account) return fail('Primero entrá con la cuenta de la cocina.')
    try {
      const places = await listPlaces(this.supabase, this.account.id)
      this.placesCache = places
      if (places.length === 0) return fail('Esa cuenta no es parte de ningún bar.')
      return { ok: true, data: places }
    } catch (error) {
      const message = errorText(error)
      return fail(isNetworkError(message) ? 'No hay internet. Probá de nuevo.' : message)
    }
  }

  private async choosePlace(payload: unknown): Promise<ActionResult> {
    const parsed = placeInput.safeParse(payload)
    if (!parsed.success) return fail('Elegí el bar y la sucursal.')
    if (!this.account) return fail('Primero entrá con la cuenta de la cocina.')
    let place = this.placesCache.find((item) => item.id === parsed.data.tenantId)
    if (!place) {
      const result = await this.places()
      if (!result.ok) return result
      place = result.data.find((item) => item.id === parsed.data.tenantId)
    }
    const branch = place?.branches.find((item) => item.id === parsed.data.branchId)
    if (!place || !branch) return fail('Esa sucursal ya no está. Elegí otra.')
    let stations: StationInfo[] = []
    try {
      const queue = await readQueue(this.supabase, branch.id)
      stations = stationsFrom(queue.stations)
    } catch (error) {
      const message = errorText(error)
      if (isNetworkError(message)) return fail('No hay internet. Probá de nuevo.')
      return fail(
        `Esta cuenta no puede ver la cocina de ${branch.name}. Usá la cuenta de la cocina o la de un dueño.`,
      )
    }
    if (stations.length === 0) {
      return fail('El bar no tiene estaciones. Armalas en el panel: Carta › Cocina y aclaraciones.')
    }
    const before = this.config
    const sameTenant = before?.tenant.id === place.id
    const now = Date.now()
    const config: AgentConfig = {
      version: 2,
      tenant: {
        id: place.id,
        slug: place.slug,
        name: place.name,
        logoUrl: place.logoUrl,
        timeZone: place.timeZone,
      },
      branch: { id: branch.id, name: branch.name },
      codepage: before?.codepage ?? 'cp850',
      // Mismo bar: las comanderas siguen, pero desde ahora (no la cola de la otra sucursal).
      printers:
        sameTenant && before
          ? before.printers.map((printer) =>
              before.branch.id === branch.id ? printer : { ...printer, since: now },
            )
          : [],
      billPrinterId: sameTenant ? (before?.billPrinterId ?? null) : null,
      stations,
    }
    await this.stopAgent()
    this.config = config
    this.store.writeConfig(config)
    this.log('info', `Sucursal elegida: ${place.name} · ${branch.name}.`)
    await this.startAgentIfReady()
    this.push()
    return done
  }

  private async scan(): Promise<ActionResult<ScanResult>> {
    try {
      const result = await scanNetwork(
        (progress) => {
          if (this.win && !this.win.isDestroyed()) this.win.webContents.send(SCAN_EVENT, progress)
        },
        DEV_SCAN,
        !DEV_SCAN_ONLY,
      )
      const printers = this.config?.printers ?? []
      const found = result.found.map((item) => ({
        ...item,
        knownId:
          printers.find((printer) => printer.host === item.host && printer.port === item.port)
            ?.id ?? null,
      }))
      this.log(
        'info',
        `Busqué comanderas: ${found.length} en ${result.networks.join(', ') || 'ninguna red'}.`,
      )
      return { ok: true, data: { networks: result.networks, found } }
    } catch (error) {
      return fail(`No pude buscar en la red: ${errorText(error)}`)
    }
  }

  private async checkHost(payload: unknown): Promise<ActionResult> {
    const parsed = hostInput.safeParse(payload)
    if (!parsed.success) return fail('Escribí la dirección como 192.168.0.50')
    const open = await probe(parsed.data.host, parsed.data.port, 3_000)
    return open
      ? done
      : fail(
          `Nada contesta en ${parsed.data.host}. Revisá el número (sale en la hoja de autoprueba) y que esta compu esté en el mismo WiFi.`,
        )
  }

  private async identify(payload: unknown): Promise<ActionResult> {
    const parsed = identifyInput.safeParse(payload)
    if (!parsed.success) return fail('Dirección inválida')
    if (!this.agent) return fail(this.config ? STARTING : 'Primero elegí el bar y la sucursal.')
    try {
      await this.agent.identify(parsed.data.host, parsed.data.port, parsed.data.number)
      return done
    } catch (error) {
      return fail(`No salió: ${errorText(error)}. ¿Está prendida?`)
    }
  }

  private async savePrinter(payload: unknown): Promise<ActionResult<{ id: string }>> {
    if (!this.config) return fail('Primero elegí el bar y la sucursal.')
    const result = upsertPrinter(this.config, payload as PrinterInput, this.serverNow())
    if (!result.ok) return fail(result.message)
    const isNew = !this.config.printers.some((printer) => printer.id === result.id)
    this.saveConfig(result.config)
    const printer = result.config.printers.find((item) => item.id === result.id)
    this.log(
      'info',
      `${isNew ? 'Agregué' : 'Cambié'} la comandera ${printer?.name ?? ''} (${printer?.host ?? ''}).`,
    )
    void this.agent?.checkNow(result.id)
    return { ok: true, data: { id: result.id } }
  }

  private async removePrinterAction(payload: unknown): Promise<ActionResult> {
    const parsed = idInput.safeParse(payload)
    if (!parsed.success || !this.config) return fail('Esa comandera ya no está.')
    const printer = this.config.printers.find((item) => item.id === parsed.data.id)
    if (!printer) return fail('Esa comandera ya no está.')
    this.saveConfig(removePrinter(this.config, printer.id))
    this.log('info', `Saqué la comandera ${printer.name} (${printer.host}).`)
    return done
  }

  private async testPrinter(payload: unknown): Promise<ActionResult> {
    const parsed = idInput.safeParse(payload)
    if (!parsed.success) return fail('Esa comandera ya no está.')
    if (!this.agent) return fail(STARTING)
    try {
      await this.agent.printTest(parsed.data.id)
      return done
    } catch (error) {
      return fail(`No salió: ${errorText(error)}. ¿Está prendida y en el WiFi?`)
    }
  }

  private async testAll(): Promise<ActionResult> {
    if (!this.config) return fail('No hay comanderas.')
    if (!this.agent) return fail(STARTING)
    const results = await Promise.allSettled(
      this.config.printers.map((printer) => this.agent?.printTest(printer.id)),
    )
    const failed = results.filter((result) => result.status === 'rejected').length
    return failed === 0 ? done : fail(`${failed} no imprimieron la prueba.`)
  }

  private async reprint(payload: unknown): Promise<ActionResult> {
    const parsed = reprintInput.safeParse(payload)
    if (!parsed.success || !this.agent) return fail('Ese tique ya no está.')
    try {
      await this.agent.reprint(parsed.data.ticketId, parsed.data.printerId)
      return done
    } catch (error) {
      return fail(`No salió: ${errorText(error)}`)
    }
  }

  private previewHtml(docs: Parameters<typeof renderPrintJob>[0]['docs'], paper: 80 | 58) {
    const logo =
      this.agent?.logoDataUrl() ?? logoAddress(this.config?.tenant.logoUrl ?? null, APP_URL)
    return renderPrintJob({ paper, docs, logo })
  }

  private async ticketPreview(payload: unknown): Promise<ActionResult<{ html: string }>> {
    const parsed = previewInput.safeParse(payload)
    if (!parsed.success || !this.agent) return fail('Ese tique ya no está.')
    const found = this.agent.ticketDocs(parsed.data.ticketId)
    if (!found || found.docs.length === 0) return fail('Ese tique ya no está.')
    return {
      ok: true,
      data: { html: this.previewHtml(found.docs.slice(0, 1), found.printer?.paper ?? 80) },
    }
  }

  private async samplePreview(): Promise<ActionResult<{ html: string }>> {
    const doc = testDoc('Cocina', {
      branch: this.config?.branch.name ?? 'HUB',
      timeZone: this.config?.tenant.timeZone ?? 'America/Argentina/Cordoba',
    })
    return { ok: true, data: { html: this.previewHtml([doc], 80) } }
  }

  private async setSettings(payload: unknown): Promise<ActionResult> {
    const parsed = settingsInput.safeParse(payload)
    if (!parsed.success) return fail('Ajuste inválido')
    const input = parsed.data
    if (
      input.autostart !== undefined ||
      input.keepAwake !== undefined ||
      input.accentsChecked !== undefined
    ) {
      this.settings = {
        ...this.settings,
        ...(input.autostart !== undefined ? { autostart: input.autostart } : {}),
        ...(input.keepAwake !== undefined ? { keepAwake: input.keepAwake } : {}),
        ...(input.accentsChecked !== undefined ? { accentsChecked: input.accentsChecked } : {}),
      }
      this.store.writeSettings(this.settings)
      this.applyAutostart()
      this.applyKeepAwake()
    }
    if (this.config && (input.codepage !== undefined || input.billPrinterId !== undefined)) {
      const billPrinterId =
        input.billPrinterId === undefined
          ? this.config.billPrinterId
          : input.billPrinterId !== null &&
              this.config.printers.some((printer) => printer.id === input.billPrinterId)
            ? input.billPrinterId
            : null
      this.saveConfig({
        ...this.config,
        codepage: input.codepage ?? this.config.codepage,
        billPrinterId,
      })
    }
    this.push()
    return done
  }

  private async afterLegacy(found: LegacyFound | null): Promise<ActionResult> {
    if (found) await this.importLegacy(found.data)
    this.legacy = null
    await this.startAgentIfReady()
    this.push()
    return done
  }

  private async legacyMigrate(): Promise<ActionResult> {
    const taken = await this.takeOverLegacy()
    if (!taken.ok) {
      this.push()
      return taken
    }
    const found = this.legacyFound ?? findLegacyConfig()
    if (!found) {
      this.legacy = { running: false, autostart: false, found: null }
      this.push()
      return fail(
        'Cerré el programa de antes, pero no encontré su configuración. Buscala o configurá de cero.',
      )
    }
    return this.afterLegacy(found)
  }

  private async legacyFresh(): Promise<ActionResult> {
    const taken = await this.takeOverLegacy()
    if (!taken.ok) {
      this.push()
      return taken
    }
    this.legacyFound = null
    return this.afterLegacy(null)
  }

  private async legacyPick(): Promise<ActionResult> {
    const options = {
      title: 'Buscar la configuración del programa de antes',
      buttonLabel: 'Usar esta',
      properties: ['openFile' as const],
      filters: [{ name: 'hub-impresoras.json', extensions: ['json'] }],
    }
    const parent = this.win && !this.win.isDestroyed() ? this.win : null
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    const file = result.filePaths[0]
    if (result.canceled || !file) return fail('No elegiste ningún archivo.')
    const found = readLegacyDir(path.dirname(file))
    if (!found || path.basename(file) !== 'hub-impresoras.json') {
      return fail('Ese no es el archivo del programa de antes (se llama hub-impresoras.json).')
    }
    const taken = await this.takeOverLegacy()
    if (!taken.ok) return taken
    return this.afterLegacy(found)
  }

  private async legacyRemoveStartup(): Promise<ActionResult> {
    await this.cleanLegacyStartup()
    this.push()
    return done
  }

  // ─── Para probar en desarrollo ─────────────────────────────────────────────

  private async devScript(file: string) {
    try {
      const module = (await import(pathToFileURL(path.resolve(file)).href)) as {
        default?: (tools: {
          win: () => BrowserWindow | null
          show: () => void
          state: () => UiState
          capture: (out: string) => Promise<void>
          eval: (code: string) => Promise<unknown>
          quit: () => void
        }) => Promise<void>
      }
      await module.default?.({
        win: () => this.win,
        show: () => this.showWindow(),
        state: () => this.uiState(),
        capture: async (out) => {
          const image = await this.win?.webContents.capturePage()
          if (image) fs.writeFileSync(out, image.toPNG())
        },
        eval: (code) => this.win?.webContents.executeJavaScript(code) ?? Promise.resolve(null),
        quit: () => this.quit(),
      })
    } catch (error) {
      this.log('error', `guion de prueba: ${errorText(error)}`)
    }
  }
}

// Un error suelto no puede dejar las comanderas sin programa.
process.on('unhandledRejection', (reason) => {
  controller?.log('error', `sin atrapar: ${errorText(reason)}`)
})
process.on('uncaughtException', (error) => {
  controller?.log('error', `sin atrapar: ${error.message}`)
})
