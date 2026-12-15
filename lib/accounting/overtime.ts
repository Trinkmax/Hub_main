/**
 * Las horas extra (audios de un socio, 14/12/2026): «necesito un espacio en el sistema para poder cargar las horas extra
 * de los empleados […] separar eso en ambas sucursales […] cuántas, el empleado y el monto que se pagó, para poder hacer
 * también un control mensual» y «darle el permiso a los encargados […] ellos lo van a cargar al final del turno».
 *
 * Puro, sin I/O ni `server-only`: lo usan la lectura, las acciones, la pantalla, la caja del salón y las pruebas
 * (`tests/lib/accounting-overtime.test.ts`).
 *
 * - Cada hora extra es un renglón de `acc_overtime` (quién, qué día, cuántas horas, cuánto se le pagó, dónde). La carga
 *   el encargado (permiso `overtime`) o un socio, y espera a que un socio la pase a los libros, como un retiro de la caja
 *   del salón. Si se le pagó del cajón de un turno abierto, se anota además el retiro (el arqueo cierra).
 * - El control del mes (`acc_overtime_report`) junta lo cargado acá, lo que un socio cargó directo en Sueldos y los
 *   retiros «horas extra» de la caja que no pasaron por acá. Lo anulado y lo que «no va a los libros» se ve, pero no suma.
 * - Quien carga solo ve nombres y lo que se pagó de horas extra: ni sueldos ni saldos.
 */

import { z } from 'zod'
import { addDays, daysInMonth, isRealIsoDay, isRealYearMonth, toIsoDay } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import type { PosCashPending } from './pos-cash'

// ─── Lo que se lee ───────────────────────────────────────────────────────────

/** Quién mira: un socio (todo el bar y los libros), la contadora (mira) o el equipo que carga (sus sucursales). */
export const OVERTIME_LEVELS = ['full', 'read', 'staff'] as const
export type OvertimeLevel = (typeof OVERTIME_LEVELS)[number]

/** De dónde sale el renglón: cargado acá, un comprobante de Sueldos, o un retiro de la caja de una app vieja. */
export const OVERTIME_SOURCES = ['entry', 'doc', 'cash'] as const
export type OvertimeSource = (typeof OVERTIME_SOURCES)[number]

/** Falta pasarla a los libros · en los libros · no va a los libros · anulada. */
export const OVERTIME_STATES = ['waiting', 'books', 'dismissed', 'voided'] as const
export type OvertimeState = (typeof OVERTIME_STATES)[number]

export type OvertimeEvent = {
  id: string
  source: OvertimeSource
  employeeId: string
  employeeName: string
  /** Donde se hicieron. */
  branchId: string | null
  /** El día de servicio (`yyyy-MM-dd`). */
  day: string
  /** Cuántas horas. `null`: un retiro de una app vieja o un comprobante que no lo dijo. */
  hours: number | null
  amountCents: number
  note: string | null
  /** Quién la cargó. */
  byName: string | null
  /** Cuándo se cargó (instante). */
  at: string
  /** Salió del cajón de un turno (con su retiro). */
  fromRegister: boolean
  /** La cargó quien mira. */
  mine: boolean
  state: OvertimeState
  voidedByName: string | null
  voidReason: string | null
  canEdit: boolean
  canVoid: boolean
  canPass: boolean
  /** El comprobante (solo para quien lee los libros). */
  documentId: string | null
}

export type OvertimeReport = {
  /** `yyyy-MM`. */
  month: string
  level: OvertimeLevel
  /** Hoy, para el bar (la madrugada es de la noche anterior). */
  serviceDay: string | null
  events: OvertimeEvent[]
}

const textOrNull = z
  .string()
  .nullish()
  .transform((value) => {
    const text = (value ?? '').trim()
    return text === '' ? null : text
  })

