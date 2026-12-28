/**
 * Tex en Administración por sucursal (entrega 2): Ventas y el Resumen. Lo que se fija: lee lo de la sucursal que se
 * mira como cada pantalla (en «Todas», la suma, y lo que tiene dueño dice de cuál es); los cierres que faltan salen
 * de lo que debía cada sucursal (`closes_due`: el Cerro no debe nada hasta su primer cierre); el cierre del día, los
 * objetivos, los cobros, las facturas de venta y el plan de pagos llevan su sucursal y, mirando «Todas», preguntan
 * en cuál antes de preparar; y el efectivo del cierre entra a la caja en efectivo de la sucursal del cierre (si no
 * tiene, Tex lo dice y manda a Ajustes › Cajas).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/accounting/actions/projection', () => ({
  saveSalesTargets: vi.fn(),
  saveDailyCash: vi.fn(),
}))
vi.mock('@/lib/accounting/actions/week-plan', () => ({ saveWeekBudgets: vi.fn() }))
vi.mock('@/lib/accounting/actions/master', () => ({
  saveParty: vi.fn(),
  saveRecurringExpense: vi.fn(),
  skipRecurringDue: vi.fn(),
}))
vi.mock('@/lib/accounting/context', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/context')>()),
  tryLoadPostingContext: vi.fn(),
  loadPostingCatalog: vi.fn(),
  loadOpenItems: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/accounts', () => ({ listAccounts: vi.fn() }))
vi.mock('@/lib/accounting/queries/books', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/books')>()),
  getNetByMethod: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/documents', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/documents')>()),
  listRecurringExpenses: vi.fn(),
  listDocuments: vi.fn(),
  getDailyCloseCalendar: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/forms', () => ({
  getFormDefaults: vi.fn(),
  findPossibleDuplicate: vi.fn(),
  getSalesRangeDefaults: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/home', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/home')>()),
  getSupplierCategoryCount: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/integrations', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/integrations')>()),
  getIntegrationAttention: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/onboarding', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/onboarding')>()),
  getOnboarding: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/parties', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/parties')>()),
  searchParties: vi.fn(),
  getParty: vi.fn(),
  listParties: vi.fn(),
  listPartyBalances: vi.fn(),
  listOpenItems: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/payroll', () => ({
  getPayrollReport: vi.fn(),
  getPayrollSchedule: async () => ({ payDay: null, nextMonth: false }),
}))
vi.mock('@/lib/accounting/queries/projection', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/projection')>()),
  getSalesProjection: vi.fn(),
  listSalesTargets: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/recurring', () => ({ listRecurringPayments: vi.fn() }))
vi.mock('@/lib/accounting/queries/settings', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/settings')>()),
  getAccountingSettings: vi.fn(),
  listSalesMethods: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/summary', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/summary')>()),
  getSummary: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/treasury', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/treasury')>()),
  listTreasuryAccounts: vi.fn(),
}))
vi.mock('@/lib/accounting/queries/week-plan', async (original) => ({
  ...(await original<typeof import('@/lib/accounting/queries/week-plan')>()),
  getWeekPlan: vi.fn(),
}))
vi.mock('@/lib/accounting/server/document-context', () => ({
  loadFirstOpenDate: vi.fn(),
  loadDocumentContext: vi.fn(),
}))
vi.mock('@/lib/accounting/server/post-document', () => ({
  runPreviewDocument: vi.fn(),
  runPostDocument: vi.fn(),
}))
vi.mock('@/lib/arca/emit-queries', () => ({ getArcaVoucherCard: vi.fn() }))

import type { ParaHoyRow } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/para-hoy'
import { saveSalesTargets } from '@/lib/accounting/actions/projection'
import { saveWeekBudgets } from '@/lib/accounting/actions/week-plan'
import { loadOpenItems, loadPostingCatalog } from '@/lib/accounting/context'
import type { HomeRecurringRow } from '@/lib/accounting/home'
import { buildProjection, type ProjectionSourceDay } from '@/lib/accounting/projection'
import { salesTargetsSchema } from '@/lib/accounting/projection-schemas'
import { getNetByMethod } from '@/lib/accounting/queries/books'
import {
  type DailyCloseCalendar,
  getDailyCloseCalendar,
  listDocuments,
  listRecurringExpenses,
} from '@/lib/accounting/queries/documents'
import { getSalesRangeDefaults } from '@/lib/accounting/queries/forms'
import { getSupplierCategoryCount } from '@/lib/accounting/queries/home'
import { getIntegrationAttention } from '@/lib/accounting/queries/integrations'
import { getOnboarding } from '@/lib/accounting/queries/onboarding'
import {
  listOpenItems,
  listParties,
  listPartyBalances,
  type PartyBalanceRow,
} from '@/lib/accounting/queries/parties'
import { getPayrollReport } from '@/lib/accounting/queries/payroll'
import { getSalesProjection, listSalesTargets } from '@/lib/accounting/queries/projection'
import { listRecurringPayments } from '@/lib/accounting/queries/recurring'
import {
  type AccountingSettings,
  getAccountingSettings,
  listSalesMethods,
  type SalesMethodRow,
} from '@/lib/accounting/queries/settings'
import {
  type AccSummary,
  getSummary,
  type SummaryAttentionItem,
  type SummaryTreasury,
} from '@/lib/accounting/queries/summary'
import { getWeekPlan } from '@/lib/accounting/queries/week-plan'
import { collectionSchema, salesCloseSchema, salesInvoiceSchema } from '@/lib/accounting/schemas'
import { loadFirstOpenDate } from '@/lib/accounting/server/document-context'
import { previewDocumentForm } from '@/lib/accounting/server/document-forms'
import { runPreviewDocument } from '@/lib/accounting/server/post-document'
import type { PostingContext } from '@/lib/accounting/types'
import { saveWeekBudgetsSchema } from '@/lib/accounting/week-plan'
import { branchSplitRows, noCashBoxMessage, reviewBranches, texAccBranch } from '@/lib/tex/branch'
import { planSemanaPlan } from '@/lib/tex/tools/actions/_compras-values'
import {
  type CierreDraft,
  cierrePlan,
  closeCashBoxesOf,
  closeMethodsOf,
  objetivosPorDia,
} from '@/lib/tex/tools/actions/_ventas-values'
import { comprasActionTools, comprasExecutors } from '@/lib/tex/tools/actions/compras'
import { ventasActionTools, ventasExecutors } from '@/lib/tex/tools/actions/ventas'
import { monthReviewData } from '@/lib/tex/tools/read/libros'
import { pendientesData, resumenData, resumenReadTools } from '@/lib/tex/tools/read/resumen'
import {
  branchMissing,
  closesWindow,
  daysThatMatter,
  methodCash,
  missingClosesData,
  projectionDayRow,
  ventasReadTools,
} from '@/lib/tex/tools/read/ventas'
import type { TexBranchView, TexPrepared, TexToolContext } from '@/lib/tex/tools/types'
import { type ItemKey, prepare } from './accounting-fixtures'
import { catalogOf } from './tex-actions-catalog'
import {
  asError,
  asPrepared,
  documentPayload,
  rowValue,
  runTool,
  stubBar,
  TEX_CTX,
} from './tex-actions-kit'
import { ALTA, CERRO, NO_BRANCHES, viewing, viewingAll } from './tex-branch-kit'

const TENANT = TEX_CTX.tenantId
const META = {
  clientRef: '00000000-0000-4000-8000-0000000000f1',
  previewHash: '0'.repeat(64),
}
const CAJA_CERRO = '00000000-0000-4000-8000-0000000000c9'
const CAJA_CERRO_ACCOUNT = '00000000-0000-4000-8000-0000000000ca'
const QUESTION = '¿En qué sucursal? Alta Córdoba o Cerro.'
const NO_CASH_CERRO =
  'El Cerro no tiene caja en efectivo: el efectivo no se puede cargar ni contar. Se crea en Ajustes › Cajas (ir_a ajustes, solapa cajas).'

/** Tex en el panel de un dueño que mira esa sucursal (o «Todas»). */
function as(branch: TexBranchView): TexToolContext {
  return { ...TEX_CTX, branch }
}

