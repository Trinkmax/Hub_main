/**
 * La configuración de HUB Impresoras — PURO (sin red ni disco; lo prueba `tests/lib/hub-impresoras-config.test.ts`).
 *
 * Qué comanderas hay, dónde están (IP y puerto), qué estaciones imprime cada una y de qué bar y sucursal
 * son. Se guarda en la carpeta de datos de la app (`config.json`); la sesión de la cuenta va aparte y
 * cifrada. Todo lo que llega de afuera (el archivo, lo que manda la ventana) se lee con zod.
 */
import { z } from 'zod'
import type { MenuStation } from '@/lib/pos/types'

/** El puerto de las térmicas en red («RAW», «JetDirect»). */
export const PRINTER_PORT = 9100
/** Más que esto no tiene sentido en un bar (y frena un archivo roto). */
export const MAX_PRINTERS = 12

/** Una IPv4 o un nombre de la red («cocina.local»): letras, números, puntos y guiones. */
const host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/, 'Dirección inválida')

const port = z.number().int().min(1).max(65535)
const paper = z.union([z.literal(80), z.literal(58)])
const copies = z.union([z.literal(1), z.literal(2)])
const stationIds = z.array(z.string().min(1).max(80)).max(20)

export const printerSchema = z.object({
  id: z.string().min(1).max(120),
  /** Lo que imprime, para mostrar: «Cocina + Plancha». */
  name: z.string().trim().min(1).max(60),
  host,
  port,
  stations: stationIds,
  /** Un tique aparte por estación (la cocina con dos sectores). */
  split: z.boolean(),
  copies,
  paper,
  /** Desde cuándo imprime (hora del servidor, ms): lo que salió antes no se imprime. */
  since: z.number().positive(),
  /** La pausa entre un tique y el siguiente (ms). Sin dato, se calcula por el tamaño del tique. */
  pauseMs: z.number().int().positive().max(60_000).optional(),
})
export type PrinterConfig = z.infer<typeof printerSchema>

export const stationSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  color: z.string().default('#888888'),
  kind: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
})
export type StationInfo = z.infer<typeof stationSchema>

export const agentConfigSchema = z.object({
  version: z.literal(2),
  tenant: z.object({
    id: z.string().min(1),
    slug: z.string(),
    name: z.string(),
    logoUrl: z.string().nullable(),
    timeZone: z.string().min(1),
  }),
  branch: z.object({ id: z.string().min(1), name: z.string() }),
  codepage: z.enum(['cp850', 'ascii']),
  printers: z.array(printerSchema).max(MAX_PRINTERS),
  /** La que imprime las cuentas y las facturas. `null` = la de la barra (ver `billPrinterOf`). */
  billPrinterId: z.string().nullable(),
  /** Las estaciones del bar, de la última lectura: para mostrarlas aunque no haya internet. */
  stations: z.array(stationSchema),
})
export type AgentConfig = z.infer<typeof agentConfigSchema>

/** El archivo guardado, leído sin confiar en su forma. `null` si no sirve (hay que configurar de nuevo). */
export function parseConfig(raw: unknown): AgentConfig | null {
  const result = agentConfigSchema.safeParse(raw)
  return result.success ? result.data : null
}

/** Lo que manda la ventana al agregar o editar una comandera. */
export const printerInputSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  /** Vacío = el nombre de las estaciones («Cocina + Plancha»). */
  name: z.string().trim().max(60).default(''),
  host,
  port: port.default(PRINTER_PORT),
  stations: stationIds.min(1, 'Elegí qué imprime'),
  split: z.boolean().default(false),
  copies: copies.default(1),
  paper: paper.default(80),
})
export type PrinterInput = z.input<typeof printerInputSchema>

/** «Cocina + Plancha», con los nombres de ahora. Las que ya no existen no se nombran. */
export function stationsLabel(stations: readonly StationInfo[], ids: readonly string[]): string {
  return ids
    .map((id) => stations.find((station) => station.id === id)?.name)
    .filter((name): name is string => Boolean(name))
    .join(' + ')
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((value) => set.has(value))
}

/** Un id que no cambia aunque cambie la IP (lo impreso se anota por id). */
function newPrinterId(hostName: string, taken: readonly PrinterConfig[], nowMs: number): string {
  const base = `p-${hostName.replace(/[^A-Za-z0-9]+/g, '-')}-${nowMs.toString(36)}`
  let id = base
  for (let n = 2; taken.some((printer) => printer.id === id); n++) id = `${base}-${n}`
  return id
}

export type UpsertResult =
  | { ok: true; config: AgentConfig; id: string }
  | { ok: false; message: string }