const rawEventSchema = z.object({
  id: z.uuid(),
  source: z.enum(OVERTIME_SOURCES),
  employee_id: z.uuid(),
  employee_name: z.string().nullish(),
  branch_id: z.uuid().nullish(),
  day: z.string().refine((value) => isRealIsoDay(value)),
  hours: z.coerce.number().positive().finite().nullish(),
  amount_cents: z.coerce.number().int().nonnegative(),
  note: textOrNull,
  by_name: textOrNull,
  at: z.string(),
  from_register: z.boolean().nullish(),
  mine: z.boolean().nullish(),
  state: z.enum(OVERTIME_STATES),
  voided_by_name: textOrNull,
  void_reason: textOrNull,
  can_edit: z.boolean().nullish(),
  can_void: z.boolean().nullish(),
  can_pass: z.boolean().nullish(),
  document_id: z.uuid().nullish(),
})

const rawReportSchema = z.object({
  month: z.string(),
  level: z.enum(OVERTIME_LEVELS),
  service_day: z.string().nullish(),
  events: z.array(z.unknown()),
})

/**
 * Lo que devuelve `acc_overtime_report` → el control del mes. Un renglón que no se puede leer se saltea (el resto se
 * muestra igual); `null` si no vino un informe.
 */
export function parseOvertimeReport(raw: unknown): OvertimeReport | null {
  const parsed = rawReportSchema.safeParse(raw)
  if (!parsed.success) return null
  const month = parsed.data.month.slice(0, 7)
  if (!isRealYearMonth(month)) return null
  const events: OvertimeEvent[] = []
  for (const item of parsed.data.events) {
    const row = rawEventSchema.safeParse(item)
    if (!row.success) continue
    const r = row.data
    events.push({
      id: r.id,
      source: r.source,
      employeeId: r.employee_id,
      employeeName: (r.employee_name ?? '').trim() || 'Sin nombre',
      branchId: r.branch_id ?? null,
      day: r.day,
      hours: r.hours ?? null,
      amountCents: r.amount_cents,
      note: r.note,
      byName: r.by_name,
      at: r.at,
      fromRegister: r.from_register === true,
      mine: r.mine === true,
      state: r.state,
      voidedByName: r.voided_by_name,
      voidReason: r.void_reason,
      canEdit: r.can_edit === true,
      canVoid: r.can_void === true,
      canPass: r.can_pass === true,
      documentId: r.document_id ?? null,
    })
  }
  const serviceDay = parsed.data.service_day ?? null
  return {
    month,
    level: parsed.data.level,
    serviceDay: serviceDay && isRealIsoDay(serviceDay) ? serviceDay : null,
    events,
  }
}

/** Alguien del equipo para el formulario: solo el nombre, dónde trabaja y lo que se le pagó la hora la última vez. */
export type OvertimePerson = {
  id: string
  name: string
  branchId: string | null
  /** Lo último que se le pagó la hora (centavos). `null`: nunca hizo o no se dijo cuántas horas. */
  rateCents: number | null
  /** Cuántas horas extra cargadas en los últimos 45 días: los que más hacen van primero. */
  recent: number
}

/** Un turno abierto de la caja: si se le pagó de ahí, se anota también el retiro. */
export type OvertimeShift = {
  id: string
  branchId: string
  serviceDay: string
  label: string | null
}

export type OvertimeForm = {
  level: Exclude<OvertimeLevel, 'read'>
  /** Las sucursales donde quien carga puede cargar. */
  branchIds: string[]
  people: OvertimePerson[]
  /** Lo que se suele pagar la hora en el bar (la mediana de lo último). */
  usualRateCents: number | null
  shifts: OvertimeShift[]
  serviceDay: string | null
}

const rawFormSchema = z.object({
  level: z.enum(['full', 'staff']),
  branches: z.array(z.uuid()).nullish(),
  people: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      branch_id: z.uuid().nullish(),
      rate_cents: z.coerce.number().int().positive().nullish(),
      recent: z.coerce.number().int().nonnegative().nullish(),
    }),
  ),
  usual_rate_cents: z.coerce.number().int().positive().nullish(),
  shifts: z
    .array(
      z.object({
        id: z.uuid(),
        branch_id: z.uuid(),
        service_day: z.string(),
        label: z.string().nullish(),
      }),
    )
    .nullish(),
  service_day: z.string().nullish(),
})

