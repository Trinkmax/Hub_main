// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  type AgentConfig,
  billPrinterOf,
  parseConfig,
  removePrinter,
  sameStations,
  serviceDayStart,
  stationsLabel,
  upsertPrinter,
} from '@/desktop/hub-impresoras/src/engine/config'

/**
 * La configuración de HUB Impresoras (la app de Windows): qué comanderas hay y qué imprime cada una.
 */

const COCINA = 'st-cocina'
const PLANCHA = 'st-plancha'
const BARRA = 'st-barra'
const NOW = Date.parse('2026-11-30T23:00:00.000Z') // 20:00 en Córdoba

function config(over: Partial<AgentConfig> = {}): AgentConfig {
  return {
    version: 2,
    tenant: {
      id: 't1',
      slug: 'hub',
      name: 'HUB',
      logoUrl: null,
      timeZone: 'America/Argentina/Cordoba',
    },
    branch: { id: 'b1', name: 'Cerro' },
    codepage: 'cp850',
    printers: [],
    billPrinterId: null,
    stations: [
      { id: COCINA, name: 'Cocina', color: '#b45309', kind: 'food', icon: 'chef' },
      { id: PLANCHA, name: 'Plancha', color: '#0e7490', kind: 'food', icon: 'burger' },
      { id: BARRA, name: 'Barra', color: '#6d28d9', kind: 'drink', icon: 'cocktail' },
    ],
    ...over,
  }
}

describe('agregar y cambiar comanderas', () => {
  it('una nueva toma el nombre de lo que imprime y empieza desde ahora', () => {
    const result = upsertPrinter(
      config(),
      { host: '192.168.0.50', stations: [COCINA, PLANCHA], split: true },
      NOW,
    )
    if (!result.ok) throw new Error(result.message)
    const [printer] = result.config.printers
    expect(printer).toMatchObject({
      name: 'Cocina + Plancha',
      host: '192.168.0.50',
      port: 9100,
      stations: [COCINA, PLANCHA],
      split: true,
      copies: 1,
      paper: 80,
      since: NOW,
    })
    expect(result.id).toBe(printer?.id)
  })

  it('con una sola estación no hay «un tique por estación»', () => {
    const result = upsertPrinter(
      config(),
      { host: '10.0.0.9', stations: [BARRA], split: true },
      NOW,
    )
    expect(result.ok && result.config.printers[0]?.split).toBe(false)
  })

  it('cambiar qué imprime arranca de nuevo desde ahora; cambiar la IP, no', () => {
    const first = upsertPrinter(config(), { host: '192.168.0.50', stations: [COCINA] }, NOW)
    if (!first.ok) throw new Error(first.message)
    const later = NOW + 3_600_000
    const moved = upsertPrinter(
      first.config,
      { id: first.id, name: 'Cocina', host: '192.168.0.77', stations: [COCINA] },
      later,
    )
    if (!moved.ok) throw new Error(moved.message)
    expect(moved.config.printers[0]).toMatchObject({ host: '192.168.0.77', since: NOW })

    const more = upsertPrinter(
      moved.config,
      { id: first.id, name: '', host: '192.168.0.77', stations: [COCINA, PLANCHA] },
      later,
    )
    if (!more.ok) throw new Error(more.message)
    expect(more.config.printers[0]).toMatchObject({ since: later, name: 'Cocina + Plancha' })
    expect(more.config.printers).toHaveLength(1)
  })

  it('no deja la misma impresora dos veces ni una sin estaciones', () => {
    const first = upsertPrinter(config(), { host: '192.168.0.50', stations: [COCINA] }, NOW)
    if (!first.ok) throw new Error(first.message)
    const again = upsertPrinter(first.config, { host: '192.168.0.50', stations: [BARRA] }, NOW)
    expect(again).toEqual({ ok: false, message: 'Esa impresora ya está agregada como «Cocina».' })
    const otherPort = upsertPrinter(
      first.config,
      { host: '192.168.0.50', port: 9101, stations: [BARRA] },
      NOW,
    )
    expect(otherPort.ok).toBe(true)
    const none = upsertPrinter(config(), { host: '192.168.0.51', stations: [] }, NOW)
    expect(none).toEqual({ ok: false, message: 'Elegí qué imprime' })
    const bad = upsertPrinter(config(), { host: 'http://x', stations: [COCINA] }, NOW)
    expect(bad.ok).toBe(false)
  })

  it('una comandera que ya no está no se puede cambiar', () => {
    const result = upsertPrinter(config(), { id: 'nada', host: '1.2.3.4', stations: [COCINA] }, NOW)
    expect(result).toEqual({ ok: false, message: 'Esa comandera ya no está.' })
  })
})

