/**
 * La cola de cocina convertida en comandas para UNA estación — PURO y testeado.
 *
 * En la pantalla, una comanda es UNA MESA (pedido de los socios, 22/11/2026: «en la solapa de cocina
 * debe mostrar un ticket por mesa»): todas sus tandas vivas van en la misma tarjeta, y lo que se suma
 * después a una mesa que la cocina ya empezó se marca como nuevo (`buildTableCards`). En el papel sigue
 * siendo una tanda por tique, porque a un papel impreso no se le puede agregar nada (`buildCards`).
 *
 * Cada estación (cocina, barra, pizzeros) tiene su muro (`board.ts`): lo suyo son los renglones de la
 * comanda, y lo demás queda al pie para saber qué más espera la mesa.
 *
 * Los renglones van juntos por rubro de la carta («pizzas con pizzas, milanesas con milanesas») y lo
 * que el bar marcó como «sale primero» (una entrada) va arriba de todo.
 *
 * El estado de la comanda es el del renglón más atrasado de los que ESTA pantalla muestra: si falta
 * uno, la mesa no sale.
 */
import { counterAlias } from '@/lib/pos/place'
import { isServiceAlert, SERVICE_ALERT_META, SERVICE_ALERTS } from '@/lib/salon/alerts'
import type { KitchenItem, KitchenQueue, KitchenTicket, MenuStation, PrepStatus } from '../types'

/** Nuevo → En preparación → Listo. */
export type CardStatus = 'queued' | 'preparing' | 'ready'

export const CARD_STATUS_LABEL: Record<CardStatus, string> = {
  queued: 'Nuevo',
  preparing: 'En preparación',
  ready: 'Listo',
}

/** Cómo se nombra el estado de lo que prepara OTRA estación, en la línea del pie. */
export const OTHER_STATUS_LABEL: Record<PrepStatus, string> = {
  queued: 'en cola',
  preparing: 'en preparación',
  ready: 'listos',
  served: 'entregados',
}

/** Cuánto queda a la vista una comanda lista, para poder deshacer. El mismo plazo que usa la base. */
export const READY_LINGER_MS = 10 * 60_000

const RANK: Record<PrepStatus, number> = { queued: 0, preparing: 1, ready: 2, served: 3 }
const BY_RANK: readonly CardStatus[] = ['queued', 'preparing', 'ready']

export type KitchenAlert = {
  key: string
  label: string
  /** Riesgo de salud (celíaco, alergia): va en rojo. El resto es dieta. */
  critical: boolean
}

/** Las unidades de un mismo producto que se piden de la misma forma. */
export type LineVariant = {
  quantity: number
  /** Aclaraciones para tocar («Jugoso», «Sin lechuga»), en el orden en que se cargaron. */
  modifiers: string[]
  notes: string | null
}

/**
 * Un renglón de la comanda: UN producto con todas sus unidades («x2 Cheese Burger»), aunque el mozo
 * las haya cargado en renglones distintos. Si todas se piden igual, las aclaraciones van una sola
 * vez; si no (una sin cebolla, otra con otra guarnición), cada forma va debajo con su cantidad.
 */
export type CardLine = {
  /** El id del primer renglón que lo forma: una identidad que no cambia al dibujar. */
  id: string
  /** Los renglones de la tanda que se juntaron acá. */
  itemIds: string[]
  menuItemId: string
  name: string
  /** Unidades entre todas las formas. */
  quantity: number
  /** Lo que piden TODAS las unidades. Vacío cuando hay más de una forma (ver `variants`). */
  modifiers: string[]
  notes: string | null
  /** Las formas distintas del mismo producto, cada una con su cantidad. Vacío si todas van igual. */
  variants: LineVariant[]
  stationId: string | null
  status: PrepStatus
  /** El rubro de la carta («Pizza»). `null` si la cola no lo trae o el producto quedó sin rubro. */
  categoryId: string | null
  category: string | null
  /** Sale primero (una entrada). */
  priority: boolean
  /** Se sumó a una mesa que la cocina ya había empezado: todavía nadie lo arrancó. */
  fresh: boolean
  /**
   * Es la parte que esta estación prepara para un producto de otra (el café de un combo, en la barra): no se
   * cobra y se mueve con su propia función (`pos_kitchen_companion_move`).
   */
  companion: boolean
  /**
   * De sus renglones, los que llegaron por aviso de cocina (la pizza, el café): entran a una tanda que la
   * estación quizá ya conocía (por el jugo de la misma mesa), así que suenan por renglón y no por tanda.
   */
  calledIds: string[]
}

/**
 * Un aviso que la comanda de cocina puede dar a otra estación (pedido de Nacho, 28/11/2026): «Preparar pizza»
 * (la pizza de esta mesa espera para salir junto con el resto) o «Preparar café» (el de los combos y el que se
 * pidió aparte con algo de comer, en la barra). Es un paso antes de «Listo»: Enter lo da, y también se toca en la comanda.
 */
export type CardCall = {
  /** La estación a la que se avisa. */
  stationId: string
  name: string
  color: string | null
  kind: string | null
  icon: string | null
  /** «Preparar pizza», «Preparar café». */
  label: string
  /** Unidades que esperan el aviso. */
  quantity: number
  /** Las tandas donde espera: a esas se les avisa. */
  ticketIds: string[]
  /**
   * El café de qué combos pide este aviso (los de esta comanda; uno de otra estación lo pide esa). Vacío en la
   * pizza: ahí se avisa todo lo que espera en la pizzería.
   */
  parentIds: string[]
}