/** Lo que devuelve `acc_overtime_people` → el formulario. `null` si no se puede leer. */
export function parseOvertimeForm(raw: unknown): OvertimeForm | null {
  const parsed = rawFormSchema.safeParse(raw)
  if (!parsed.success) return null
  const d = parsed.data
  return {
    level: d.level,
    branchIds: d.branches ?? [],
    people: d.people.map((p) => ({
      id: p.id,
      name: p.name.trim() || 'Sin nombre',
      branchId: p.branch_id ?? null,
      rateCents: p.rate_cents ?? null,
      recent: p.recent ?? 0,
    })),
    usualRateCents: d.usual_rate_cents ?? null,
    shifts: (d.shifts ?? [])
      .filter((s) => isRealIsoDay(s.service_day))
      .map((s) => ({
        id: s.id,
        branchId: s.branch_id,
        serviceDay: s.service_day,
        label: (s.label ?? '').trim() || null,
      })),
    serviceDay: d.service_day && isRealIsoDay(d.service_day) ? d.service_day : null,
  }
}

// ─── Las cuentas ─────────────────────────────────────────────────────────────

/** Lo que suma: lo que espera y lo que está en los libros. Lo anulado y lo que «no va a los libros» se ve, pero no cuenta. */
export function overtimeCounts(event: Pick<OvertimeEvent, 'state'>): boolean {
  return event.state === 'waiting' || event.state === 'books'
}

/** «$ 5.000 la hora»: plata sobre horas, en centavos enteros. `null` sin horas. */
export function rateCents(amountCents: number, hours: number | null | undefined): number | null {
  if (!hours || hours <= 0 || amountCents <= 0) return null
  return Math.round(amountCents / hours)
}

export type OvertimeTotals = {
  hours: number
  cents: number
  /** Cuántas personas hicieron horas extra. */
  people: number
  /** Cuántos renglones suman. */
  entries: number
  /** Lo que se pagó la hora, en el mes (solo lo que dice cuántas horas). `null`: nada para comparar. */
  rateCents: number | null
  /** Plata de renglones que no dicen cuántas horas (un retiro de una app vieja). */
  centsWithoutHours: number
  /** Lo que falta pasar a los libros. */
  waiting: { count: number; cents: number }
}

export function overtimeTotals(events: readonly OvertimeEvent[]): OvertimeTotals {
  const people = new Set<string>()
  let hours = 0
  let cents = 0
  let entries = 0
  let hoursCents = 0
  let centsWithoutHours = 0
  const waiting = { count: 0, cents: 0 }
  for (const event of events) {
    if (!overtimeCounts(event)) continue
    entries += 1
    people.add(event.employeeId)
    cents += event.amountCents
    if (event.hours) {
      hours += event.hours
      hoursCents += event.amountCents
    } else {
      centsWithoutHours += event.amountCents
    }
    if (event.state === 'waiting') {
      waiting.count += 1
      waiting.cents += event.amountCents
    }
  }
  return {
    hours: roundHours(hours),
    cents,
    people: people.size,
    entries,
    rateCents: rateCents(hoursCents, hours),
    centsWithoutHours,
    waiting,
  }
}

/** Las horas se suman con dos decimales (1,25 + 0,5): sin colas de coma flotante. */
export function roundHours(hours: number): number {
  return Math.round(hours * 100) / 100
}

/** Un día de una persona en la planilla. */
export type OvertimeDay = { hours: number; cents: number; count: number; waiting: boolean }

export type OvertimeRow = {
  employeeId: string
  name: string
  hours: number
  cents: number
  /** La plata de lo que dice cuántas horas fueron (para la hora: un retiro sin horas no la infla). */
  hoursCents: number
  rateCents: number | null
  /** Lo que suma, día por día (`yyyy-MM-dd`). */
  days: Record<string, OvertimeDay>
  /** Todos sus renglones del mes, también lo anulado: lo último primero. */
  events: OvertimeEvent[]
  /** Renglones que esperan que un socio los pase a los libros. */
  waiting: number
  /** El último día con horas extra (para ordenar «lo de hoy» arriba). */
  lastDay: string | null
}

function byRecent(a: OvertimeEvent, b: OvertimeEvent): number {
  if (a.day !== b.day) return a.day < b.day ? 1 : -1
  return a.at < b.at ? 1 : a.at > b.at ? -1 : 0
}

