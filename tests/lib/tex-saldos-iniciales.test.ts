/**
 * Tex y los saldos iniciales (01/12/2026). El 30/11 Tomás le pegó a Tex la lista vieja de deudas con los
 * proveedores de Alta Córdoba y Tex, sin herramienta, armó un asiento manual: quedó en los libros pero no en
 * Compras y pagos. `preparar_saldos_iniciales` arma lo mismo que la pantalla (el asiento de apertura de UNA
 * sucursal, con el motor de verdad): lo que se fija acá es la sucursal, que se carga una vez, que los $ 0 no van,
 * que un saldo a favor queda del otro lado de la cuenta del proveedor, que los que faltan se preguntan juntos y
 * que las cajas de todo el bar van con la principal.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/accounting/actions/setup', () => ({ postOpening: vi.fn() }))
vi.mock('@/lib/accounting/context', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/context')>()),
  tryLoadPostingContext: vi.fn(),
  loadPostingCatalog: vi.fn(),
  loadOpenItems: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/accounts', () => ({ listAccounts: vi.fn() }))
vi.mock('@/lib/accounting/queries/openings', () => ({ listOpenings: vi.fn() }))
vi.mock('@/lib/accounting/queries/parties', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/parties')>()),
  searchParties: vi.fn(),
  getParty: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/settings', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/settings')>()),
  getAccountingSettings: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/treasury', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/treasury')>()),
  listTreasuryAccounts: vi.fn(),
}))
vi.mock('@/lib/accounting/server/post-document', () => ({
  runPreviewDocument: vi.fn(),
  runPostDocument: vi.fn(),
  checkFormBranch: vi.fn(),
}))

import { postOpening } from '@/lib/accounting/actions/setup'
import { listOpenings, type OpeningDocument } from '@/lib/accounting/queries/openings'
import { getAccountingSettings } from '@/lib/accounting/queries/settings'
import type { PostingContext } from '@/lib/accounting/types'
import {
  saldosInicialesActionTools,
  saldosInicialesExecutors,
} from '@/lib/tex/tools/actions/saldos-iniciales'
import type { TexBranchView, TexToolContext } from '@/lib/tex/tools/types'
import { prepare } from './accounting-fixtures'
import { asError, asPrepared, expectWellFormed, runTool, stubBar, TEX_CTX } from './tex-actions-kit'
import { ALTA, CERRO, viewing, viewingAll } from './tex-branch-kit'

const CAJA_CERRO = '00000000-0000-4000-8000-0000000000c9'
const QUESTION = '¿En qué sucursal? Alta Córdoba o Cerro. Preguntale y mandala en sucursal.'

function as(branch: TexBranchView): TexToolContext {
  return { ...TEX_CTX, branch }
}

/** El bar de prueba con dos locales: «Caja» es de Alta Córdoba y «Caja Cerro» del Cerro; Mercado Pago y el banco, de todo el bar. */
function twoBranches() {
  const prepared = prepare()
  const { ctx, f } = prepared
  const caja = f.treasury('caja')
  const treasuries = new Map(ctx.treasuries)
    .set(caja.id, { ...caja, branchId: ALTA.id })
    .set(CAJA_CERRO, { ...caja, id: CAJA_CERRO, name: 'Caja Cerro', branchId: CERRO.id })
  const bar: PostingContext = { ...ctx, treasuries }
  stubBar(bar)
  return { ...prepared, ctx: bar }
}

function settings(openingStatus: 'pending' | 'posted' | 'skipped' = 'pending') {
  vi.mocked(getAccountingSettings).mockResolvedValue({
    openingStatus,
    booksStartDate: '2026-10-01',
  } as never)
}

function opened(...docs: Array<Partial<OpeningDocument>>) {
  vi.mocked(listOpenings).mockResolvedValue(
    docs.map((d, i) => ({
      id: `doc-${i}`,
      seq: 96,
      branchId: null,
      totalCents: 100,
      createdByName: 'Nacho',
      createdAt: '2026-12-01T11:00:00Z',
      ...d,
    })),
  )
}