/**
 * Lo que una mesa tiene esperando el aviso de cocina en la estación que la va a preparar (la pizzería, la
 * barra): se ve aparte, para saber qué viene, y no suena ni se imprime hasta que la cocina avisa.
 */
export type WaitingTable = {
  /** La mesa abierta. */
  id: string
  ticketIds: string[]
  title: string
  titleFit: 'big' | 'mid' | 'small'
  spoken: string
  /** Unidades que esperan. */
  quantity: number
  /** «2 Pizza muzzarella · 1 Pizza especial». */
  summary: string
  firedMs: number
}

/** Cómo se nombra, entre varias formas, la que no lleva ninguna aclaración. */
export const PLAIN_VARIANT = 'Común'

/** Cómo se rotula lo que el bar marcó para que salga antes que el resto. */
export const PRIORITY_LABEL = 'Sale primero'
/** Y lo que no tiene rubro, cuando el resto de la comanda sí. */
export const NO_CATEGORY_LABEL = 'Otros'

/**
 * Un bloque de renglones de la comanda: lo que sale primero, un rubro de la carta, o (si la cola no
 * trae rubros y la comanda mezcla estaciones) una estación. `label` viene vacío cuando la comanda
 * es de un solo bloque: no hace falta rótulo.
 */
export type LineGroup = {
  /** Una identidad que no cambia al dibujar. */
  key: string
  stationId: string | null
  label: string | null
  /** Es el bloque de «sale primero». */
  priority: boolean
  lines: CardLine[]
}

/** Lo que la mesa espera de una estación que esta pantalla no muestra. */
export type OtherStation = {
  stationId: string
  name: string
  color: string | null
  /** De qué es y con qué dibujo se la reconoce (ver `station-kind.ts`). */
  kind: string | null
  icon: string | null
  /** Unidades (suma de cantidades), no renglones. */
  quantity: number
  /** El renglón más atrasado de esa estación; `served` = ya salió todo. */
  status: PrepStatus
}

export type KitchenCard = {
  /** En la tele, el id de la mesa abierta (todas sus tandas van juntas); en el papel, el de la tanda. */
  id: string
  sessionId: string
  /** Las tandas que forman la comanda, de la más vieja a la más nueva. */
  ticketIds: string[]
  /** De esas, las que la cocina todavía no vio. */
  unseenIds: string[]
  /** Se le sumó algo a una comanda que ya estaba en marcha: hay renglones sin empezar entre los empezados. */
  grew: boolean
  /** Lo que va enorme: el número de mesa, o un nombre si no hay mesa. */
  title: string
  /** Cuánto lugar pide el título: un número de mesa entra enorme; un nombre, no. */
  titleFit: 'big' | 'mid' | 'small'
  /** Es una venta de mostrador: el número no es de una mesa, se entrega en la barra. */
  counter: boolean
  /** Cómo se dice en una frase: «la mesa 12», «el mostrador 205», «Martín». */
  spoken: string
  /** Sector, o «Mostrador» / «Delivery» si no hay mesa. */
  where: string | null
  /** El sector del plano donde está la mesa («Patio», «Bajo terraza»): solo si es una mesa. Va en el papel. */
  sector: string | null
  alias: string | null
  partySize: number | null
  /** Quién atiende la mesa: a quién llamar cuando sale. `null` si la cola no lo trae. */
  waiter: string | null
  course: number
  event: string | null
  isPractice: boolean
  alerts: KitchenAlert[]
  firedAt: string
  firedMs: number
  status: CardStatus
  /** Desde cuándo está lista para esta pantalla (su último renglón terminado). */
  doneMs: number | null
  /** La cocina ya la había visto (en esta pantalla o en otra). */
  seen: boolean
  lines: CardLine[]
  groups: LineGroup[]
  others: OtherStation[]
  /** Los avisos que esta comanda puede dar a otras estaciones («Preparar pizza»). Vacío casi siempre. */
  calls: CardCall[]
  /** Cambia solo si cambia algo que se dibuja: evita volver a pintar comandas iguales. */
  signature: string
}

/** ¿Esta pantalla muestra lo de esa estación? Sin filtro muestra todo; lo que no tiene estación va a todas. */
export function showsStation(filter: readonly string[], stationId: string | null): boolean {
  return filter.length === 0 || stationId === null || filter.includes(stationId)
}

// Lo que no es de cocina (la silla del bebé, la rampa) no va a la tele.
const NOT_FOR_KITCHEN = new Set<string>(['reduced_mobility', 'baby_seat'])
const KITCHEN_WORDING: Record<string, string> = {
  celiac: 'Celíaco · sin TACC',
  allergy: 'Alergia',
  vegetarian: 'Vegetariano',
  vegan: 'Vegano',
}

/**
 * Los avisos de la mesa que le importan a quien cocina, lo grave primero.
 * Un aviso que esta versión no conoce se muestra igual, y fuerte: es preferible
 * avisar de más que pasar por alto una alergia nueva.
 */
export function kitchenAlerts(raw: readonly string[] | null | undefined): KitchenAlert[] {
  if (!raw || raw.length === 0) return []
  const seen = new Set<string>()
  const alerts: (KitchenAlert & { order: number })[] = []
  for (const key of raw) {
    if (typeof key !== 'string' || key.length === 0) continue
    if (seen.has(key) || NOT_FOR_KITCHEN.has(key)) continue
    seen.add(key)
    if (isServiceAlert(key)) {
      const meta = SERVICE_ALERT_META[key]
      alerts.push({
        key,
        label: KITCHEN_WORDING[key] ?? meta.short,
        critical: meta.severity === 'critical',
        order: SERVICE_ALERTS.indexOf(key),
      })
    } else {
      alerts.push({ key, label: key.replaceAll('_', ' '), critical: true, order: 1000 })
    }
  }
  return alerts
    .sort((a, b) => Number(b.critical) - Number(a.critical) || a.order - b.order)
    .map(({ order: _order, ...alert }) => alert)
}