/**
 * La planilla del mes: una fila por persona, con lo de cada día. Primero los que más horas hicieron (es el control que
 * pidieron); quien solo tiene algo anulado va al final.
 */
export function overtimeRows(events: readonly OvertimeEvent[]): OvertimeRow[] {
  const rows = new Map<string, OvertimeRow>()
  for (const event of [...events].sort(byRecent)) {
    let row = rows.get(event.employeeId)
    if (!row) {
      row = {
        employeeId: event.employeeId,
        name: event.employeeName,
        hours: 0,
        cents: 0,
        hoursCents: 0,
        rateCents: null,
        days: {},
        events: [],
        waiting: 0,
        lastDay: null,
      }
      rows.set(event.employeeId, row)
    }
    row.events.push(event)
    if (!overtimeCounts(event)) continue
    row.hours = roundHours(row.hours + (event.hours ?? 0))
    row.cents += event.amountCents
    if (event.hours) row.hoursCents += event.amountCents
    if (event.state === 'waiting') row.waiting += 1
    if (!row.lastDay || event.day > row.lastDay) row.lastDay = event.day
    const day = row.days[event.day] ?? { hours: 0, cents: 0, count: 0, waiting: false }
    day.hours = roundHours(day.hours + (event.hours ?? 0))
    day.cents += event.amountCents
    day.count += 1
    day.waiting = day.waiting || event.state === 'waiting'
    row.days[event.day] = day
  }
  for (const row of rows.values()) row.rateCents = rateCents(row.hoursCents, row.hours)
  return [...rows.values()].sort((a, b) => {
    const aCounts = a.cents > 0 ? 1 : 0
    const bCounts = b.cents > 0 ? 1 : 0
    if (aCounts !== bCounts) return bCounts - aCounts
    if (a.hours !== b.hours) return b.hours - a.hours
    if (a.cents !== b.cents) return b.cents - a.cents
    return a.name.localeCompare(b.name, 'es')
  })
}

/** Los días del mes (`yyyy-MM`), del 1 al último. */
export function monthDays(month: string): string[] {
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return []
  return Array.from({ length: daysInMonth(y, m) }, (_, i) => toIsoDay(y, m, i + 1))
}

/**
 * ¿La hora de este renglón se va mucho de lo de siempre? Más de una vez y media, o menos de la mitad. Sirve para que el
 * socio mire dos veces, no para frenar nada. `null` si no hay con qué comparar.
 */
export function rateOutlier(rate: number | null, reference: number | null): 'high' | 'low' | null {
  if (!rate || !reference) return null
  if (rate > reference * 1.5) return 'high'
  if (rate < reference * 0.5) return 'low'
  return null
}

/** La mediana de lo que se pagó la hora en estos renglones (los que dicen cuántas horas). */
export function medianRate(events: readonly OvertimeEvent[]): number | null {
  const rates = events
    .filter((e) => overtimeCounts(e))
    .map((e) => rateCents(e.amountCents, e.hours))
    .filter((r): r is number => r !== null)
    .sort((a, b) => a - b)
  if (rates.length === 0) return null
  const mid = Math.floor(rates.length / 2)
  const value = rates.length % 2 ? rates[mid] : ((rates[mid - 1] ?? 0) + (rates[mid] ?? 0)) / 2
  return value === undefined ? null : Math.round(value)
}

/**
 * Lo que se propone pagar: las horas por lo que se le pagó la hora la última vez (o lo que se suele pagar en el bar), al
 * peso. `null` si no hay con qué calcular.
 */
export function suggestedCents(hours: number | null, rate: number | null): number | null {
  if (!hours || hours <= 0 || !rate || rate <= 0) return null
  return Math.round((hours * rate) / 100) * 100
}

/**
 * «2», «1,5», «1:30», «90 min», «2 h»: lo que se escribe en el campo de las horas. Hasta 24 (una noche), con dos
 * decimales. `null` si no se entiende.
 */
