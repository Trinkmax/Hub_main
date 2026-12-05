import { describe, expect, it } from 'vitest'
import {
  assignCodes,
  buildBoard,
  cardForCode,
  homeStationId,
  LETTER_FLOOR,
  LETTER_STEPS,
  letterSteps,
  normalizeView,
  packWall,
  pickLetter,
  resizeLetters,
  savedRange,
  TOP_FAR,
  TOP_NEAR,
  toggleBig,
  viewStations,
  type WallRect,
  wallNeighbor,
  withHomeStation,
} from '@/lib/pos/kitchen/board'
import {
  glassesFor,
  STATION_ICON_KEYS,
  STATION_ICON_LABEL,
  stationGoods,
  stationIcon,
  stationIconKey,
  stationKind,
} from '@/lib/pos/kitchen/station-kind'
import type { KitchenItem, KitchenQueue, KitchenTicket, MenuStation } from '@/lib/pos/types'

const NOW = Date.parse('2026-11-27T01:00:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const COCINA: MenuStation = {
  id: 'st-cocina',
  name: 'Cocina',
  color: '#b45309',
  kind: 'food',
  icon: '🍔',
}
const BARRA: MenuStation = {
  id: 'st-barra',
  name: 'Barra',
  color: '#6d28d9',
  kind: 'drink',
  icon: '🍹',
}
const PIZZA: MenuStation = {
  id: 'st-pizza',
  name: 'Pizzeros',
  color: '#b91c1c',
  kind: 'food',
  icon: '🍕',
}
const STATIONS = [COCINA, BARRA, PIZZA]

let serial = 0
function item(over: Partial<KitchenItem> = {}): KitchenItem {
  serial += 1
  return {
    id: `i${serial}`,
    menu_item_id: `m-${over.name ?? 'lomito'}`,
    name: 'Lomito',
    quantity: 1,
    notes: null,
    modifiers: [],
    station_id: COCINA.id,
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
    fired_at: ago(5),
    ready_at: null,
    kitchen_seen_at: ago(5),
    is_practice: false,
    table_label: '12',
    area: 'Salón',
    alias: null,
    party_size: 6,
    kind: 'table',
    event: null,
    alerts: null,
    waiter: 'Sofi',
    items: [item()],
    ...over,
  }
}
function queue(tickets: KitchenTicket[], stations: MenuStation[] = STATIONS): KitchenQueue {
  return {
    now: new Date(NOW).toISOString(),
    branch: { id: 'b1', name: 'Cerro', color: '#14532d' },
    settings: { kitchen_warn_minutes: 12, kitchen_late_minutes: 20 },
    stations,
    tickets,
  }
}

const PLANCHA: MenuStation = {
  id: 'st-plancha',
  name: 'Plancha',
  color: '#0e7490',
  kind: 'food',
  icon: 'burger',
}
const HUB = [COCINA, BARRA, PIZZA, PLANCHA]
const names = (view: string[], stations = HUB) => viewStations(view, stations).map((s) => s.name)
const bigs = (view: string[], stations = HUB) =>
  buildBoard(queue([], stations), view, NOW)
    .filter((pane) => pane.main)
    .map((pane) => pane.station.name)

