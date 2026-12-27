import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Ventas por sucursal (entrega 2 de «Administración por sucursal»): con una sucursal elegida se ve y se carga lo
 * suyo; mirando «Todas» se suma y lo que se carga pide la sucursal. Acá se cuida lo que no se ve armado:
 *
 * - La caja en efectivo del cierre del día: el de otra sucursal entra a la caja en efectivo de ESA sucursal (el
 *   motor, la vista previa y su hash dicen lo mismo); sin caja en efectivo, el efectivo no se carga.
 * - `closes_due`: una sucursal debe cierres desde que abrió o desde su primer cierre; en «Todas», un día con el
 *   cierre de una sucursal y sin el de la otra debe uno.
 * - Lo que se lee con `p_branch_id` y lo que se guarda en la sucursal que mandó la pantalla.
 */

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
  tables: [] as Array<{ table: string; calls: Array<[string, unknown[]]> }>,
  rows: {} as Record<string, unknown[]>,
  authorize: vi.fn(),
}))
const branchScope = vi.hoisted(() => ({
  value: {
    branches: [] as Array<{ id: string }>,
    current: null as { id: string } | null,
  },
}))

/** Un `from()` de PostgREST que anota cada filtro y devuelve las filas del test. */
function fakeQuery(table: string) {
  const entry = { table, calls: [] as Array<[string, unknown[]]> }
  db.tables.push(entry)
  const builder: Record<string, unknown> = {}
  for (const name of ['select', 'eq', 'neq', 'gte', 'lte', 'in', 'not', 'order', 'limit']) {
    builder[name] = (...args: unknown[]) => {
      entry.calls.push([name, args])
      return builder
    }
  }
  // biome-ignore lint/suspicious/noThenProperty: imita la promesa de PostgREST (`await query`)
  builder.then = (resolve: (value: unknown) => unknown) =>
    resolve({ data: db.rows[table] ?? [], error: null })
  return builder
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc: db.rpc, from: (table: string) => fakeQuery(table) }),
}))
vi.mock('@/lib/accounting/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/accounting/access')>()),
  authorizeAccounting: db.authorize,
}))
vi.mock('@/lib/branches/scope', () => ({ getBranchScope: async () => branchScope.value }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))

