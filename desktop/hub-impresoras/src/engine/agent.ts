/**
 * El que imprime: lee la cocina de la sucursal y manda cada tique a su comandera.
 *
 * Es el corazón del programa de la ventana negra (`scripts/hub-impresoras/main.ts`, función `run`), con lo
 * mismo que lo hizo confiable en HUB:
 *   · se entera al instante de cada pedido por el canal en vivo de la sucursal y, por las dudas, mira la
 *     cocina cada 15 segundos (cada 4 si el canal se cortó);
 *   · cada comandera tiene su fila y la imprime de a UN tique, con una pausa entre uno y otro;
 *   · anota lo impreso ANTES de mandarlo (si se corta la luz justo ahí, no sale dos veces) y, si la
 *     impresora no contesta, lo desanota y lo vuelve a intentar solo;
 *   · las cuentas y las facturas llegan por el mismo canal y salen por la de la barra.
 *
 * Además le cuenta a la ventana qué está pasando: si cada comandera contesta, qué salió y qué no, para
 * poder reimprimir.
 */
import { EventEmitter } from 'node:events'
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import type { PrintDoc } from '@/lib/pos/print/doc'
import { parsePrintDoc } from '@/lib/pos/print/doc'
import { escposJob } from '@/lib/pos/print/escpos'
import {
  comandaDocs,
  type DuePrint,
  duePrints,
  type PrintedLog,
  type PrinterSettings,
  rememberPrinted,
} from '@/lib/pos/print/station'
import type { KitchenQueue, MenuStation } from '@/lib/pos/types'
import {
  type AgentConfig,
  billPrinterOf,
  type PrinterConfig,
  type StationInfo,
  serviceDayStart,
  stationsFrom,
} from './config'
import { networkError, pauseAfter, probe, transmit } from './network'
import { isAuthError, isNetworkError, readQueue } from './supabase'
import { identifyDoc, type LogoSet, loadLogo, NO_LOGO, testDoc } from './tickets'

/** Una comanda que salió hace más de esto ya no se imprime (al volver de un apagón largo, por ejemplo). */
const MAX_AGE_MS = 3 * 60 * 60_000
/** Cada cuánto se mira la cocina aunque no haya llegado ningún aviso. */
const POLL_LIVE_MS = 15_000
const POLL_ALONE_MS = 4_000
/** Cuánto se espera para volver a unirse al aviso en vivo. */
const REJOIN_MS = 15_000
/** Cada cuánto se pregunta si una comandera quieta sigue contestando. */
const HEALTH_EVERY_MS = 20_000
const HEALTH_IDLE_MS = 60_000
/** Una cuenta que no pudo salir se sigue intentando este rato; después queda para reimprimir a mano. */
const BILL_RETRY_MS = 10 * 60_000
/** Cuántos tiques recuerda la ventana (para ver y reimprimir). */
const RECENT_MAX = 120

export type ConnectionState = 'connecting' | 'live' | 'polling' | 'offline' | 'auth'
export type TicketKind = 'comanda' | 'cuenta' | 'factura' | 'prueba' | 'numero' | 'reimpresion'
export type TicketStatus = 'queued' | 'printing' | 'ok' | 'error'

export type TicketRecord = {
  id: string
  printerId: string
  kind: TicketKind
  /** «Mesa 12», «Cuenta Mesa 4», «Prueba». */
  title: string
  /** La estación del tique, si es de una sola («Plancha»). */
  station: string | null
  status: TicketStatus
  /** Cuándo entró a la fila (ms). */
  at: number
  /** Cuándo salió (ms). */
  doneAt: number | null
  error: string | null
  /** Cuántas veces se intentó. */
  tries: number
}

export type PrinterState = 'unknown' | 'ready' | 'printing' | 'error'

export type PrinterStatus = {
  id: string
  state: PrinterState
  queue: number
  lastOkAt: number | null
  lastError: string | null
  errorSince: number | null
  lastTicketId: string | null
}

export type AgentSnapshot = {
  connection: ConnectionState
  lastReadAt: number | null
  lastReadError: string | null
  /** La hora del servidor menos la de esta compu (ms). */
  serverOffsetMs: number
  printers: PrinterStatus[]
  recent: TicketRecord[]
  todayCount: number
  logoProblem: string | null
}

export type AgentLog = { level: 'info' | 'warn' | 'error'; message: string }