describe('qué estaciones muestra una pantalla', () => {
  it('la barra no va al pase: va sola, en su pantalla (Nacho, 27/11)', () => {
    expect(names([])).toEqual(['Cocina', 'Pizzeros', 'Plancha'])
    expect(names([BARRA.id])).toEqual(['Barra'])
    expect(bigs([BARRA.id])).toEqual(['Barra'])
  })

  it('en la de pizza, las pizzas grandes y cocina y plancha más chicas', () => {
    expect(names([PIZZA.id])).toEqual(['Pizzeros', 'Cocina', 'Plancha'])
    expect(bigs([PIZZA.id])).toEqual(['Pizzeros'])
  })

  it('en la de cocina, cocina y plancha grandes y pizza más chica', () => {
    expect(names([COCINA.id, PLANCHA.id])).toEqual(['Cocina', 'Plancha', 'Pizzeros'])
    expect(bigs([COCINA.id, PLANCHA.id])).toEqual(['Cocina', 'Plancha'])
  })

  it('sin elegir nada: el pase, con la primera estación de comida grande', () => {
    expect(bigs([])).toEqual(['Cocina'])
  })

  it('una lista de antes del 27/11 (todas, barra incluida) solo agranda la primera', () => {
    expect(names([PIZZA.id, COCINA.id, BARRA.id, PLANCHA.id])).toEqual([
      'Pizzeros',
      'Cocina',
      'Plancha',
    ])
    expect(bigs([PIZZA.id, COCINA.id, BARRA.id, PLANCHA.id])).toEqual(['Pizzeros'])
  })

  it('una estación que ya no existe se descarta', () => {
    expect(names(['otra', PIZZA.id])).toEqual(['Pizzeros', 'Cocina', 'Plancha'])
    expect(names(['otra'])).toEqual(['Cocina', 'Pizzeros', 'Plancha'])
  })

  it('un bar sin estaciones tiene una sola pantalla, con todo', () => {
    const panes = buildBoard(queue([ticket({ items: [item({ station_id: null })] })], []), [], NOW)
    expect(panes).toHaveLength(1)
    expect(panes[0]?.wall).toHaveLength(1)
  })

  it('un bar con solo barra la muestra igual', () => {
    expect(names([], [BARRA])).toEqual(['Barra'])
  })

  it('se guarda sin repetidas ni estaciones que no existen', () => {
    expect(normalizeView(['x', PIZZA.id, PIZZA.id, COCINA.id], HUB)).toEqual([PIZZA.id, COCINA.id])
    expect(normalizeView(['x'], HUB)).toEqual([])
  })

  it('agrandar suma un panel a los grandes; achicar lo saca, pero siempre queda uno', () => {
    expect(toggleBig([COCINA.id], PLANCHA.id, HUB)).toEqual([COCINA.id, PLANCHA.id])
    expect(toggleBig([COCINA.id, PLANCHA.id], PLANCHA.id, HUB)).toEqual([COCINA.id])
    expect(toggleBig([COCINA.id], COCINA.id, HUB)).toEqual([COCINA.id])
    // Desde lo de fábrica (la primera grande) también.
    expect(toggleBig([], PIZZA.id, HUB)).toEqual([COCINA.id, PIZZA.id])
    // La barra no está en el pase: no se agranda ahí.
    expect(toggleBig([COCINA.id], BARRA.id, HUB)).toEqual([COCINA.id])
  })
})

