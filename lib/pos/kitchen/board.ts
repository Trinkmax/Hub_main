/**
 * El tablero de la cocina: una pantalla por estación — PURO y testeado (`tests/lib/pos-kitchen-board.test.ts`).
 *
 * Cada estación (cocina, barra, pizzeros, plancha) tiene su muro de comandas. La barra va sola en su
 * pantalla; cocina, plancha y pizza se ven todas en «el pase», cada pantalla con lo suyo grande y lo de
 * las otras más chico al costado (`viewLayout`).
 *
 * Una comanda sigue siendo una mesa (`buildTableCards`): en la pantalla de la barra están sus bebidas,
 * en la de la cocina su comida, y al pie de cada una lo que la mesa espera de las otras estaciones.
 */
import type { KitchenItem, KitchenQueue, MenuStation } from '../types'
import {
  buildTableCards,
  buildWaitingTables,
  byArrival,
  hasExpired,
  type KitchenCard,
  type WaitingTable,
} from './cards'

/**
 * Las estaciones GRANDES de una pantalla; la primera es la de esa pantalla. Vacío = el pase con la
 * primera estación de comida grande. Ver `viewLayout`.
 */
export type BoardView = readonly string[]

export type PaneCounts = {
  /** Comandas sin terminar. */
  open: number
  /** De esas, las que nadie empezó. */
  queued: number
  /** Listas, esperando que las retiren. */
  ready: number
}

export type BoardPane = {
  station: MenuStation
  /** Va grande. La primera de la pantalla es la que maneja el teclado al arrancar. */
  main: boolean
  /** Sin terminar, por orden de llegada: lo que va en el muro. */
  wall: KitchenCard[]
  /** Listas (para retirar), la que más espera primero. */
  done: KitchenCard[]
  /** Lo que espera el aviso de cocina para esta estación (la pizza que sale con el resto, el café de un combo). */
  waiting: WaitingTable[]
  counts: PaneCounts
}

/** La estación que recibe lo que no tiene estación (o va a una apagada): la primera del bar. */
export function homeStationId(stations: readonly MenuStation[]): string | null {
  return stations[0]?.id ?? null
}

/**
 * La cola con cada renglón en una estación que existe. Un producto sin estación (o de una estación que
 * el bar apagó con pedidos en vuelo) no puede quedar fuera de todas las pantallas ni repetido en todas:
 * va a la primera. Un bar sin estaciones queda como está (una sola pantalla con todo).
 */
export function withHomeStation(queue: KitchenQueue): KitchenQueue {
  const home = homeStationId(queue.stations)
  if (home === null) return queue
  const known = new Set(queue.stations.map((station) => station.id))
  let touched = false
  const tickets = queue.tickets.map((ticket) => {
    let mine = false
    const items = ticket.items.map((item): KitchenItem => {
      if (item.station_id !== null && known.has(item.station_id)) return item
      mine = true
      return { ...item, station_id: home }
    })
    if (!mine) return ticket
    touched = true
    return { ...ticket, items }
  })
  return touched ? { ...queue, tickets } : queue
}

/** La pantalla de un bar sin estaciones: una sola, con todo. */
export const SINGLE_STATION: MenuStation = {
  id: '',
  name: 'Cocina',
  color: '#b45309',
  kind: 'food',
}

/** La barra (o cualquier estación de bebida) no va al pase: tiene su pantalla aparte. */
export function inPass(station: MenuStation): boolean {
  return station.kind !== 'drink'
}

export type ViewLayout = {
  /** Los paneles, de izquierda a derecha: primero los grandes. */
  shown: MenuStation[]
  /** Los que van grandes. */
  big: ReadonlySet<string>
}

/**
 * Qué muestra una pantalla. Pedido de Nacho (27/11/2026): «en el pase no aparezca barra, barra es más
 * independiente; lo importante es que cocina, plancha y pizza estén enterados de lo que pasa entre sí;
 * en pizza se ven más grandes las pizzas y en cocina lo de cocina y plancha, pizza más chico».
 *
 *   · La lista de la pantalla son las estaciones GRANDES; la primera es la de esa pantalla.
 *   · Una estación de bebida (la barra) va sola.
 *   · Cualquier otra arma el pase: las grandes primero y, más chicas, las demás de comida. La barra no.
 *   · Sin elegir nada: el pase, con la primera estación de comida grande.
 *   · Una lista de antes del 27/11 traía todas, barra incluida, en orden: de esa solo se agranda la primera.
 */