const KIND_WORD = { table: 'Sin mesa', quick: 'Mostrador', delivery: 'Delivery' } as const
/** Cómo se nombra en una frase un pedido que no tiene mesa ni nombre. */
const KIND_SPOKEN = {
  table: 'el pedido sin mesa',
  quick: 'el pedido de mostrador',
  delivery: 'el delivery',
} as const

function clean(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? text : null
}

/** «Mesa 12», «Mostrador 205», o el nombre si no tiene número. */
export function cardName(card: Pick<KitchenCard, 'title' | 'titleFit' | 'counter'>): string {
  if (card.titleFit === 'small') return card.title
  return `${card.counter ? KIND_WORD.quick : 'Mesa'} ${card.title}`
}

/** Cuánto lugar pide un número: hasta tres cifras entra enorme. */
const fitOf = (label: string) =>
  label.length <= 3 ? 'big' : label.length <= 5 ? 'mid' : ('small' as const)

function nameIt(ticket: KitchenTicket) {
  const label = clean(ticket.table_label)
  const alias = clean(ticket.alias)
  const area = clean(ticket.area)
  if (label) {
    return {
      title: label,
      titleFit: fitOf(label),
      counter: false,
      spoken: `la mesa ${label}`,
      where: area,
      sector: area,
      alias,
    } as const
  }
  // El mostrador se llama por su número, como una mesa: no choca con ninguna y se lo teclea igual.
  if (ticket.kind === 'quick' && ticket.counter_number) {
    const number = String(ticket.counter_number)
    return {
      title: number,
      titleFit: fitOf(number),
      counter: true,
      spoken: `el mostrador ${number}`,
      where: KIND_WORD.quick,
      sector: null,
      alias: counterAlias(alias),
    } as const
  }
  // Sin mesa (mostrador, delivery): manda el nombre de quien lo pidió.
  const kind = ticket.kind in KIND_WORD ? ticket.kind : 'table'
  if (alias) {
    return {
      title: alias,
      titleFit: 'small',
      counter: kind === 'quick',
      spoken: `el pedido de ${alias}`,
      where: KIND_WORD[kind],
      sector: null,
      alias: null,
    } as const
  }
  return {
    title: KIND_WORD[kind],
    titleFit: 'small',
    counter: kind === 'quick',
    spoken: KIND_SPOKEN[kind],
    where: area,
    sector: null,
    alias: null,
  } as const
}

/** Lo que hace que dos unidades del mismo producto se pidan «igual»: mismas aclaraciones y misma nota. */
function specKey(modifiers: readonly string[], notes: string | null): string {
  const marks = modifiers.map((label) => label.toLowerCase()).sort()
  return JSON.stringify([marks, (notes ?? '').toLowerCase()])
}

/** Lo mínimo que hace falta de un renglón para juntarlo con sus iguales. */
export type LineSource = {
  id: string
  menu_item_id: string
  name: string
  quantity: number
  modifiers?: readonly { label: string }[] | null
  notes?: string | null
  station_id: string | null
  prep_status: PrepStatus
  category_id?: string | null
  category?: string | null
  category_order?: number | null
  priority?: boolean | null
  companion_of?: string | null
  called_at?: string | null
}

/**
 * Junta los renglones del mismo producto: «x2 Cheese Burger» en vez de dos renglones de a uno.
 *
 * Se juntan los que son de la misma estación y van en el mismo paso (uno entregado no se mezcla con
 * uno que falta: la marca de «listo» tiene que seguir siendo verdad). El renglón queda en el lugar
 * del primero que se cargó. Las formas distintas del mismo producto no se pierden: van debajo, cada
 * una con su cantidad, y la que no lleva aclaraciones va última.
 */
export function groupSameProducts(items: readonly LineSource[]): CardLine[] {
  type Open = { line: CardLine; specs: Map<string, LineVariant> }
  const open = new Map<string, Open>()
  const order: Open[] = []
  for (const item of items) {
    const modifiers = (item.modifiers ?? [])
      .map((m) => m.label.trim())
      .filter((label) => label.length > 0)
    const notes = clean(item.notes)
    const companion = typeof item.companion_of === 'string' && item.companion_of.length > 0
    const key = JSON.stringify([item.station_id, item.menu_item_id, item.prep_status, companion])
    let group = open.get(key)
    if (!group) {
      group = {
        line: {
          id: item.id,
          itemIds: [],
          menuItemId: item.menu_item_id,
          name: item.name,
          quantity: 0,
          modifiers: [],
          notes: null,
          variants: [],
          stationId: item.station_id,
          status: item.prep_status,
          categoryId: item.category_id ?? null,
          category: clean(item.category),
          priority: item.priority === true,
          fresh: false,
          companion,
          calledIds: [],
        },
        specs: new Map(),
      }
      open.set(key, group)
      order.push(group)
    }
    group.line.itemIds.push(item.id)
    if (companion || item.called_at) group.line.calledIds.push(item.id)
    group.line.quantity += item.quantity
    const spec = specKey(modifiers, notes)
    const variant = group.specs.get(spec)
    if (variant) variant.quantity += item.quantity
    else group.specs.set(spec, { quantity: item.quantity, modifiers, notes })
  }
  return order.map(({ line, specs }) => {
    const variants = [...specs.values()]
    const only = variants.length === 1 ? variants[0] : undefined
    if (only) return { ...line, modifiers: only.modifiers, notes: only.notes }
    const plain = (variant: LineVariant) => variant.modifiers.length === 0 && !variant.notes
    return {
      ...line,
      variants: [...variants.filter((v) => !plain(v)), ...variants.filter(plain)],
    }
  })
}

