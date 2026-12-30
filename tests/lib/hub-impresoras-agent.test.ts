// @vitest-environment node
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrintAgent } from '@/desktop/hub-impresoras/src/engine/agent'
import type { AgentConfig } from '@/desktop/hub-impresoras/src/engine/config'
import type { PrintedLog } from '@/lib/pos/print/station'
import type { KitchenItem, KitchenQueue, KitchenTicket } from '@/lib/pos/types'

/**
 * El que imprime (HUB Impresoras): lee la cocina, manda cada tique a su comandera, no repite ni saltea, y
 * si una impresora no contesta lo vuelve a intentar.
 */

const COCINA = 'st-cocina'
const PLANCHA = 'st-plancha'
const BARRA = 'st-barra'
const SINCE = Date.parse('2026-11-30T23:00:00.000Z')
const at = (minutes: number) => new Date(SINCE + minutes * 60_000).toISOString()

let serial = 0
function item(name: string, station: string): KitchenItem {
  serial += 1
  return {
    id: `i${serial}`,
    menu_item_id: `m-${name}`,
    name,
    quantity: 1,
    notes: null,
    modifiers: [],
    station_id: station,
    prep_status: 'queued',
    started_at: null,
    ready_at: null,
  }
}

function ticket(id: string, table: string, firedAt: string, items: KitchenItem[]): KitchenTicket {
  return {
    id,
    session_id: `s-${id}`,
    status: 'accepted',
    course: 1,
    fired_at: firedAt,
    ready_at: null,
    kitchen_seen_at: null,
    is_practice: false,
    table_label: table,
    area: 'Salón',
    alias: null,
    party_size: 2,
    kind: 'table',
    event: null,
    alerts: null,
    items,
  }
}

function queue(tickets: KitchenTicket[], nowMinutes = 10): KitchenQueue {
  return {
    now: at(nowMinutes),
    branch: { id: 'b1', name: 'Cerro', color: '#14532d' },
    settings: null,
    stations: [
      { id: COCINA, name: 'Cocina', color: '#b45309', kind: 'food' },
      { id: PLANCHA, name: 'Plancha', color: '#0e7490', kind: 'food' },
      { id: BARRA, name: 'Barra', color: '#6d28d9', kind: 'drink' },
    ],
    tickets,
  }
}

const CONFIG: AgentConfig = {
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
  printers: [
    {
      id: 'cocina',
      name: 'Cocina + Plancha',
      host: '10.0.0.1',
      port: 9100,
      stations: [COCINA, PLANCHA],
      split: true,
      copies: 1,
      paper: 80,
      since: SINCE,
    },
    {
      id: 'barra',
      name: 'Barra',
      host: '10.0.0.2',
      port: 9100,
      stations: [BARRA],
      split: false,
      copies: 1,
      paper: 80,
      since: SINCE,
    },
  ],
  billPrinterId: null,
  stations: [],
}

type Sent = { host: string; bytes: Uint8Array }

