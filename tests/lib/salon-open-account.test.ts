import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountTarget } from '@/lib/salon/open-account-target'

vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))

const TABLES = [
  { id: 't60', label: '60' },
  { id: 't65', label: '65' },
]

describe('a qué mesa pasa la cuenta abierta', () => {
  it('a la que dice la reserva', () => {
    expect(accountTarget('65', '60', TABLES)?.id).toBe('t65')
  })
  it('se queda si la reserva la sigue nombrando (juntaron mesas)', () => {
    expect(accountTarget('60+65', '60', TABLES)).toBeNull()
    expect(accountTarget(' 60 ', '60', TABLES)).toBeNull()
  })
  it('se queda si no es una mesa del plano', () => {
    expect(accountTarget('Barra', '60', TABLES)).toBeNull()
  })
  it('con varias, a la primera que exista', () => {
    expect(accountTarget('99+65', '60', TABLES)?.id).toBe('t65')
  })
})

/** Una base de mentira: contesta por tabla y anota lo que se le pide. */
function fakeDb(rows: Record<string, unknown>, rpcError: Record<string, unknown> = {}) {
  const calls: { rpc: [string, unknown][]; updates: unknown[] } = { rpc: [], updates: [] }
  const from = (table: string) => {
    const reply = { data: rows[table] ?? null, error: null }
    const chain: Record<string, unknown> = {
      maybeSingle: async () => reply,
      // biome-ignore lint/suspicious/noThenProperty: imita la consulta de supabase, que se espera directo
      then: (done: (value: unknown) => unknown) => Promise.resolve(reply).then(done),
    }
    for (const method of ['select', 'eq', 'limit']) chain[method] = () => chain
    chain.update = (patch: unknown) => {
      calls.updates.push(patch)
      return chain
    }
    return chain
  }
  const rpc = async (fn: string, args: unknown) => {
    calls.rpc.push([fn, args])
    return { data: null, error: rpcError[fn] ?? null }
  }
  return { db: { from, rpc }, calls }
}

const WHO = { tenantId: 't', userId: 'u' }
const OPEN = {
  table_sessions: {
    id: 's',
    branch_id: 'b',
    physical_table_id: 't60',
    physical_tables: { label: '60' },
  },
  floor_plan_elements: TABLES.map((t) => ({ physical_tables: { ...t, active: true } })),
}

describe('cambiar la mesa de una reserva', () => {
  beforeEach(() => vi.resetModules())

  it('pasa la cuenta abierta a la mesa nueva', async () => {
    const { moveOpenAccount } = await import('@/lib/salon/open-account')
    const { db, calls } = fakeDb(OPEN)
    expect(await moveOpenAccount(db, WHO, 'r', '65')).toEqual({ ok: true })
    expect(calls.rpc).toEqual([['pos_move_table', { p_session_id: 's', p_table_id: 't65' }]])
  })

  it('si la mesa nueva tiene otra cuenta, lo dice y no guarda', async () => {
    const { moveOpenAccount } = await import('@/lib/salon/open-account')
    const { db } = fakeDb(OPEN, { pos_move_table: { message: 'table_busy' } })
    const result = await moveOpenAccount(db, WHO, 'r', '65')
    expect(result).toMatchObject({ ok: false })
    expect(result).toHaveProperty('message', expect.stringContaining('La 65 tiene otra cuenta'))
  })

  it('sin cuenta abierta no toca nada', async () => {
    const { moveOpenAccount } = await import('@/lib/salon/open-account')
    const { db, calls } = fakeDb({})
    expect(await moveOpenAccount(db, WHO, 'r', '65')).toEqual({ ok: true })
    expect(calls.rpc).toEqual([])
  })
})

describe('liberar una mesa abierta por error', () => {
  const OPENED = '2026-12-05T00:14:51.123456+00:00'
  const release = async (reservation: Record<string, unknown>) => {
    const { restoreReleasedReservation } = await import('@/lib/salon/open-account')
    const { db, calls } = fakeDb({ salon_reservations: reservation })
    await restoreReleasedReservation(db, 't', { reservation_id: 'r', opened_at: OPENED })
    return calls
  }
  const steps = (calls: { rpc: [string, unknown][] }) =>
    calls.rpc.map(([, args]) => (args as { p_to: string }).p_to)

  it('si abrirla fue lo que la marcó llegada, vuelve a «por llegar» sin mesa', async () => {
    const calls = await release({ status: 'seated', arrived_at: OPENED, seated_at: OPENED })
    expect(steps(calls)).toEqual(['arrived', 'pending'])
    expect(calls.updates).toEqual([
      expect.objectContaining({ table_label: null, arrived_at: null }),
    ])
  })

  it('si ya la habían recibido en la puerta, sigue en «Llegó» con su mesa', async () => {
    const calls = await release({
      status: 'seated',
      arrived_at: '2026-12-05T00:06:45.000000+00:00',
      seated_at: OPENED,
    })
    expect(steps(calls)).toEqual(['arrived'])
    expect(calls.updates).toEqual([{ seated_at: null, seated_by: null }])
  })

  it('si la sentó otra cuenta, o ya la cerraron, no la toca', async () => {
    expect((await release({ status: 'seated', arrived_at: null, seated_at: 'otra' })).rpc).toEqual(
      [],
    )
    expect(
      (await release({ status: 'closed', arrived_at: OPENED, seated_at: OPENED })).rpc,
    ).toEqual([])
  })
})