/**
 * Agrega o cambia una comandera. Si cambia QUÉ imprime (estaciones o tiques por estación), arranca de
 * nuevo desde ahora: si no, imprimiría de golpe lo de las últimas horas de la estación que se sumó.
 * Cambiar la IP no: es la misma impresora en otra dirección.
 */
export function upsertPrinter(
  config: AgentConfig,
  rawInput: PrinterInput,
  nowMs: number,
): UpsertResult {
  const parsed = printerInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Datos inválidos' }
  }
  const input = parsed.data
  const existing = input.id ? config.printers.find((printer) => printer.id === input.id) : undefined
  if (input.id && !existing) return { ok: false, message: 'Esa comandera ya no está.' }
  const clash = config.printers.find(
    (printer) =>
      printer.id !== existing?.id &&
      printer.host.toLowerCase() === input.host.toLowerCase() &&
      printer.port === input.port,
  )
  if (clash) return { ok: false, message: `Esa impresora ya está agregada como «${clash.name}».` }
  if (!existing && config.printers.length >= MAX_PRINTERS) {
    return { ok: false, message: `Hasta ${MAX_PRINTERS} comanderas por compu.` }
  }

  const stations = [...new Set(input.stations)]
  const split = stations.length > 1 ? input.split : false
  const changedWhat = !existing || !sameSet(existing.stations, stations) || existing.split !== split
  const name =
    input.name ||
    stationsLabel(config.stations, stations) ||
    existing?.name ||
    `Comandera ${input.host}`
  const printer: PrinterConfig = {
    id: existing?.id ?? newPrinterId(input.host, config.printers, nowMs),
    name: name.slice(0, 60),
    host: input.host,
    port: input.port,
    stations,
    split,
    copies: input.copies,
    paper: input.paper,
    since: changedWhat || !existing ? nowMs : existing.since,
    ...(existing?.pauseMs ? { pauseMs: existing.pauseMs } : {}),
  }
  const printers = existing
    ? config.printers.map((current) => (current.id === printer.id ? printer : current))
    : [...config.printers, printer]
  return { ok: true, config: { ...config, printers }, id: printer.id }
}

/** Saca una comandera. Si era la de las cuentas, las cuentas vuelven a ir a la de la barra. */
export function removePrinter(config: AgentConfig, id: string): AgentConfig {
  return {
    ...config,
    printers: config.printers.filter((printer) => printer.id !== id),
    billPrinterId: config.billPrinterId === id ? null : config.billPrinterId,
  }
}

/**
 * La que imprime las cuentas y las facturas (Nacho, 27/11: «la cuenta debe imprimirse en la comandera 2»,
 * la de la barra). La elegida; si no, la que imprime una estación de bebida; si no, la que se llama
 * «Barra»; si no, la primera.
 */
export function billPrinterOf(
  config: Pick<AgentConfig, 'printers' | 'billPrinterId'>,
  drinkStations: ReadonlySet<string>,
): PrinterConfig | null {
  const list = config.printers
  return (
    list.find((printer) => printer.id === config.billPrinterId) ??
    list.find((printer) => printer.stations.some((id) => drinkStations.has(id))) ??
    list.find((printer) => /barra/i.test(printer.name)) ??
    list[0] ??
    null
  )
}

/** Las estaciones como las manda la cocina, en la forma que se guarda. */
export function stationsFrom(stations: readonly MenuStation[]): StationInfo[] {
  return stations.map((station) => ({
    id: station.id,
    name: station.name,
    color: station.color || '#888888',
    kind: station.kind ?? null,
    icon: station.icon ?? null,
  }))
}

export function sameStations(a: readonly StationInfo[], b: readonly StationInfo[]): boolean {
  if (a.length !== b.length) return false
  return a.every((station, index) => {
    const other = b[index]
    return (
      other !== undefined &&
      other.id === station.id &&
      other.name === station.name &&
      other.color === station.color &&
      (other.kind ?? null) === (station.kind ?? null) &&
      (other.icon ?? null) === (station.icon ?? null)
    )
  })
}

/**
 * Desde cuándo cuenta «hoy»: el día de servicio arranca a las 5 de la mañana (lo de la madrugada es de
 * la noche anterior), en la hora del bar.
 */
export function serviceDayStart(nowMs: number, timeZone: string): number {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(new Date(nowMs))
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(new Date(nowMs))
  }
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const hour = get('hour')
  const sinceFive = (hour >= 5 ? hour - 5 : hour + 19) * 3600 + get('minute') * 60 + get('second')
  return nowMs - sinceFive * 1000 - (nowMs % 1000)
}