function harness(initial: KitchenTicket[]) {
  let tickets = initial
  const sent: Sent[] = []
  const down = new Set<string>()
  let printed: Record<string, PrintedLog> = {}
  const supabase = {
    rpc: async (fn: string) =>
      fn === 'pos_kitchen_queue'
        ? { data: queue(tickets), error: null }
        : { data: { items: [] }, error: null },
  } as unknown as SupabaseClient
  const agent = new PrintAgent(CONFIG, {
    supabase,
    appUrl: 'https://example.test',
    realtime: false,
    noPause: true,
    printed: {
      load: () => printed,
      save: (all) => {
        printed = structuredClone(all)
      },
    },
    probe: async (host) => !down.has(host),
    transmit: async (host, _port, bytes) => {
      if (down.has(host)) throw Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
      sent.push({ host, bytes })
    },
  })
  return {
    agent,
    sent,
    down,
    printed: () => printed,
    setTickets: (next: KitchenTicket[]) => {
      tickets = next
    },
  }
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')

let running: PrintAgent | null = null
afterEach(async () => {
  await running?.stop()
  running = null
})

describe('lo que entra a la cocina, a su comandera', () => {
  it('parte la comanda por estación, manda la bebida a la barra y no repite', async () => {
    const h = harness([
      ticket('t1', '12', at(2), [
        item('Lomito', PLANCHA),
        item('Ensalada', COCINA),
        item('Cerveza', BARRA),
      ]),
      // Salió antes de que se configurara: no se imprime.
      ticket('t0', '3', at(-5), [item('Milanesa', COCINA)]),
    ])
    running = h.agent
    await h.agent.start()
    await expect.poll(() => h.sent.length).toBe(3)
    const cocina = h.sent
      .filter((entry) => entry.host === '10.0.0.1')
      .map((entry) => text(entry.bytes))
    const barra = h.sent
      .filter((entry) => entry.host === '10.0.0.2')
      .map((entry) => text(entry.bytes))
    expect(cocina).toHaveLength(2)
    expect(cocina.some((bytes) => bytes.includes('LOMITO') && !bytes.includes('ENSALADA'))).toBe(
      true,
    )
    expect(cocina.some((bytes) => bytes.includes('ENSALADA') && !bytes.includes('LOMITO'))).toBe(
      true,
    )
    expect(barra).toHaveLength(1)
    expect(barra[0]).toContain('CERVEZA')
    expect(Object.keys(h.printed().cocina ?? {}).sort()).toEqual([`t1:${COCINA}`, `t1:${PLANCHA}`])
    expect(Object.keys(h.printed().barra ?? {})).toEqual(['t1'])

    await h.agent.read()
    await h.agent.read()
    expect(h.sent).toHaveLength(3)

    const snapshot = h.agent.snapshot()
    expect(snapshot.todayCount).toBe(3)
    expect(snapshot.recent.filter((record) => record.status === 'ok')).toHaveLength(3)
    expect(snapshot.printers.every((printer) => printer.state === 'ready')).toBe(true)
  })

  it('si la impresora no contesta, no lo da por impreso y lo manda cuando vuelve', async () => {
    const h = harness([])
    running = h.agent
    h.down.add('10.0.0.2')
    await h.agent.start()
    h.setTickets([ticket('t2', '7', at(3), [item('Fernet', BARRA)])])
    await h.agent.read()
    await expect
      .poll(() => h.agent.snapshot().printers.find((printer) => printer.id === 'barra')?.state)
      .toBe('error')
    expect(h.sent).toHaveLength(0)
    expect(h.printed().barra?.t2).toBeUndefined()
    const failed = h.agent.snapshot().recent.find((record) => record.title === 'Mesa 7')
    expect(failed).toMatchObject({ status: 'error', error: 'rechazó la conexión' })

    h.down.delete('10.0.0.2')
    await h.agent.read()
    await expect.poll(() => h.sent.length).toBe(1)
    expect(text(h.sent[0]?.bytes ?? new Uint8Array())).toContain('FERNET')
    expect(h.printed().barra?.t2).toBeTypeOf('number')
    const done = h.agent.snapshot().recent.find((record) => record.title === 'Mesa 7')
    expect(done).toMatchObject({ status: 'ok', error: null })
  })

  it('la cuenta que llega por el canal sale por la de la barra; si no contesta, se queda esperando', async () => {
    const h = harness([])
    running = h.agent
    await h.agent.start()
    await h.agent.read()
    const bill = {
      id: 'cuenta-1',
      kind: 'bill',
      doc: { title: 'Cuenta Mesa 4', lines: [{ kind: 'text', text: 'TOTAL $ 12.500' }] },
    }
    h.down.add('10.0.0.2')
    ;(h.agent as unknown as { onPrint: (raw: unknown) => void }).onPrint(bill)
    await expect
      .poll(() => h.agent.snapshot().printers.find((printer) => printer.id === 'barra')?.queue)
      .toBe(1)
    // El mismo aviso dos veces no imprime dos cuentas.
    ;(h.agent as unknown as { onPrint: (raw: unknown) => void }).onPrint(bill)
    expect(h.agent.snapshot().printers.find((printer) => printer.id === 'barra')?.queue).toBe(1)
  })

  it('reimprimir saca la misma comanda marcada «Reimpresión»', async () => {
    const h = harness([ticket('t3', '9', at(4), [item('Pizza', COCINA)])])
    running = h.agent
    await h.agent.start()
    await expect.poll(() => h.sent.length).toBe(1)
    const record = h.agent.snapshot().recent[0]
    if (!record) throw new Error('sin tique')
    expect(text(h.sent[0]?.bytes ?? new Uint8Array())).not.toContain('REIMPRESI')
    await h.agent.reprint(record.id)
    expect(h.sent).toHaveLength(2)
    expect(text(h.sent[1]?.bytes ?? new Uint8Array()).toUpperCase()).toContain('REIMPRESI')
    // Lo que se ve en la ventana es el original.
    const preview = h.agent.ticketDocs(record.id)
    expect(JSON.stringify(preview?.docs)).not.toContain('Reimpresión')
  })

  it('cambiar qué imprime una comandera no saca de golpe lo viejo', async () => {
    const h = harness([ticket('t4', '2', at(1), [item('Vino', BARRA)])])
    running = h.agent
    await h.agent.start()
    await expect.poll(() => h.sent.length).toBe(1)
    const later = SINCE + 20 * 60_000
    h.agent.setConfig({
      ...CONFIG,
      printers: CONFIG.printers.map((printer) =>
        printer.id === 'cocina'
          ? { ...printer, stations: [COCINA, PLANCHA, BARRA], since: later }
          : printer,
      ),
    })
    await h.agent.read()
    expect(h.sent).toHaveLength(1)
  })
})

/**
 * El aviso en vivo: por ahí llegan las cuentas. Desde el 30/12/2026 el programa arranca aunque todavía no
 * haya internet, así que unirse puede fallar, tardar o llegar tarde.
 */
describe('el aviso en vivo cuando la compu prende antes que internet', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(async () => {
    await running?.stop()
    running = null
    vi.useRealTimers()
  })

  type Join = (status: string) => void

  /** Un canal de mentira: anota con qué sesión se unió cada vez y deja decidir cómo le va. */
  function live(getSession: () => Promise<{ data: { session: { access_token: string } | null } }>) {
    const joins: { token: string | null; answer: Join }[] = []
    let token: string | null = null
    const supabase = {
      rpc: async (fn: string) =>
        fn === 'pos_kitchen_queue'
          ? { data: queue([]), error: null }
          : { data: { items: [] }, error: null },
      auth: { getSession },
      realtime: {
        setAuth: async (next: string) => {
          token = next
        },
      },
      channel: () => {
        const channel = {
          on: () => channel,
          subscribe: (answer: Join) => {
            joins.push({ token, answer })
            return channel
          },
        }
        return channel
      },
      removeChannel: async () => 'ok',
    } as unknown as SupabaseClient
    const agent = new PrintAgent(CONFIG, {
      supabase,
      appUrl: 'https://example.test',
      noPause: true,
      printed: { load: () => ({}), save: () => undefined },
      probe: async () => true,
      transmit: async () => undefined,
    })
    running = agent
    return { agent, joins }
  }

  it('se une con la sesión renovada, no con la que no había al prender', async () => {
    let session: { access_token: string } | null = null
    const h = live(async () => ({ data: { session } }))
    await h.agent.start()
    expect(h.joins.map((join) => join.token)).toEqual([null])
    h.joins[0]?.answer('TIMED_OUT')
    session = { access_token: 'renovada' }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(h.joins.map((join) => join.token)).toEqual([null, 'renovada'])
    h.joins[1]?.answer('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.agent.snapshot().connection).toBe('live')
  })

  it('si unirse falla, no se rinde: sin canal no saldría ninguna cuenta', async () => {
    let tries = 0
    const h = live(async () => {
      tries += 1
      if (tries === 1) throw new Error('fetch failed')
      return { data: { session: { access_token: 'buena' } } }
    })
    await h.agent.start()
    expect(h.joins).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(h.joins.map((join) => join.token)).toEqual(['buena'])
  })

  it('si se cambia de cuenta mientras espera internet, no deja un canal que imprima de más', async () => {
    let arrive: () => void = () => undefined
    const h = live(
      () =>
        new Promise((resolve) => {
          arrive = () => resolve({ data: { session: { access_token: 'tarde' } } })
        }),
    )
    const started = h.agent.start()
    await h.agent.stop()
    arrive()
    await started
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.joins).toHaveLength(0)
  })

  it('dos pedidos de unirse a la vez son uno solo', async () => {
    let arrive: () => void = () => undefined
    const h = live(
      () =>
        new Promise((resolve) => {
          arrive = () => resolve({ data: { session: { access_token: 'una' } } })
        }),
    )
    const started = h.agent.start()
    h.agent.poke()
    arrive()
    await started
    await vi.advanceTimersByTimeAsync(0)
    expect(h.joins).toHaveLength(1)
  })
})