function values(prepared: TexPrepared): Record<string, unknown> {
  return documentPayload(prepared).values
}

// ─── El bar de prueba con dos locales ────────────────────────────────────────

/**
 * «Caja» (la del medio «Efectivo») es de Alta Córdoba; Mercado Pago y el banco, de todo el bar. Con `cerroCash`, el
 * Cerro tiene su «Caja Cerro» (en HUB hoy no la tiene).
 */
function twoBranches(opts: { cerroCash?: boolean; openItems?: readonly ItemKey[] } = {}) {
  const prepared = prepare({ openItems: opts.openItems ?? [] })
  const { ctx, f } = prepared
  const caja = f.treasury('caja')
  const account = ctx.accounts.get(caja.accountId)
  if (!account) throw new Error('falta la cuenta de la caja')
  const accounts = new Map(ctx.accounts)
  const treasuries = new Map(ctx.treasuries).set(caja.id, { ...caja, branchId: ALTA.id })
  if (opts.cerroCash) {
    accounts.set(CAJA_CERRO_ACCOUNT, {
      ...account,
      id: CAJA_CERRO_ACCOUNT,
      code: '1.1.01.01.004',
      name: 'Caja Cerro',
    })
    treasuries.set(CAJA_CERRO, {
      ...caja,
      id: CAJA_CERRO,
      accountId: CAJA_CERRO_ACCOUNT,
      name: 'Caja Cerro',
      branchId: CERRO.id,
    })
  }
  const bar: PostingContext = { ...ctx, accounts, treasuries }
  stubBar(bar)
  vi.mocked(loadPostingCatalog).mockResolvedValue(catalogOf({ ...f, ctx: bar }, TENANT))
  vi.mocked(loadOpenItems).mockResolvedValue([...bar.openItems.values()])
  vi.mocked(loadFirstOpenDate).mockResolvedValue(null)
  vi.mocked(listDocuments).mockResolvedValue({
    rows: [],
    nextCursor: null,
    totalRows: 0,
    truncated: false,
  } as never)
  vi.mocked(getSalesRangeDefaults).mockResolvedValue([])
  vi.mocked(listSalesTargets).mockResolvedValue([])
  vi.mocked(getWeekPlan).mockResolvedValue([])
  vi.mocked(listOpenItems).mockResolvedValue([])
  return { ...prepared, ctx: bar, cajaAlta: caja.id }
}

/** El asiento del tique, por cuenta. */
function accountsOf(prepared: TexPrepared): string[] {
  return prepared.ticket.entry.map((line) => line.account)
}

// ─── Días de la proyección ───────────────────────────────────────────────────