function slowest(statuses: readonly PrepStatus[]): PrepStatus {
  let min: PrepStatus = 'served'
  for (const status of statuses) if (RANK[status] < RANK[min]) min = status
  return min
}

function time(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? null : ms
}

type StationIndex = Map<string, MenuStation & { index: number }>

/** El lugar del rubro en la carta; lo que no tiene rubro va al final. */
function categoryRank(item: Pick<LineSource, 'category_id' | 'category_order'>): number {
  if (!item.category_id) return Number.MAX_SAFE_INTEGER
  return typeof item.category_order === 'number' && Number.isFinite(item.category_order)
    ? item.category_order
    : Number.MAX_SAFE_INTEGER - 1
}

/**
 * Los bloques de una comanda.
 *
 * Con rubros (la cola los trae): primero lo que sale primero, después un bloque por rubro, en el
 * orden de la carta. Sin rubros: como siempre, juntos por estación si la comanda mezcla más de una.
 */
function blocksOf(lines: readonly CardLine[], stations: StationIndex, mixed: boolean): LineGroup[] {
  const structured = lines.some((line) => line.categoryId !== null || line.priority)
  const groups: LineGroup[] = []
  if (!structured) {
    for (const line of lines) {
      const last = groups[groups.length - 1]
      if (last && last.stationId === line.stationId) {
        last.lines.push(line)
        continue
      }
      const label = mixed
        ? line.stationId === null
          ? 'Sin estación'
          : (stations.get(line.stationId)?.name ?? 'Otra estación')
        : null
      groups.push({
        key: `estacion:${line.stationId ?? 'ninguna'}:${groups.length}`,
        stationId: line.stationId,
        label,
        priority: false,
        lines: [line],
      })
    }
    return groups
  }

  const first = lines.filter((line) => line.priority)
  if (first.length > 0) {
    groups.push({
      key: 'primero',
      stationId: null,
      label: PRIORITY_LABEL,
      priority: true,
      lines: first,
    })
  }
  const byCategory = new Map<string, LineGroup>()
  for (const line of lines) {
    if (line.priority) continue
    const key = `rubro:${line.categoryId ?? 'ninguno'}`
    const group = byCategory.get(key)
    if (group) {
      group.lines.push(line)
      continue
    }
    const created: LineGroup = {
      key,
      stationId: null,
      label: line.category ?? NO_CATEGORY_LABEL,
      priority: false,
      lines: [line],
    }
    byCategory.set(key, created)
    groups.push(created)
  }
  // Un solo bloque común no necesita rótulo: sería un título para una lista de un rubro.
  const only = groups.length === 1 ? groups[0] : undefined
  if (only && !only.priority) return [{ ...only, label: null }]
  return groups
}

type Sourced = { item: KitchenItem; ticket: KitchenTicket; index: number }

/** El botón del café, de un combo o pedido aparte (Nacho: «un botón para decirle a barra “preparar café”»). */
export const CALL_COFFEE = 'Preparar café'

function isCompanion(item: Pick<KitchenItem, 'companion_of'>): boolean {
  return typeof item.companion_of === 'string' && item.companion_of.length > 0
}

/**
 * ¿Esta pantalla da avisos? La de una estación de comida que no espera ella misma el aviso (Cocina, Plancha),
 * o la que muestra todo junto. La pizzería y la barra los reciben, no los dan.
 */
function givesCalls(filter: readonly string[], stations: StationIndex): boolean {
  if (filter.length === 0) return true
  return filter.every((id) => {
    const station = stations.get(id)
    return station !== undefined && station.kind !== 'drink' && station.waits_for_kitchen !== true
  })
}

/**
 * «Preparar pizza» (por el rubro de lo que espera), o «Preparar café» si es para la barra: el de un combo o el
 * que se pidió aparte con una torta. Lo único que espera en una estación de bebidas es lo caliente.
 */
function callLabel(
  entries: readonly KitchenItem[],
  station: (MenuStation & { index: number }) | undefined,
): string {
  if (station?.kind === 'drink') return CALL_COFFEE
  if (entries.length > 0 && entries.every(isCompanion)) return CALL_COFFEE
  const what = clean(entries[0]?.category) ?? station?.name ?? 'lo que espera'
  return `Preparar ${what.toLocaleLowerCase('es')}`
}

