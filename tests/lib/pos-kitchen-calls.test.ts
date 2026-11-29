import { describe, expect, it } from 'vitest'
import { buildBoard } from '@/lib/pos/kitchen/board'
import {
  applyCall,
  buildCards,
  buildTableCards,
  buildWaitingTables,
  CALL_COFFEE,
  groupSameProducts,
  knownTickets,
  newArrivals,
  nextStep,
} from '@/lib/pos/kitchen/cards'
import type { KitchenItem, KitchenQueue, KitchenTicket } from '@/lib/pos/types'

/**
 * «Preparar pizza» y «Preparar café» (pedido de Nacho, 28/11/2026). La base manda aparte (`waiting`) lo que
 * espera el aviso de cocina: la pizza de una tanda con más comida, y el café de los combos que todavía nadie
 * pidió. Acá se prueba lo que la pantalla hace con eso.
 */

const NOW = Date.parse('2026-11-28T23:30:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const COCINA = 'st-cocina'
const PLANCHA = 'st-plancha'
const PIZZEROS = 'st-pizzeros'
const BARRA = 'st-barra'

let serial = 0
function item(over: Partial<KitchenItem> = {}): KitchenItem {
  serial += 1
  return {
    id: `i${serial}`,
    menu_item_id: `m-${over.name ?? 'milanesa'}`,
    name: 'Milanesa clasica',
    quantity: 1,
    notes: null,
    modifiers: [],
    station_id: COCINA,
    prep_status: 'queued',
    started_at: null,
    ready_at: null,
    ...over,
  }
}

function ticket(over: Partial<KitchenTicket> = {}): KitchenTicket {
  return {
    id: 't1',
    session_id: 's1',
    status: 'accepted',
    course: 1,
    fired_at: ago(4),
    ready_at: null,
    kitchen_seen_at: ago(4),
    is_practice: false,
    table_label: '12',
    area: 'Salón',
    alias: null,
    party_size: 2,
    kind: 'table',
    event: null,
    alerts: null,
    items: [],
    waiting: [],
    ...over,
  }
}

function queue(tickets: KitchenTicket[]): KitchenQueue {
  return {
    now: new Date(NOW).toISOString(),
    branch: { id: 'b1', name: 'Alta Córdoba', color: '#2f5d50' },
    settings: { kitchen_warn_minutes: 12, kitchen_late_minutes: 20 },
    stations: [
      { id: COCINA, name: 'Cocina', color: '#b45309', kind: 'food', icon: 'chef' },
      { id: PLANCHA, name: 'Plancha', color: '#7c2d12', kind: 'food', icon: 'burger' },
      {
        id: PIZZEROS,
        name: 'Pizzeros',
        color: '#b91c1c',
        kind: 'food',
        icon: 'pizza',
        waits_for_kitchen: true,
      },
      { id: BARRA, name: 'Barra', color: '#1d4ed8', kind: 'drink', icon: 'cocktail' },
    ],
    tickets,
  }
}

/** Una mesa con milanesa en Cocina y una pizza que espera el aviso. */
function mesaConPizza(over: Partial<KitchenTicket> = {}) {
  const mila = item({ id: 'mila', name: 'Milanesa clasica' })
  const pizza = item({
    id: 'pizza',
    name: 'Pizza muzzarella',
    station_id: PIZZEROS,
    category: 'Pizza',
    category_id: 'c-pizza',
  })
  return ticket({ items: [mila], waiting: [pizza], ...over })
}

/** Una mesa con un combo «Infusión + Chocotorta» en Cocina y su café que espera el aviso. */
function mesaConCombo(over: Partial<KitchenTicket> = {}) {
  const combo = item({ id: 'combo', name: 'Infusión + Chocotorta', quantity: 2 })
  const cafe = item({
    id: 'cafe:combo',
    name: 'Infusión · Chocotorta',
    quantity: 2,
    station_id: BARRA,
    companion_of: 'combo',
    notes: 'café con leche',
    category: 'Infusiones de combos',
  })
  return ticket({ items: [combo], waiting: [cafe], ...over })
}

describe('el aviso en la comanda de cocina', () => {
  it('la cocina ofrece «Preparar pizza» por lo que espera en la pizzería, con su cantidad', () => {
    const [card] = buildTableCards(queue([mesaConPizza()]), [COCINA])
    expect(card?.calls).toEqual([
      expect.objectContaining({
        stationId: PIZZEROS,
        label: 'Preparar pizza',
        quantity: 1,
        ticketIds: ['t1'],
      }),
    ])
  })

  it('el café de un combo se ofrece como «Preparar café» y solo en la estación del combo', () => {
    const plancha = item({ id: 'papas', name: 'Papas clásicas', station_id: PLANCHA })
    const mesa = mesaConCombo()
    mesa.items.push(plancha)
    const [cocina] = buildTableCards(queue([mesa]), [COCINA])
    const [enPlancha] = buildTableCards(queue([mesa]), [PLANCHA])
    expect(cocina?.calls.map((call) => call.label)).toEqual([CALL_COFFEE])
    expect(enPlancha?.calls).toEqual([])
  })

  it('la pizza la puede pedir cualquier estación de comida de la mesa (Cocina o Plancha)', () => {
    const mesa = mesaConPizza()
    mesa.items.push(item({ id: 'burger', name: 'Hamburguesa clásica SIMPLE', station_id: PLANCHA }))
    const [enPlancha] = buildTableCards(queue([mesa]), [PLANCHA])
    expect(enPlancha?.calls.map((call) => call.label)).toEqual(['Preparar pizza'])
  })

  it('la pizzería y la barra reciben avisos, no los dan', () => {
    const mesa = mesaConPizza()
    mesa.items.push(item({ id: 'birra', name: 'Cerveza', station_id: BARRA }))
    const [barra] = buildTableCards(queue([mesa]), [BARRA])
    expect(barra?.calls).toEqual([])
  })

  it('el aviso cambia la firma de la comanda (se vuelve a dibujar al darlo)', () => {
    const [con] = buildTableCards(queue([mesaConPizza()]), [COCINA])
    const [sin] = buildTableCards(queue([mesaConPizza({ waiting: [] })]), [COCINA])
    expect(con?.signature).not.toBe(sin?.signature)
  })
})

describe('Enter: el aviso es un paso antes de «Listo»', () => {
  it('Nuevo → En preparación → Preparar pizza → Listo', () => {
    const [nueva] = buildTableCards(queue([mesaConPizza()]), [COCINA])
    expect(nueva && nextStep(nueva)).toEqual({ kind: 'move', to: 'preparing' })

    const enMarcha = mesaConPizza({
      items: [item({ id: 'mila', prep_status: 'preparing', started_at: ago(2) })],
    })
    const [cocinando] = buildTableCards(queue([enMarcha]), [COCINA])
    expect(cocinando && nextStep(cocinando)).toMatchObject({
      kind: 'call',
      call: { label: 'Preparar pizza' },
    })

    const avisada = applyCall(queue([enMarcha]), new Set(['t1']), PIZZEROS, ago(0))
    const [despues] = buildTableCards(avisada, [COCINA])
    expect(despues && nextStep(despues)).toEqual({ kind: 'move', to: 'ready' })
  })

  it('con pizza y café, primero la pizza (tarda más) y el café último, justo antes de «Listo»', () => {
    const mesa = mesaConCombo({
      items: [
        item({ id: 'combo', name: 'Infusión + Chocotorta', quantity: 2, prep_status: 'preparing' }),
      ],
    })
    mesa.waiting?.push(
      item({ id: 'pizza', name: 'Pizza muzzarella', station_id: PIZZEROS, category: 'Pizza' }),
    )
    // La barra va antes que la pizzería en la lista de estaciones: igual, el café queda último.
    const q = queue([mesa])
    q.stations = [...q.stations].sort((a) => (a.id === BARRA ? -1 : 0))
    const [card] = buildTableCards(q, [COCINA])
    expect(card?.calls.map((call) => call.label)).toEqual(['Preparar pizza', CALL_COFFEE])
    expect(card && nextStep(card)).toMatchObject({ call: { label: 'Preparar pizza' } })
  })

  it('una comanda que salió sin avisar todavía puede dar su aviso; sin avisos, lo listo ya no avanza', () => {
    const lista = mesaConPizza({
      items: [item({ id: 'mila', prep_status: 'ready', ready_at: ago(1) })],
    })
    const [card] = buildTableCards(queue([lista]), [COCINA])
    expect(card && nextStep(card)).toMatchObject({ kind: 'call' })
    const [sinAviso] = buildTableCards(queue([{ ...lista, waiting: [] }]), [COCINA])
    expect(sinAviso && nextStep(sinAviso)).toBeNull()
  })
})

describe('applyCall: el aviso al instante, antes de que conteste la base', () => {
  it('la pizza pasa a la pizzería como nueva y deja de esperar', () => {
    const avisada = applyCall(queue([mesaConPizza()]), new Set(['t1']), PIZZEROS, ago(0))
    const tanda = avisada.tickets[0]
    expect(tanda?.waiting).toEqual([])
    expect(tanda?.items.find((entry) => entry.id === 'pizza')).toMatchObject({
      station_id: PIZZEROS,
      prep_status: 'queued',
      called_at: ago(0),
    })
    const [pizzeria] = buildTableCards(avisada, [PIZZEROS])
    expect(pizzeria?.lines.map((line) => line.name)).toEqual(['Pizza muzzarella'])
  })

  it('el café del combo deja de esperar pero no inventa una línea (llega con la próxima lectura)', () => {
    const avisada = applyCall(queue([mesaConCombo()]), new Set(['t1']), BARRA, ago(0))
    expect(avisada.tickets[0]?.waiting).toEqual([])
    expect(avisada.tickets[0]?.items.map((entry) => entry.id)).toEqual(['combo'])
  })

  it('no toca otras tandas ni otras estaciones', () => {
    const original = queue([mesaConPizza()])
    expect(applyCall(original, new Set(['otra']), PIZZEROS, ago(0))).toBe(original)
    expect(applyCall(original, new Set(['t1']), BARRA, ago(0))).toBe(original)
  })
})

describe('el reloj y los combos de cada estación', () => {
  it('lo avisado cuenta desde el aviso: no llega a la pizzería ya demorado', () => {
    const avisada = applyCall(queue([mesaConPizza()]), new Set(['t1']), PIZZEROS, ago(1))
    const [pizzeria] = buildTableCards(avisada, [PIZZEROS])
    expect(pizzeria?.firedMs).toBe(NOW - 60_000)
    // La comanda de cocina sigue contando desde que se pidió.
    const [cocina] = buildTableCards(avisada, [COCINA])
    expect(cocina?.firedMs).toBe(NOW - 4 * 60_000)
  })

  it('«Preparar café» pide solo el café de los combos de esa estación', () => {
    const mesa = mesaConCombo()
    const otro = item({ id: 'combo-plancha', name: 'Tostado + infusión', station_id: PLANCHA })
    mesa.items.push(otro)
    mesa.waiting?.push(
      item({
        id: 'cafe:combo-plancha',
        name: 'Infusión · Tostado',
        station_id: BARRA,
        companion_of: 'combo-plancha',
      }),
    )
    const [cocina] = buildTableCards(queue([mesa]), [COCINA])
    const [plancha] = buildTableCards(queue([mesa]), [PLANCHA])
    expect(cocina?.calls[0]?.parentIds).toEqual(['combo'])
    expect(plancha?.calls[0]?.parentIds).toEqual(['combo-plancha'])

    // El aviso de la cocina no se lleva el café del combo de la plancha.
    const avisada = applyCall(queue([mesa]), new Set(['t1']), BARRA, ago(0), new Set(['combo']))
    expect(avisada.tickets[0]?.waiting?.map((entry) => entry.companion_of)).toEqual([
      'combo-plancha',
    ])
  })
})

describe('lo que espera, en la estación que lo va a preparar', () => {
  it('la pizzería ve «Espera a cocina» con la mesa y qué viene, y no tiene comanda todavía', () => {
    const q = queue([mesaConPizza()])
    expect(buildTableCards(q, [PIZZEROS])).toEqual([])
    expect(buildWaitingTables(q, [PIZZEROS])).toEqual([
      expect.objectContaining({
        id: 's1',
        ticketIds: ['t1'],
        title: '12',
        quantity: 1,
        summary: '1 Pizza muzzarella',
      }),
    ])
  })

  it('la barra ve el café de los combos que espera, con su cantidad', () => {
    const tables = buildWaitingTables(queue([mesaConCombo()]), [BARRA])
    expect(tables.map((table) => table.summary)).toEqual(['2 Infusión · Chocotorta'])
  })

  it('el tablero arma la franja de cada estación', () => {
    const panes = buildBoard(queue([mesaConPizza()]), [], NOW)
    expect(panes.find((pane) => pane.station.id === PIZZEROS)?.waiting).toHaveLength(1)
    expect(panes.find((pane) => pane.station.id === COCINA)?.waiting).toHaveLength(0)
  })

  it('en el papel no sale lo que espera: la comandera de pizza lo imprime con el aviso', () => {
    expect(buildCards(queue([mesaConPizza()]), [PIZZEROS])).toEqual([])
  })
})

describe('el café de los combos en la barra', () => {
  /** El café ya pedido: una línea propia en la barra, junto a una cerveza de la misma tanda. */
  function barraConCafe() {
    const birra = item({ id: 'birra', name: 'Cerveza', station_id: BARRA })
    const combo = item({ id: 'combo', name: 'Infusión + Chocotorta', quantity: 2 })
    const cafe = item({
      id: 'comp-1',
      name: 'Infusión · Chocotorta',
      quantity: 2,
      station_id: BARRA,
      companion_of: 'combo',
      notes: 'café con leche',
      category: 'Infusiones de combos',
    })
    return { birra, combo, cafe }
  }

  it('va en su propia línea, marcada, sin juntarse con otro renglón del mismo producto', () => {
    const { cafe } = barraConCafe()
    const comun = { ...cafe, id: 'otro', companion_of: null }
    const lines = groupSameProducts([cafe, comun])
    expect(lines).toHaveLength(2)
    expect(lines.map((line) => line.companion)).toEqual([true, false])
  })

  it('suena en la barra aunque su tanda ya estuviera (la cerveza de la misma mesa)', () => {
    const { birra, combo, cafe } = barraConCafe()
    const antes = queue([ticket({ items: [birra, combo] })])
    const conocidas = knownTickets(buildTableCards(antes, [BARRA]))
    const despues = queue([ticket({ items: [birra, combo, cafe] })])
    expect(newArrivals(conocidas, buildTableCards(despues, [BARRA]))).toEqual(['s1'])
    // Y una vez visto, no vuelve a sonar.
    const visto = knownTickets(buildTableCards(despues, [BARRA]))
    expect(newArrivals(visto, buildTableCards(despues, [BARRA]))).toEqual([])
  })
})