describe('el tablero', () => {
  const mixed = () =>
    queue([
      ticket({
        items: [
          item({ name: 'Lomito', quantity: 2 }),
          item({ name: 'Mojito', station_id: BARRA.id, quantity: 4 }),
          item({ name: 'Muzzarella', station_id: PIZZA.id }),
        ],
      }),
      ticket({
        id: 't2',
        session_id: 's2',
        table_label: '7',
        fired_at: ago(2),
        status: 'ready',
        ready_at: ago(1),
        items: [
          item({ name: 'Stella', station_id: BARRA.id, prep_status: 'ready', ready_at: ago(1) }),
        ],
      }),
    ])

  it('cada estación tiene lo suyo: la comida en cocina, la bebida en la barra, la pizza con los pizzeros', () => {
    // El pase (cocina y pizza) y, aparte, la pantalla de la barra.
    const [cocina, pizza] = buildBoard(mixed(), [], NOW)
    const [barra] = buildBoard(mixed(), [BARRA.id], NOW)
    expect(cocina?.wall.map((c) => c.lines.map((l) => l.name))).toEqual([['Lomito']])
    expect(barra?.wall.map((c) => c.lines.map((l) => l.name))).toEqual([['Mojito']])
    expect(pizza?.wall.map((c) => c.lines.map((l) => l.name))).toEqual([['Muzzarella']])
    expect(cocina?.main).toBe(true)
    expect(pizza?.main).toBe(false)
  })

  it('lo listo va aparte (esperando al mozo), y los contadores lo dicen', () => {
    const barra = buildBoard(mixed(), [BARRA.id], NOW)[0]
    expect(barra?.wall.map((c) => c.title)).toEqual(['12'])
    expect(barra?.done.map((c) => c.title)).toEqual(['7'])
    expect(barra?.counts).toEqual({ open: 1, queued: 1, ready: 1 })
  })

  it('al pie de cada comanda, lo que la mesa espera de las otras estaciones, con su dibujo', () => {
    const cocina = buildBoard(mixed(), [COCINA.id], NOW)[0]
    expect(cocina?.wall[0]?.others).toMatchObject([
      { name: 'Barra', icon: '🍹', kind: 'drink', quantity: 4, status: 'queued' },
      { name: 'Pizzeros', icon: '🍕', quantity: 1 },
    ])
  })

  it('trae quién atiende la mesa: a quién llamar cuando sale', () => {
    expect(buildBoard(mixed(), [COCINA.id], NOW)[0]?.wall[0]?.waiter).toBe('Sofi')
  })

  it('lo que no tiene estación (o va a una apagada) sale en la primera, una sola vez', () => {
    const q = queue([
      ticket({
        items: [
          item({ name: 'Suelto', station_id: null }),
          item({ name: 'Viejo', station_id: 'apagada' }),
        ],
      }),
    ])
    expect(homeStationId(STATIONS)).toBe(COCINA.id)
    expect(withHomeStation(q).tickets[0]?.items.map((i) => i.station_id)).toEqual([
      COCINA.id,
      COCINA.id,
    ])
    const [cocina, pizza] = buildBoard(q, [], NOW)
    const [barra] = buildBoard(q, [BARRA.id], NOW)
    expect(cocina?.wall[0]?.lines.map((l) => l.name)).toEqual(['Suelto', 'Viejo'])
    expect(barra?.wall).toHaveLength(0)
    expect(pizza?.wall).toHaveLength(0)
    // Si todo ya tiene estación, la cola no se copia.
    const clean = queue([ticket()])
    expect(withHomeStation(clean)).toBe(clean)
  })

  it('una comanda lista hace más de diez minutos ya no se muestra', () => {
    const q = queue([
      ticket({
        status: 'ready',
        ready_at: ago(11),
        items: [item({ prep_status: 'ready', ready_at: ago(11) })],
      }),
    ])
    expect(buildBoard(q, [COCINA.id], NOW)[0]?.done).toHaveLength(0)
  })
})

describe('el número que se teclea', () => {
  const card = (id: string, title: string) => ({ id, title })

  it('es el número de la mesa', () => {
    const codes = assignCodes(new Map(), [card('a', '12'), card('b', '7'), card('c', '104')])
    expect([...codes.entries()]).toEqual([
      ['a', '12'],
      ['b', '7'],
      ['c', '104'],
    ])
    expect(cardForCode(codes, '7')).toBe('b')
    expect(cardForCode(codes, '1')).toBeNull()
    expect(cardForCode(codes, '')).toBeNull()
  })

  it('lo que no tiene número recibe uno propio que empieza en cero, y lo conserva', () => {
    const first = assignCodes(new Map(), [
      card('a', '12'),
      card('m', 'Martín'),
      card('d', 'Delivery'),
    ])
    expect(first.get('m')).toBe('01')
    expect(first.get('d')).toBe('02')
    // Se va «Martín»: el delivery sigue siendo el 02, y lo nuevo toma el lugar libre.
    const later = assignCodes(first, [card('a', '12'), card('d', 'Delivery'), card('n', 'Nico')])
    expect(later.get('d')).toBe('02')
    expect(later.get('n')).toBe('01')
  })

  it('dos comandas con el mismo número de mesa: la primera lo lleva, la otra recibe uno propio', () => {
    const codes = assignCodes(new Map(), [card('nueva', '12'), card('vieja', '12')])
    expect(codes.get('nueva')).toBe('12')
    expect(codes.get('vieja')).toBe('01')
  })

  it('un nombre con cifras raras no se confunde con una mesa', () => {
    const codes = assignCodes(new Map(), [card('a', '012'), card('b', '1234'), card('c', 'B3')])
    expect(new Set(codes.values())).toEqual(new Set(['01', '02', '03']))
  })
})