function day(iso: string, over: Partial<ProjectionSourceDay> = {}): ProjectionSourceDay {
  return {
    day: iso,
    targetCents: 100_000_00,
    note: null,
    closes: 0,
    closesDue: 1,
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

/** Alta Córdoba debe un cierre por día y le faltan el 30/10 y el 02/11; el Cerro todavía no hace cierres. */
const ALTA_ROWS = [
  day('2026-10-29', { closes: 1, salonCents: 90_000_00 }),
  day('2026-10-30'),
  day('2026-11-01', { closes: 1, salonCents: 80_000_00 }),
  day('2026-11-02'),
  day('2026-11-03', { closes: 1, salonCents: 70_000_00 }),
  day('2026-11-04'),
]
const CERRO_ROWS = ALTA_ROWS.map((row) => ({ ...row, closes: 0, closesDue: 0, salonCents: 0 }))

const CALENDAR: DailyCloseCalendar = {
  month: '2026-11-01',
  days: [
    { date: '2026-11-01', status: 'loaded', closes: [], totalCents: 80_000_00 },
    { date: '2026-11-02', status: 'missing', closes: [], totalCents: null },
    { date: '2026-11-03', status: 'loaded', closes: [], totalCents: 70_000_00 },
    { date: '2026-11-04', status: 'pending', closes: [], totalCents: null },
  ],
  soldCents: 150_000_00,
  loadedDays: 2,
  missingDays: 1,
  firstMissingDate: '2026-10-30',
  serviceDay: '2026-11-04',
  booksStartDate: '2026-10-01',
}

beforeEach(() => vi.clearAllMocks())

// ─── Lo puro ─────────────────────────────────────────────────────────────────

describe('la sucursal para el Resumen y los avisos', () => {
  it('el Resumen lee con la sucursal que mira Tex; sin sucursales, todo el bar', () => {
    expect(texAccBranch(NO_BRANCHES)).toBeNull()
    const all = texAccBranch(viewingAll())
    expect(all).toMatchObject({
      id: null,
      filter: { ids: null },
      scope: { isAll: true, multi: true, current: null, unrestricted: true },
    })
    expect(all?.scope.branches.map((b) => [b.id, b.name])).toEqual([
      [ALTA.id, 'Alta Córdoba'],
      [CERRO.id, 'Cerro'],
    ])
    expect(texAccBranch(viewing(CERRO))).toMatchObject({
      id: CERRO.id,
      filter: { ids: [CERRO.id] },
      scope: { isAll: false, current: { id: CERRO.id, name: 'Cerro' }, ids: [CERRO.id] },
    })
  })

  it('la parte de cada sucursal, solo mirando «Todas» y con la de todas', () => {
    const split = { [ALTA.id]: 200_000_00, [CERRO.id]: 100_000_00 }
    expect(branchSplitRows(viewingAll(), split)).toEqual([
      { sucursal: 'Alta Córdoba', monto: '$ 200.000' },
      { sucursal: 'Cerro', monto: '$ 100.000' },
    ])
    expect(branchSplitRows(viewing(CERRO), split)).toBeNull()
    expect(branchSplitRows(viewingAll(), { [ALTA.id]: 1 })).toBeNull()
  })

  it('una sucursal sin caja en efectivo: lo dice con su nombre y la salida', () => {
    expect(noCashBoxMessage(viewingAll(), CERRO.id)).toBe(NO_CASH_CERRO)
    expect(noCashBoxMessage(viewingAll(), ALTA.id)).toMatch(/^Alta Córdoba no tiene caja/)
  })
})

describe('los cierres que faltan, con lo que debía cada sucursal', () => {
  it('se miran el mes y, en el mes en curso, los 30 días de antes', () => {
    expect(closesWindow('2026-11', '2026-11-24')).toEqual({ from: '2026-10-25', to: '2026-11-30' })
    expect(closesWindow('2026-11', '2026-11-03')).toEqual({ from: '2026-10-04', to: '2026-11-30' })
    expect(closesWindow('2026-10', '2026-11-24')).toEqual({ from: '2026-10-01', to: '2026-10-31' })
  })

  it('faltan los días que debían más cierres de los que tienen; el Cerro no debe nada todavía', () => {
    expect(branchMissing(ALTA_ROWS, '2026-11', '2026-11-04')).toEqual({
      days: ['2026-11-02'],
      oldest: '2026-10-30',
      none: false,
    })
    expect(branchMissing(CERRO_ROWS, '2026-11', '2026-11-04')).toEqual({
      days: [],
      oldest: null,
      none: true,
    })
    // Una base que no dice cuántos se debían: queda el calendario.
    const old = ALTA_ROWS.map(({ closesDue: _due, ...row }) => row)
    expect(branchMissing(old, '2026-11', '2026-11-04')).toBeNull()
  })

  it('mirando «Todas», los de cada sucursal; la que no hace cierres, con su nota', () => {
    const alta = branchMissing(ALTA_ROWS, '2026-11', '2026-11-04')
    const cerro = branchMissing(CERRO_ROWS, '2026-11', '2026-11-04')
    if (!alta || !cerro) throw new Error('falta lo de una sucursal')
    expect(
      missingClosesData(CALENDAR, {
        kind: 'each',
        branches: [
          { name: 'Alta Córdoba', missing: alta },
          { name: 'Cerro', missing: cerro },
        ],
      }),
    ).toEqual({
      mes: 'Noviembre 2026',
      faltan: 1,
      por_sucursal: [
        {
          sucursal: 'Alta Córdoba',
          faltan: 1,
          dias: [{ fecha: '02/11/2026', dia: 'lun' }],
          el_mas_viejo_que_falta: '30/10/2026',
        },
        {
          sucursal: 'Cerro',
          faltan: 0,
          dias: [],
          nota: 'Todavía no hace cierres: se piden desde el primero que se cargue.',
        },
      ],
      cargados: 2,
      vendido: '$ 150.000',
      hoy_se_carga_despues: true,
      libros_desde: '01/10/2026',
    })
    // Mirando una sucursal, lo suyo, sin desglose.
    expect(missingClosesData(CALENDAR, { kind: 'one', missing: alta })).toMatchObject({
      faltan: 1,
      el_mas_viejo_que_falta: '30/10/2026',
    })
  })

  it('en «Todas», un día con el cierre de una sola dice cuántos faltan y no compite', () => {
    const projection = buildProjection(
      [
        day('2026-11-01', { closes: 1, closesDue: 2, salonCents: 300_000_00 }),
        day('2026-11-02', { closes: 2, closesDue: 2, salonCents: 150_000_00 }),
        // El Cerro todavía no abría: no debía cierre, no está «sin cierre».
        day('2026-11-03', { closes: 0, closesDue: 0 }),
      ],
      { serviceDay: '2026-11-05' },
    )
    const [partial, full, before] = projection.days
    if (!partial || !full || !before) throw new Error('faltan días')
    expect(projectionDayRow(partial, 'normal')).toMatchObject({ faltan_cierres: 1 })
    expect(projectionDayRow(full, 'normal').faltan_cierres).toBeUndefined()
    expect(projectionDayRow(before, 'normal').cumplimiento).toBeUndefined()
    const why = new Map(daysThatMatter(projection.days).map((d) => [d.day.day, d.por_que]))
    expect(why.get('2026-11-01')).toBe('le falta un cierre')
    expect(why.get('2026-11-02')).toContain('el que más vendió')
    expect(why.has('2026-11-03')).toBe(false)
  })
})

describe('a dónde va el efectivo de cada medio', () => {
  const caja = { id: 'caja', name: 'Caja', kind: 'cash', active: true, branchId: ALTA.id }
  const banco = { id: 'banco', name: 'Banco Nación', kind: 'bank', active: true, branchId: null }
  const cajaCerro = {
    id: 'caja-cerro',
    name: 'Caja Cerro',
    kind: 'cash',
    active: true,
    branchId: CERRO.id,
  }
  const efectivo = { kind: 'treasury', treasuryAccountId: 'caja' } as SalesMethodRow
  const qr = { kind: 'settled_now', treasuryAccountId: 'mp' } as SalesMethodRow

  it('mirando el Cerro: a su caja en efectivo, o no se puede', () => {
    expect(methodCash(efectivo, [caja, banco], viewing(CERRO))).toEqual({
      caja: null,
      aviso: NO_CASH_CERRO,
    })
    expect(methodCash(efectivo, [caja, banco, cajaCerro], viewing(CERRO))).toEqual({
      caja: 'Caja Cerro',
      aviso: null,
    })
  })

  it('mirando la suya, la de siempre; en «Todas», la de cada sucursal', () => {
    expect(methodCash(efectivo, [caja, banco], viewing(ALTA))).toBeNull()
    expect(methodCash(qr, [caja, banco], viewing(CERRO))).toBeNull()
    expect(methodCash(efectivo, [caja, banco], viewingAll())).toEqual({
      caja: 'Caja',
      aviso:
        'Caja es de Alta Córdoba: en el cierre de cada sucursal, el efectivo entra a su caja en efectivo.',
    })
  })
})

// ─── El Resumen ──────────────────────────────────────────────────────────────

function treasury(over: Partial<SummaryTreasury>): SummaryTreasury {
  return {
    id: 'caja',
    name: 'Caja',
    kind: 'cash',
    accountCode: null,
    balanceCents: 100_000_00,
    pendingWalletCents: 0,
    lastCheckedOn: null,
    lastMovementDate: '2026-10-30',
    ...over,
  }
}

function summary(over: Partial<AccSummary> = {}): AccSummary {
  const treasuries = over.treasuries ?? [
    treasury({ id: 'caja', name: 'Caja', branchId: ALTA.id }),
    treasury({ id: 'caja-cerro', name: 'Caja', branchId: CERRO.id, balanceCents: 50_000_00 }),
    treasury({ id: 'mp', name: 'Mercado Pago', kind: 'wallet', balanceCents: 30_000_00 }),
  ]
  return {
    asOf: TEX_CTX.today,
    treasuries,
    availableCents: treasuries.reduce((sum, t) => sum + t.balanceCents, 0),
    cardDebtCents: 0,
    pendingWalletCents: 0,
    payables: { totalCents: 300_000_00, overdueCents: 0, dueWeekCents: 0, partiesRed: 0 },
    receivables: { totalCents: 0, overdueCents: 0, top: [] },
    ivaMonth: { month: '2026-10-01', toPayCents: 10_000_00, inFavorCents: 0, provisional: true },
    monthToDate: { soldCents: 0, purchasesAndExpensesCents: 0 },
    attention: [],
    books: {
      lastClosedMonth: null,
      closedBy: null,
      closedAt: null,
      openMonth: null,
      openWarnings: null,
    },
    firstSteps: {
      firstExpense: true,
      firstDailyClose: true,
      accountantAdded: true,
      partnerGranted: true,
    },
    ...over,
  }
}

const SETTINGS = {
  openingStatus: 'posted',
  ivaCondition: 'responsable_inscripto',
  booksStartDate: '2026-10-01',
} as AccountingSettings

const SOLD = buildProjection([day('2026-10-30', { closes: 1, salonCents: 400_000_00 })], {
  serviceDay: '2026-10-31',
})

function resumenFacts(branch: TexBranchView, splits: Parameters<typeof resumenData>[0]['splits']) {
  return {
    today: TEX_CTX.today,
    canWrite: true,
    summary: summary(),
    settings: SETTINGS,
    projection: SOLD,
    recurring: [],
    payments: new Map(),
    payroll: { owedCents: 0, salaryCents: 0, advancesCents: 0, paidCents: 0 },
    receivables: null,
    branch,
    splits,
  }
}

describe('el panorama por sucursal', () => {
  const splits = {
    debt: { [ALTA.id]: 200_000_00, [CERRO.id]: 100_000_00 },
    sold: { [ALTA.id]: 400_000_00, [CERRO.id]: 0 },
  }

  it('mirando «Todas»: cada caja dice de dónde es y los números llevan la parte de cada una', () => {
    const data = resumenData(resumenFacts(viewingAll(), splits))
    expect(data.cuentas).toEqual([
      'Caja (Alta Córdoba): $ 100.000',
      'Caja (Cerro): $ 50.000',
      'Mercado Pago (todo el bar): $ 30.000',
    ])
    expect(data.le_debes).toMatchObject({
      total: '$ 300.000',
      por_sucursal: [
        { sucursal: 'Alta Córdoba', monto: '$ 200.000' },
        { sucursal: 'Cerro', monto: '$ 100.000' },
      ],
    })
    expect(data.ventas_del_mes).toMatchObject({
      vendido: '$ 400.000',
      por_sucursal: [
        { sucursal: 'Alta Córdoba', monto: '$ 400.000' },
        { sucursal: 'Cerro', monto: '$ 0' },
      ],
    })
    expect(data.iva_del_mes).not.toContain('toda la empresa')
  })

  it('mirando una sucursal: lo suyo, sin desglose, y el IVA es de la empresa', () => {
    const data = resumenData(resumenFacts(viewing(CERRO), splits))
    expect(data.cuentas?.[0]).toBe('Caja: $ 100.000')
    expect(data.le_debes).not.toHaveProperty('por_sucursal')
    expect(data.iva_del_mes).toMatch(/Es de toda la empresa\.$/)
  })
})

describe('lo que toca, por sucursal', () => {
  const closeRow = (branchId: string, title: string): ParaHoyRow => ({
    key: 'close',
    title,
    detail: null,
    late: false,
    action: { kind: 'href', href: '/ventas/cierre', label: 'Cargar' },
    retry: false,
    branchId,
  })
  const fixed = {
    id: 'luz',
    name: 'EPEC',
    branchId: CERRO.id,
    active: true,
    ended: false,
    monthStatus: 'pending',
    amountCents: 90_00,
    nextDueDate: '2026-10-28',
    daysToDue: -3,
    remindDaysBefore: 5,
    remainingDues: null,
    installmentsTotal: null,
    loadedDue: null,
  } as HomeRecurringRow

  it('mirando «Todas», cada renglón con dueño dice de qué sucursal es', () => {
    const alta = branchMissing(ALTA_ROWS, '2026-11', '2026-11-04')
    const cerro = branchMissing(CERRO_ROWS, '2026-11', '2026-11-04')
    if (!alta || !cerro) throw new Error('falta lo de una sucursal')
    const data = pendientesData({
      rows: [closeRow(ALTA.id, 'Falta un cierre de Alta Córdoba')],
      summary: summary(),
      recurring: [fixed],
      calendar: CALENDAR,
      due: {
        kind: 'each',
        branches: [
          { name: 'Alta Córdoba', missing: alta },
          { name: 'Cerro', missing: cerro },
        ],
      },
      branch: viewingAll(),
    })
    expect(data.para_hoy).toEqual([
      expect.objectContaining({ que: 'Falta un cierre de Alta Córdoba', sucursal: 'Alta Córdoba' }),
    ])
    expect(data.gastos_fijos).toEqual([expect.objectContaining({ id: 'luz', sucursal: 'Cerro' })])
    // Las que están al día no se nombran.
    expect(data.cierres).toEqual({
      faltan: 1,
      por_sucursal: [
        {
          sucursal: 'Alta Córdoba',
          faltan: 1,
          dias: ['02/11/2026'],
          el_mas_viejo_que_falta: '30/10/2026',
        },
      ],
    })
  })

  it('mirando una sucursal, nada dice de cuál es: todo es de esa', () => {
    const data = pendientesData({
      rows: [closeRow(CERRO.id, 'Falta un cierre')],
      summary: summary(),
      recurring: [fixed],
      calendar: CALENDAR,
      branch: viewing(CERRO),
    })
    expect(data.para_hoy?.[0]).not.toHaveProperty('sucursal')
    expect(data.gastos_fijos?.[0]).not.toHaveProperty('sucursal')
    // Sin lo que debía cada día, el calendario de siempre.
    expect(data.cierres).toMatchObject({ faltan: 1, el_mas_viejo_que_falta: '30/10/2026' })
  })
})

// ─── El cierre de mes ────────────────────────────────────────────────────────

describe('el cierre de mes es de la empresa, pero los cierres del día que faltan tienen dueño', () => {
  const parts = {
    month: '2026-10',
    today: '2026-11-05',
    canWrite: true,
    base: '/hub/administracion',
    period: {
      id: 'p-2026-10',
      fiscalYearId: 'fy',
      kind: 'month',
      month: '2026-10-01',
      startsOn: '2026-10-01',
      endsOn: '2026-10-31',
      status: 'open',
      closedAt: null,
      closedByName: null,
      numberFrom: null,
      numberTo: null,
      entriesCount: null,
      debitTotalCents: null,
      ivaSettlementDocumentId: null,
    },
    earlierOpen: null,
    settings: { openingStatus: 'posted', cuit: '30111111112' },
    calendar: {
      days: [{ date: '2026-10-01', status: 'loaded', totalCents: 100 }],
      soldCents: 100,
      loadedDays: 1,
      missingDays: 0,
      serviceDay: '2026-11-05',
    },
    checklist: {
      canClose: true,
      blockers: [],
      warnings: [
        {
          key: 'missing_daily_closes',
          label: 'Faltan 4 cierres del día.',
          detail: {
            count: 4,
            dates: ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23'],
            branches: [
              { branch_id: ALTA.id, name: 'Alta Córdoba', count: 1, dates: ['2026-10-20'] },
              {
                branch_id: CERRO.id,
                name: 'Cerro',
                count: 3,
                dates: ['2026-10-21', '2026-10-22', '2026-10-23'],
              },
            ],
          },
          amountCents: null,
          count: 4,
        },
      ],
      info: [],
      iva: null,
      entriesCount: 12,
      debitTotalCents: 500_00,
    },
  } as unknown as Parameters<typeof monthReviewData>[0]

  it('con las sucursales del bar, cada una con los suyos', () => {
    const data = monthReviewData({ ...parts, branches: reviewBranches(viewingAll()) })
    const closes = data.revision?.find((row) => row.que === 'Cierres del día')
    expect(closes?.avisos).toEqual([
      expect.stringMatching(/^En Alta Córdoba falta 1 cierre del día/),
      expect.stringMatching(/^En el Cerro faltan 3 cierres del día/),
    ])
  })
})

// ─── El cierre del día, puro ─────────────────────────────────────────────────

function cierre(fixture: ReturnType<typeof twoBranches>, patch: Partial<CierreDraft>): CierreDraft {
  const catalog = catalogOf({ ...fixture.f, ctx: fixture.ctx }, TENANT)
  return {
    date: '2026-10-05',
    methods: closeMethodsOf(catalog),
    sales: [],
    cashCountedCents: null,
    invoiced: [],
    salesPoints: [...fixture.ctx.salesPoints.values()],
    rangeDefaults: [],
    existing: [],
    shift: null,
    controlTotalCents: null,
    reason: null,
    ctx: fixture.ctx,
    limits: { booksStart: '2026-10-01', serviceDay: '2026-10-31', firstOpenDate: null },
    ...patch,
  }
}

const sale = (method: string, cents: number) => ({ method, cents, customers: [] })

describe('el cierre del día es de una sucursal', () => {
  it('el efectivo del Cerro entra a la caja en efectivo del Cerro, también en el asiento', () => {
    const fixture = twoBranches({ cerroCash: true })
    const catalog = catalogOf({ ...fixture.f, ctx: fixture.ctx }, TENANT)
    const plan = cierrePlan(
      cierre(fixture, {
        sales: [sale('efectivo', 35_000_000), sale('debito', 41_000_000)],
        cashCountedCents: 35_000_000,
        branchId: CERRO.id,
        branchName: 'Cerro',
        cashBoxes: closeCashBoxesOf(catalog, CERRO.id, NO_CASH_CERRO),
      }),
    )
    if (!plan.ok) throw new Error(plan.message)
    expect(plan.values.branchId).toBe(CERRO.id)
    expect(salesCloseSchema.safeParse({ ...plan.values, ...META }).success).toBe(true)
    expect(plan.ticket.rows).toContainEqual({ label: 'Efectivo entra a', value: 'Caja Cerro' })
    // El motor de verdad, con la misma sucursal: el efectivo va a «Caja Cerro», nunca a la de Alta Córdoba.
    const preview = previewDocumentForm('sales_close', plan.values, fixture.ctx)
    if (!preview.ok) throw new Error(preview.message)
    const accounts = preview.preview.flatMap((entry) => entry.lines.map((line) => line.accountName))
    expect(accounts).toContain('Caja Cerro')
    expect(accounts).not.toContain('Caja')
  })

  it('sin caja en efectivo, el efectivo no se carga ni se cuenta; lo demás sí', () => {
    const fixture = twoBranches()
    const catalog = catalogOf({ ...fixture.f, ctx: fixture.ctx }, TENANT)
    const boxes = closeCashBoxesOf(catalog, CERRO.id, NO_CASH_CERRO)
    const base = { branchId: CERRO.id, branchName: 'Cerro', cashBoxes: boxes }
    const cash = cierrePlan(cierre(fixture, { ...base, sales: [sale('efectivo', 1_000_00)] }))
    expect(cash).toEqual({ ok: false, message: NO_CASH_CERRO })
    const counted = cierrePlan(
      cierre(fixture, { ...base, sales: [sale('debito', 1_000_00)], cashCountedCents: 0 }),
    )
    expect(counted).toEqual({ ok: false, message: NO_CASH_CERRO })
    const card = cierrePlan(cierre(fixture, { ...base, sales: [sale('debito', 1_000_00)] }))
    expect(card.ok).toBe(true)
  })

  it('el cierre que ya está ese día es el de esa sucursal', () => {
    const fixture = twoBranches()
    const plan = cierrePlan(
      cierre(fixture, {
        sales: [sale('debito', 1_000_00)],
        existing: [{ title: 'Cierre del día', totalCents: 500_00 }],
        branchId: CERRO.id,
        branchName: 'Cerro',
      }),
    )
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.message).toMatch(/^Ese día ya hay un cierre del Cerro \(/)
  })

  it('los objetivos y el plan de pagos llevan su sucursal; sin ella, como siempre', () => {
    const targets = objetivosPorDia({
      days: [{ day: '2026-11-02', targetCents: 50_000_00, note: null }],
      current: [],
      branchId: CERRO.id,
    })
    if (!targets.ok) throw new Error(targets.message)
    expect(targets.values).toEqual({
      items: [{ day: '2026-11-02', targetCents: 50_000_00 }],
      branchId: CERRO.id,
    })
    expect(salesTargetsSchema.safeParse(targets.values).success).toBe(true)
    const plain = objetivosPorDia({
      days: [{ day: '2026-11-02', targetCents: 50_000_00, note: null }],
      current: [],
    })
    expect(plain.ok && plain.values).toEqual({
      items: [{ day: '2026-11-02', targetCents: 50_000_00 }],
    })

    const party = '00000000-0000-4000-8000-00000000000a'
    const plan = planSemanaPlan({
      weekStart: '2026-11-02',
      items: [{ partyId: party, name: 'Hielo', cents: 45_000_00 }],
      current: [],
      branchId: CERRO.id,
    })
    if (!plan.ok) throw new Error(plan.message)
    expect(plan.values.branchId).toBe(CERRO.id)
    expect(saveWeekBudgetsSchema.safeParse(plan.values).success).toBe(true)
  })
})

// ─── Las herramientas, de punta a punta ──────────────────────────────────────

describe('las lecturas de Ventas usan la sucursal que se mira', () => {
  beforeEach(() => {
    // `serviceDayInCordoba()`: el 31/10 a la tarde, como el «hoy» del contexto de prueba.
    vi.useFakeTimers({ now: new Date('2026-10-31T18:00:00.000Z'), toFake: ['Date'] })
  })
  afterEach(() => vi.useRealTimers())

  const OCT = { from: '2026-10-01', to: '2026-10-31' }

  it('ver_proyeccion: la de esa sucursal; en «Todas», la suma', async () => {
    vi.mocked(getSalesProjection).mockResolvedValue([])
    const cerro = await runTool(ventasReadTools, 'ver_proyeccion', {}, as(viewing(CERRO)))
    expect(getSalesProjection).toHaveBeenLastCalledWith(TENANT, OCT, { pos: false }, CERRO.id)
    expect(cerro).toMatchObject({ kind: 'data', data: { sucursal: 'Cerro' } })
    const all = await runTool(ventasReadTools, 'ver_proyeccion', {}, as(viewingAll()))
    // En «Todas» se resuelve de a una sucursal, como en la pantalla: van las dos.
    expect(getSalesProjection).toHaveBeenLastCalledWith(
      TENANT,
      OCT,
      { pos: false, branchIds: [ALTA.id, CERRO.id] },
      null,
    )
    expect(all).toMatchObject({ kind: 'data', data: { sucursal: 'Todas' } })
  })

  it('ver_cierres_faltantes en «Todas»: una lectura por sucursal y lo de cada una', async () => {
    vi.mocked(getDailyCloseCalendar).mockResolvedValue({
      ...CALENDAR,
      month: '2026-10-01',
      days: [],
      serviceDay: '2026-10-31',
    })
    const oct = (rows: ProjectionSourceDay[]) =>
      rows.map((row, i) => ({ ...row, day: `2026-10-${String(20 + i).padStart(2, '0')}` }))
    vi.mocked(getSalesProjection).mockImplementation(async (_t, _r, _o, branchId) =>
      branchId === ALTA.id ? oct(ALTA_ROWS) : oct(CERRO_ROWS),
    )
    const result = await runTool(ventasReadTools, 'ver_cierres_faltantes', {}, as(viewingAll()))
    expect(getDailyCloseCalendar).toHaveBeenCalledWith(TENANT, '2026-10', {
      serviceDay: '2026-10-31',
      branchId: null,
    })
    expect(vi.mocked(getSalesProjection).mock.calls.map((call) => call[3])).toEqual([
      ALTA.id,
      CERRO.id,
    ])
    // Del 20 al 25/10 Alta Córdoba cargó uno sí y uno no: le faltan el 21, el 23 y el 25.
    expect(result).toMatchObject({
      kind: 'data',
      data: {
        sucursal: 'Todas',
        faltan: 3,
        por_sucursal: [
          {
            sucursal: 'Alta Córdoba',
            faltan: 3,
            dias: [{ fecha: '21/10/2026' }, { fecha: '23/10/2026' }, { fecha: '25/10/2026' }],
          },
          {
            sucursal: 'Cerro',
            faltan: 0,
            nota: expect.stringContaining('Todavía no hace cierres'),
          },
        ],
      },
    })
  })

  it('ver_cierres_faltantes mirando el Cerro: su calendario y lo que debe él', async () => {
    vi.mocked(getDailyCloseCalendar).mockResolvedValue({ ...CALENDAR, month: '2026-10-01' })
    vi.mocked(getSalesProjection).mockResolvedValue(CERRO_ROWS)
    const result = await runTool(ventasReadTools, 'ver_cierres_faltantes', {}, as(viewing(CERRO)))
    expect(getDailyCloseCalendar).toHaveBeenCalledWith(TENANT, '2026-10', {
      serviceDay: '2026-10-31',
      branchId: CERRO.id,
    })
    expect(getSalesProjection).toHaveBeenCalledWith(TENANT, OCT, {}, CERRO.id)
    // El calendario cuenta desde el arranque de los libros; el Cerro todavía no debe nada.
    expect(result).toMatchObject({ data: { sucursal: 'Cerro', faltan: 0 } })
  })

  it('ver_por_cobrar, ver_lo_que_llego y ver_medios_de_cobro, con la sucursal', async () => {
    const { ctx } = twoBranches()
    vi.mocked(listParties).mockResolvedValue({
      rows: [],
      totals: { debtCents: 0, overdueCents: 0, dueSoonCents: 0, creditCents: 0, count: 0 },
      asOf: TEX_CTX.today,
    })
    vi.mocked(getNetByMethod).mockResolvedValue([])
    const efectivo = [...ctx.methods.values()].find((m) => m.name === 'Efectivo')
    if (!efectivo) throw new Error('falta el efectivo')
    vi.mocked(listSalesMethods).mockResolvedValue([
      {
        ...efectivo,
        treasuryName: 'Caja',
        partyName: null,
        active: true,
        systemKey: null,
        updatedAt: '2026-10-01T12:00:00Z',
      },
    ])
    const cerro = as(viewing(CERRO))
    expect(await runTool(ventasReadTools, 'ver_por_cobrar', {}, cerro)).toMatchObject({
      data: { sucursal: 'Cerro' },
    })
    expect(listParties).toHaveBeenCalledWith(TENANT, {
      group: 'receivables',
      asOf: TEX_CTX.today,
      branchId: CERRO.id,
    })
    await runTool(ventasReadTools, 'ver_lo_que_llego', { mes: '2026-10' }, cerro)
    expect(getNetByMethod).toHaveBeenCalledWith(TENANT, OCT, CERRO.id)
    const methods = await runTool(ventasReadTools, 'ver_medios_de_cobro', {}, cerro)
    expect(methods).toMatchObject({
      data: { sucursal: 'Cerro', filas: [{ nombre: 'Efectivo', aviso: NO_CASH_CERRO }] },
    })
  })
})

// ─── El Resumen, de punta a punta ────────────────────────────────────────────

function balance(debtCents: number): PartyBalanceRow {
  return { debtCents } as PartyBalanceRow
}

function stubHome(attention: SummaryAttentionItem[] = []) {
  vi.mocked(getSummary).mockResolvedValue(summary({ attention }))
  vi.mocked(getAccountingSettings).mockResolvedValue(SETTINGS)
  vi.mocked(listRecurringExpenses).mockResolvedValue([])
  vi.mocked(listRecurringPayments).mockResolvedValue(new Map())
  vi.mocked(getPayrollReport).mockResolvedValue({
    month: '2026-10',
    employees: [],
    accrual: null,
  } as never)
  vi.mocked(getWeekPlan).mockResolvedValue([])
  vi.mocked(getOnboarding).mockResolvedValue(null)
  vi.mocked(getIntegrationAttention).mockResolvedValue([])
  vi.mocked(getSupplierCategoryCount).mockResolvedValue({ total: 0, withoutCategory: 0 })
  vi.mocked(getDailyCloseCalendar).mockResolvedValue({ ...CALENDAR, month: '2026-10-01' })
  vi.mocked(listParties).mockResolvedValue({
    rows: [],
    totals: { debtCents: 0, overdueCents: 0, dueSoonCents: 0, creditCents: 0, count: 0 },
    asOf: TEX_CTX.today,
  })
  vi.mocked(listPartyBalances).mockImplementation(async (_t, params) =>
    params.branchId === ALTA.id ? [balance(200_000_00)] : [balance(100_000_00)],
  )
  vi.mocked(getSalesProjection).mockImplementation(async (_t, _r, _o, branchId) =>
    branchId === CERRO.id
      ? []
      : [day('2026-10-30', { closes: 1, closesDue: 1, salonCents: 400_000_00 })],
  )
}

describe('el Resumen de Tex es el de la pantalla, con la sucursal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-10-31T18:00:00.000Z'), toFake: ['Date'] })
  })
  afterEach(() => vi.useRealTimers())

  it('ver_resumen mirando el Cerro: todo lo suyo', async () => {
    stubHome()
    const result = await runTool(resumenReadTools, 'ver_resumen', {}, as(viewing(CERRO)))
    expect(getSummary).toHaveBeenCalledWith(TENANT, { asOf: TEX_CTX.today }, CERRO.id)
    expect(listParties).toHaveBeenCalledWith(TENANT, {
      group: 'receivables',
      asOf: TEX_CTX.today,
      branchId: CERRO.id,
    })
    expect(result).toMatchObject({ kind: 'data', data: { sucursal: 'Cerro' } })
    // Mirando una sucursal no se parte nada.
    expect(listPartyBalances).not.toHaveBeenCalled()
  })

  it('ver_resumen en «Todas»: la suma y la parte de cada sucursal', async () => {
    stubHome()
    const result = await runTool(resumenReadTools, 'ver_resumen', {}, as(viewingAll()))
    expect(getSummary).toHaveBeenCalledWith(TENANT, { asOf: TEX_CTX.today }, null)
    expect(result).toMatchObject({
      kind: 'data',
      data: {
        sucursal: 'Todas',
        le_debes: {
          total: '$ 300.000',
          por_sucursal: [
            { sucursal: 'Alta Córdoba', monto: '$ 200.000' },
            { sucursal: 'Cerro', monto: '$ 100.000' },
          ],
        },
      },
    })
  })

  it('ver_pendientes en «Todas»: los cierres que faltan, uno por sucursal y diciendo de cuál', async () => {
    const notice = (branchId: string, branchName: string, count: number): SummaryAttentionItem => ({
      kind: 'missing_daily_close',
      refId: null,
      label: 'Faltan cierres del día.',
      amountCents: null,
      date: '2026-10-20',
      days: null,
      partyId: null,
      count,
      branchId,
      branchName,
    })
    stubHome([notice(ALTA.id, 'Alta Córdoba', 1), notice(CERRO.id, 'Cerro', 3)])
    vi.mocked(getSalesProjection).mockImplementation(async (_t, _r, _o, branchId) =>
      branchId === CERRO.id ? CERRO_ROWS : ALTA_ROWS,
    )
    const result = await runTool(resumenReadTools, 'ver_pendientes', {}, as(viewingAll()))
    if (result.kind !== 'data') throw new Error('no leyó')
    const data = result.data as {
      sucursal: string
      para_hoy: Array<{ que: string; sucursal?: string; pantalla?: string }>
      cierres: { por_sucursal: Array<{ sucursal: string }> }
    }
    expect(data.sucursal).toBe('Todas')
    const closes = data.para_hoy.filter((row) => row.pantalla === 'ventas.cierre')
    expect(closes.map((row) => row.sucursal)).toEqual(['Alta Córdoba', 'Cerro'])
    expect(closes[1]?.que).toBe('Faltan 3 cierres del Cerro')
    expect(data.cierres.por_sucursal.map((row) => row.sucursal)).toEqual(['Alta Córdoba'])
  })
})