const run = (input: unknown, ctx: TexToolContext) =>
  runTool(saldosInicialesActionTools, 'preparar_saldos_iniciales', input, ctx)

beforeEach(() => {
  vi.clearAllMocks()
  settings()
  opened()
})

describe('preparar_saldos_iniciales', () => {
  it('está bien formada (no guarda nada y tiene su ejecutor)', () => {
    expectWellFormed(saldosInicialesActionTools, saldosInicialesExecutors)
  })

  it('arma la apertura de la sucursal que se mira: deudas, un saldo a favor y los $ 0 afuera', async () => {
    const { ctx, f } = twoBranches()
    const prepared = asPrepared(
      await run(
        {
          deudas: [
            { proveedor: 'coca', monto: 1_042_527 },
            { proveedor: 'carnicer', monto: -2 },
            { proveedor: 'coca', monto: 0 },
          ],
        },
        as(viewing(CERRO)),
      ),
    )
    expect(prepared.executor).toBe('contabilidad.saldos_iniciales')
    const payload = prepared.payload as {
      branchId: string
      payables: Array<{ partyId: string; amountCents: number; accountId: string | null }>
      receivables: Array<{ partyId: string; amountCents: number; accountId: string | null }>
      treasuries: unknown[]
    }
    expect(payload.branchId).toBe(CERRO.id)
    expect(payload.payables).toEqual([
      expect.objectContaining({
        partyId: f.party('cocacola').id,
        amountCents: 104_252_700,
        accountId: null,
      }),
    ])
    // A favor: del otro lado de la cuenta de proveedores (no en «Deudores por ventas»).
    const carniceria = ctx.parties.get(f.party('carniceria').id)
    expect(payload.receivables).toEqual([
      expect.objectContaining({
        partyId: f.party('carniceria').id,
        amountCents: 200,
        accountId: carniceria?.payableAccountId,
      }),
    ])
    expect(payload.treasuries).toEqual([])
    const rows = Object.fromEntries(prepared.ticket.rows.map((r) => [r.label, r.value]))
    expect(rows.Sucursal).toBe('Cerro')
    expect(rows['En $ 0']).toBe('1 no van')
    expect(rows['A favor']).toBe('$ 2')
    expect(prepared.ticket.total).toEqual({ label: 'Les debías', value: '$ 1.042.527' })
    expect(prepared.ticket.confirmLabel).toBe('Cargar los saldos de Cerro')
    // El asiento que muestra es el del motor: cuadra.
    const sum = (side: 'debit' | 'credit') =>
      prepared.ticket.entry.reduce((acc, l) => acc + (l[side] ? 1 : 0), 0)
    expect(sum('debit')).toBeGreaterThan(0)
    expect(sum('credit')).toBeGreaterThan(0)
  })

  it('mirando «Todas» con dos sucursales pregunta en cuál', async () => {
    twoBranches()
    expect(
      asError(await run({ deudas: [{ proveedor: 'coca', monto: 10 }] }, as(viewingAll()))),
    ).toBe(QUESTION)
  })

  it('la sucursal que dice gana sobre «Todas»', async () => {
    twoBranches()
    const prepared = asPrepared(
      await run(
        { sucursal: 'alta cordoba', deudas: [{ proveedor: 'coca', monto: 10 }] },
        as(viewingAll()),
      ),
    )
    expect((prepared.payload as { branchId: string }).branchId).toBe(ALTA.id)
  })

  it('se cargan una vez por sucursal', async () => {
    twoBranches()
    opened({ branchId: CERRO.id, seq: 12 })
    const message = asError(
      await run({ deudas: [{ proveedor: 'coca', monto: 10 }] }, as(viewing(CERRO))),
    )
    expect(message).toContain('Los saldos iniciales de Cerro ya están cargados (el asiento #12)')
    // Otra sucursal sí puede.
    asPrepared(await run({ deudas: [{ proveedor: 'coca', monto: 10 }] }, as(viewing(ALTA))))
  })

  it('una apertura de todo el bar vale para todas', async () => {
    twoBranches()
    opened({ branchId: null })
    expect(
      asError(await run({ deudas: [{ proveedor: 'coca', monto: 10 }] }, as(viewing(CERRO)))),
    ).toContain('ya están cargados')
  })

  it('los proveedores que no aparecen se preguntan todos juntos', async () => {
    twoBranches()
    const message = asError(
      await run(
        {
          deudas: [
            { proveedor: 'Branca', monto: 99_287 },
            { proveedor: 'coca', monto: 10 },
            { proveedor: 'Vittis Vino', monto: 5 },
          ],
        },
        as(viewing(ALTA)),
      ),
    )
    expect(message).toMatch(/^Faltan 2:/)
    expect(message).toContain('«Branca»')
    expect(message).toContain('«Vittis Vino»')
  })

  it('las cajas: la de la sucursal sí; las de todo el bar, solo en la principal', async () => {
    const { f } = twoBranches()
    const cerro = asPrepared(
      await run(
        {
          cajas: [{ caja: 'Caja Cerro', monto: 150_000 }],
          deudas: [{ proveedor: 'coca', monto: 10 }],
        },
        as(viewing(CERRO)),
      ),
    )
    expect((cerro.payload as { treasuries: unknown[] }).treasuries).toEqual([
      { treasuryAccountId: CAJA_CERRO, balanceCents: 15_000_000 },
    ])
    const mpName = f.treasury('mp').name
    expect(
      asError(await run({ cajas: [{ caja: mpName, monto: 1_000 }] }, as(viewing(CERRO)))),
    ).toBe(`«${mpName}» es de todo el bar: va con los saldos iniciales de Alta Córdoba.`)
    asPrepared(await run({ cajas: [{ caja: mpName, monto: 1_000 }] }, as(viewing(ALTA))))
  })

  it('todo en $ 0 o un bar que arrancó en cero: no hay nada que armar', async () => {
    twoBranches()
    expect(
      asError(await run({ deudas: [{ proveedor: 'coca', monto: 0 }] }, as(viewing(ALTA)))),
    ).toBe('Todos los de la lista están en $ 0: no hay nada que cargar.')
    settings('skipped')
    expect(
      asError(await run({ deudas: [{ proveedor: 'coca', monto: 10 }] }, as(viewing(ALTA)))),
    ).toContain('arrancó en cero')
  })
})