export function viewLayout(view: BoardView, stations: readonly MenuStation[]): ViewLayout {
  if (stations.length === 0) return { shown: [SINGLE_STATION], big: new Set([SINGLE_STATION.id]) }
  const byId = new Map(stations.map((station) => [station.id, station]))
  const picked: MenuStation[] = []
  for (const id of view) {
    const station = byId.get(id)
    if (station && !picked.includes(station)) picked.push(station)
  }
  const first = picked[0]
  if (first && !inPass(first)) return { shown: [first], big: new Set([first.id]) }
  const pass = stations.filter(inPass)
  if (pass.length === 0) {
    const shown = picked.length > 0 ? picked : [...stations]
    return { shown, big: new Set(shown[0] ? [shown[0].id] : []) }
  }
  const legacy = picked.some((station) => !inPass(station))
  let bigs = picked.filter(inPass)
  if (legacy) bigs = bigs.slice(0, 1)
  if (bigs.length === 0) bigs = pass.slice(0, 1)
  return {
    shown: [...bigs, ...pass.filter((station) => !bigs.includes(station))],
    big: new Set(bigs.map((station) => station.id)),
  }
}

/** Las estaciones de una pantalla, de izquierda a derecha. */
export function viewStations(
  view: BoardView,
  stations: readonly MenuStation[],
): readonly MenuStation[] {
  return viewLayout(view, stations).shown
}

/** Deja la lista como se guarda: solo estaciones que existen, sin repetir. */
export function normalizeView(view: BoardView, stations: readonly MenuStation[]): string[] {
  const known = new Set(stations.map((station) => station.id))
  return [...new Set(view)].filter((id) => known.has(id))
}

/** Agrandar o achicar un panel del pase. Siempre queda al menos uno grande. */
export function toggleBig(
  view: BoardView,
  stationId: string,
  stations: readonly MenuStation[],
): string[] {
  const { shown, big } = viewLayout(view, stations)
  if (!shown.some((station) => station.id === stationId)) return normalizeView(view, stations)
  const bigs = shown.filter((station) => big.has(station.id)).map((station) => station.id)
  if (!big.has(stationId)) return [...bigs, stationId]
  return bigs.length > 1 ? bigs.filter((id) => id !== stationId) : bigs
}

function byWaiting(a: KitchenCard, b: KitchenCard): number {
  return (a.doneMs ?? a.firedMs) - (b.doneMs ?? b.firedMs) || byArrival(a, b)
}

/**
 * El tablero: un panel por estación de la pantalla. `queue` ya viene con lo recién tocado aplicado.
 * Una comanda lista deja de mostrarse a los diez minutos (igual que antes).
 */
export function buildBoard(queue: KitchenQueue, view: BoardView, nowMs: number): BoardPane[] {
  const normal = withHomeStation(queue)
  const { shown, big } = viewLayout(view, normal.stations)
  return shown.map((station) => {
    const filter = station.id === '' ? [] : [station.id]
    const cards = buildTableCards(normal, filter).filter((card) => !hasExpired(card, nowMs))
    const wall = cards.filter((card) => card.status !== 'ready')
    const done = cards.filter((card) => card.status === 'ready').sort(byWaiting)
    return {
      station,
      main: big.has(station.id),
      wall,
      done,
      waiting: buildWaitingTables(normal, filter),
      counts: {
        open: wall.length,
        queued: wall.filter((card) => card.status === 'queued').length,
        ready: done.length,
      },
    }
  })
}

/** Una comanda en un panel: la misma mesa está en varios, cada una con lo suyo. */
export function cardKey(stationId: string, cardId: string): string {
  return `${stationId}:${cardId}`
}

// ─── El número que se teclea ────────────────────────────────────────────────

/** El número de mesa sirve de código si son hasta tres cifras y no arranca en cero. */
function tableCode(title: string): string | null {
  return /^[1-9]\d{0,2}$/.test(title) ? title : null
}

/**
 * El número con el que se llama a cada comanda desde el teclado: su número de mesa. Lo que no tiene
 * número (un pedido de mostrador, una mesa con nombre) o lo repite (una mesa que se cobró y se volvió
 * a abrir, con lo anterior todavía en «Listos») recibe uno propio que empieza en cero («01», «02»…) y
 * lo conserva mientras siga en pantalla: nunca choca con una mesa de verdad.
 *
 * `cards` viene en el orden que manda: primero el muro, después las listas.
 */
export function assignCodes(
  previous: ReadonlyMap<string, string>,
  cards: readonly Pick<KitchenCard, 'id' | 'title'>[],
): Map<string, string> {
  const codes = new Map<string, string>()
  const taken = new Set<string>()
  const pending: string[] = []
  for (const card of cards) {
    const own = tableCode(card.title)
    if (own !== null && !taken.has(own)) {
      codes.set(card.id, own)
      taken.add(own)
    } else {
      pending.push(card.id)
    }
  }
  // Las que ya tenían un código propio lo conservan.
  const fresh: string[] = []
  for (const id of pending) {
    const kept = previous.get(id)
    if (kept?.startsWith('0') && !taken.has(kept)) {
      codes.set(id, kept)
      taken.add(kept)
    } else {
      fresh.push(id)
    }
  }
  let next = 1
  for (const id of fresh) {
    while (taken.has(`0${next}`)) next += 1
    const code = `0${next}`
    codes.set(id, code)
    taken.add(code)
  }
  return codes
}

