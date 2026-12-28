/**
 * El cierre de caja por la comandera de la red (`sendCloseToComandera`, docs/features/impresoras-wifi.md).
 * Lo que se fija: pide el permiso de la caja; el navegador dice solo qué turno y el papel lo arma el servidor con lo
 * que dice la base; lleva lo cobrado por cada medio (28/12/2026) y lo contado, y por ese canal, que escucha todo el
 * salón, no va nunca cuánto tenía que haber, la diferencia ni el resto del resumen; quien no es socio imprime solo el
 * turno que cerró; y si el canal no responde, lo dice (la pantalla usa la impresora de la compu).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  TENANT: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  USER: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  BRANCH: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  SHIFT: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  role: 'cashier' as string,
  pos: true,
  row: null as Record<string, unknown> | null,
  registers: [] as Array<{ id: string; name: string }>,
  partner: false,
  filters: [] as Array<[string, unknown]>,
  sent: [] as Array<{ branch: string; doc: { title: string; lines: unknown[] } }>,
  channel: 'ok' as 'ok' | 'refused' | 'down',
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          if (table === 'pos_shifts') state.filters.push([column, value])
          return query
        },
        maybeSingle: async () => ({
          data: table === 'branches' ? { name: 'Cerro' } : state.row,
          error: null,
        }),
        // La lista de cajas se lee sin `maybeSingle`.
        // biome-ignore lint/suspicious/noThenProperty: la consulta de supabase-js se espera así
        then: (done: (value: unknown) => unknown) => done({ data: state.registers, error: null }),
      }
      return query
    },
  }),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }))
vi.mock('@/lib/platform/features', async (actual) => ({
  ...(await actual<typeof import('@/lib/platform/features')>()),
  isFeatureEnabled: () => state.pos,
}))
vi.mock('@/lib/pos/print/broadcast', () => ({
  sendDocToComandera: async (branch: string, doc: { title: string; lines: unknown[] }) => {
    if (state.channel === 'down') throw new Error('sin red')
    if (state.channel === 'refused') return false
    state.sent.push({ branch, doc })
    return true
  },
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: {
      id: state.TENANT,
      name: 'HUB!',
      slug: 'hub',
      timezone: 'America/Argentina/Cordoba',
    },
    role: state.role,
    permissions: factoryPermissions(state.role),
    user: { id: state.USER },
    accounting: { enabled: true, setUp: true, read: state.partner, full: state.partner },
  })),
}))

import { sendCloseToComandera } from '@/lib/pos/cash/actions'
import { factoryPermissions } from './_permissions'

/** El turno como está en la base, con los números que no pueden viajar. */
const CLOSED = {
  id: state.SHIFT,
  branch_id: state.BRANCH,
  register_id: 'caja-1',
  service_day: '2026-12-03',
  label: 'Noche',
  is_practice: false,
  closed_at: '2026-12-04T04:30:00.000Z',
  closed_by: state.USER,
  closed_by_name: 'Caro',
  counted_cash_cents: 6_450_000,
  leave_float_cents: 4_000_000,
  closing_note: null,
  expected_cash_cents: 98_765_400,
  difference_cents: -92_315_400,
  summary: {
    by_method: [
      method('cash', 11, 35_290_000),
      method('qr', 21, 64_130_000),
      method('credit', 2, 4_950_000, 450_000),
    ],
    payments_count: 34,
    sales_cents: 103_920_000,
    surcharge_cents: 450_000,
    tip_cents: 0,
    collected_cents: 104_370_000,
    expected_cash_cents: 98_765_400,
    difference_cents: -92_315_400,
    consumption_cents: 123_456_700,
    per_person_cents: 1_633_200,
    invoiced_cents: 71_717_100,
  },
}

/** Un medio como lo guarda la base: lo consumido, el recargo y todo lo que entró por ahí. */
function method(name: string, count: number, total: number, surcharge = 0) {
  return {
    method: name,
    count,
    amount_cents: total - surcharge,
    surcharge_cents: surcharge,
    tip_cents: 0,
    total_cents: total,
  }
}

const printed = () =>
  JSON.stringify(state.sent[0]?.doc ?? null).replaceAll(String.fromCharCode(160), ' ')