describe('el ejecutor', () => {
  const PAYLOAD = {
    clientRef: '00000000-0000-4000-8000-0000000000f1',
    previewHash: 'a'.repeat(64),
    warningsAck: [],
    branchId: ALTA.id,
    treasuries: [],
    payables: [],
    receivables: [],
    others: [],
    shareCapitalCents: null,
  }
  const executor = saldosInicialesExecutors['contabilidad.saldos_iniciales']

  it('guarda con la misma acción de la pantalla y lleva al asiento', async () => {
    vi.mocked(postOpening).mockResolvedValue({
      ok: true,
      message: 'Saldos iniciales guardados.',
      result: { documents: [{ id: '00000000-0000-4000-8000-0000000000d1' }] },
    } as never)
    const result = await executor?.run(PAYLOAD, as(viewing(ALTA)))
    expect(postOpening).toHaveBeenCalledWith('hub', PAYLOAD)
    expect(result).toMatchObject({
      ok: true,
      documentId: '00000000-0000-4000-8000-0000000000d1',
      undoUntil: null,
    })
  })

  it('si la sucursal ya los tiene, lo dice', async () => {
    vi.mocked(postOpening).mockResolvedValue({
      ok: false,
      code: 'opening_exists',
      message: 'Los saldos iniciales ya están cargados.',
    } as never)
    expect(await executor?.run(PAYLOAD, as(viewing(ALTA)))).toEqual({
      ok: false,
      kind: 'failed',
      message: 'Los saldos iniciales ya están cargados.',
    })
  })

  it('un tique roto no se ejecuta', async () => {
    expect(await executor?.run({ nada: true }, as(viewing(ALTA)))).toMatchObject({
      ok: false,
      kind: 'failed',
    })
    expect(postOpening).not.toHaveBeenCalled()
  })
})