describe('colgar las comandas en el muro', () => {
  const pack = (heights: (number | null)[], columns = 3, room = 500, gap = 10) =>
    packWall(
      heights.map((height, at) => ({ id: `c${at}`, height, span: 1 as const })),
      columns,
      room,
      gap,
    )

  it('la fila de arriba va de izquierda a derecha: lo próximo que tiene que salir', () => {
    const { placed } = pack([100, 100, 100])
    expect(placed.map((p) => [p.column, p.top])).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ])
  })

  it('cada una baja a la columna donde hay más lugar', () => {
    const { placed, fits } = pack([300, 100, 200, 150])
    // La cuarta va debajo de la más corta (la segunda), no a esperar.
    expect(placed[3]).toMatchObject({ column: 1, top: 110 })
    expect(fits).toBe(4)
  })

  it('cuando una no entra, esa y las que siguen esperan (el orden no se saltea)', () => {
    const result = pack([400, 400, 400, 200, 50])
    expect(result.fits).toBe(3)
    // Le quedaban 90 de lugar (500 − 400 − 10 de separación).
    expect(result.nextRoom).toBe(90)
  })

  it('una sin medir frena ahí: no se cuelga nada a ciegas', () => {
    const result = pack([100, null, 100])
    expect(result.fits).toBe(1)
    expect(result.nextRoom).toBeNull()
  })

  it('siempre se cuelga al menos una, aunque no entre', () => {
    expect(pack([900]).fits).toBe(1)
  })

  it('una comanda de dos columnas busca dos lugares juntos', () => {
    const { placed } = packWall(
      [
        { id: 'a', height: 200, span: 1 },
        { id: 'larga', height: 250, span: 2 },
        { id: 'c', height: 100, span: 1 },
      ],
      3,
      500,
      10,
    )
    expect(placed[1]).toMatchObject({ id: 'larga', column: 1, top: 0, span: 2 })
    // La que sigue va debajo de la más corta: la primera columna.
    expect(placed[2]).toMatchObject({ column: 0, top: 210 })
  })

  it('en una sola columna, lo de dos columnas ocupa una', () => {
    const { placed } = packWall([{ id: 'a', height: 100, span: 2 }], 1, 500, 10)
    expect(placed[0]).toMatchObject({ column: 0, span: 1 })
  })
})

describe('moverse por el muro con las flechas', () => {
  // Dos columnas: a (arriba) y c (abajo) en la primera; b en la segunda, a la altura de a.
  const rects: WallRect[] = [
    { id: 'a', left: 0, top: 0, width: 100, height: 100 },
    { id: 'b', left: 110, top: 0, width: 100, height: 240 },
    { id: 'c', left: 0, top: 110, width: 100, height: 100 },
  ]

  it('arriba y abajo se quedan en la columna', () => {
    expect(wallNeighbor(rects, 'a', 'down')).toBe('c')
    expect(wallNeighbor(rects, 'c', 'up')).toBe('a')
    expect(wallNeighbor(rects, 'c', 'down')).toBe('c')
  })

  it('izquierda y derecha saltan a la columna de al lado', () => {
    expect(wallNeighbor(rects, 'a', 'right')).toBe('b')
    expect(wallNeighbor(rects, 'c', 'right')).toBe('b')
    // Desde b, la que queda a su altura (el centro de b está más cerca de c).
    expect(wallNeighbor(rects, 'b', 'left')).toBe('c')
    expect(wallNeighbor(rects, 'a', 'left')).toBe('a')
  })

  it('sin marco, arranca en la primera', () => {
    expect(wallNeighbor(rects, null, 'down')).toBe('a')
    expect(wallNeighbor([], null, 'down')).toBeNull()
  })
})