/** La comanda que responde a lo tecleado, o `null`. */
export function cardForCode(codes: ReadonlyMap<string, string>, typed: string): string | null {
  if (typed === '') return null
  for (const [id, code] of codes) if (code === typed) return id
  return null
}

// ─── Colgar las comandas en el muro ─────────────────────────────────────────

/** Una comanda para colgar: cuánto mide (ya dibujada a su ancho) y cuántas columnas ocupa. */
export type WallItem = { id: string; height: number | null; span: 1 | 2 }
export type WallPlace = { id: string; column: number; top: number; span: 1 | 2 }

/**
 * Dónde cuelga cada comanda. Van en orden de llegada, y cada una baja a la columna donde hay más
 * lugar: la fila de arriba, de izquierda a derecha, es lo próximo que tiene que salir, y no queda
 * media columna vacía porque la que seguía era larga.
 *
 * El orden no se saltea: cuando una no entra (o todavía no se midió), esa y todas las que vienen
 * después esperan en «En cola». Siempre se cuelga al menos una, aunque no entre entera.
 */
export function packWall(
  items: readonly WallItem[],
  columns: number,
  room: number,
  gap: number,
): {
  placed: WallPlace[]
  fits: number
  /** Cuánto lugar le quedaba a la primera que no entró (`null` si entraron todas o falta medirla). */
  nextRoom: number | null
} {
  const count = Math.max(1, Math.floor(columns))
  const heights = new Array<number>(count).fill(0)
  const placed: WallPlace[] = []
  let nextRoom: number | null = null
  for (const item of items) {
    if (item.height === null) break
    const span = Math.min(item.span, count) as 1 | 2
    let column = 0
    let top = Number.POSITIVE_INFINITY
    for (let at = 0; at + span <= count; at++) {
      let level = 0
      for (let k = at; k < at + span; k++) level = Math.max(level, heights[k] ?? 0)
      if (level < top - 0.5) {
        top = level
        column = at
      }
    }
    if (placed.length > 0 && top + item.height > room + 0.5) {
      nextRoom = Math.max(0, room - top)
      break
    }
    placed.push({ id: item.id, column, top, span })
    for (let k = column; k < column + span; k++) heights[k] = top + item.height + gap
  }
  return { placed, fits: placed.length, nextRoom }
}

// ─── Qué tan grandes van las comandas ───────────────────────────────────────

/** Las medidas de una comanda, de la más chica a la más grande (1 = letra de 25 px en la tele). */
export const LETTER_STEPS = [0.82, 0.9, 1, 1.12, 1.25, 1.4, 1.6, 1.8, 2] as const
/** Hasta dónde se achican solas antes de dejar comandas en «En cola». */
export const LETTER_FLOOR = 1
/**
 * Cuánto más chicas pueden ir las estaciones del costado del pase: son para estar enterado, no para cocinar
 * desde ahí.
 */
export const SIDE_SCALE = 0.8

/**
 * Hasta dónde se agrandan solas. La tele grande de la cocina se lee desde la otra punta; el monitor de la barra o de la
 * plancha está a un metro de quien trabaja, y ahí una sola comanda ocupaba media pantalla («en barra se ve gigante», Nacho,
 * 04/12/2026).
 */
export const TOP_FAR: number = LETTER_STEPS[LETTER_STEPS.length - 1] ?? 2
export const TOP_NEAR = 1.25

/** Entre qué medidas se mueve un equipo: hasta dónde se achican y hasta dónde se agrandan. */
export type LetterRange = { floor: number; top: number }

/** Las medidas que puede usar un panel: del piso para arriba, hasta el tope. */
export function letterSteps({ floor, top }: LetterRange, main: boolean): readonly number[] {
  const own = main ? floor : floor * SIDE_SCALE
  return [own, ...LETTER_STEPS.filter((step) => step > own + 0.01 && step <= top + 0.01)]
}

/** Cómo se cuelgan las comandas: su medida y en cuántas columnas. */
export type Letter = { step: number; columns: number }

