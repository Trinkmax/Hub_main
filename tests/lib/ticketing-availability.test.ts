import { describe, expect, it } from 'vitest'
import {
  allSoldOut,
  availabilityLabel,
  firstAvailable,
  functionState,
  isOnSale,
  isOpen,
  lastSeatsThreshold,
  maxSelectable,
  partySizeError,
  publicFunctionView,
  saleStatus,
  seatsLeft,
  shownSeatsLeft,
  urgencyBannerText,
  visibleLeft,
} from '@/lib/ticketing/availability'
import type { PublicFunction } from '@/lib/ticketing/types'

function fn(partial: Partial<PublicFunction>): PublicFunction {
  return {
    eventId: 'e',
    date: '2026-12-01',
    time: '21:00',
    capacity: 50,
    left: 50,
    state: 'available',
    branch: null,
    ...partial,
  }
}

describe('seatsLeft', () => {
  it('cupo menos ocupados menos guardados, nunca negativo', () => {
    expect(seatsLeft(50, 30, 4)).toBe(16)
    // Noviembre 2026: Shrek con 55 personas en un cupo de 50.
    expect(seatsLeft(50, 55, 0)).toBe(0)
  })
})

describe('functionState', () => {
  it('agotado, últimos y disponible', () => {
    expect(functionState(0, 50)).toBe('sold_out')
    expect(functionState(10, 50)).toBe('last')
    expect(functionState(11, 50)).toBe('available')
  })

  it('con menos lugares que el mínimo de la película, para la web está agotada', () => {
    // Cine y degustación se vende de a 2: si queda 1 lugar, no se puede comprar.
    expect(functionState(1, 50, 2)).toBe('sold_out')
    expect(functionState(2, 50, 2)).toBe('last')
    expect(functionState(1, 50)).toBe('last')
  })

  it('con la venta frenada y lugar: «paused»; sin lugar sigue siendo agotada', () => {
    // Pedido de Nacho Badra (26/11/2026): frena las fechas lejanas para llenar la próxima.
    expect(functionState(30, 50, 2, true)).toBe('paused')
    // Aunque queden pocos: frenada no avisa «Últimos».
    expect(functionState(4, 50, 2, true)).toBe('paused')
    // Frenar no cambia lo que ya no se podía comprar.
    expect(functionState(0, 50, 2, true)).toBe('sold_out')
    expect(functionState(1, 50, 2, true)).toBe('sold_out')
    // Sin frenar, igual que siempre.
    expect(functionState(30, 50, 2, false)).toBe('available')
  })

  it('con «Avisar» prendido dice cuántos quedan desde antes de los últimos 10 (30/11/2026)', () => {
    expect(functionState(11, 54, 2, false, true)).toBe('last')
    expect(functionState(40, 54, 2, false, true)).toBe('last')
    // Frenada o sin lugar manda sobre «Avisar».
    expect(functionState(11, 54, 2, true, true)).toBe('paused')
    expect(functionState(1, 54, 2, false, true)).toBe('sold_out')
    // Apagado, como siempre: desde 10.
    expect(functionState(11, 54, 2, false, false)).toBe('available')
  })

  it('el umbral de «últimos» es el 20 % con techo 10 y piso 1', () => {
    expect(lastSeatsThreshold(50)).toBe(10)
    expect(lastSeatsThreshold(120)).toBe(10)
    expect(lastSeatsThreshold(20)).toBe(4)
    expect(lastSeatsThreshold(3)).toBe(1)
  })
})

describe('availabilityLabel', () => {
  it('dice lo justo', () => {
    expect(availabilityLabel({ left: 0, state: 'sold_out' })).toBe('Agotado')
    expect(availabilityLabel({ left: 1, state: 'last' })).toBe('Último lugar')
    expect(availabilityLabel({ left: 4, state: 'last' })).toBe('Últimos 4')
    expect(availabilityLabel({ left: 30, state: 'available' })).toBeNull()
  })

  it('con más de 10, el número real como «Quedan N» (el bar prendió «Avisar»)', () => {
    expect(availabilityLabel({ left: 10, state: 'last' })).toBe('Últimos 10')
    expect(availabilityLabel({ left: 11, state: 'last' })).toBe('Quedan 11')
    expect(availabilityLabel({ left: 38, state: 'last' })).toBe('Quedan 38')
  })

  it('la frenada dice «Agotado», aunque tenga lugar (pedido del 30/11/2026)', () => {
    expect(availabilityLabel({ left: 30, state: 'paused' })).toBe('Agotado')
  })
})

describe('publicFunctionView', () => {
  it('la frenada llega a la cartelera como agotada y sin lugares a la vista (30/11/2026)', () => {
    // «No quiero que diga "pronto" […] debería decir "Agotado" directamente».
    const paused = fn({ eventId: 'p', state: 'paused', left: 38 })
    expect(publicFunctionView(paused)).toEqual({ ...paused, state: 'sold_out', left: 0 })
    // El resto de la función no cambia (fecha, hora, cupo, sucursal).
    expect(publicFunctionView(paused)).toMatchObject({
      eventId: 'p',
      capacity: 50,
      date: '2026-12-01',
    })
  })

  it('las demás pasan tal cual, también la agotada de verdad y «Últimos»', () => {
    for (const f of [fn({}), fn({ state: 'last', left: 4 }), fn({ state: 'sold_out', left: 0 })]) {
      expect(publicFunctionView(f)).toBe(f)
    }
  })
})