describe('de qué es una estación', () => {
  it('sin tipo conocido es de comida', () => {
    expect(stationKind('drink')).toBe('drink')
    expect(stationKind(null)).toBe('food')
    expect(stationKind('otra')).toBe('food')
  })

  it('el ícono: el elegido, si no el del nombre, si no el del tipo', () => {
    expect(stationIcon({ name: 'Cocina', kind: 'food', icon: 'pot' })).toBe('pot')
    expect(stationIcon({ name: 'Pizzeros', kind: 'food', icon: null })).toBe('pizza')
    expect(stationIcon({ name: 'Plancha', kind: 'food', icon: null })).toBe('burger')
    expect(stationIcon({ name: 'Barra', kind: 'drink', icon: ' ' })).toBe('cocktail')
    expect(stationIcon({ name: 'Cocina', kind: null, icon: null })).toBe('chef')
    expect(stationIcon({ name: 'Sector 2', kind: null, icon: null })).toBe('plate')
    expect(stationIcon({ name: 'Sector 3', kind: 'drink', icon: null })).toBe('cocktail')
    expect(stationIcon(null)).toBe('plate')
  })

  it('un emoji del primer día vale como el ícono que le corresponde; lo desconocido, no', () => {
    expect(stationIconKey('🍔')).toBe('burger')
    expect(stationIconKey('🍳')).toBe('chef')
    expect(stationIconKey(' 🍕 ')).toBe('pizza')
    expect(stationIconKey('cocktail')).toBe('cocktail')
    expect(stationIconKey('🦄')).toBeNull()
    expect(stationIconKey('no-existe')).toBeNull()
    expect(stationIconKey('')).toBeNull()
    expect(stationIconKey(null)).toBeNull()
    // Un valor guardado que no es del catálogo cae al del nombre.
    expect(stationIcon({ name: 'Barra', kind: 'drink', icon: '🦄' })).toBe('cocktail')
  })

  it('cada ícono del catálogo tiene cómo decirse, y las claves entran en la columna', () => {
    expect(new Set(STATION_ICON_KEYS).size).toBe(STATION_ICON_KEYS.length)
    for (const key of STATION_ICON_KEYS) {
      expect(STATION_ICON_LABEL[key].length).toBeGreaterThan(2)
      // `kitchen_stations.icon` admite hasta 16 caracteres.
      expect(key.length).toBeLessThanOrEqual(16)
    }
  })

  it('una mesa de 6 son 6 vasos, solo en una estación de bebidas', () => {
    expect(glassesFor('drink', 6)).toBe(6)
    expect(glassesFor('food', 6)).toBeNull()
    expect(glassesFor('drink', null)).toBeNull()
    expect(glassesFor('drink', 0)).toBeNull()
  })

  it('cómo se nombra lo suyo', () => {
    expect(stationGoods('drink')).toBe('las bebidas')
    expect(stationGoods(null)).toBe('la comida')
  })
})

