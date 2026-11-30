/**
 * Lo que se dicen la ventana y el proceso principal de HUB Impresoras.
 *
 * La ventana no toca la red ni el disco: pide todo por acá (`window.hub`, ver `src/preload/index.ts`) y el
 * proceso principal le manda el estado entero cada vez que algo cambia.
 */

export type ConnectionState = 'connecting' | 'live' | 'polling' | 'offline' | 'auth'
export type PrinterState = 'unknown' | 'ready' | 'printing' | 'error'
export type TicketKind = 'comanda' | 'cuenta' | 'factura' | 'prueba' | 'numero' | 'reimpresion'
export type TicketStatus = 'queued' | 'printing' | 'ok' | 'error'

export type StationView = {
  id: string
  name: string
  color: string
  icon: string | null
  kind: string | null
}

export type TicketView = {
  id: string
  printerId: string
  printerName: string
  kind: TicketKind
  title: string
  station: string | null
  status: TicketStatus
  at: number
  doneAt: number | null
  error: string | null
}

export type PrinterView = {
  id: string
  name: string
  host: string
  port: number
  stations: string[]
  split: boolean
  copies: 1 | 2
  paper: 80 | 58
  /** Imprime las cuentas y las facturas. */
  bills: boolean
  state: PrinterState
  queue: number
  lastOkAt: number | null
  lastError: string | null
  errorSince: number | null
  lastTicketId: string | null
}

export type LegacyView = {
  /** El programa de antes está abierto (la ventana negra). */
  running: boolean
  /** Arranca solo con la compu (acceso en «Inicio»). */
  autostart: boolean
  /** Lo que se encontró de su configuración. */
  found: {
    path: string
    bar: string
    branch: string
    printers: { name: string; host: string }[]
    hasSession: boolean
  } | null
}

export type UpdateView =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'downloading'; percent: number; version: string | null }
  | { state: 'ready'; version: string }
  | { state: 'none' }
  | { state: 'error'; message: string }
  | { state: 'unsupported' }

export type Phase = 'loading' | 'legacy' | 'setup' | 'running'

export type UiState = {
  phase: Phase
  version: string
  platform: string
  /** El mail de la cuenta con la que se entró. */
  account: string | null
  place: {
    tenantId: string
    tenantName: string
    branchId: string
    branchName: string
    logoUrl: string | null
  } | null
  codepage: 'cp850' | 'ascii'
  autostart: boolean
  keepAwake: boolean
  /** Ya se confirmó que las tildes salen bien (si no, se pregunta después de la primera prueba). */
  accentsChecked: boolean
  connection: ConnectionState
  lastReadAt: number | null
  serverOffsetMs: number
  stations: StationView[]
  printers: PrinterView[]
  recent: TicketView[]
  todayCount: number
  logoProblem: string | null
  legacy: LegacyView | null
  update: UpdateView
  /** El acceso viejo de «Inicio» del programa de antes sigue ahí (se ofrece sacarlo). */
  legacyStartup: boolean
}

export type ActionResult<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true; data: T })
  | { ok: false; message: string }

export type PlaceOption = {
  id: string
  name: string
  logoUrl: string | null
  branches: { id: string; name: string }[]
}

export type FoundPrinter = {
  host: string
  port: number
  /** La comandera configurada que ya está en esa dirección. */
  knownId: string | null
}

export type ScanResult = { networks: string[]; found: FoundPrinter[] }
export type ScanProgress = { done: number; total: number; found: string[] }

export type PrinterInputView = {
  id?: string
  name: string
  host: string
  port: number
  stations: string[]
  split: boolean
  copies: 1 | 2
  paper: 80 | 58
}

export type SettingsInput = {
  codepage?: 'cp850' | 'ascii'
  autostart?: boolean
  keepAwake?: boolean
  billPrinterId?: string | null
  accentsChecked?: boolean
}

/** Lo que la ventana puede pedir (`window.hub`). */
export type HubApi = {
  getState: () => Promise<UiState>
  onState: (listener: (state: UiState) => void) => () => void
  onScanProgress: (listener: (progress: ScanProgress) => void) => () => void
  login: (input: { email: string; password: string }) => Promise<ActionResult>
  logout: () => Promise<ActionResult>
  listPlaces: () => Promise<ActionResult<PlaceOption[]>>
  choosePlace: (input: { tenantId: string; branchId: string }) => Promise<ActionResult>
  scan: () => Promise<ActionResult<ScanResult>>
  checkHost: (input: { host: string; port: number }) => Promise<ActionResult>
  identify: (input: { host: string; port: number; number: number }) => Promise<ActionResult>
  savePrinter: (input: PrinterInputView) => Promise<ActionResult<{ id: string }>>
  removePrinter: (input: { id: string }) => Promise<ActionResult>
  testPrinter: (input: { id: string }) => Promise<ActionResult>
  testAll: () => Promise<ActionResult>
  reprint: (input: { ticketId: string; printerId?: string }) => Promise<ActionResult>
  ticketPreview: (input: { ticketId: string }) => Promise<ActionResult<{ html: string }>>
  samplePreview: () => Promise<ActionResult<{ html: string }>>
  setSettings: (input: SettingsInput) => Promise<ActionResult>
  legacyMigrate: () => Promise<ActionResult>
  legacyFresh: () => Promise<ActionResult>
  legacyPick: () => Promise<ActionResult>
  legacyRemoveStartup: () => Promise<ActionResult>
  checkUpdate: () => Promise<ActionResult>
  installUpdate: () => Promise<ActionResult>
  openLogs: () => Promise<ActionResult>
  openPanel: () => Promise<ActionResult>
  quit: () => Promise<ActionResult>
}

/** Los nombres de los canales (uno por función de `HubApi`, más los avisos). */
export const CHANNELS = [
  'getState',
  'login',
  'logout',
  'listPlaces',
  'choosePlace',
  'scan',
  'checkHost',
  'identify',
  'savePrinter',
  'removePrinter',
  'testPrinter',
  'testAll',
  'reprint',
  'ticketPreview',
  'samplePreview',
  'setSettings',
  'legacyMigrate',
  'legacyFresh',
  'legacyPick',
  'legacyRemoveStartup',
  'checkUpdate',
  'installUpdate',
  'openLogs',
  'openPanel',
  'quit',
] as const satisfies readonly Exclude<keyof HubApi, 'onState' | 'onScanProgress'>[]

export type Channel = (typeof CHANNELS)[number]
export const STATE_EVENT = 'hub:state'
export const SCAN_EVENT = 'hub:scan-progress'