/** Lo que estas tandas tienen esperando el aviso de cocina en OTRAS estaciones, un aviso por estación. */
function pendingCalls(
  tickets: readonly KitchenTicket[],
  filter: readonly string[],
  stations: StationIndex,
): CardCall[] {
  const byStation = new Map<string, { entries: KitchenItem[]; ticketIds: string[] }>()
  for (const ticket of tickets) {
    for (const entry of ticket.waiting ?? []) {
      if (entry.station_id === null || filter.includes(entry.station_id)) continue
      // El café de un combo lo pide la estación que hace el combo, no cualquier otra de la mesa.
      if (isCompanion(entry) && filter.length > 0) {
        const parent = ticket.items.find((item) => item.id === entry.companion_of)
        if (!parent || parent.station_id === null || !filter.includes(parent.station_id)) continue
      }
      const group = byStation.get(entry.station_id) ?? { entries: [], ticketIds: [] }
      group.entries.push(entry)
      if (!group.ticketIds.includes(ticket.id)) group.ticketIds.push(ticket.id)
      byStation.set(entry.station_id, group)
    }
  }
  const order = (id: string) => stations.get(id)?.index ?? 9999
  // El café va último: se pide «cuando falten x minutos» (Nacho), justo antes de «Listo». La pizza tarda más
  // y se avisa antes.
  const coffeeLast = (call: CardCall) => Number(call.label === CALL_COFFEE)
  return [...byStation.entries()]
    .map(([stationId, group]) => {
      const station = stations.get(stationId)
      return {
        stationId,
        name: station?.name ?? 'Otra estación',
        color: station?.color ?? null,
        kind: station?.kind ?? null,
        icon: station?.icon ?? null,
        label: callLabel(group.entries, station),
        quantity: group.entries.reduce((sum, entry) => sum + entry.quantity, 0),
        ticketIds: group.ticketIds,
        parentIds: group.entries.flatMap((entry) =>
          isCompanion(entry) && entry.companion_of ? [entry.companion_of] : [],
        ),
      }
    })
    .sort((a, b) => coffeeLast(a) - coffeeLast(b) || order(a.stationId) - order(b.stationId))
}

/**
 * Una comanda con las tandas que se le pasen: una sola (el papel) o todas las de la mesa (la tele).
 * `tickets` viene de la más vieja a la más nueva.
 */
function assembleCard(
  id: string,
  tickets: readonly KitchenTicket[],
  filter: readonly string[],
  stations: StationIndex,
  byTable: boolean,
): KitchenCard | null {
  const head = tickets[0]
  if (!head) return null

  const mine: Sourced[] = []
  const theirs: KitchenItem[] = []
  let index = 0
  for (const ticket of tickets) {
    for (const item of ticket.items) {
      if (showsStation(filter, item.station_id)) mine.push({ item, ticket, index: index++ })
      else theirs.push(item)
    }
  }
  // Una tanda de la que ya se llevaron todo no vuelve a la comanda de la mesa: solo cuentan las vivas.
  const liveIds = new Set(
    mine.filter(({ item }) => item.prep_status !== 'served').map(({ ticket }) => ticket.id),
  )
  // Nada de esto es de esta pantalla, o ya se llevaron todo: no hay comanda que mostrar.
  if (liveIds.size === 0) return null
  const shown = mine.filter(({ ticket }) => liveIds.has(ticket.id))
  const pending = shown.filter(({ item }) => item.prep_status !== 'served')
  const live = tickets.filter((ticket) => liveIds.has(ticket.id))

  const rank = RANK[slowest(pending.map(({ item }) => item.prep_status))]
  const status = BY_RANK[Math.min(rank, 2)] ?? 'queued'
  // Desde cuándo es trabajo de esta estación: desde que se pidió o, si esperó a la cocina, desde el aviso.
  const startOf = ({ item, ticket }: Sourced): number => {
    const fired = time(ticket.fired_at) ?? 0
    const called = time(item.called_at)
    return called !== null && called > fired ? called : fired
  }
  // Se sumó algo a una comanda en marcha: hay renglones sin empezar que SALIERON DESPUÉS de que la
  // estación arrancara con los otros. Dar por listo un renglón suelto de la misma tanda (la cerveza
  // antes que los tragos) no es sumar nada: ahí todo salió junto, antes de empezar.
  const startedAt = pending
    .filter(({ item }) => item.prep_status !== 'queued')
    .map(
      ({ item, ticket }) => time(item.started_at) ?? time(item.ready_at) ?? time(ticket.fired_at),
    )
    .filter((ms): ms is number => ms !== null)
  const firstStart = startedAt.length > 0 ? Math.min(...startedAt) : null
  const grew =
    status === 'queued' &&
    firstStart !== null &&
    pending.some((entry) => entry.item.prep_status === 'queued' && startOf(entry) > firstStart)

  let doneMs: number | null = null
  if (status === 'ready') {
    for (const { item } of pending) {
      const at = time(item.ready_at)
      if (at !== null && (doneMs === null || at > doneMs)) doneMs = at
    }
    for (const ticket of live) {
      if (doneMs !== null) break
      doneMs = time(ticket.ready_at)
    }
  }

  // El orden de los renglones: lo que sale primero, después el rubro (como está en la carta), la
  // estación si la comanda mezcla varias, y al final como se cargaron.
  const order = (stationId: string | null) =>
    stationId === null ? Number.MAX_SAFE_INTEGER : (stations.get(stationId)?.index ?? 9999)
  const distinct = new Set(shown.map(({ item }) => item.station_id))
  const mixed = distinct.size > 1
  const sorted = [...shown].sort(
    (a, b) =>
      Number(b.item.priority === true) - Number(a.item.priority === true) ||
      categoryRank(a.item) - categoryRank(b.item) ||
      (mixed ? order(a.item.station_id) - order(b.item.station_id) : 0) ||
      a.index - b.index,
  )
  const lines = groupSameProducts(sorted.map(({ item }) => item)).map((line) =>
    grew && line.status === 'queued' ? { ...line, fresh: true } : line,
  )
  const groups = blocksOf(lines, stations, mixed)

  const byStation = new Map<string, KitchenItem[]>()
  for (const item of theirs) {
    if (item.station_id === null) continue
    const list = byStation.get(item.station_id)
    if (list) list.push(item)
    else byStation.set(item.station_id, [item])
  }
  const others: OtherStation[] = [...byStation.entries()]
    .map(([stationId, items]) => ({
      stationId,
      name: stations.get(stationId)?.name ?? 'Otra estación',
      color: stations.get(stationId)?.color ?? null,
      kind: stations.get(stationId)?.kind ?? null,
      icon: stations.get(stationId)?.icon ?? null,
      quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      status: slowest(items.map((item) => item.prep_status)),
    }))
    .sort((a, b) => order(a.stationId) - order(b.stationId) || a.name.localeCompare(b.name, 'es'))

  // El reloj corre desde la tanda más vieja que todavía tiene algo sin terminar (si ya está todo
  // listo, desde la más vieja que sigue en la comanda). Lo que esperó el aviso de cocina (la pizza, el café
  // del combo) cuenta desde el aviso: no llega a la pizzería ya «demorado».
  const unfinished = new Set(
    pending
      .filter(({ item }) => item.prep_status === 'queued' || item.prep_status === 'preparing')
      .map(({ ticket }) => ticket.id),
  )
  const clock = live.find((ticket) => unfinished.has(ticket.id)) ?? live[0] ?? head
  const working = pending.filter(
    ({ item }) => item.prep_status === 'queued' || item.prep_status === 'preparing',
  )
  const timed = working.length > 0 ? working : shown
  const startMs = timed.length > 0 ? Math.min(...timed.map(startOf)) : (time(clock.fired_at) ?? 0)

  // Lo que esta mesa tiene esperando el aviso de cocina en otra estación (la pizza, el café del combo).
  const calls = givesCalls(filter, stations) ? pendingCalls(live, filter, stations) : []

  const named = nameIt(head)
  // En el papel, dos tandas de la misma mesa pueden estar a la vez en la cola: al nombrarlas hay que
  // distinguirlas. En la tele la mesa es una sola comanda.
  const course = byTable ? 1 : head.course > 0 ? head.course : 1
  const spoken =
    course > 1
      ? `la tanda ${course} ${named.spoken.startsWith('el ') ? `del ${named.spoken.slice(3)}` : `de ${named.spoken}`}`
      : named.spoken
  const firedMs = startMs
  const unseenIds = live
    .filter((ticket) => ticket.kitchen_seen_at === null || ticket.kitchen_seen_at === undefined)
    .map((ticket) => ticket.id)
  const card = {
    id,
    sessionId: head.session_id,
    ticketIds: live.map((ticket) => ticket.id),
    unseenIds,
    grew,
    title: named.title,
    titleFit: named.titleFit,
    counter: named.counter,
    spoken,
    where: named.where,
    sector: named.sector,
    alias: named.alias,
    partySize: head.party_size && head.party_size > 0 ? head.party_size : null,
    // El de la tanda más nueva: si la mesa cambió de manos, vale quien la tiene ahora.
    waiter: clean(live[live.length - 1]?.waiter ?? head.waiter),
    course,
    event: clean(head.event),
    isPractice: live.some((ticket) => ticket.is_practice === true),
    alerts: kitchenAlerts(head.alerts),
    firedAt:
      startMs === (time(clock.fired_at) ?? 0) ? clock.fired_at : new Date(startMs).toISOString(),
    firedMs,
    status,
    doneMs,
    seen: unseenIds.length === 0,
    lines,
    groups,
    others,
    calls,
  }
  // Lo que no se dibuja queda afuera, para que «cocina lo vio» no vuelva a pintar la comanda.
  const { seen: _seen, sessionId: _session, unseenIds: _unseen, ...drawn } = card
  return { ...card, signature: JSON.stringify(drawn) }
}