export type PrintedStore = {
  load: () => Record<string, PrintedLog>
  save: (all: Record<string, PrintedLog>) => void
}

export type AgentDeps = {
  supabase: SupabaseClient
  appUrl: string
  printed: PrintedStore
  /** Para las pruebas: mandar bytes sin red de verdad. */
  transmit?: (host: string, port: number, bytes: Uint8Array) => Promise<void>
  probe?: (host: string, port: number, timeoutMs: number) => Promise<boolean>
  /** Para las pruebas: no escuchar el canal en vivo. */
  realtime?: boolean
  /** Sin pausa entre tiques (pruebas). */
  noPause?: boolean
}

type Ticket = {
  /** La clave con la que queda anotado como impreso (vacía: no se anota, como la prueba). */
  key: string
  recordId: string
  docs: PrintDoc[]
  /** Vuelve sola en la próxima lectura si no salió (las comandas y las facturas). */
  replannable: boolean
  /** Hasta cuándo se reintenta si no sale (las cuentas). Sin dato: no se reintenta. */
  retryUntil?: number
  after?: () => void
  settle?: (error: Error | null) => void
}

type Runtime = {
  printer: PrinterConfig
  /** Lo que está en la fila y todavía no salió (para no ponerlo dos veces). */
  pending: Set<string>
  queue: Ticket[]
  busy: boolean
  state: PrinterState
  lastOkAt: number | null
  lastTouchAt: number
  lastError: string | null
  errorSince: number | null
  lastTicketId: string | null
  retryTimer: NodeJS.Timeout | null
}

/** Lo que salió (para verlo) y cómo volver a imprimirlo (marcado «Reimpresión» si es una comanda). */
type Reprint = { printerId: string; title: string; original: PrintDoc[]; again: () => PrintDoc[] }