// ─── Lo que se prepara en Ventas ─────────────────────────────────────────────

describe('lo que se prepara en Ventas lleva su sucursal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-10-31T18:00:00.000Z'), toFake: ['Date'] })
  })
  afterEach(() => vi.useRealTimers())

  it('mirando «Todas», el cierre, el cobro, la factura y los objetivos preguntan en cuál', async () => {
    twoBranches()
    const ctx = as(viewingAll())
    const cases: Array<[string, Record<string, unknown>]> = [
      ['preparar_cierre', { fecha: '2026-10-05', ventas: [{ medio: 'debito', monto: 1000 }] }],
      ['preparar_cobro', { quien: 'pedidosya', entro: 1000 }],
      ['preparar_factura_venta', { cliente: 'empresa x', numero: 88, total: 726_000 }],
      ['preparar_objetivos', { dias: [{ fecha: '2026-11-02', objetivo: 500_000 }] }],
    ]
    for (const [name, input] of cases) {
      expect(asError(await runTool(ventasActionTools, name, input, ctx)), name).toContain(QUESTION)
    }
    expect(runPreviewDocument).not.toHaveBeenCalled()
  })

  it('el cierre del Cerro: sus cierres, sus números y su caja en efectivo', async () => {
    twoBranches({ cerroCash: true })
    const prepared = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_cierre',
        {
          fecha: '2026-10-05',
          ventas: [
            { medio: 'efectivo', monto: 350_000 },
            { medio: 'debito', monto: 410_000 },
          ],
          efectivo_contado: 350_000,
          sucursal: 'cerro',
        },
        as(viewingAll()),
      ),
    )
    expect(listDocuments).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ kinds: ['sales_close'], branch: { ids: [CERRO.id] } }),
    )
    expect(getSalesRangeDefaults).toHaveBeenCalledWith(TENANT, CERRO.id)
    expect(values(prepared).branchId).toBe(CERRO.id)
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro' })
    expect(rowValue(prepared.ticket, 'Efectivo entra a')).toBe('Caja Cerro')
    expect(accountsOf(prepared)).toContain('Caja Cerro')
  })

  it('el Cerro sin caja en efectivo: Tex lo dice y manda a Ajustes › Cajas', async () => {
    twoBranches()
    expect(
      asError(
        await runTool(
          ventasActionTools,
          'preparar_cierre',
          { fecha: '2026-10-05', ventas: [{ medio: 'efectivo', monto: 1000 }] },
          as(viewing(CERRO)),
        ),
      ),
    ).toBe(NO_CASH_CERRO)
    expect(runPreviewDocument).not.toHaveBeenCalled()
    // Sin efectivo, el cierre del Cerro se prepara igual.
    const card = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_cierre',
        { fecha: '2026-10-05', ventas: [{ medio: 'debito', monto: 1000 }] },
        as(viewing(CERRO)),
      ),
    )
    expect(values(card).branchId).toBe(CERRO.id)
  })

  it('mirando Alta Córdoba, el efectivo va a su caja de siempre', async () => {
    twoBranches({ cerroCash: true })
    const prepared = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_cierre',
        { fecha: '2026-10-05', ventas: [{ medio: 'efectivo', monto: 1000 }] },
        as(viewing(ALTA)),
      ),
    )
    expect(values(prepared).branchId).toBe(ALTA.id)
    expect(rowValue(prepared.ticket, 'Efectivo entra a')).toBeUndefined()
    expect(accountsOf(prepared)).toContain('Caja')
    expect(accountsOf(prepared)).not.toContain('Caja Cerro')
  })

  it('el cobro del Cerro: sus ventas pendientes, una caja de ahí o de todo el bar', async () => {
    const { r } = twoBranches({ openItems: ['E10.pya', 'E10.pending'] })
    const input = {
      quien: 'pedidosya',
      entro: 900_000,
      fecha: '2026-10-25',
      descuentos: [{ tipo: 'comision', monto: 100_000 }],
      factura_comision: { modo: 'no_factura' },
    }
    vi.mocked(listOpenItems).mockImplementation(async (_t, params) =>
      params.side === 'debt' ? [{ lineId: r.item('E10.pya') } as never] : [],
    )
    const prepared = asPrepared(
      await runTool(ventasActionTools, 'preparar_cobro', input, as(viewing(CERRO))),
    )
    expect(listOpenItems).toHaveBeenCalledWith(TENANT, {
      partyId: expect.any(String),
      side: 'debt',
      branchId: CERRO.id,
    })
    expect(listOpenItems).toHaveBeenCalledWith(TENANT, {
      partyId: expect.any(String),
      side: 'credit',
      branchId: CERRO.id,
    })
    const sent = values(prepared) as { branchId: string; applications: Array<{ lineId: string }> }
    expect(sent.branchId).toBe(CERRO.id)
    expect(sent.applications.map((a) => a.lineId)).toEqual([r.item('E10.pya')])
    expect(collectionSchema.safeParse({ ...sent, ...META }).success).toBe(true)
    expect(rowValue(prepared.ticket, 'Entra a')).toBe('Banco Nación')

    // Lo pendiente de otra sucursal no se cobra desde el Cerro.
    vi.mocked(listOpenItems).mockResolvedValue([])
    const none = asPrepared(
      await runTool(ventasActionTools, 'preparar_cobro', input, as(viewing(CERRO))),
    )
    expect((values(none) as { applications: unknown[] }).applications).toEqual([])

    // Una caja de Alta Córdoba no recibe un cobro del Cerro.
    expect(
      asError(
        await runTool(
          ventasActionTools,
          'preparar_cobro',
          { ...input, caja: 'Caja' },
          as(viewing(CERRO)),
        ),
      ),
    ).toMatch(/^Esa caja es de otra sucursal/)
  })

  it('mirando «Todas», la caja de un local dice de qué sucursal es el cobro', async () => {
    twoBranches({ cerroCash: true, openItems: ['E10.pya'] })
    vi.mocked(listOpenItems).mockResolvedValue([])
    const prepared = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_cobro',
        { quien: 'pedidosya', entro: 900_000, caja: 'Caja Cerro', ventas: 'a_cuenta' },
        as(viewingAll()),
      ),
    )
    expect(values(prepared).branchId).toBe(CERRO.id)
  })

  it('la factura de venta del Cerro, con su cobro', async () => {
    twoBranches()
    const prepared = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_factura_venta',
        { cliente: 'empresa x', numero: 88, total: 726_000, fecha: '2026-10-20', cobrada: {} },
        as(viewing(CERRO)),
      ),
    )
    const sent = values(prepared)
    expect(sent.branchId).toBe(CERRO.id)
    expect(salesInvoiceSchema.safeParse({ ...sent, ...META }).success).toBe(true)
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro' })
    expect(rowValue(prepared.ticket, 'Cobrada en')).toBe('Banco Nación')
  })

  it('los objetivos del Cerro: copia lo suyo y se guardan en él', async () => {
    twoBranches()
    vi.mocked(listSalesTargets).mockImplementation(async (_t, range, branchId) =>
      range.from === '2026-10-01' && branchId === CERRO.id
        ? [{ day: '2026-10-05', targetCents: 50_000_000 }]
        : [],
    )
    const ctx = as(viewingAll())
    const prepared = asPrepared(
      await runTool(
        ventasActionTools,
        'preparar_objetivos',
        { copiar: { mes: '2026-11' }, sucursal: 'Cerro' },
        ctx,
      ),
    )
    expect(vi.mocked(listSalesTargets).mock.calls.map((call) => call[2])).toEqual([
      CERRO.id,
      CERRO.id,
    ])
    expect(prepared.payload).toEqual({
      items: [{ day: '2026-11-02', targetCents: 50_000_000 }],
      branchId: CERRO.id,
    })
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro' })
    vi.mocked(saveSalesTargets).mockResolvedValue({
      ok: true,
      data: { saved: 1, deleted: 0 },
      message: 'Listo: quedó guardado.',
    })
    const executor = ventasExecutors[prepared.executor]
    if (!executor) throw new Error('falta el ejecutor')
    await executor.run(prepared.payload, ctx)
    expect(saveSalesTargets).toHaveBeenCalledWith(TEX_CTX.slug, {
      items: [{ day: '2026-11-02', targetCents: 50_000_000 }],
      branchId: CERRO.id,
    })
  })

  it('el plan de pagos ya se arma desde el Cerro, en el Cerro', async () => {
    const { f } = twoBranches()
    const cerro = as(viewing(CERRO))
    const prepared = asPrepared(
      await runTool(
        comprasActionTools,
        'preparar_plan_semana',
        { semana: '2026-11-05', pagos: [{ proveedor: 'coca', monto: 450_000 }] },
        cerro,
      ),
    )
    expect(getWeekPlan).toHaveBeenCalledWith(TENANT, '2026-11-02', CERRO.id)
    expect(prepared.payload).toEqual({
      weekStart: '2026-11-02',
      items: [{ partyId: f.party('cocacola').id, amountCents: 45_000_000 }],
      branchId: CERRO.id,
    })
    expect(prepared.ticket.rows[0]).toEqual({ label: 'Sucursal', value: 'Cerro' })
    vi.mocked(saveWeekBudgets).mockResolvedValue({
      ok: true,
      data: { saved: 1 },
      message: 'Listo: quedó guardado.',
    })
    const executor = comprasExecutors[prepared.executor]
    if (!executor) throw new Error('falta el ejecutor')
    await executor.run(prepared.payload, cerro)
    expect(saveWeekBudgets).toHaveBeenCalledWith(
      TEX_CTX.slug,
      expect.objectContaining({ branchId: CERRO.id }),
    )

    // Mirando «Todas», pregunta en cuál.
    expect(
      asError(
        await runTool(
          comprasActionTools,
          'preparar_plan_semana',
          { pagos: [{ proveedor: 'coca', monto: 1 }] },
          as(viewingAll()),
        ),
      ),
    ).toContain(QUESTION)
  })
})