export function parseOvertimeHours(text: string): number | null {
  const clean = text.trim().toLowerCase()
  if (clean === '') return null
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(clean)
  if (clock) return validHours(Number(clock[1]) + Number(clock[2]) / 60)
  const minutes = /^(\d{1,4})\s*(m|min|mins|minutos?)\.?$/.exec(clean)
  if (minutes) return validHours(Number(minutes[1]) / 60)
  const plain = clean.replace(/\s*(h|hs|hrs|horas?)\.?$/, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(plain)) return null
  return validHours(Number(plain))
}

function validHours(value: number): number | null {
  const rounded = Math.round(value * 100) / 100
  return Number.isFinite(rounded) && rounded > 0 && rounded <= 24 ? rounded : null
}

/** Las horas para escribir en el campo: «1,5». */
export function hoursInput(hours: number | null | undefined): string {
  if (!hours) return ''
  return hours.toLocaleString('es-AR', { maximumFractionDigits: 2, useGrouping: false })
}

// ─── Las palabras ────────────────────────────────────────────────────────────

/** «4 h», «1,5 h». */
export function hoursLabel(hours: number): string {
  return `${hours.toLocaleString('es-AR', { maximumFractionDigits: 2 })} h`
}

/** «2», «1,5»: lo que entra en una celda chica de la planilla. */
export function hoursCell(hours: number): string {
  return hours.toLocaleString('es-AR', { maximumFractionDigits: 2 })
}

/** «$ 5.000 la hora». */
export function rateLabel(rate: number): string {
  return `${formatCentsShort(rate)} la hora`
}

/** Cómo se dice el estado, según quién mira: al equipo no se le habla de libros. */
export function stateLabel(state: OvertimeState, level: OvertimeLevel): string {
  if (state === 'voided') return 'Anulada'
  if (level === 'staff') return state === 'waiting' ? 'Cargada' : 'Revisada'
  if (state === 'waiting') return 'Falta pasar a los libros'
  if (state === 'dismissed') return 'No va a los libros'
  return 'En los libros'
}

/** «9 personas» · «1 persona». */
export function peopleWords(count: number): string {
  return count === 1 ? '1 persona' : `${count} personas`
}

/** «3 sin pasar» · «1 sin pasar». */
export function waitingWords(count: number): string {
  return count === 1 ? '1 sin pasar a los libros' : `${count} sin pasar a los libros`
}

/** El día como se lee en una lista: «hoy», «ayer», o «sáb 13». */
export function dayWords(
  day: string,
  today: string | null,
  weekday: (iso: string) => string,
): string {
  if (today && day === today) return 'hoy'
  if (today && day === addDays(today, -1)) return 'ayer'
  return `${weekday(day)} ${Number(day.slice(8, 10))}`
}

// ─── Los bordes ──────────────────────────────────────────────────────────────

const BAD_DATA = 'Revisá los datos.'
const id = z.uuid({ message: BAD_DATA })
const isoDay = z.string().refine((value) => isRealIsoDay(value), { message: 'Elegí el día.' })

/** Lo que manda el formulario para cargar o corregir una. La base vuelve a decidir todo. */
export const overtimeSaveSchema = z.object(
  {
    /** Corregir una: su id. Vacío = una nueva. */
    id: id.nullish(),
    /** Dónde. Saliendo del cajón, la del turno (puede venir vacía). */
    branchId: id.nullish(),
    employeeId: z.uuid({ message: 'Elegí a quién.' }),
    /** El día de servicio. Saliendo del cajón, el del turno (puede venir vacío). */
    day: isoDay.nullish(),
    hours: z
      .number({ message: '¿Cuántas horas fueron?' })
      .positive({ message: '¿Cuántas horas fueron?' })
      .max(24, { message: 'Una noche tiene hasta 24 horas: revisá el número.' }),
    amountCents: z
      .number({ message: '¿Cuánto se le pagó?' })
      .int({ message: '¿Cuánto se le pagó?' })
      .min(1, { message: '¿Cuánto se le pagó?' })
      .max(100_000_000_000, { message: 'Revisá el monto.' }),
    note: z.string().trim().max(160, { message: 'La nota es muy larga.' }).nullish(),
    /** Salió del cajón de este turno (abierto): se anota también el retiro. */
    shiftId: id.nullish(),
    idempotencyKey: z.string().min(8).max(80).nullish(),
  },
  { message: BAD_DATA },
)
export type OvertimeSaveInput = z.input<typeof overtimeSaveSchema>