/** Orden de llegada: cuándo salió a cocina, y el id para desempatar igual que la base. */
export function byArrival(a: KitchenCard, b: KitchenCard): number {
  return a.firedMs - b.firedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function stationIndex(queue: KitchenQueue): StationIndex {
  return new Map(queue.stations.map((station, index) => [station.id, { ...station, index }]))
}

function byFired(a: KitchenTicket, b: KitchenTicket): number {
  return (
    (time(a.fired_at) ?? 0) - (time(b.fired_at) ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

/**
 * Una comanda por TANDA, en orden de llegada: lo que se imprime. A un papel no se le puede sumar
 * nada después, así que cada tanda que sale a cocina tiene su tique.
 */
export function buildCards(queue: KitchenQueue, filter: readonly string[]): KitchenCard[] {
  const stations = stationIndex(queue)
  const cards: KitchenCard[] = []
  for (const ticket of queue.tickets) {
    const card = assembleCard(ticket.id, [ticket], filter, stations, false)
    if (card) cards.push(card)
  }
  return cards.sort(byArrival)
}

/**
 * Una comanda por MESA, en orden de llegada: lo que muestra la tele. Todas las tandas vivas de la
 * mesa van en la misma tarjeta. El orden no depende del estado: avanzar una comanda nunca la cambia
 * de lugar (cuenta desde la tanda más vieja que le falta terminar).
 */
export function buildTableCards(queue: KitchenQueue, filter: readonly string[]): KitchenCard[] {
  const stations = stationIndex(queue)
  const bySession = new Map<string, KitchenTicket[]>()
  for (const ticket of queue.tickets) {
    const list = bySession.get(ticket.session_id)
    if (list) list.push(ticket)
    else bySession.set(ticket.session_id, [ticket])
  }
  const cards: KitchenCard[] = []
  for (const [sessionId, tickets] of bySession) {
    const card = assembleCard(sessionId, [...tickets].sort(byFired), filter, stations, true)
    if (card) cards.push(card)
  }
  return cards.sort(byArrival)
}

/**
 * Lo que espera el aviso de cocina en ESTA pantalla (la pizzería, la barra), una entrada por mesa en orden de
 * llegada. Se ve aparte del muro: no es trabajo todavía, pero conviene saber qué viene.
 */
export function buildWaitingTables(queue: KitchenQueue, filter: readonly string[]): WaitingTable[] {
  if (filter.length === 0) return []
  const bySession = new Map<string, KitchenTicket[]>()
  for (const ticket of queue.tickets) {
    if (!(ticket.waiting ?? []).some((entry) => filter.includes(entry.station_id ?? ''))) continue
    const list = bySession.get(ticket.session_id)
    if (list) list.push(ticket)
    else bySession.set(ticket.session_id, [ticket])
  }
  const tables: WaitingTable[] = []
  for (const [sessionId, tickets] of bySession) {
    const sorted = [...tickets].sort(byFired)
    const head = sorted[0]
    if (!head) continue
    const entries = sorted.flatMap((ticket) =>
      (ticket.waiting ?? []).filter((entry) => filter.includes(entry.station_id ?? '')),
    )
    const totals = new Map<string, { name: string; quantity: number }>()
    for (const entry of entries) {
      const total = totals.get(entry.name) ?? { name: entry.name, quantity: 0 }
      total.quantity += entry.quantity
      totals.set(entry.name, total)
    }
    const named = nameIt(head)
    tables.push({
      id: sessionId,
      ticketIds: sorted.map((ticket) => ticket.id),
      title: named.title,
      titleFit: named.titleFit,
      spoken: named.spoken,
      quantity: entries.reduce((sum, entry) => sum + entry.quantity, 0),
      summary: [...totals.values()].map((total) => `${total.quantity} ${total.name}`).join(' · '),
      firedMs: time(head.fired_at) ?? 0,
    })
  }
  return tables.sort((a, b) => a.firedMs - b.firedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * Una comanda lista deja de mostrarse a los diez minutos. La base ya lo hace
 * con la tanda entera; esto cubre la pantalla que muestra una sola estación,
 * donde la tanda sigue abierta porque otra estación todavía no terminó.
 */
export function hasExpired(card: KitchenCard, nowMs: number): boolean {
  return card.status === 'ready' && card.doneMs !== null && nowMs - card.doneMs > READY_LINGER_MS
}

// ─── Avanzar y deshacer ─────────────────────────────────────────────────────

export type AdvanceTo = 'queued' | 'preparing' | 'ready'

/** A dónde lleva «Avanzar». Lo listo no avanza más: lo sirve el mozo. */
export function advanceTarget(status: CardStatus): AdvanceTo | null {
  if (status === 'queued') return 'preparing'
  if (status === 'preparing') return 'ready'
  return null
}

/** Lo que hace Enter sobre una comanda: moverla un paso, o dar el aviso que le falta. */
export type NextStep = { kind: 'move'; to: AdvanceTo } | { kind: 'call'; call: CardCall } | null

/**
 * Enter: Nuevo → En preparación → (los avisos que falten, de a uno: «Preparar pizza», «Preparar café») →
 * Listo. Nacho: «un botón de “preparar pizza” antes del “listo para retirar”». Una comanda que ya salió sin
 * avisar (se terminó renglón por renglón) todavía puede dar su aviso.
 */
export function nextStep(card: Pick<KitchenCard, 'status' | 'calls'>): NextStep {
  if (card.status === 'queued') return { kind: 'move', to: 'preparing' }
  const call = card.calls[0]
  if (call) return { kind: 'call', call }
  if (card.status === 'preparing') return { kind: 'move', to: 'ready' }
  return null
}

/** A dónde lleva mantener apretado: un paso para atrás. Lo nuevo no tiene a dónde volver. */
export function undoTarget(status: CardStatus): AdvanceTo | null {
  if (status === 'ready') return 'preparing'
  if (status === 'preparing') return 'queued'
  return null
}

/** El estado de la tanda sale del de sus renglones (igual que `private.pos_sync_ticket`). */
function syncTicket(ticket: KitchenTicket, atIso: string): KitchenTicket {
  if (ticket.status === 'pending' || ticket.status === 'cancelled' || ticket.items.length === 0) {
    return ticket
  }
  let started = 0
  let done = 0
  let served = 0
  for (const item of ticket.items) {
    if (item.prep_status !== 'queued') started += 1
    if (item.prep_status === 'ready' || item.prep_status === 'served') done += 1
    if (item.prep_status === 'served') served += 1
  }
  const total = ticket.items.length
  const status =
    served === total ? 'served' : done === total ? 'ready' : started > 0 ? 'preparing' : 'accepted'
  const finished = status === 'ready' || status === 'served'
  return { ...ticket, status, ready_at: finished ? (ticket.ready_at ?? atIso) : null }
}

// ─── Mover renglones (el pase) ──────────────────────────────────────────────

/**
 * Qué renglones de una comanda hay que mover para llevarla a un paso. Al avanzar, los que están
 * atrasados respecto de ese paso (lo que ya estaba más adelante no se toca); al volver atrás, los que
 * están en el paso de la comanda. Lo entregado no se mueve nunca.
 */
export function itemsToMove(card: Pick<KitchenCard, 'lines' | 'status'>, to: AdvanceTo): string[] {
  const forward = RANK[to] > RANK[card.status]
  const ids: string[] = []
  for (const line of card.lines) {
    if (line.status === 'served') continue
    const moves = forward ? RANK[line.status] < RANK[to] : line.status === card.status
    if (moves) ids.push(...line.itemIds)
  }
  return ids
}

/** Un movimiento del pase: a qué paso van los renglones, a qué estación, o las dos cosas. */
export type ItemsChange = { to?: AdvanceTo; stationId?: string }

/**
 * Lo que va a hacer la base (`pos_kitchen_move`), hecho acá primero para que la pantalla cambie al
 * instante. Lo que cambia de estación llega como nuevo, salvo que además se diga un paso.
 */
export function applyItemsMove(
  queue: KitchenQueue,
  itemIds: ReadonlySet<string>,
  change: ItemsChange,
  atIso: string,
): KitchenQueue {
  if (itemIds.size === 0 || (change.to === undefined && change.stationId === undefined))
    return queue
  let touched = false
  const tickets = queue.tickets.map((ticket) => {
    let mine = false
    const items = ticket.items.map((item) => {
      if (!itemIds.has(item.id) || item.prep_status === 'served') return item
      const station = change.stationId ?? item.station_id
      const status: PrepStatus =
        change.to ??
        (change.stationId !== undefined && change.stationId !== item.station_id
          ? 'queued'
          : item.prep_status)
      if (status === item.prep_status && station === item.station_id) return item
      mine = true
      if (status === item.prep_status) return { ...item, station_id: station }
      return {
        ...item,
        station_id: station,
        prep_status: status,
        started_at: status === 'queued' ? null : (item.started_at ?? atIso),
        ready_at: status === 'ready' ? (item.ready_at ?? atIso) : null,
      }
    })
    if (!mine) return ticket
    touched = true
    return syncTicket({ ...ticket, items }, atIso)
  })
  return touched ? { ...queue, tickets } : queue
}

/**
 * Lo que va a hacer la base con un aviso (`pos_kitchen_call`), hecho acá primero: lo que esperaba en esa
 * estación pasa a su cola como nuevo, y el café de los combos deja de esperar (la barra lo recibe con la
 * próxima lectura, cuando ya existe). El aviso deja de ofrecerse al instante.
 */
export function applyCall(
  queue: KitchenQueue,
  ticketIds: ReadonlySet<string>,
  stationId: string,
  atIso: string,
  /** El café de qué combos se pidió; sin esto, el de todos los de la tanda. */
  parentIds: ReadonlySet<string> | null = null,
): KitchenQueue {
  const released = (entry: KitchenItem) =>
    entry.station_id === stationId &&
    (!isCompanion(entry) || parentIds === null || parentIds.has(entry.companion_of ?? ''))
  let touched = false
  const tickets = queue.tickets.map((ticket) => {
    if (!ticketIds.has(ticket.id)) return ticket
    const waiting = ticket.waiting ?? []
    const leaving = waiting.filter(released)
    if (leaving.length === 0) return ticket
    touched = true
    const arriving = leaving
      .filter((entry) => !isCompanion(entry))
      .map((entry) => ({ ...entry, prep_status: 'queued' as const, called_at: atIso }))
    return {
      ...ticket,
      items: [...ticket.items, ...arriving],
      waiting: waiting.filter((entry) => !released(entry)),
    }
  })
  return touched ? { ...queue, tickets } : queue
}

// ─── Lo que hay que cocinar ─────────────────────────────────────────────────

export type TotalEntry = { menuItemId: string; name: string; quantity: number }

/**
 * La tira de arriba: cuánto hay que hacer de cada cosa entre todas las comandas,
 * para cocinar por tanda y emplatar por mesa. Cuenta lo que falta (en cola o en
 * preparación); lo listo ya no es trabajo.
 */
export function totalsOf(cards: readonly KitchenCard[]): TotalEntry[] {
  const totals = new Map<string, TotalEntry>()
  for (const card of cards) {
    for (const line of card.lines) {
      if (line.status !== 'queued' && line.status !== 'preparing') continue
      const entry = totals.get(line.menuItemId)
      if (entry) entry.quantity += line.quantity
      else {
        totals.set(line.menuItemId, {
          menuItemId: line.menuItemId,
          name: line.name,
          quantity: line.quantity,
        })
      }
    }
  }
  return [...totals.values()].sort(
    (a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, 'es'),
  )
}

// ─── Lo que acaba de entrar ─────────────────────────────────────────────────

/** Lo que llegó por aviso de cocina: entra a una tanda que la estación quizá ya conocía. */
function calledKeys(card: KitchenCard): string[] {
  return card.lines.flatMap((line) => line.calledIds)
}

/**
 * Las comandas que recibieron algo desde la última vez que se miró: suenan y se destacan. Se mira por
 * TANDA (`before` son las tandas que ya se conocían): una mesa que ya tenía su comanda y pide algo más
 * también avisa. La primera lectura (`before` vacío) no cuenta: al prender la tele no entró nada, ya
 * estaba. Lo que aparece ya listo tampoco. El café que la cocina acaba de pedir también suena, aunque su tanda
 * ya estuviera en la barra (un jugo de la misma mesa).
 */
export function newArrivals(
  before: ReadonlySet<string> | null,
  cards: readonly KitchenCard[],
): string[] {
  if (before === null) return []
  return cards
    .filter(
      (card) =>
        card.status !== 'ready' &&
        (card.ticketIds.some((id) => !before.has(id)) ||
          calledKeys(card).some((id) => !before.has(id))),
    )
    .map((card) => card.id)
}

/** Las tandas (y lo avisado por cocina) que hay en pantalla: lo que `newArrivals` compara la próxima vez. */
export function knownTickets(cards: readonly KitchenCard[]): Set<string> {
  return new Set(cards.flatMap((card) => [...card.ticketIds, ...calledKeys(card)]))
}

/** «Cocina lo vio»: las tandas que esta pantalla muestra por primera vez y nadie avisó todavía. */
export function unseenTickets(
  cards: readonly KitchenCard[],
  reported: ReadonlySet<string>,
): string[] {
  return cards.flatMap((card) => card.unseenIds).filter((id) => !reported.has(id))
}
