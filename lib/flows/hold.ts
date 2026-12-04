import type { Json } from '@/types/database'

/**
 * Un mensaje que todavía no puede salir.
 *
 * Hay dos clases de problema. El de una persona (no tiene WhatsApp, bloqueó al bar) se anota y se sigue con las demás. El que
 * es del bar o de Meta (se venció la conexión, falta el medio de pago, pausaron la plantilla, la automatización está en pausa)
 * le pasa a todas: cortar ahí es perder el mensaje del año de cada una hasta que alguien se dé cuenta. En ese caso la ejecución
 * espera, se prueba cada tanto y sale sola cuando se arregla. Hasta un límite, que se cuenta desde la hora en que tenía que salir:
 * un aviso que llega tarde es peor que ninguno.
 *
 * Lo que hace falta recordar va adentro de `flow_executions.context`, en una clave propia del motor. Puro.
 */

const KEY = '_motor'

export type EngineState = {
  /** Cuándo le tocaba a este paso, en ISO. De acá sale cuánto se atrasó. */
  due?: string
  /** Cuántas veces se probó y no pudo salir. Sin esto, viene bien. */
  tries?: number
  /** Ya quedó dicho en Registros que está frenado. */
  noted?: boolean
  /**
   * El paso que se le estaba mandando a Meta. Se anota antes de llamar y se borra al avanzar o al saber que no salió: si la
   * ejecución vuelve a tocar con esto puesto, el proceso se cortó en el medio y puede haber salido. No se repite.
   */
  sending?: string
}

type Context = Record<string, Json | undefined>

const asContext = (context: unknown): Context =>
  context && typeof context === 'object' && !Array.isArray(context) ? (context as Context) : {}

export function engineState(context: unknown): EngineState {
  const raw = asContext(asContext(context)[KEY])
  return {
    ...(typeof raw.due === 'string' ? { due: raw.due } : {}),
    ...(typeof raw.tries === 'number' ? { tries: raw.tries } : {}),
    ...(raw.noted === true ? { noted: true } : {}),
    ...(typeof raw.sending === 'string' ? { sending: raw.sending } : {}),
  }
}

/** El contexto con lo del motor puesto, o sin nada suyo si `state` es null. Lo demás (el evento, etc.) queda igual. */
export function withEngineState(context: unknown, state: EngineState | null): Json {
  const { [KEY]: _gone, ...rest } = asContext(context)
  if (!state || Object.keys(state).length === 0) return rest as Json
  return { ...rest, [KEY]: { ...state } } as Json
}

const HOUR = 60
const DAY = 24 * HOUR
/**
 * Lo que responde a algo que pasó, o el saludo del mismo día: medio día. Lo que tenía que salir a la noche puede salir a la mañana,
 * y un saludo de cumpleaños (que sale antes de las 21) nunca llega al día siguiente, que arranca a las 9.
 */
const SAME_DAY = 12 * HOUR

/** Cuántos minutos se espera. Un «en un mes cumplís años» sirve igual cuatro días después; el saludo del mismo día, no. */
export function patienceMinutes(triggerType: string, triggerConfig: unknown): number {
  const config = asContext(triggerConfig)
  switch (triggerType) {
    case 'birthday': {
      const ahead = -Number(config.offset_days ?? 0)
      return ahead >= 7 ? Math.floor(ahead / 7) * DAY : SAME_DAY
    }
    case 'customer_inactive':
      return 2 * DAY
    case 'event_starting': {
      const before = Number(config.hours_before ?? 24)
      return before > 0 ? Math.min(before * HOUR, SAME_DAY) : SAME_DAY
    }
    default:
      return SAME_DAY
  }
}

/**
 * Hasta cuándo tiene sentido que salga, contando desde la hora en que le tocaba. Vale también para lo que nunca se frenó pero llega
 * tarde (el proceso automático estuvo parado).
 */
export function sendBy(input: {
  triggerType: string
  triggerConfig: unknown
  context: unknown
  due: Date
}): Date {
  const { due } = input
  const limit = new Date(
    due.getTime() + patienceMinutes(input.triggerType, input.triggerConfig) * 60_000,
  )
  // Un «mañana es la función» no sale con la función empezada. Lo que el bar manda para después del evento, sí.
  const starts = new Date(String(asContext(input.context).event_at ?? ''))
  return starts > due && starts < limit ? starts : limit
}

/** Cada cuánto se prueba. Lo pasajero, cada vez más espaciado; lo que arregla el bar, una vez por hora. */
export type HoldKind = 'later' | 'setup'

/** La última prueba es unos minutos antes del límite: si se arregló a último momento, sale a tiempo. */
const LAST_CHANCE = 5

export type HoldPlan =
  | { over: false; state: EngineState; nextRunAt: string; note: boolean }
  /** Ya pasó demasiado: no sale más. */
  | { over: true }

export function planHold(input: {
  state: EngineState
  kind: HoldKind
  /** Hasta cuándo sirve (`sendBy`). */
  until: Date
  now: Date
}): HoldPlan {
  const { state, kind, until, now } = input
  const left = (until.getTime() - now.getTime()) / 60_000
  if (left <= LAST_CHANCE) return { over: true }
  const tries = (state.tries ?? 0) + 1
  const every = kind === 'later' ? Math.min(2 ** Math.min(tries, 6), 30) : 60
  const minutes = Math.max(1, Math.min(every, Math.floor(left - LAST_CHANCE)))
  // Con Meta saturada un rato no hace falta contar nada en Registros: se arregla en minutos. Lo del bar, la primera vez.
  const note = kind === 'setup' && !state.noted
  return {
    over: false,
    state: { ...state, tries, ...(note ? { noted: true } : {}) },
    nextRunAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
    note,
  }
}