/** Lo que se le manda a `acc_overtime_save`. */
export function overtimeRpcEntry(
  values: z.output<typeof overtimeSaveSchema>,
): Record<string, unknown> {
  return {
    id: values.id ?? null,
    branch_id: values.branchId ?? null,
    employee_id: values.employeeId,
    day: values.day ?? null,
    hours: values.hours,
    amount_cents: values.amountCents,
    note: values.note?.trim() || null,
    shift_id: values.shiftId ?? null,
    idempotency_key: values.idempotencyKey ?? null,
  }
}

/** Anular: cuál y por qué (queda a la vista, tachada). */
export const overtimeVoidSchema = z.object(
  {
    id,
    reason: z
      .string()
      .trim()
      .min(3, { message: 'Contá en dos palabras por qué.' })
      .max(200, { message: 'Más corto, por favor.' }),
  },
  { message: BAD_DATA },
)
export type OvertimeVoidInput = z.input<typeof overtimeVoidSchema>

/** Los motivos de siempre, para anular de un toque. */
export const OVERTIME_VOID_REASONS = [
  'Me equivoqué de persona',
  'Estaba repetida',
  'Las horas o el monto estaban mal',
] as const

export const overtimeIdSchema = z.object({ id }, { message: BAD_DATA })

// ─── La pantalla ─────────────────────────────────────────────────────────────

/** Los meses de la barra: los dos de antes (el control mira para atrás) y este; uno que vino por el link se suma. */
export function overtimeMonths(today: string, selected: string): string[] {
  const current = today.slice(0, 7)
  const [y, m] = current.split('-').map(Number)
  const shift = (delta: number) => {
    const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + delta, 1))
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
  }
  const months = [shift(-2), shift(-1), current]
  return months.includes(selected) ? months : [...months, selected].sort()
}

/** El mes de la URL (`?mes=yyyy-MM`) o el de hoy. Uno que todavía no empezó no tiene horas extra: el de hoy. */
export function parseOvertimeMonth(raw: string | null | undefined, today: string): string {
  const current = today.slice(0, 7)
  return isRealYearMonth(raw) && raw <= current ? raw : current
}

export function overtimeHref(
  slug: string,
  opts: { month?: string | null; load?: boolean } = {},
): string {
  const query = new URLSearchParams()
  if (opts.month) query.set('mes', opts.month)
  if (opts.load) query.set('cargar', '1')
  const text = query.toString()
  return `/${slug}/administracion/horas-extra${text ? `?${text}` : ''}`
}

/** Cuánto se pinta un casillero de la planilla: una hora, dos, tres o más. */
export function cellLevel(hours: number): 0 | 1 | 2 | 3 {
  if (hours <= 0) return 0
  if (hours < 2) return 1
  if (hours < 3) return 2
  return 3
}

/**
 * Una hora extra que espera, con la forma de un retiro de la caja: así abre el mismo formulario de Sueldos que la bandeja
 * «De la caja del salón» (la caja de efectivo de su sucursal, su día, sus horas y su monto ya puestos).
 */
export function overtimeAsPosCash(
  event: Pick<
    OvertimeEvent,
    | 'id'
    | 'at'
    | 'day'
    | 'branchId'
    | 'amountCents'
    | 'employeeId'
    | 'employeeName'
    | 'byName'
    | 'hours'
  >,
  branchName: string | null,
): PosCashPending | null {
  if (!event.branchId) return null
  return {
    id: event.id,
    at: event.at,
    date: event.day,
    shiftLabel: null,
    branchId: event.branchId,
    branchName,
    purpose: 'overtime',
    amountCents: event.amountCents,
    reason: '',
    partyId: null,
    partyName: null,
    employeeId: event.employeeId,
    employeeName: event.employeeName,
    periodFrom: null,
    periodTo: null,
    byName: event.byName,
    hasPhoto: false,
    hours: event.hours,
  }
}