describe('qué tan grandes van las comandas', () => {
  const one = () => [1] as const
  /** Entran `room / medida` comandas: la mitad de grande, el doble de comandas. */
  const wallOf = (room: number, total: number) => (letter: { step: number }, spare: boolean) =>
    Math.min(total + (spare ? 1 : 0), Math.floor(room / letter.step))

  const FAR = { floor: LETTER_FLOOR, top: TOP_FAR }
  const NEAR = { floor: LETTER_FLOOR, top: TOP_NEAR }

  it('en el monitor de una estación no se agranda como en la tele, pero se achica igual', () => {
    const steps = letterSteps(NEAR, true)
    expect(pickLetter(steps, null, 1, one, wallOf(8, 1)).step).toBe(1.25)
    expect(pickLetter(steps, null, 8, one, wallOf(8, 8)).step).toBe(1)
  })

  it('con poco, lo más grande que hay; con más, se achica hasta que entran todas', () => {
    const steps = letterSteps(FAR, true)
    expect(pickLetter(steps, null, 1, one, wallOf(8, 1)).step).toBe(2)
    expect(pickLetter(steps, null, 4, one, wallOf(8, 4)).step).toBe(2)
    expect(pickLetter(steps, null, 5, one, wallOf(8, 5)).step).toBe(1.6)
    expect(pickLetter(steps, null, 8, one, wallOf(8, 8)).step).toBe(1)
  })

  it('nunca baja del piso: lo que no entra espera en la cola', () => {
    expect(pickLetter(letterSteps(FAR, true), null, 20, one, wallOf(8, 20)).step).toBe(1)
    expect(
      pickLetter(letterSteps({ floor: 1.25, top: 2 }, true), null, 20, one, wallOf(8, 20)).step,
    ).toBe(1.25)
  })

  it('para volver a agrandarse tiene que sobrar lugar para una comanda más', () => {
    const steps = letterSteps(FAR, true)
    // Cinco entraban a 1,6. Sale una: a 2 entran justo cuatro, y no se mueve.
    expect(pickLetter(steps, 1.6, 4, one, wallOf(8, 4)).step).toBe(1.6)
    // Con tres ya sobra una.
    expect(pickLetter(steps, 1.6, 3, one, wallOf(8, 3)).step).toBe(2)
    // Para achicarse no espera nada.
    expect(pickLetter(steps, 2, 5, one, wallOf(8, 5)).step).toBe(1.6)
  })

  it('prueba una columna más angosta antes de achicar la letra', () => {
    const columnsAt = () => [2, 3]
    const count = ({ step, columns }: { step: number; columns: number }) =>
      step <= 1.25 && columns === 3 ? 6 : 4
    expect(pickLetter(letterSteps(FAR, true), null, 6, columnsAt, count)).toEqual({
      step: 1.25,
      columns: 3,
    })
    // En el piso, si no entran todas, las columnas que dejan menos en la cola (a igual cantidad, las anchas).
    expect(pickLetter([1], null, 9, columnsAt, count)).toEqual({ step: 1, columns: 3 })
    expect(pickLetter([1], null, 9, columnsAt, () => 5)).toEqual({ step: 1, columns: 2 })
  })

  it('las del costado pueden ir más chicas', () => {
    expect(letterSteps(FAR, true)[0]).toBe(1)
    expect(letterSteps(FAR, false)[0]).toBe(0.8)
    expect(letterSteps(FAR, false)).toContain(2)
  })

  it('achicar siempre se nota: parte de lo que se está viendo, haya cola o no', () => {
    expect(resizeLetters(FAR, 2, -1)).toEqual({ floor: 1, top: 1.8 })
    expect(resizeLetters(NEAR, 1.25, -1)).toEqual({ floor: 1, top: 1.12 })
    // Con cola ya van en el piso: se achica el piso para que entren más.
    expect(resizeLetters(NEAR, 1, -1)).toEqual({ floor: 0.9, top: 0.9 })
    expect(resizeLetters(NEAR, LETTER_STEPS[0], -1)).toBeNull()
  })

  it('agrandar sube el tope; si se habían achicado para entrar todas, sube el piso', () => {
    expect(resizeLetters(NEAR, 1.25, 1)).toEqual({ floor: 1, top: 1.4 })
    expect(resizeLetters(NEAR, 1, 1)).toEqual({ floor: 1.12, top: 1.25 })
    expect(resizeLetters(FAR, 2, 1)).toBeNull()
  })

  it('un equipo nuevo no arranca en la letra más chica, y el monitor de una estación, tampoco gigante', () => {
    expect(savedRange({ floor: null, top: null }, false)).toEqual(FAR)
    expect(savedRange({ floor: '', top: '' }, true)).toEqual(NEAR)
    expect(savedRange({ floor: '0', top: 'cualquiera' }, true)).toEqual(NEAR)
    expect(savedRange({ floor: '0.82', top: '1.12' }, true)).toEqual({ floor: 0.82, top: 1.12 })
    // Quien ya había agrandado el piso no queda por debajo de lo que eligió.
    expect(savedRange({ floor: '1.6', top: null }, true)).toEqual({ floor: 1.6, top: 1.6 })
  })
})