describe('isOnSale', () => {
  it('se vende hasta la hora de inicio, en el reloj del bar', () => {
    expect(isOnSale('2026-12-01', '21:00:00', '2026-12-01 20:59')).toBe(true)
    expect(isOnSale('2026-12-01', '21:00', '2026-12-01 21:00')).toBe(false)
    expect(isOnSale('2026-12-02', '21:00', '2026-12-01 23:59')).toBe(true)
  })
})

describe('selección', () => {
  it('preselecciona la primera con lugar', () => {
    const list = [fn({ eventId: 'a', state: 'sold_out', left: 0 }), fn({ eventId: 'b' })]
    expect(firstAvailable(list)?.eventId).toBe('b')
    expect(allSoldOut(list)).toBe(false)
    expect(allSoldOut([fn({ state: 'sold_out', left: 0 })])).toBe(true)
  })

  it('la frenada no se compra ni se preselecciona', () => {
    const paused = fn({ eventId: 'a', state: 'paused', left: 40 })
    expect(isOpen(paused)).toBe(false)
    expect(isOpen(fn({ state: 'sold_out', left: 0 }))).toBe(false)
    expect(isOpen(fn({ state: 'last', left: 3 }))).toBe(true)
    expect(isOpen(fn({}))).toBe(true)
    expect(firstAvailable([paused, fn({ eventId: 'b' })])?.eventId).toBe('b')
    expect(firstAvailable([paused])).toBeNull()
    // Para la gente es una agotada más: «Se agotaron todas las fechas».
    expect(allSoldOut([paused])).toBe(true)
  })

  it('cómo viene la venta de una película, mirando todas sus fechas', () => {
    const open = fn({ eventId: 'o' })
    const paused = fn({ eventId: 'p', state: 'paused', left: 40 })
    const gone = fn({ eventId: 'g', state: 'sold_out', left: 0 })
    expect(saleStatus([])).toBe('none')
    expect(saleStatus([gone, open, paused])).toBe('open')
    // Nada para comprar: agotada, aunque a alguna le quede lugar con la venta frenada.
    expect(saleStatus([gone, paused])).toBe('sold_out')
    expect(saleStatus([paused])).toBe('sold_out')
    expect(saleStatus([gone])).toBe('sold_out')
  })

  it('no deja elegir más personas que lugares ni que el máximo por compra', () => {
    expect(maxSelectable({ left: 3 }, 10)).toBe(3)
    expect(maxSelectable({ left: 30 }, 10)).toBe(10)
    expect(maxSelectable({ left: 0 }, 10)).toBe(0)
  })
})

describe('partySizeError', () => {
  it('dice por qué no se puede comprar para esa cantidad', () => {
    expect(partySizeError(1, 2, 10)).toBe('Se reserva desde 2 personas.')
    expect(partySizeError(11, 2, 10)).toBe('Para más de 10 personas, escribinos.')
    expect(partySizeError(2, 2, 10)).toBeNull()
    expect(partySizeError(10, 2, 10)).toBeNull()
  })
})

describe('shownSeatsLeft y urgencyBannerText (contador X configurable)', () => {
  it('resta a medida que se van vendiendo y queda en un mínimo fijo de 2 mientras quede cupo real', () => {
    // Al configurar X = 8 con 21 ocupados, showLeftCap = 29.
    expect(shownSeatsLeft(33, 21, 29, 2)).toBe(8)
    // Se venden 2 lugares (ocupados pasa a 23): quedan 6 visibles.
    expect(shownSeatsLeft(31, 23, 29, 2)).toBe(6)
    // Se venden los 8 configurados (ocupados = 29, pero en el salón quedan 25 reales): queda en 2.
    expect(shownSeatsLeft(25, 29, 29, 2)).toBe(2)
    expect(shownSeatsLeft(10, 44, 29, 2)).toBe(2)
    // Sin cupo real: 0.
    expect(shownSeatsLeft(0, 54, 29, 2)).toBe(0)
  })

  it('arma el texto del botón de urgencia con el número X visible', () => {
    expect(urgencyBannerText({ left: 33, shownLeft: 8, state: 'last' })).toBe(
      '¡Quedan 8 lugares! Reservá antes que se agoten!!',
    )
    expect(urgencyBannerText({ left: 1, state: 'last' })).toBe(
      '¡Queda 1 lugar! Reservá antes que se agoten!!',
    )
    expect(urgencyBannerText({ left: 33, state: 'available' })).toBeNull()
    expect(urgencyBannerText({ left: 0, state: 'sold_out' })).toBeNull()
    expect(visibleLeft({ left: 33, shownLeft: 8 })).toBe(8)
    expect(visibleLeft({ left: 33 })).toBe(33)
  })
})