export class PrintAgent extends EventEmitter<{
  change: []
  log: [AgentLog]
  stations: [StationInfo[]]
}> {
  private config: AgentConfig
  private readonly deps: AgentDeps
  private readonly send: (host: string, port: number, bytes: Uint8Array) => Promise<void>
  private readonly ask: (host: string, port: number, timeoutMs: number) => Promise<boolean>
  private runtimes = new Map<string, Runtime>()
  private printed: Record<string, PrintedLog>
  private logo: LogoSet = NO_LOGO
  private logoData: string | null = null
  private logoProblem: string | null = null
  private records = new Map<string, TicketRecord>()
  private reprints = new Map<string, Reprint>()
  private drinkStations = new Set<string>()
  private channel: RealtimeChannel | null = null
  private live = false
  /** Se está uniendo al aviso en vivo (sin internet, pedir la sesión tarda medio minuto). */
  private joining = false
  private reading = false
  private again = false
  private lastReadAt: number | null = null
  private lastReadError: string | null = null
  private authFailures = 0
  private authLost = false
  private serverOffsetMs = 0
  private stopped = true
  private pollTimer: NodeJS.Timeout | null = null
  private healthTimer: NodeJS.Timeout | null = null
  private logoTimer: NodeJS.Timeout | null = null
  private changeTimer: NodeJS.Timeout | null = null
  private readonly seenPrints = new Set<string>()
  private readonly lastComplaint = new Map<string, number>()
  private sequence = 0

  constructor(config: AgentConfig, deps: AgentDeps) {
    super()
    this.config = config
    this.deps = deps
    this.send = deps.transmit ?? transmit
    this.ask = deps.probe ?? probe
    this.printed = deps.printed.load()
    for (const printer of config.printers) this.runtimes.set(printer.id, this.runtimeFor(printer))
  }

  // ─── Arranque y parada ─────────────────────────────────────────────────────

  async start() {
    if (!this.stopped) return
    this.stopped = false
    void this.refreshLogo()
    this.logoTimer = setInterval(() => void this.refreshLogo(), 6 * 60 * 60_000)
    if (this.deps.realtime !== false) await this.listen()
    if (this.stopped) return
    void this.tick()
    this.healthTimer = setInterval(() => void this.checkHealth(), HEALTH_EVERY_MS)
    // Al arrancar se pregunta enseguida si cada una contesta (no a los 20 segundos).
    setTimeout(() => void this.checkHealth(), 1_000).unref()
    this.changed()
  }

  async stop() {
    this.stopped = true
    for (const timer of [this.pollTimer, this.healthTimer, this.logoTimer, this.changeTimer]) {
      if (timer) clearTimeout(timer)
    }
    for (const runtime of this.runtimes.values()) {
      if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
    }
    if (this.channel) {
      const channel = this.channel
      this.channel = null
      this.live = false
      await this.deps.supabase.removeChannel(channel).catch(() => undefined)
    }
  }

  /** Cambiaron las comanderas (o las tildes, o la de las cuentas): sin cortar el canal. */
  setConfig(next: AgentConfig) {
    const logoChanged = next.tenant.logoUrl !== this.config.tenant.logoUrl
    this.config = next
    const keep = new Set(next.printers.map((printer) => printer.id))
    for (const [id, runtime] of this.runtimes) {
      if (keep.has(id)) continue
      if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
      for (const ticket of runtime.queue) ticket.settle?.(new Error('Se sacó la comandera'))
      this.runtimes.delete(id)
      delete this.printed[id]
    }
    for (const printer of next.printers) {
      const runtime = this.runtimes.get(printer.id)
      if (!runtime) {
        this.runtimes.set(printer.id, this.runtimeFor(printer))
        continue
      }
      const moved = runtime.printer.host !== printer.host || runtime.printer.port !== printer.port
      const changedWhat = runtime.printer.since !== printer.since
      runtime.printer = printer
      if (moved) {
        runtime.state = 'unknown'
        runtime.lastError = null
        runtime.errorSince = null
      }
      if (changedWhat) {
        // Imprime otra cosa desde ahora: lo que había en su fila de la cocina ya no corresponde. El que
        // se está mandando en este momento termina de salir.
        const head = runtime.busy ? runtime.queue[0] : undefined
        runtime.queue = runtime.queue.filter((ticket) => ticket === head || !ticket.replannable)
        runtime.pending = new Set(runtime.queue.map((ticket) => ticket.key).filter(Boolean))
      }
    }
    this.savePrinted()
    if (logoChanged) void this.refreshLogo()
    this.changed()
    void this.read()
  }

  /** Leer ya (por ejemplo, al volver de la suspensión o al recuperar internet). */
  poke() {
    void this.read()
    if (!this.live && this.channel === null && this.deps.realtime !== false && !this.stopped) {
      void this.listen()
    }
  }

  // ─── Lo que se ve ──────────────────────────────────────────────────────────

  snapshot(): AgentSnapshot {
    const printers: PrinterStatus[] = [...this.runtimes.values()].map((runtime) => ({
      id: runtime.printer.id,
      state: runtime.state,
      queue: runtime.queue.length,
      lastOkAt: runtime.lastOkAt,
      lastError: runtime.lastError,
      errorSince: runtime.errorSince,
      lastTicketId: runtime.lastTicketId,
    }))
    return {
      connection: this.connection(),
      lastReadAt: this.lastReadAt,
      lastReadError: this.lastReadError,
      serverOffsetMs: this.serverOffsetMs,
      printers,
      recent: [...this.records.values()].sort((a, b) => b.at - a.at),
      todayCount: this.todayCount(),
      logoProblem: this.logoProblem,
    }
  }

  /** El tique tal como salió (o como va a salir), para verlo en la ventana. */
  ticketDocs(recordId: string): { docs: PrintDoc[]; printer: PrinterConfig | null } | null {
    const reprint = this.reprints.get(recordId)
    if (!reprint) return null
    return {
      docs: reprint.original,
      printer: this.runtimes.get(reprint.printerId)?.printer ?? null,
    }
  }

  /** El logo del bar como imagen embebida (para ver los tiques en la ventana sin internet). */
  logoDataUrl(): string | null {
    return this.logoData
  }

  /** La cuenta se cerró del todo (lo avisa la app cuando la librería da la sesión por perdida). */
  setAuthLost(lost: boolean) {
    if (this.authLost === lost) return
    this.authLost = lost
    if (!lost) {
      this.authFailures = 0
      this.poke()
    }
    this.changed()
  }

  private connection(): ConnectionState {
    // Un «JWT expired» suelto pasa mientras se renueva la sesión: dos lecturas seguidas, ya no.
    if (this.authLost || this.authFailures >= 2) return 'auth'
    const fresh = this.lastReadAt !== null && Date.now() - this.lastReadAt < 45_000
    if (this.lastReadError && !fresh) return 'offline'
    if (this.live) return 'live'
    if (this.lastReadAt !== null) return 'polling'
    return 'connecting'
  }

  private todayCount(): number {
    const start = serviceDayStart(Date.now(), this.config.tenant.timeZone)
    let count = 0
    for (const log of Object.values(this.printed)) {
      for (const at of Object.values(log)) if (at >= start) count++
    }
    return count
  }

  private changed() {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      this.emit('change')
    }, 120)
  }

  private log(level: AgentLog['level'], message: string) {
    this.emit('log', { level, message })
  }

  /** El mismo problema una vez por minuto alcanza (una impresora apagada falla en cada vuelta). */
  private complain(key: string, message: string) {
    const now = Date.now()
    if (now - (this.lastComplaint.get(key) ?? 0) < 60_000) return
    this.lastComplaint.set(key, now)
    this.log('warn', message)
  }

  // ─── Lo impreso ────────────────────────────────────────────────────────────

  private savePrinted() {
    try {
      this.deps.printed.save(this.printed)
    } catch {
      this.complain('impresos', 'No pude guardar la lista de lo impreso. Sigo igual.')
    }
  }

  private mark(printerId: string, key: string) {
    this.printed[printerId] = rememberPrinted(this.printed[printerId] ?? {}, [key], Date.now())
    this.savePrinted()
  }

  private unmark(printerId: string, key: string) {
    const log = this.printed[printerId]
    if (!log || !(key in log)) return
    delete log[key]
    this.savePrinted()
  }

  // ─── Las filas de cada comandera ───────────────────────────────────────────

  private runtimeFor(printer: PrinterConfig): Runtime {
    return {
      printer,
      pending: new Set(),
      queue: [],
      busy: false,
      state: 'unknown',
      lastOkAt: null,
      lastTouchAt: 0,
      lastError: null,
      errorSince: null,
      lastTicketId: null,
      retryTimer: null,
    }
  }

  private newId(prefix: string) {
    this.sequence = (this.sequence + 1) % 1_000_000
    return `${prefix}-${Date.now().toString(36)}-${this.sequence}`
  }

  private record(
    id: string,
    printerId: string,
    kind: TicketKind,
    title: string,
    station: string | null,
  ): TicketRecord {
    const existing = this.records.get(id)
    if (existing) {
      existing.status = 'queued'
      existing.error = null
      return existing
    }
    const created: TicketRecord = {
      id,
      printerId,
      kind,
      title,
      station,
      status: 'queued',
      at: Date.now(),
      doneAt: null,
      error: null,
      tries: 0,
    }
    this.records.set(id, created)
    if (this.records.size > RECENT_MAX) {
      const oldest = [...this.records.values()].sort((a, b) => a.at - b.at)
      for (const gone of oldest.slice(0, this.records.size - RECENT_MAX)) {
        this.records.delete(gone.id)
        this.reprints.delete(gone.id)
      }
    }
    return created
  }

  private enqueue(runtime: Runtime, ticket: Ticket, front = false) {
    if (ticket.key) runtime.pending.add(ticket.key)
    if (front) runtime.queue.unshift(ticket)
    else runtime.queue.push(ticket)
    this.changed()
    void this.work(runtime)
  }

  /** Cada comandera imprime su fila de a un tique, con una pausa entre uno y otro. */
  private async work(runtime: Runtime) {
    if (runtime.busy || this.stopped) return
    runtime.busy = true
    try {
      for (let ticket = runtime.queue[0]; ticket; ticket = runtime.queue[0]) {
        if (!this.runtimes.has(runtime.printer.id)) break
        const record = this.records.get(ticket.recordId)
        // Se anota ANTES de mandar: si el programa se corta en el medio, no sale dos veces.
        if (ticket.key) this.mark(runtime.printer.id, ticket.key)
        runtime.state = 'printing'
        runtime.lastTouchAt = Date.now()
        if (record) {
          record.status = 'printing'
          record.tries++
        }
        this.changed()
        try {
          for (const doc of ticket.docs) {
            const bytes = escposJob(
              { paper: runtime.printer.paper, docs: [doc] },
              { codepage: this.config.codepage, logo: this.logo[runtime.printer.paper] },
            )
            await this.send(runtime.printer.host, runtime.printer.port, bytes)
            if (!this.deps.noPause) {
              await sleep(pauseAfter(runtime.printer.pauseMs, bytes.length))
            }
          }
          runtime.queue.shift()
          runtime.pending.delete(ticket.key)
          runtime.state = 'ready'
          runtime.lastOkAt = Date.now()
          runtime.lastTouchAt = runtime.lastOkAt
          if (runtime.lastError) this.log('info', `${runtime.printer.name} volvió a imprimir.`)
          runtime.lastError = null
          runtime.errorSince = null
          runtime.lastTicketId = ticket.recordId
          if (record) {
            record.status = 'ok'
            record.doneAt = runtime.lastOkAt
            record.error = null
            const what = record.station ? `${record.title} · ${record.station}` : record.title
            this.log('info', `${what} → ${runtime.printer.name} ✓`)
          }
          ticket.after?.()
          ticket.settle?.(null)
        } catch (error) {
          const reason = networkError(error)
          if (ticket.key) this.unmark(runtime.printer.id, ticket.key)
          runtime.state = 'error'
          runtime.lastError = reason
          runtime.errorSince ??= Date.now()
          runtime.lastTouchAt = Date.now()
          if (record) {
            record.status = 'error'
            record.error = reason
          }
          this.failQueue(runtime, ticket, error instanceof Error ? error : new Error(reason))
          this.complain(
            runtime.printer.id,
            `No pude imprimir en ${runtime.printer.name} (${runtime.printer.host}): ${reason}. ¿Está prendida y en el WiFi? Lo reintento solo.`,
          )
          break
        } finally {
          this.changed()
        }
      }
    } finally {
      runtime.busy = false
    }
  }

  /**
   * No salió. Lo que vuelve solo en la próxima lectura (comandas y facturas) sale de la fila; las cuentas
   * se quedan y se reintentan un rato; las pruebas y reimpresiones avisan que no salieron.
   */
  private failQueue(runtime: Runtime, failed: Ticket, error: Error) {
    const keep: Ticket[] = []
    for (const ticket of runtime.queue) {
      if (ticket.retryUntil !== undefined && ticket.retryUntil > Date.now()) {
        keep.push(ticket)
        continue
      }
      runtime.pending.delete(ticket.key)
      if (!ticket.replannable) {
        const record = this.records.get(ticket.recordId)
        if (record && record.status !== 'error') {
          record.status = 'error'
          record.error = ticket === failed ? record.error : 'no salió'
        }
        ticket.settle?.(error)
      } else if (ticket !== failed) {
        const record = this.records.get(ticket.recordId)
        if (record) record.status = 'queued'
      }
    }
    runtime.queue = keep
    if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
    runtime.retryTimer = setTimeout(() => {
      runtime.retryTimer = null
      if (this.stopped) return
      if (runtime.queue.length > 0) void this.work(runtime)
      else void this.read()
    }, 10_000)
  }

  // ─── Leer la cocina ────────────────────────────────────────────────────────

  private settingsOf(printer: PrinterConfig): PrinterSettings {
    return {
      auto: true,
      paper: printer.paper,
      stations: printer.stations,
      splitByStation: printer.split,
      copies: printer.copies,
      since: printer.since,
      receiptOnCharge: false,
    }
  }

  private plan(runtime: Runtime, queue: KitchenQueue) {
    const serverNow = Date.parse(queue.now) || Date.now()
    const due = duePrints(
      queue,
      this.settingsOf(runtime.printer),
      this.printed[runtime.printer.id] ?? {},
    ).filter(
      (entry) => serverNow - entry.card.firedMs <= MAX_AGE_MS && !runtime.pending.has(entry.key),
    )
    for (const entry of due) this.queueComanda(runtime, entry, queue.branch.name)
  }

  private queueComanda(runtime: Runtime, entry: DuePrint, branchName: string) {
    const title = entry.card.titleFit === 'small' ? entry.card.title : `Mesa ${entry.card.title}`
    const recordId = `${runtime.printer.id}|${entry.key}`
    this.record(recordId, runtime.printer.id, 'comanda', title, entry.stationLabel)
    const context = {
      branch: branchName,
      timeZone: this.config.tenant.timeZone,
      copies: runtime.printer.copies,
    }
    const docs = comandaDocs([entry], context)
    this.reprints.set(recordId, {
      printerId: runtime.printer.id,
      title,
      original: docs.slice(0, 1),
      again: () => comandaDocs([entry], { ...context, copies: 1, reprint: true }),
    })
    this.enqueue(runtime, { key: entry.key, recordId, docs, replannable: true })
  }

  private async tick() {
    if (this.stopped) return
    try {
      await this.read()
    } finally {
      // Pase lo que pase en una lectura, sigue la próxima.
      if (!this.stopped) {
        this.pollTimer = setTimeout(
          () => void this.tick(),
          this.live ? POLL_LIVE_MS : POLL_ALONE_MS,
        )
      }
    }
  }

  async read() {
    if (this.stopped) return
    if (this.reading) {
      this.again = true
      return
    }
    this.reading = true
    try {
      do {
        this.again = false
        try {
          const queue = await readQueue(this.deps.supabase, this.config.branch.id)
          this.lastReadAt = Date.now()
          if (this.lastReadError) this.log('info', 'Volví a leer la cocina.')
          this.lastReadError = null
          this.authFailures = 0
          const serverNow = Date.parse(queue.now)
          if (Number.isFinite(serverNow)) this.serverOffsetMs = serverNow - Date.now()
          this.useStations(queue.stations)
          for (const runtime of this.runtimes.values()) this.plan(runtime, queue)
          await this.readInvoices()
        } catch (error) {
          const message = error instanceof Error ? error.message : 'error'
          this.lastReadError = message
          this.authFailures = isAuthError(message) ? this.authFailures + 1 : 0
          if (isAuthError(message)) {
            this.complain(
              'lectura',
              'La cuenta de la cocina se desconectó (¿le cambiaron la contraseña?). Hay que entrar de nuevo.',
            )
          } else {
            this.complain(
              'lectura',
              `No pude leer la cocina (${isNetworkError(message) ? 'sin internet' : message}). Lo reintento solo.`,
            )
          }
        }
        this.changed()
      } while (this.again && !this.stopped)
    } finally {
      this.reading = false
    }
  }

  private useStations(stations: readonly MenuStation[]) {
    this.drinkStations = new Set(
      stations.filter((station) => station.kind === 'drink').map((station) => station.id),
    )
    this.emit('stations', stationsFrom(stations))
  }

  // ─── Cuentas y facturas ────────────────────────────────────────────────────

  private billRuntime(): Runtime | null {
    const printer = billPrinterOf(this.config, this.drinkStations)
    return printer ? (this.runtimes.get(printer.id) ?? null) : null
  }

  /** Avisarle al salón que la factura salió (la cuenta lo muestra). Si falla, no pasa nada: ya salió. */
  private invoicePrinted(invoiceId: string, printerName: string) {
    void Promise.resolve(
      this.deps.supabase.rpc('pos_invoice_mark_printed', {
        p_id: invoiceId,
        p_printer: printerName,
      }),
    ).catch(() => undefined)
  }

  /**
   * Una factura del salón a la impresora de la cuenta (Nacho, 28/11: «la factura se pueda imprimir desde la
   * comandera 2 que está en la barra, en conjunto con la cuenta»). Llega por el canal en vivo y también se
   * lee de su fila: la misma clave por los dos caminos, no sale dos veces.
   */
  private queueInvoice(key: string, invoiceId: string, doc: PrintDoc) {
    const runtime = this.billRuntime()
    if (!runtime) {
      this.complain('factura', 'Llegó una factura pero no hay ninguna comandera configurada.')
      return
    }
    if (runtime.pending.has(key) || this.printed[runtime.printer.id]?.[key]) return
    const recordId = `${runtime.printer.id}|${key}`
    this.record(recordId, runtime.printer.id, 'factura', doc.title, null)
    this.reprints.set(recordId, {
      printerId: runtime.printer.id,
      title: doc.title,
      original: [doc],
      again: () => [doc],
    })
    this.enqueue(runtime, {
      key,
      recordId,
      docs: [doc],
      replannable: true,
      after: () => this.invoicePrinted(invoiceId, runtime.printer.name),
    })
  }

  /** Lo que llega para imprimir por el canal en vivo: la cuenta que se pide desde la app y las facturas. */
  private onPrint(raw: unknown) {
    const payload = raw as {
      id?: unknown
      kind?: unknown
      doc?: unknown
      invoice_id?: unknown
    } | null
    if (!payload || typeof payload.id !== 'string') return
    if (payload.kind !== 'bill' && payload.kind !== 'invoice') return
    if (this.seenPrints.has(payload.id)) return
    this.seenPrints.add(payload.id)
    if (this.seenPrints.size > 500) this.seenPrints.clear()
    const doc = parsePrintDoc(payload.doc)
    if (!doc) {
      this.complain('cuenta', 'Llegó un tique que no se pudo leer.')
      return
    }
    if (payload.kind === 'invoice') {
      if (typeof payload.invoice_id !== 'string') return
      this.queueInvoice(payload.id, payload.invoice_id, doc)
      return
    }
    const runtime = this.billRuntime()
    if (!runtime) {
      this.complain('cuenta', 'Llegó una cuenta pero no hay ninguna comandera configurada.')
      return
    }
    const key = `cuenta:${payload.id}`
    const recordId = `${runtime.printer.id}|${key}`
    this.record(recordId, runtime.printer.id, 'cuenta', doc.title, null)
    this.reprints.set(recordId, {
      printerId: runtime.printer.id,
      title: doc.title,
      original: [doc],
      again: () => [doc],
    })
    this.enqueue(runtime, {
      key,
      recordId,
      docs: [doc],
      replannable: false,
      retryUntil: Date.now() + BILL_RETRY_MS,
    })
  }

  /** Las facturas que esperan salir (por si el aviso en vivo no llegó, o el programa estuvo apagado). */
  private async readInvoices() {
    const { data, error } = await this.deps.supabase.rpc('pos_invoice_print_queue', {
      p_branch_id: this.config.branch.id,
    })
    // Sin la facturación prendida no hay fila: no es un problema.
    if (error) return
    const items = (data as { items?: unknown } | null)?.items
    if (!Array.isArray(items)) return
    for (const raw of items) {
      const item = raw as { id?: unknown; key?: unknown; doc?: unknown } | null
      if (!item || typeof item.id !== 'string' || typeof item.key !== 'string') continue
      const doc = parsePrintDoc(item.doc)
      if (doc) this.queueInvoice(`factura:${item.key}`, item.id, doc)
    }
  }

  // ─── El aviso en vivo ──────────────────────────────────────────────────────

  private async listen() {
    if (this.joining) return
    this.joining = true
    const supabase = this.deps.supabase
    try {
      const { data } = await supabase.auth.getSession()
      // Un token puesto a mano no se refresca solo al unirse: se pasa el de ahora, justo antes.
      if (data.session) await supabase.realtime.setAuth(data.session.access_token)
      // Si mientras tanto se cambió de cuenta o de sucursal, este ya no imprime: sin canal, o cada cuenta
      // saldría dos veces.
      if (this.stopped) return
      const channel = supabase
        .channel(`pos:${this.config.branch.id}`, { config: { private: true } })
        .on('broadcast', { event: 'poke' }, (message) => {
          const what = (message.payload as { what?: string } | undefined)?.what
          if (!what || what === 'kitchen' || what === 'floor' || what === 'invoice') {
            void this.read()
          }
        })
        .on('broadcast', { event: 'print' }, (message) => this.onPrint(message.payload))
      this.channel = channel
      channel.subscribe((status) => {
        if (this.channel !== channel) return
        const wasLive = this.live
        this.live = status === 'SUBSCRIBED'
        if (this.live && !wasLive) {
          this.log('info', 'Conectado en vivo: cada pedido sale al instante.')
          void this.read()
        }
        if (!this.live && wasLive) {
          this.log('warn', 'Se cortó el aviso en vivo: miro la cocina cada 4 segundos.')
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          // Se vuelve a unir con la sesión de ese momento (la anterior pudo vencer).
          setTimeout(() => {
            if (this.stopped || this.channel !== channel || this.live) return
            this.channel = null
            void supabase.removeChannel(channel).catch(() => undefined)
            void this.listen()
          }, REJOIN_MS)
        }
        this.changed()
      })
    } catch {
      this.channel = null
      this.log('warn', 'Sin aviso en vivo: miro la cocina cada 4 segundos.')
      // Las cuentas llegan solo por acá: se vuelve a intentar.
      setTimeout(() => {
        if (!this.stopped && this.channel === null) void this.listen()
      }, REJOIN_MS)
    } finally {
      this.joining = false
    }
  }

  // ─── Si las comanderas contestan ───────────────────────────────────────────

  private async checkHealth() {
    if (this.stopped) return
    const now = Date.now()
    await Promise.all(
      [...this.runtimes.values()].map(async (runtime) => {
        if (runtime.busy || runtime.queue.length > 0) return
        if (now - runtime.lastTouchAt < HEALTH_IDLE_MS) return
        runtime.lastTouchAt = now
        const open = await this.ask(runtime.printer.host, runtime.printer.port, 3_000)
        if (runtime.busy) return
        if (open) {
          if (runtime.state === 'error')
            this.log('info', `${runtime.printer.name} contesta de nuevo.`)
          runtime.state = 'ready'
          runtime.lastError = null
          runtime.errorSince = null
        } else {
          runtime.state = 'error'
          runtime.lastError = 'no contesta'
          runtime.errorSince ??= now
        }
        this.changed()
      }),
    )
  }

  /** Preguntar ya si contesta (al agregarla o al tocar «Probar conexión»). */
  async checkNow(printerId: string): Promise<boolean> {
    const runtime = this.runtimes.get(printerId)
    if (!runtime) return false
    if (runtime.busy) return runtime.state !== 'error'
    const open = await this.ask(runtime.printer.host, runtime.printer.port, 3_000)
    runtime.lastTouchAt = Date.now()
    runtime.state = open ? 'ready' : 'error'
    runtime.lastError = open ? null : 'no contesta'
    runtime.errorSince = open ? null : (runtime.errorSince ?? Date.now())
    this.changed()
    return open
  }

  // ─── Tiques a mano ─────────────────────────────────────────────────────────

  private manual(
    runtime: Runtime,
    kind: TicketKind,
    title: string,
    docs: PrintDoc[],
    front: boolean,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const recordId = this.newId(kind)
      this.record(recordId, runtime.printer.id, kind, title, null)
      this.reprints.set(recordId, {
        printerId: runtime.printer.id,
        title,
        original: docs,
        again: () => docs,
      })
      this.enqueue(
        runtime,
        {
          key: '',
          recordId,
          docs,
          replannable: false,
          settle: (error) => (error ? reject(error) : resolve()),
        },
        front,
      )
    })
  }

  /** La prueba: una comanda inventada con tildes. */
  printTest(printerId: string): Promise<void> {
    const runtime = this.runtimes.get(printerId)
    if (!runtime) return Promise.reject(new Error('Esa comandera ya no está.'))
    const doc = testDoc(runtime.printer.name, {
      branch: this.config.branch.name,
      timeZone: this.config.tenant.timeZone,
    })
    return this.manual(runtime, 'prueba', 'Prueba', [doc], false)
  }

  /** Volver a imprimir un tique que ya salió (o que no salió). Sale marcado «Reimpresión». */
  reprint(recordId: string, printerId?: string): Promise<void> {
    const source = this.reprints.get(recordId)
    if (!source) return Promise.reject(new Error('Ese tique ya no está en la lista.'))
    const runtime = this.runtimes.get(printerId ?? source.printerId)
    if (!runtime) return Promise.reject(new Error('Esa comandera ya no está.'))
    return this.manual(runtime, 'reimpresion', source.title, source.again(), false)
  }

  /**
   * «IMPRESORA N» en una dirección: si es de una comandera configurada, por su fila (dos conexiones a la
   * vez la traban); si no, directo.
   */
  async identify(host: string, port: number, number: number, paper: 80 | 58 = 80): Promise<void> {
    const address = port === 9100 ? host : `${host}:${port}`
    const doc = identifyDoc(number, address)
    const runtime = [...this.runtimes.values()].find(
      (item) => item.printer.host === host && item.printer.port === port,
    )
    if (runtime) return this.manual(runtime, 'numero', `Impresora ${number}`, [doc], true)
    const bytes = escposJob(
      { paper, docs: [doc] },
      { codepage: this.config.codepage, logo: this.logo[paper] },
    )
    await this.send(host, port, bytes)
  }

  // ─── El logo ───────────────────────────────────────────────────────────────

  private async refreshLogo() {
    const result = await loadLogo(this.config.tenant.logoUrl, this.deps.appUrl)
    if (this.stopped) return
    // Si no se pudo leer y había uno, se queda el que había.
    if (result.problem && (this.logo[80] || this.logo[58])) return
    this.logo = result.logo
    this.logoData = result.dataUrl
    if (result.problem && result.problem !== this.logoProblem) this.log('warn', result.problem)
    this.logoProblem = result.problem
    this.changed()
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