import {
  closesStartNote,
  missingClosesHint,
  nextCloseDay,
  openNight,
  rowAction,
  ventasBranchFilter,
  ventasBranchOf,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/_lib/planilla'
import {
  closeBranchOf,
  closeDayHref,
  closeMissingDays,
  noCashBoxText,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/cierre/_lib/close-branch'
import { saveDailyCash, saveSalesTargets } from '@/lib/accounting/actions/projection'
import { closeCashBox, writeBranchOf } from '@/lib/accounting/branch'
import { accErrorMessage } from '@/lib/accounting/errors'
import { monthDays } from '@/lib/accounting/home'
import { buildSalesClose } from '@/lib/accounting/posting/sales-close'
import {
  buildProjection,
  missingCloseDays,
  missingCloses,
  type ProjectionSourceDay,
} from '@/lib/accounting/projection'
import { getNetByMethod, getSalesSummary } from '@/lib/accounting/queries/books'
import { getSalesRangeDefaults } from '@/lib/accounting/queries/forms'
import {
  getPosCloseDay,
  getSalesProjection,
  getSalesProjectionByBranch,
  groupCashCounts,
  listDailyCashCounts,
  listDayEvents,
  listSalesTargets,
  parseCloseDeposit,
  sumTargetsByDay,
  withCloseDeposits,
} from '@/lib/accounting/queries/projection'
import type { AccountRef, PostingContext, TreasuryRef } from '@/lib/accounting/types'
import type { BranchRef, BranchScope } from '@/lib/branches/types'
import { eachIsoDay } from '@/lib/dates'
import { prepare, salesCloseInput } from './accounting-fixtures'

const TENANT = '00000000-0000-4000-8000-00000000000a'
const SLUG = 'hub'
const AC = '6011ae59-1a30-4119-a45b-4152b1ba10ed'
const CERRO = '6380c468-cf88-495c-a0f3-85e42279a355'
const OTHER = '00000000-0000-4000-8000-0000000000ff'

beforeEach(() => {
  db.authorize.mockResolvedValue({ ok: true, tenantId: TENANT, userId: 'u1', slug: SLUG })
})

afterEach(() => {
  db.rpc.mockReset()
  db.authorize.mockReset()
  db.tables = []
  db.rows = {}
  branchScope.value = { branches: [], current: null }
})

// ─── Las piezas puras ────────────────────────────────────────────────────────

/** Una sucursal con lo mínimo (las pruebas solo miran el id). */
function ref(id: string): BranchRef {
  return {
    id,
    name: id,
    shortName: null,
    slug: id,
    color: '#000000',
    address: null,
    position: 0,
    isDefault: id === AC,
    openedOn: null,
    seatCapacity: null,
  }
}

describe('la sucursal de lo que se guarda (writeBranchOf)', () => {
  const both = { branches: [ref(AC), ref(CERRO)] }

  it('la que mandó la pantalla, si la persona la ve; si no, el mensaje de siempre', () => {
    expect(writeBranchOf({ ...both, current: null }, CERRO)).toEqual({ ok: true, branchId: CERRO })
    expect(writeBranchOf({ ...both, current: ref(AC) }, OTHER)).toEqual({
      ok: false,
      message: 'Esa sucursal no es tuya. Elegí otra.',
    })
  })

  it('sin pedido, la que se mira; mirando «Todas» sin elegir (Tex), ninguna: la base pone la principal', () => {
    expect(writeBranchOf({ ...both, current: ref(CERRO) }, null)).toEqual({
      ok: true,
      branchId: CERRO,
    })
    expect(writeBranchOf({ ...both, current: null }, undefined)).toEqual({
      ok: true,
      branchId: null,
    })
    expect(writeBranchOf({ branches: [ref(AC)], current: null }, null)).toEqual({
      ok: true,
      branchId: AC,
    })
  })
})

describe('la caja del efectivo en el cierre de una sucursal (closeCashBox)', () => {
  const box = (id: string, over: Partial<TreasuryRef> = {}) => ({
    id,
    kind: 'cash' as string,
    active: true,
    branchId: AC as string | null,
    ...over,
  })
  const cajaAc = box('caja-ac')
  const banco = box('banco', { kind: 'bank', branchId: null })
  const cajaCerroVieja = box('caja-cerro-vieja', { branchId: CERRO, active: false })
  const cajaCerro = box('caja-cerro', { branchId: CERRO })
  const cajaCerro2 = box('caja-cerro-2', { branchId: CERRO })

  it('en la sucursal de la caja (o sin sucursal), la del medio', () => {
    const list = [cajaAc, banco, cajaCerro]
    expect(closeCashBox(list, 'caja-ac', AC)).toEqual({ kind: 'own', treasury: cajaAc })
    expect(closeCashBox(list, 'caja-ac', null)).toEqual({ kind: 'own', treasury: cajaAc })
  })

  it('una caja que no es de efectivo o es de todo el bar, la del medio en cualquier sucursal', () => {
    const general = box('caja-general', { branchId: null })
    expect(closeCashBox([banco, cajaCerro], 'banco', CERRO)).toEqual({
      kind: 'own',
      treasury: banco,
    })
    expect(closeCashBox([general, cajaCerro], 'caja-general', CERRO)).toEqual({
      kind: 'own',
      treasury: general,
    })
  })

  it('el efectivo de Alta Córdoba en un cierre del Cerro: la primera caja en efectivo activa del Cerro', () => {
    const list = [cajaAc, banco, cajaCerroVieja, cajaCerro, cajaCerro2]
    expect(closeCashBox(list, 'caja-ac', CERRO)).toEqual({ kind: 'branch', treasury: cajaCerro })
  })

  it('si el Cerro no tiene caja en efectivo (o solo una desactivada), no hay a dónde', () => {
    expect(closeCashBox([cajaAc, banco, cajaCerroVieja], 'caja-ac', CERRO)).toEqual({
      kind: 'missing',
    })
    expect(closeCashBox([cajaAc], null, CERRO)).toBeNull()
    expect(closeCashBox([cajaAc], 'no-existe', CERRO)).toBeNull()
  })
})

// ─── closes_due ──────────────────────────────────────────────────────────────

function source(day: string, over: Partial<ProjectionSourceDay> = {}): ProjectionSourceDay {
  return {
    day,
    targetCents: null,
    note: null,
    closes: 0,
    salonCents: 0,
    deliveryCents: 0,
    eventsCents: 0,
    salonCommissionCents: 0,
    deliveryCommissionCents: 0,
    eventsCommissionCents: 0,
    cashCountedCents: null,
    ...over,
  }
}

const SERVICE_DAY = '2026-11-10'

describe('cuántos cierres faltan (closes_due)', () => {
  it('solo los días que ya pasaron, y solo si la base dice cuántos se deben', () => {
    expect(missingCloses(source('2026-11-05', { closes: 0, closesDue: 1 }), SERVICE_DAY)).toBe(1)
    expect(missingCloses(source('2026-11-05', { closes: 1, closesDue: 2 }), SERVICE_DAY)).toBe(1)
    expect(missingCloses(source('2026-11-05', { closes: 1, closesDue: 1 }), SERVICE_DAY)).toBe(0)
    // El Cerro antes de su primer cierre: no debe nada.
    expect(missingCloses(source('2026-11-05', { closes: 0, closesDue: 0 }), SERVICE_DAY)).toBe(0)
    // Hoy todavía no falta.
    expect(missingCloses(source(SERVICE_DAY, { closes: 0, closesDue: 1 }), SERVICE_DAY)).toBe(0)
    // Una base de antes no lo dice.
    expect(missingCloses(source('2026-11-05'), SERVICE_DAY)).toBeNull()
  })

  it('los días que deben algo, del más viejo al más nuevo; `null` si alguna fila no lo dice', () => {
    const rows = [
      source('2026-11-07', { closes: 1, closesDue: 2 }),
      source('2026-11-06', { closes: 0, closesDue: 1 }),
      source('2026-11-08', { closes: 1, closesDue: 1 }),
      source('2026-11-09', { closes: 0, closesDue: 0 }),
    ]
    expect(missingCloseDays(rows, SERVICE_DAY)).toEqual(['2026-11-06', '2026-11-07'])
    expect(missingCloseDays([...rows, source('2026-11-04')], SERVICE_DAY)).toBeNull()
  })

  it('la proyección pasa los cierres y lo que se debe a cada día', () => {
    const [day] = buildProjection([source('2026-11-05', { closes: 1, closesDue: 2 })], {
      serviceDay: SERVICE_DAY,
    }).days
    expect(day).toMatchObject({ closes: 1, closesDue: 2, hasClose: true })
    const [old] = buildProjection([source('2026-11-05', { closes: 1 })], {
      serviceDay: SERVICE_DAY,
    }).days
    expect(old?.closesDue).toBeNull()
  })
})

describe('el mes día por día con closes_due (monthDays)', () => {
  const month = (rows: ProjectionSourceDay[], booksStartDate = '2026-11-01') =>
    monthDays(buildProjection(rows, { serviceDay: SERVICE_DAY }), { booksStartDate })

  it('el Cerro antes de su primer cierre no debe nada: esos días no faltan', () => {
    const rows = eachIsoDay('2026-11-01', '2026-11-12').map((day) =>
      source(
        day,
        day >= '2026-11-07' && day < SERVICE_DAY ? { closes: 1, closesDue: 1 } : { closesDue: 0 },
      ),
    )
    const view = month(rows)
    expect(view.days.slice(0, 6).map((d) => d.state)).toEqual(Array(6).fill('before'))
    expect(view.days.slice(6, 9).map((d) => d.state)).toEqual(['loaded', 'loaded', 'loaded'])
    expect(view.days[9]?.state).toBe('today')
    expect(view.missing).toBe(0)
    expect(view.sentence).toBe('Están todos los cierres cargados')
  })

  it('en «Todas», un día con el cierre de una sucursal y sin el de la otra falta (y cuenta uno)', () => {
    const rows = [
      source('2026-11-05', { closes: 2, closesDue: 2, salonCents: 100 }),
      source('2026-11-06', { closes: 1, closesDue: 2, salonCents: 100 }),
      source('2026-11-07', { closes: 0, closesDue: 2 }),
    ]
    const view = month(rows)
    expect(view.days.map((d) => [d.state, d.closes, d.missingCloses])).toEqual([
      ['loaded', 2, 0],
      ['missing', 1, 1],
      ['missing', 0, 2],
    ])
    expect(view.missing).toBe(3)
    expect(view.firstMissing).toBe('2026-11-06')
    expect(view.sentence).toBe('Faltan 3 cierres')
  })

  it('sin closes_due, como siempre: falta desde el arranque de los libros', () => {
    const view = month([
      source('2026-10-30'),
      source('2026-11-02'),
      source('2026-11-03', { closes: 1 }),
    ])
    expect(view.days.map((d) => d.state)).toEqual(['before', 'missing', 'loaded'])
    expect(view.missing).toBe(1)
  })
})

// ─── La planilla ─────────────────────────────────────────────────────────────

describe('la planilla por sucursal', () => {
  it('qué sucursal mira Ventas: una, o «Todas» sumada', () => {
    const cerro = { id: CERRO, name: 'Cerro', slug: 'cerro' } as BranchScope['current']
    expect(ventasBranchOf({ isAll: false, multi: true, current: cerro, ids: [CERRO] })).toEqual({
      id: CERRO,
      summed: false,
    })
    // En «Todas» viaja cuáles se suman: cada día se resuelve de a una.
    expect(ventasBranchOf({ isAll: true, multi: true, current: null, ids: [AC, CERRO] })).toEqual({
      id: null,
      summed: true,
      parts: [AC, CERRO],
    })
    expect(ventasBranchFilter({ id: CERRO, summed: false })).toEqual({ ids: [CERRO] })
    expect(ventasBranchFilter({ id: null, summed: true })).toEqual({ ids: null })
  })

  it('un día con el cierre de una sucursal y sin el de la otra: «Ver cierre» y al lado lo que falta', () => {
    expect(rowAction('missing', true, true)).toBe('view')
    expect(rowAction('today', true, true)).toBe('view')
    expect(rowAction('missing', true, false)).toBe('load')
    expect(rowAction('missing', false, false)).toBe('none')
    expect(missingClosesHint(1)).toBe('Falta 1')
    expect(missingClosesHint(2)).toBe('Faltan 2')
    expect(missingClosesHint(0)).toBeNull()
    expect(openNight('2026-11-06', [{ date: '2026-11-06', state: 'missing', closes: 1 }])).toBe(
      '2026-11-06',
    )
    expect(
      openNight('2026-11-07', [{ date: '2026-11-07', state: 'missing', closes: 0 }]),
    ).toBeNull()
  })

  it('el botón lleno va al primer día sin ningún cierre (el que tiene uno se carga desde la noche)', () => {
    const states = { '2026-11-05': 'missing', '2026-11-06': 'missing' } as const
    expect(
      nextCloseDay(
        [
          { day: '2026-11-05', closes: 1 },
          { day: '2026-11-06', closes: 0 },
        ],
        states,
      ),
    ).toBe('2026-11-06')
  })

  it('desde cuándo se piden cierres: el primer día que debe, o «desde el primero»', () => {
    const days = [{ state: 'before' as const }, { state: 'loaded' as const }]
    expect(
      closesStartNote(
        days,
        [
          { day: '2026-11-01', closes: 0, closesDue: 0 },
          { day: '2026-11-02', closes: 1, closesDue: 1 },
        ],
        { booksStart: '2026-10-01' },
      ),
    ).toBe('Los cierres arrancan el 02/11.')
    expect(
      closesStartNote([{ state: 'before' }], [{ day: '2026-11-01', closes: 0, closesDue: 0 }], {
        booksStart: '2026-10-01',
      }),
    ).toBe('Los cierres se piden desde el primero que cargues.')
    expect(
      closesStartNote([{ state: 'before' }], [{ day: '2026-11-01', closes: 0, closesDue: 0 }], {
        booksStart: '2026-10-01',
        reader: true,
      }),
    ).toBe('Los cierres se piden desde el primero que se cargue.')
    // Una base de antes: el arranque de los libros, como siempre.
    expect(
      closesStartNote([{ state: 'before' }], [{ day: '2026-11-01', closes: 0, closesDue: null }], {
        booksStart: '2026-11-12',
      }),
    ).toBe('Los cierres arrancan el 12/11.')
    expect(closesStartNote([{ state: 'loaded' }], [], { booksStart: null })).toBeNull()
  })
})

// ─── El cierre del día ───────────────────────────────────────────────────────

describe('el cierre del día es de una sucursal (closeBranchOf)', () => {
  const ac = { id: AC, name: 'Alta Córdoba', slug: 'alta-cordoba' }
  const cerro = { id: CERRO, name: 'Cerro', slug: 'cerro' }
  const scope = (over: Partial<BranchScope>) =>
    ({ isAll: false, multi: true, current: null, source: 'cookie', ...over }) as BranchScope

  it('mirando «Todas» se elige; con una elegida arriba, es esa', () => {
    expect(closeBranchOf(scope({ isAll: true, source: 'cookie' }))).toEqual({
      branch: null,
      choosing: true,
      picker: true,
      keep: null,
    })
    expect(closeBranchOf(scope({ current: cerro as BranchScope['current'] }))).toEqual({
      branch: cerro,
      choosing: false,
      picker: false,
      keep: null,
    })
  })

  it('elegida en la pantalla (`?sucursal=`): los links la conservan y se puede pasar a la otra', () => {
    const chosen = closeBranchOf(scope({ current: ac as BranchScope['current'], source: 'param' }))
    expect(chosen).toMatchObject({ choosing: false, picker: true, keep: 'alta-cordoba' })
    expect(closeDayHref('/hub/administracion', '2026-11-05', chosen.keep)).toBe(
      '/hub/administracion/ventas/cierre?fecha=2026-11-05&sucursal=alta-cordoba',
    )
    expect(closeDayHref('/hub/administracion', '2026-11-05', null)).toBe(
      '/hub/administracion/ventas/cierre?fecha=2026-11-05',
    )
    // Con una sola sucursal no hay nada que elegir.
    expect(
      closeBranchOf(
        scope({ multi: false, current: ac as BranchScope['current'], source: 'param' }),
      ),
    ).toMatchObject({ picker: false, keep: null })
  })

  it('los días que faltan: con closes_due manda la base; sin él, desde el arranque de los libros', () => {
    const due = [
      source('2026-11-07', { closes: 0, closesDue: 0 }),
      source('2026-11-08', { closes: 0, closesDue: 1 }),
      source('2026-11-09', { closes: 1, closesDue: 1 }),
    ]
    expect(
      closeMissingDays({
        due,
        closedDays: new Set(['2026-11-09']),
        booksStart: '2026-11-01',
        serviceDay: SERVICE_DAY,
      }),
    ).toEqual(['2026-11-08'])
    expect(
      closeMissingDays({
        due: null,
        closedDays: new Set(['2026-11-09']),
        booksStart: '2026-11-07',
        serviceDay: SERVICE_DAY,
      }),
    ).toEqual(['2026-11-07', '2026-11-08'])
    expect(
      closeMissingDays({
        due: null,
        closedDays: null,
        booksStart: '2026-11-07',
        serviceDay: SERVICE_DAY,
      }),
    ).toEqual([])
  })

  it('la salida cuando la sucursal no tiene caja en efectivo', () => {
    expect(noCashBoxText('El Cerro')).toBe(
      'El Cerro no tiene caja en efectivo. Creala en Ajustes › Cajas.',
    )
    expect(noCashBoxText(null)).toBe(
      'Esta sucursal no tiene caja en efectivo. Creala en Ajustes › Cajas.',
    )
    expect(accErrorMessage('branch_cash_missing')).toContain('Ajustes › Cajas')
  })
})

describe('el efectivo del cierre va a la caja en efectivo de su sucursal (buildSalesClose)', () => {
  /** El bar de ejemplo con la caja en efectivo de Alta Córdoba y otra del Cerro. */
  function withBranches(opts: { cerroBox?: boolean } = {}) {
    const prepared = prepare()
    const { ctx } = prepared
    const caja = [...ctx.treasuries.values()].find((t) => t.kind === 'cash')
    const cajaAccount = caja ? ctx.accounts.get(caja.accountId) : undefined
    if (!caja || !cajaAccount) throw new Error('falta la caja del ejemplo')
    const accounts = new Map(ctx.accounts)
    const treasuries = new Map<string, TreasuryRef>()
    for (const [id, t] of ctx.treasuries)
      treasuries.set(id, t.id === caja.id ? { ...t, branchId: AC } : t)
    let cerroBox: TreasuryRef | null = null
    if (opts.cerroBox !== false) {
      const account: AccountRef = {
        ...cajaAccount,
        id: '00000000-0000-4000-8000-0000000c0001',
        code: '1.1.01.01.009',
        name: 'Caja Cerro',
        systemKey: null,
      }
      accounts.set(account.id, account)
      cerroBox = {
        ...caja,
        id: '00000000-0000-4000-8000-0000000c0002',
        accountId: account.id,
        name: 'Caja Cerro',
        balanceCents: 0,
        branchId: CERRO,
      }
      treasuries.set(cerroBox.id, cerroBox)
    }
    const branchCtx: PostingContext = { ...ctx, accounts, treasuries }
    return { ...prepared, ctx: branchCtx, caja, cerroBox }
  }

  const cashLine = (result: ReturnType<typeof buildSalesClose>) =>
    result.ok
      ? (result.bundle.documents[0]?.lines.find((l) => l.role === 'treasury') ?? null)
      : null

  it('en un cierre del Cerro, lo cobrado en efectivo entra a la caja del Cerro', () => {
    const { r, ctx, meta, caja, cerroBox } = withBranches()
    const input = salesCloseInput({
      date: '2026-10-07',
      methods: [{ salesMethodId: r.method('cash'), amountCents: 1_000_000 }],
    })
    const cerro = buildSalesClose(input, ctx, { ...meta, branchId: CERRO })
    const alta = buildSalesClose(input, ctx, { ...meta, branchId: AC })
    expect(cerro.ok).toBe(true)
    expect(alta.ok).toBe(true)
    expect(cashLine(cerro)).toMatchObject({
      treasuryAccountId: cerroBox?.id,
      accountId: cerroBox?.accountId,
      salesMethodId: r.method('cash'),
      amountCents: 1_000_000,
    })
    expect(cashLine(alta)).toMatchObject({ treasuryAccountId: caja.id, accountId: caja.accountId })
    if (cerro.ok && alta.ok) {
      expect(cerro.bundle.documents[0]?.branchId).toBe(CERRO)
      // La vista previa y su hash llevan la caja real: no es el mismo asiento.
      expect(cerro.hash).not.toBe(alta.hash)
    }
  })

  it('el contado y el faltante también van a la caja del Cerro', () => {
    const { r, ctx, meta, cerroBox } = withBranches()
    const result = buildSalesClose(
      salesCloseInput({
        date: '2026-10-07',
        methods: [{ salesMethodId: r.method('cash'), amountCents: 1_000_000 }],
        cashCountedCents: 990_000,
      }),
      ctx,
      { ...meta, branchId: CERRO },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(
      result.bundle.documents[0]?.lines.map((l) => [l.role, l.treasuryAccountId, l.amountCents]),
    ).toEqual([
      ['treasury', cerroBox?.id, 990_000],
      ['cash_diff', null, 10_000],
      ['sales_uninvoiced', null, 1_000_000],
    ])
  })

  it('sin sucursal (un bar sin sucursales), la caja de siempre', () => {
    const { r, ctx, meta, caja } = withBranches()
    const result = buildSalesClose(
      salesCloseInput({
        date: '2026-10-07',
        methods: [{ salesMethodId: r.method('cash'), amountCents: 1_000_000 }],
      }),
      ctx,
      meta,
    )
    expect(cashLine(result)).toMatchObject({ treasuryAccountId: caja.id })
  })

  it('si el Cerro no tiene caja en efectivo, se frena con la salida a Ajustes › Cajas', () => {
    const { r, ctx, meta } = withBranches({ cerroBox: false })
    const withCash = buildSalesClose(
      salesCloseInput({
        date: '2026-10-07',
        methods: [
          { salesMethodId: r.method('debit'), amountCents: 500_000 },
          { salesMethodId: r.method('cash'), amountCents: 1_000_000 },
        ],
      }),
      ctx,
      { ...meta, branchId: CERRO },
    )
    expect(withCash.ok).toBe(false)
    if (!withCash.ok) {
      expect(withCash.errors).toEqual([
        { key: 'branch_cash_missing', field: 'methods.1.amountCents' },
      ])
    }

    // Contado sin ventas en efectivo: tampoco hay dónde contarlo.
    const counted = buildSalesClose(
      salesCloseInput({
        date: '2026-10-07',
        methods: [
          { salesMethodId: r.method('debit'), amountCents: 500_000 },
          { salesMethodId: r.method('cash'), amountCents: 0 },
        ],
        cashCountedCents: 0,
      }),
      ctx,
      { ...meta, branchId: CERRO },
    )
    expect(counted.ok).toBe(false)
    if (!counted.ok) {
      expect(counted.errors).toEqual([{ key: 'branch_cash_missing', field: 'cashCountedCents' }])
    }

    // Sin efectivo, el cierre del Cerro se carga igual.
    const noCash = buildSalesClose(
      salesCloseInput({
        date: '2026-10-07',
        methods: [
          { salesMethodId: r.method('debit'), amountCents: 500_000 },
          { salesMethodId: r.method('cash'), amountCents: 0 },
        ],
      }),
      ctx,
      { ...meta, branchId: CERRO },
    )
    expect(noCash.ok).toBe(true)
  })
})

// ─── Lo que se lee ───────────────────────────────────────────────────────────

describe('las lecturas de Ventas con la sucursal', () => {
  it('la proyección y el punto de venta van con `p_branch_id`; sin sucursal, como siempre', async () => {
    db.rpc.mockResolvedValue({ data: [], error: null })
    await getSalesProjection(TENANT, { from: '2026-11-01', to: '2026-11-30' }, { pos: true }, CERRO)
    expect(db.rpc).toHaveBeenCalledWith('acc_report_sales_projection', {
      p_tenant_id: TENANT,
      p_from: '2026-11-01',
      p_to: '2026-11-30',
      p_branch_id: CERRO,
    })
    expect(db.rpc).toHaveBeenCalledWith('pos_sales_days', {
      p_tenant_id: TENANT,
      p_from: '2026-11-01',
      p_to: '2026-11-30',
      p_branch_id: CERRO,
    })
    db.rpc.mockClear()
    await getSalesProjection(TENANT, { from: '2026-11-01', to: '2026-11-30' })
    expect(db.rpc).toHaveBeenCalledWith('acc_report_sales_projection', {
      p_tenant_id: TENANT,
      p_from: '2026-11-01',
      p_to: '2026-11-30',
    })
  })

  /** Lo que «devuelve la base» el 24/12: por sucursal, y la suma en «Todas». */
  const answer = (books: Record<string, object>, pos: Record<string, object>) => {
    db.rpc.mockImplementation(async (name: string, args: { p_branch_id?: string }) => {
      const scope = args.p_branch_id ?? 'all'
      if (name === 'pos_sales_days') {
        return { data: { days: pos[scope] ? [pos[scope]] : [] }, error: null }
      }
      return { data: [{ day: '2026-12-24', ...books[scope] }], error: null }
    })
  }
  const DEC = { from: '2026-12-01', to: '2026-12-31' }

  it('«Todas» lee el bar y cada sucursal, y cada día trae la parte de cada una', async () => {
    answer(
      {
        all: { target_cents: 1_700_00, closes: 1, closes_due: 2, salon_cents: 700_00 },
        [AC]: { target_cents: 600_00, closes: 1, closes_due: 1, salon_cents: 700_00 },
        [CERRO]: { target_cents: 1_100_00, closes: 0, closes_due: 1, salon_cents: 0 },
      },
      {
        all: { day: '2026-12-24', by_method: { cash: 1_000_00 }, deposit_cents: 170_00 },
        [CERRO]: { day: '2026-12-24', by_method: { cash: 1_000_00 }, deposit_cents: 170_00 },
      },
    )
    const [day] = await getSalesProjection(TENANT, DEC, { pos: true, branchIds: [AC, CERRO] })
    expect(day?.parts?.map((part) => [part.branchId, part.closes, part.pos?.depositCents])).toEqual(
      [
        [AC, 1, undefined],
        [CERRO, 0, 170_00],
      ],
    )
    // Una lectura del bar y una por sucursal, de cada informe: ninguna de más.
    expect(db.rpc.mock.calls.map(([name, args]) => [name, args.p_branch_id ?? null])).toEqual([
      ['acc_report_sales_projection', null],
      ['acc_report_sales_projection', AC],
      ['acc_report_sales_projection', CERRO],
      ['pos_sales_days', null],
      ['pos_sales_days', AC],
      ['pos_sales_days', CERRO],
    ])
    // La que cerró con lo suyo y la otra con lo que cobró su salón y sus señas.
    const { summary } = buildProjection(day ? [day] : [], { serviceDay: '2026-12-26' })
    expect(summary).toMatchObject({
      soldToDateCents: 1_870_00,
      targetToDateCents: 1_700_00,
      pace: { percent: 110 },
    })
  })

  it('mirando una sola no lee de más, aunque le lleguen las demás', async () => {
    answer({ [CERRO]: { closes: 1, salon_cents: 5_00 } }, {})
    await getSalesProjection(TENANT, DEC, { pos: false, branchIds: [AC, CERRO] }, CERRO)
    expect(db.rpc.mock.calls.map(([, args]) => args.p_branch_id)).toEqual([CERRO])
  })

  it('el Resumen pide el total y las partes en una sola lectura', async () => {
    answer({ all: { salon_cents: 3 }, [AC]: { salon_cents: 1 }, [CERRO]: { salon_cents: 2 } }, {})
    const { all, branches } = await getSalesProjectionByBranch(TENANT, DEC, {}, [AC, CERRO])
    expect(all[0]?.parts).toHaveLength(2)
    expect(branches[AC]?.[0]?.salonCents).toBe(1)
    expect(branches[CERRO]?.[0]?.salonCents).toBe(2)
    expect(db.rpc).toHaveBeenCalledTimes(3)
  })

  it('una seña cargada a mano en el cierre no se suma otra vez', async () => {
    answer(
      { [CERRO]: { closes: 1, salon_cents: 1_170_00 } },
      { [CERRO]: { day: '2026-12-24', by_method: { cash: 1_000_00 }, deposit_cents: 170_00 } },
    )
    const line = (id: string, branch: string, cents: number) => ({
      document_id: id,
      amount_cents: cents,
      document: { accounting_date: '2026-12-24', branch_id: branch },
    })
    // La del Cerro, una de otra sucursal y la de un cierre que se anuló (sigue «posted» con su contraasiento).
    db.rows.acc_document_lines = [
      line('cierre', CERRO, 170_00),
      line('otro', AC, 50_00),
      line('anulado', CERRO, 900_00),
    ]
    db.rows.acc_documents = [{ reverses_document_id: 'anulado' }]
    const [row] = await getSalesProjection(TENANT, DEC, { pos: true }, CERRO)
    expect(row?.closeDepositCents).toBe(170_00)
    const [day] = buildProjection(row ? [row] : [], { serviceDay: '2026-12-26' }).days
    expect(day).toMatchObject({ barCents: 1_170_00, depositCents: 170_00 })
    // La lectura va filtrada por el bar en las dos tablas.
    const lines = db.tables.find((t) => t.table === 'acc_document_lines')
    expect(lines?.calls).toContainEqual(['eq', ['tenant_id', TENANT]])
    expect(lines?.calls).toContainEqual(['eq', ['document.tenant_id', TENANT]])
  })

  it('sin punto de venta no se buscan señas: la planilla sale solo de los cierres', async () => {
    answer({ all: { closes: 1, salon_cents: 5_00 } }, {})
    await getSalesProjection(TENANT, DEC)
    expect(db.tables).toEqual([])
  })

  it('una línea de seña sin cierre o sin día no inventa nada', () => {
    const document = { accounting_date: '2026-12-24', branch_id: CERRO }
    expect(parseCloseDeposit({ document_id: 'a', amount_cents: '500', document })).toEqual({
      documentId: 'a',
      day: '2026-12-24',
      branchId: CERRO,
      cents: 500,
    })
    // PostgREST puede mandar la relación como lista.
    expect(
      parseCloseDeposit({ document_id: 'a', amount_cents: 5, document: [document] }),
    ).toMatchObject({ day: '2026-12-24' })
    expect(parseCloseDeposit({ document_id: 'a', amount_cents: 5, document: null })).toBeNull()
    expect(parseCloseDeposit({ amount_cents: 5, document })).toBeNull()
    expect(withCloseDeposits([], [], null)).toEqual([])
  })

  it('el cierre precargado, los últimos números, lo que llegó y lo facturado: de esa sucursal', async () => {
    db.rpc.mockResolvedValue({ data: [], error: null })
    await getPosCloseDay(TENANT, '2026-11-05', CERRO)
    await getSalesRangeDefaults(TENANT, CERRO)
    await getNetByMethod(TENANT, { from: '2026-11-01', to: '2026-11-30' }, CERRO)
    await getSalesSummary(TENANT, { from: '2026-11-01', to: '2026-11-30' }, CERRO)
    const sent = db.rpc.mock.calls.map(([name, args]) => [name, args.p_branch_id])
    expect(sent).toEqual([
      ['pos_sales_days', CERRO],
      ['acc_sales_range_defaults', CERRO],
      ['acc_report_net_by_method', CERRO],
      ['acc_report_sales_summary', CERRO],
    ])
    // Contabilidad y Libros las siguen pidiendo sin sucursal.
    db.rpc.mockClear()
    await getSalesSummary(TENANT, { from: '2026-11-01', to: '2026-11-30' })
    await getSalesRangeDefaults(TENANT)
    expect(db.rpc.mock.calls.map(([, args]) => 'p_branch_id' in args)).toEqual([false, false])
  })

  it('los objetivos de una sucursal se filtran; en «Todas» se suman por día', async () => {
    db.rows.acc_sales_targets = [
      { day: '2026-10-02', target_cents: 100 },
      { day: '2026-10-01', target_cents: 300 },
      { day: '2026-10-02', target_cents: '50' },
    ]
    const summed = await listSalesTargets(TENANT, { from: '2026-10-01', to: '2026-10-31' })
    expect(summed).toEqual([
      { day: '2026-10-01', targetCents: 300 },
      { day: '2026-10-02', targetCents: 150 },
    ])
    expect(
      db.tables.at(-1)?.calls.some(([name, args]) => name === 'eq' && args[0] === 'branch_id'),
    ).toBe(false)
    await listSalesTargets(TENANT, { from: '2026-10-01', to: '2026-10-31' }, CERRO)
    expect(db.tables.at(-1)?.calls).toContainEqual(['eq', ['branch_id', CERRO]])
    expect(sumTargetsByDay([{ day: '2026-10-03', target_cents: null }])).toEqual([
      { day: '2026-10-03', targetCents: null },
    ])
  })

  it('lo que entró, por sucursal y caja; los eventos, de la sucursal', async () => {
    db.rows.acc_daily_cash_counts = [
      { day: '2026-11-05', branch_id: AC, treasury_account_id: 'caja', amount_cents: 100 },
      { day: '2026-11-05', branch_id: CERRO, treasury_account_id: 'mp', amount_cents: '40' },
      { day: '2026-11-05', branch_id: AC, treasury_account_id: 'mp', amount_cents: 60 },
    ]
    expect(await listDailyCashCounts(TENANT, { from: '2026-11-01', to: '2026-11-30' })).toEqual({
      [AC]: { '2026-11-05': { caja: 100, mp: 60 } },
      [CERRO]: { '2026-11-05': { mp: 40 } },
    })
    await listDailyCashCounts(TENANT, { from: '2026-11-01', to: '2026-11-30' }, CERRO)
    expect(db.tables.at(-1)?.calls).toContainEqual(['eq', ['branch_id', CERRO]])
    // Una fila sin sucursal (una base de antes) no se muestra.
    expect(
      groupCashCounts([{ day: '2026-11-05', treasury_account_id: 'x', amount_cents: 1 }]),
    ).toEqual({})

    db.rows.scheduled_events = [
      { event_date: '2026-11-07', name_override: 'Cine', private_group: false },
    ]
    expect(await listDayEvents(TENANT, { from: '2026-11-01', to: '2026-11-30' }, CERRO)).toEqual({
      '2026-11-07': ['Cine'],
    })
    expect(db.tables.at(-1)?.calls).toContainEqual(['eq', ['branch_id', CERRO]])
  })
})

// ─── Lo que se guarda ────────────────────────────────────────────────────────

describe('objetivos y «lo que entró» se guardan en la sucursal', () => {
  const item = { day: '2026-11-05', targetCents: 120_000_00 }

  it('el objetivo va a la sucursal que mandó la pantalla', async () => {
    branchScope.value = { branches: [{ id: AC }, { id: CERRO }], current: null }
    db.rpc.mockResolvedValue({ data: { saved: 1, deleted: 0 }, error: null })
    const result = await saveSalesTargets(SLUG, { items: [item], branchId: CERRO })
    expect(result).toMatchObject({ ok: true })
    expect(db.rpc).toHaveBeenCalledWith('acc_save_sales_targets', {
      p_tenant_id: TENANT,
      p_items: [{ day: '2026-11-05', target_cents: 120_000_00 }],
      p_branch_id: CERRO,
    })
  })

  it('sin pedirla, la que se mira; una que no es de la persona no llega a la base', async () => {
    branchScope.value = { branches: [{ id: AC }, { id: CERRO }], current: { id: AC } }
    db.rpc.mockResolvedValue({ data: { saved: 1, deleted: 0 }, error: null })
    await saveSalesTargets(SLUG, { items: [item] })
    expect(db.rpc.mock.calls[0]?.[1]).toMatchObject({ p_branch_id: AC })

    db.rpc.mockClear()
    const forbidden = await saveSalesTargets(SLUG, { items: [item], branchId: OTHER })
    expect(forbidden).toMatchObject({
      ok: false,
      code: 'invalid',
      fieldErrors: { branchId: 'Esa sucursal no es tuya. Elegí otra.' },
    })
    expect(db.rpc).not.toHaveBeenCalled()
  })

  it('«lo que entró» reemplaza solo lo de esa sucursal ese día', async () => {
    branchScope.value = { branches: [{ id: AC }, { id: CERRO }], current: { id: CERRO } }
    db.rpc.mockResolvedValue({ data: { total_cents: 100 }, error: null })
    const caja = '00000000-0000-4000-8000-00000000c0c0'
    const result = await saveDailyCash(SLUG, {
      day: '2026-11-05',
      items: [{ treasuryAccountId: caja, amountCents: 100 }],
    })
    expect(result).toMatchObject({ ok: true, data: { totalCents: 100 } })
    expect(db.rpc).toHaveBeenCalledWith('acc_save_daily_cash', {
      p_tenant_id: TENANT,
      p_day: '2026-11-05',
      p_items: [{ treasury_account_id: caja, amount_cents: 100 }],
      p_branch_id: CERRO,
    })
  })

  it('mirando «Todas» sin elegir (Tex), no se manda: la base pone la principal', async () => {
    branchScope.value = { branches: [{ id: AC }, { id: CERRO }], current: null }
    db.rpc.mockResolvedValue({ data: { saved: 1, deleted: 0 }, error: null })
    await saveSalesTargets(SLUG, { items: [item] })
    expect(db.rpc.mock.calls[0]?.[1]).not.toHaveProperty('p_branch_id')
  })
})