/**
 * La medida más grande con la que entran todas las comandas. Con una mesa, la comanda se lee desde la otra
 * punta de la cocina; cuando entran más se achican solas hasta el piso, y recién ahí lo que no entra espera
 * en «En cola».
 *
 * Para achicarse alcanza con que no entren. Para volver a agrandarse tiene que sobrar lugar para una
 * comanda más (`spare`): si no, la pantalla cambiaría de tamaño con cada pedido que entra y cada uno que
 * sale.
 *
 * `count` dice cuántas entran a esa medida y en esas columnas (la pantalla lo contesta midiendo las comandas
 * de verdad) y `columnsAt`, qué columnas vale la pena probar, la preferida primero. En el piso gana la que
 * deja menos comandas en la cola.
 */
export function pickLetter(
  steps: readonly number[],
  current: number | null,
  total: number,
  columnsAt: (step: number) => readonly number[],
  count: (letter: Letter, spare: boolean) => number,
): Letter {
  for (let at = steps.length - 1; at > 0; at--) {
    const step = steps[at]
    if (step === undefined) continue
    const spare = current !== null && step > current + 0.01
    for (const columns of columnsAt(step)) {
      if (count({ step, columns }, spare) >= total + (spare ? 1 : 0)) return { step, columns }
    }
  }
  const step = steps[0] ?? 1
  let best: Letter = { step, columns: columnsAt(step)[0] ?? 1 }
  let most = -1
  for (const columns of columnsAt(step)) {
    const fits = count({ step, columns }, false)
    if (fits > most) {
      most = fits
      best = { step, columns }
    }
  }
  return best
}

/**
 * Un toque en las flechas de la A, partiendo siempre de lo que se está viendo (`shown`): el toque se nota.
 *
 * Achicar baja el tope (y el piso, si hace falta para que entren más). Agrandar sube el tope; pero si se habían achicado
 * solas para entrar todas, sube el piso: se prefiere leer de lejos aunque alguna espere en la cola. `null` = no hay más.
 */
export function resizeLetters(
  range: LetterRange,
  shown: number,
  direction: 1 | -1,
): LetterRange | null {
  const next =
    direction === 1
      ? LETTER_STEPS.find((step) => step > shown + 0.01)
      : LETTER_STEPS.filter((step) => step < shown - 0.01).pop()
  if (next === undefined) return null
  if (direction === -1) return { floor: Math.min(range.floor, next), top: next }
  return shown < range.top - 0.01
    ? { floor: next, top: Math.max(range.top, next) }
    : { floor: range.floor, top: next }
}

/**
 * Lo guardado en el equipo. Uno nuevo no tiene nada y va con lo de siempre (`near`: el monitor de una estación): hasta el
 * 03/12/2026 lo vacío se leía como cero y cada pantalla nueva arrancaba en la letra más chica.
 */
export function savedRange(
  raw: { floor: string | null; top: string | null },
  near: boolean,
): LetterRange {
  const read = (value: string | null): number | null => {
    if (value === null || value.trim() === '') return null
    const number = Number(value)
    return LETTER_STEPS.find((step) => step === number) ?? null
  }
  const floor = read(raw.floor) ?? LETTER_FLOOR
  return { floor, top: Math.max(floor, read(raw.top) ?? (near ? TOP_NEAR : TOP_FAR)) }
}

// ─── Moverse por el muro con las flechas ────────────────────────────────────

export type WallRect = { id: string; left: number; top: number; width: number; height: number }

/**
 * A dónde va el marco con una flecha: a la comanda más cercana en esa dirección. Arriba y abajo se
 * quedan en la columna; izquierda y derecha saltan a la columna de al lado, a la que queda a la misma
 * altura. Si de ese lado no hay nada, el marco no se mueve.
 */
export function wallNeighbor(
  rects: readonly WallRect[],
  current: string | null,
  direction: 'up' | 'down' | 'left' | 'right',
): string | null {
  if (rects.length === 0) return null
  const from = current === null ? undefined : rects.find((rect) => rect.id === current)
  if (!from) return rects[0]?.id ?? null
  const centerX = from.left + from.width / 2
  const centerY = from.top + from.height / 2
  let pick = from.id
  let best = Number.POSITIVE_INFINITY
  for (const rect of rects) {
    if (rect.id === from.id) continue
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    let score: number
    if (direction === 'up' || direction === 'down') {
      // En la misma columna: que se pisen a lo ancho.
      if (rect.left >= from.left + from.width - 1 || rect.left + rect.width <= from.left + 1)
        continue
      const ahead = direction === 'down' ? y - centerY : centerY - y
      if (ahead <= 1) continue
      score = ahead
    } else {
      const ahead = direction === 'right' ? x - centerX : centerX - x
      if (ahead <= from.width / 2) continue
      // Primero la columna más cercana; dentro de ella, la que queda a la misma altura.
      score = Math.round(ahead / Math.max(1, from.width)) * 100_000 + Math.abs(y - centerY)
    }
    if (score < best) {
      best = score
      pick = rect.id
    }
  }
  return pick
}