beforeEach(() => {
  state.role = 'cashier'
  state.pos = true
  state.row = { ...CLOSED }
  state.registers = [{ id: 'caja-1', name: 'Caja' }]
  state.partner = false
  state.filters = []
  state.sent = []
  state.channel = 'ok'
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('el cierre de caja por la comandera de la red', () => {
  it('quien atiende la caja lo manda, y sale por la sucursal del turno', async () => {
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({ ok: true })
    expect(state.sent).toHaveLength(1)
    expect(state.sent[0]?.branch).toBe(state.BRANCH)
    expect(state.sent[0]?.doc.title).toBe('Cierre de caja')
    expect(printed()).toContain('Cerro, noche')
    expect(printed()).toContain('Cerró Caro')
    expect(printed()).toContain('64.500')
    expect(printed()).toContain('24.500')
    // El turno se busca en el bar de quien llama, y tiene que estar cerrado.
    expect(state.filters).toEqual([
      ['id', state.SHIFT],
      ['tenant_id', state.TENANT],
      ['status', 'closed'],
    ])
  })

  it('quien no atiende la caja no puede: no sale nada', async () => {
    for (const role of ['waiter', 'kitchen', 'host', 'editor', 'accountant']) {
      state.role = role
      const result = await sendCloseToComandera('hub', state.SHIFT)
      expect(result).toMatchObject({ ok: false, code: 'forbidden' })
    }
    expect(state.sent).toEqual([])
  })

  it('un turno que no es del bar (o sigue abierto) no se imprime', async () => {
    state.row = null
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toMatchObject({
      ok: false,
      code: 'not_found',
    })
    await expect(sendCloseToComandera('hub', 'no-es-un-id')).resolves.toMatchObject({
      ok: false,
      code: 'invalid',
    })
    expect(state.sent).toEqual([])
  })

  // 28/12/2026, los socios: «debe mostrar cobros en distintos medios de pago (actualmente muestra el conteo)».
  it('lleva lo cobrado por cada medio, también cuando lo cierra quien no es socio', async () => {
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({ ok: true })
    const rows = (state.sent[0]?.doc.lines ?? []) as Array<{ left?: string; right?: string }>
    const right = (left: string) => rows.find((entry) => entry.left === left)?.right
    expect(right('Efectivo · 11 cobros')).toBe('$ 352.900')
    expect(right('QR · 21 cobros')).toBe('$ 641.300')
    expect(right('Crédito · 2 cobros')).toBe('$ 49.500')
    expect(right('Total cobrado')).toBe('$ 1.043.700')
    expect(printed()).toContain('Incluye $ 4.500 de recargo de crédito.')
  })

  it('un turno viejo, sin los medios guardados, sale igual con lo que se contó', async () => {
    for (const summary of [null, {}]) {
      state.sent = []
      state.row = { ...CLOSED, summary }
      await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({ ok: true })
      expect(printed()).toContain('64.500')
      expect(printed()).not.toContain('Cobros por medio de pago')
    }
  })

  it('no viaja lo esperado, la diferencia ni el resto del resumen, tampoco si lo pide un socio', async () => {
    state.role = 'owner'
    state.partner = true
    // Un socio imprime el de cualquiera.
    state.row = { ...CLOSED, closed_by: 'otra-persona' }
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({ ok: true })
    expect(printed()).toContain('64.500')
    for (const secret of [
      '987.654',
      '923.154',
      '1.234.567',
      '16.332',
      '717.171',
      'Arqueo',
      'Tenía que haber',
      'factura',
    ]) {
      expect(printed(), secret).not.toContain(secret)
    }
  })

  it('la nota del cierre tampoco viaja: es para los socios, y cuenta qué pasó con la diferencia', async () => {
    state.row = { ...CLOSED, closing_note: 'Faltan 923.154, los tiene Luciano' }
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({ ok: true })
    expect(printed()).toContain('64.500')
    expect(printed()).not.toContain('Faltan')
    expect(printed()).not.toContain('Nota')
  })

  it('quien cierra a ciegas no imprime el turno de otra persona: ahí dice cuánto quedó', async () => {
    state.row = { ...CLOSED, closed_by: 'otra-persona' }
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toMatchObject({
      ok: false,
      code: 'forbidden',
    })
    expect(state.sent).toEqual([])
  })

  it('con más de una caja, dice cuál', async () => {
    state.registers = [
      { id: 'caja-1', name: 'Caja barra' },
      { id: 'caja-2', name: 'Caja patio' },
    ]
    await sendCloseToComandera('hub', state.SHIFT)
    expect(printed()).toContain('Cerro, caja barra, noche')
  })

  it('si el canal no responde lo dice, para que la pantalla use la impresora de la compu', async () => {
    for (const channel of ['refused', 'down'] as const) {
      state.channel = channel
      await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toEqual({
        ok: false,
        message: 'No pude mandar el cierre a la comandera.',
        code: 'unavailable',
      })
    }
  })

  it('con el punto de venta apagado no hay caja que imprimir', async () => {
    state.pos = false
    await expect(sendCloseToComandera('hub', state.SHIFT)).resolves.toMatchObject({
      ok: false,
      code: 'disabled',
    })
    expect(state.sent).toEqual([])
  })
})