describe('la comandera de las cuentas', () => {
  const withPrinters = (): AgentConfig => {
    let current = config()
    for (const [host, stations, name] of [
      ['10.0.0.1', [COCINA], ''],
      ['10.0.0.2', [BARRA], ''],
      ['10.0.0.3', [PLANCHA], 'Barra de afuera'],
    ] as const) {
      const result = upsertPrinter(current, { host, stations: [...stations], name }, NOW)
      if (!result.ok) throw new Error(result.message)
      current = result.config
    }
    return current
  }

  it('la elegida; si no, la de bebida; si no, la que se llama Barra; si no, la primera', () => {
    const current = withPrinters()
    const [cocina, barra, afuera] = current.printers
    expect(billPrinterOf(current, new Set([BARRA]))?.id).toBe(barra?.id)
    expect(
      billPrinterOf({ ...current, billPrinterId: cocina?.id ?? null }, new Set([BARRA]))?.id,
    ).toBe(cocina?.id)
    expect(billPrinterOf(current, new Set())?.id).toBe(barra?.id)
    const noBarra = { ...current, printers: current.printers.filter((p) => p.id !== barra?.id) }
    expect(billPrinterOf(noBarra, new Set())?.id).toBe(afuera?.id)
    expect(billPrinterOf({ printers: [], billPrinterId: null }, new Set())).toBeNull()
  })

  it('sacar la elegida devuelve las cuentas a la de la barra', () => {
    const current = withPrinters()
    const cocina = current.printers[0]
    const chosen = { ...current, billPrinterId: cocina?.id ?? null }
    const after = removePrinter(chosen, cocina?.id ?? '')
    expect(after.billPrinterId).toBeNull()
    expect(after.printers).toHaveLength(2)
  })
})

describe('lo guardado y lo de todos los días', () => {
  it('un archivo roto o de otra versión no sirve', () => {
    expect(parseConfig(null)).toBeNull()
    expect(parseConfig({ version: 1 })).toBeNull()
    expect(parseConfig({ ...config(), printers: [{ id: 'x' }] })).toBeNull()
    expect(parseConfig(config())).toEqual(config())
  })

  it('«hoy» empieza a las 5 de la mañana del bar', () => {
    const tz = 'America/Argentina/Cordoba'
    // 30/11 20:00 en Córdoba → desde el 30/11 a las 5:00 (08:00 UTC).
    expect(new Date(serviceDayStart(NOW, tz)).toISOString()).toBe('2026-11-30T08:00:00.000Z')
    // 1/12 a las 3 de la mañana → sigue siendo la noche del 30/11.
    const late = Date.parse('2026-12-01T06:00:00.000Z')
    expect(new Date(serviceDayStart(late, tz)).toISOString()).toBe('2026-11-30T08:00:00.000Z')
    const morning = Date.parse('2026-12-01T09:30:00.000Z')
    expect(new Date(serviceDayStart(morning, tz)).toISOString()).toBe('2026-12-01T08:00:00.000Z')
  })

  it('el nombre de lo que imprime, con las estaciones de ahora', () => {
    const { stations } = config()
    expect(stationsLabel(stations, [PLANCHA, COCINA, 'borrada'])).toBe('Plancha + Cocina')
    expect(sameStations(stations, [...stations])).toBe(true)
    const [first, ...rest] = stations
    if (!first) throw new Error('sin estaciones')
    expect(sameStations(stations, [{ ...first, name: 'Cocina 2' }, ...rest])).toBe(false)
  })
})
