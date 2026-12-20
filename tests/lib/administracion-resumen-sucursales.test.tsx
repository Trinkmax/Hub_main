// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * El Resumen de Administración por sucursal (entrega 2), lo que se muestra:
 *
 * - Mirando «Todas», cada sucursal que debe cierres tiene su renglón en «Para hoy», que dice de cuál es
 *   («Faltan 3 cierres del Cerro») y lleva al cierre de ESA sucursal (`?sucursal=`), con su etiqueta.
 * - Con una sucursal elegida, lo de siempre, pero lo que falta es lo de ella: una sucursal que todavía no
 *   hace cierres no debe ninguno.
 * - Los números del panel llevan la parte de cada sucursal mirando «Todas».
 * - Los avisos del cierre de mes dicen lo de cada sucursal.
 */

const ui = vi.hoisted(() => ({ context: null as unknown, books: true }))

vi.mock('next/navigation', () => ({
  usePathname: () => '/hub/administracion',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/administracion/accounting-provider', () => ({
  useAccounting: () => ({
    tenantSlug: 'hub',
    today: '2026-11-25',
    access: { read: true, write: true, admin: true },
    readOnly: false,
    openAction: () => {},
    closeAction: () => {},
    books: ui.books,
  }),
  useBooks: () => ui.books,
}))
// La sucursal que se mira, del lado del navegador (la etiqueta y la barrita la leen de acá).
vi.mock('@/components/branches/branch-scope-provider', () => ({
  useBranchScope: () => ui.context,
}))

import { HeroBlock } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/hero-block'
import type { HomeData } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/home-data'
import {
  heroSplits,
  paraHoyRows,
} from '@/app/(manager)/[tenantSlug]/administracion/_resumen/para-hoy'
import { ParaHoyBlock } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/para-hoy-block'
import {
  closeReview,
  type ReviewInput,
} from '@/app/(manager)/[tenantSlug]/administracion/libros/cierres/_lib/review'
import { branchWithArticle, ofBranch } from '@/lib/accounting/branch-words'
import { closeWarningText } from '@/lib/accounting/close-warnings'
import {
  buildSetup,
  buildToday,
  type HomeBranchView,
  type HomeRecurringRow,
  type SetupStrip,
  type TodayInput,
} from '@/lib/accounting/home'
import type { PayrollEmployee } from '@/lib/accounting/payroll'
import { buildProjection, type ProjectionSourceDay } from '@/lib/accounting/projection'
import type { AccountingSettings } from '@/lib/accounting/queries/settings'
import type { AccSummary, SummaryAttentionItem } from '@/lib/accounting/queries/summary'
import type { BranchRef } from '@/lib/branches/types'
import { eachIsoDay } from '@/lib/dates'

afterEach(() => {
  ui.context = null
})

const BASE = '/hub/administracion'
/** Miércoles 25 de noviembre de 2026: ayer fue el martes 24. */
const TODAY = '2026-11-25'
const AC_ID = '6011ae59-1a30-4119-a45b-4152b1ba10ed'
const CERRO_ID = '6380c468-cf88-495c-a0f3-85e42279a355'
const NB = String.fromCharCode(160)

const branch = (id: string, name: string, slug: string, isDefault: boolean): BranchRef => ({
  id,
  name,
  shortName: isDefault ? 'A. Córdoba' : null,
  slug,
  color: isDefault ? '#2f5d50' : '#a8452d',
  address: null,
  position: isDefault ? 0 : 1,
  isDefault,
  openedOn: null,
  seatCapacity: null,
})
const AC = branch(AC_ID, 'Alta Córdoba', 'alta-cordoba', true)
const CERRO = branch(CERRO_ID, 'Cerro', 'cerro', false)
const ALL: HomeBranchView = { branches: [AC, CERRO], isAll: true }
const ONLY_CERRO: HomeBranchView = { branches: [AC, CERRO], isAll: false }
const ONLY_AC: HomeBranchView = { branches: [AC, CERRO], isAll: false }

/** El contexto del navegador mirando «Todas» (o una sola, con `current`). */
function browserScope(current: BranchRef | null) {
  const branches = [AC, CERRO]
  return {
    scope: {
      branches,
      isAll: current === null,
      ids: current ? [current.id] : branches.map((b) => b.id),
      multi: true,
      canAll: true,
      unrestricted: true,
      source: 'cookie',
      currentId: current?.id ?? null,
      deviceId: null,
    },
    current,
    byId: new Map(branches.map((b) => [b.id, b])),
  }
}

function notice(over: Partial<SummaryAttentionItem>): SummaryAttentionItem {
  return {
    kind: 'missing_daily_close',
    refId: null,
    label: 'Faltan cierres del día.',
    amountCents: null,
    date: null,
    days: null,
    partyId: null,
    count: null,
    ...over,
  }
}

function summaryOf(attention: SummaryAttentionItem[] = []): AccSummary {
  return {
    asOf: TODAY,
    treasuries: [],
    availableCents: 0,
    cardDebtCents: 0,
    pendingWalletCents: 0,
    payables: { totalCents: 0, overdueCents: 0, dueWeekCents: 0, partiesRed: 0 },
    receivables: null,
    ivaMonth: null,
    monthToDate: { soldCents: 0, purchasesAndExpensesCents: 0 },
    attention,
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
  }
}

/** Noviembre día por día, con lo que dice la base de cada uno (`closes`, `closesDue`, lo vendido). */
function november(dayOf: (day: string) => Partial<ProjectionSourceDay> = () => ({})) {
  return buildProjection(
    eachIsoDay('2026-11-01', '2026-11-30').map((day) => ({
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
      ...dayOf(day),
    })),
    { serviceDay: TODAY },
  )
}

function todayInput(over: Partial<TodayInput> = {}): TodayInput {
  return {
    summary: summaryOf(),
    settings: { booksStartDate: '2026-09-01' },
    projection: november(),
    today: TODAY,
    serviceDay: TODAY,
    canWrite: true,
    base: BASE,
    ...over,
  }
}

const closesOf = (input: TodayInput) => buildToday(input).filter((i) => i.id === 'daily_close')

/** Los dos avisos de «Todas»: a Alta Córdoba le falta el de ayer y al Cerro, tres desde el viernes. */
const BOTH = [
  notice({ date: '2026-11-24', count: 1, branchId: AC_ID, branchName: 'Alta Córdoba' }),
  notice({ date: '2026-11-20', count: 3, branchId: CERRO_ID, branchName: 'Cerro' }),
]

describe('la sucursal dicha en una oración', () => {
  it('un sustantivo común lleva artículo; un nombre propio, no', () => {
    expect(ofBranch('Cerro')).toBe('del Cerro')
    expect(ofBranch('Alta Córdoba')).toBe('de Alta Córdoba')
    expect(ofBranch('Centro')).toBe('del Centro')
    expect(ofBranch('Costanera')).toBe('de la Costanera')
    expect(ofBranch('Cañada')).toBe('de la Cañada')
    expect(ofBranch('Güemes')).toBe('de Güemes')
    // Más de una palabra es un nombre propio: sin artículo, nunca queda mal.
    expect(ofBranch('Puerto Madero')).toBe('de Puerto Madero')
    expect(branchWithArticle('Cerro')).toBe('el Cerro')
    expect(branchWithArticle('Alta Córdoba')).toBe('Alta Córdoba')
  })

  it('si el nombre ya trae el artículo, manda ese', () => {
    expect(ofBranch('El Cerro')).toBe('del Cerro')
    expect(ofBranch('La Cañada')).toBe('de la Cañada')
    expect(branchWithArticle('  El   Cerro ')).toBe('el Cerro')
  })
})

describe('«Hoy te toca»: los cierres por sucursal', () => {
  it('en «Todas», una tarjeta por cada sucursal que debe cierres, con su nombre y su link', () => {
    const closes = closesOf(todayInput({ summary: summaryOf(BOTH), branch: ALL }))
    expect(closes).toEqual([
      {
        id: 'daily_close',
        title: 'Falta el cierre de ayer de Alta Córdoba',
        status: 'Falta el del martes 24/11.',
        tone: 'warn',
        done: false,
        action: {
          kind: 'href',
          href: `${BASE}/ventas/cierre?fecha=2026-11-24&sucursal=alta-cordoba`,
          label: 'Cargar el del martes 24/11',
        },
        covers: ['missing_daily_close'],
        branchId: AC_ID,
        detail: 'martes 24/11',
      },
      {
        id: 'daily_close',
        title: 'Faltan 3 cierres del Cerro',
        status: 'Empezá por el 20/11.',
        tone: 'warn',
        done: false,
        action: {
          kind: 'href',
          href: `${BASE}/ventas/cierre?fecha=2026-11-20&sucursal=cerro`,
          label: 'Cargar el del viernes 20/11',
        },
        covers: ['missing_daily_close'],
        branchId: CERRO_ID,
        detail: 'empezá por el viernes 20/11',
      },
    ])
  })

  it('un solo cierre que no es el de ayer', () => {
    const [close] = closesOf(
      todayInput({
        summary: summaryOf([
          notice({ date: '2026-11-22', count: 1, branchId: CERRO_ID, branchName: 'Cerro' }),
        ]),
        branch: ALL,
      }),
    )
    expect(close).toMatchObject({
      title: 'Falta un cierre del Cerro',
      detail: 'domingo 22/11',
      action: { href: `${BASE}/ventas/cierre?fecha=2026-11-22&sucursal=cerro` },
      branchId: CERRO_ID,
    })
  })

  it('en «Todas» con una sola que debe, solo esa: la otra está al día', () => {
    const closes = closesOf(
      todayInput({ summary: summaryOf([BOTH[1] as SummaryAttentionItem]), branch: ALL }),
    )
    expect(closes.map((c) => c.title)).toEqual(['Faltan 3 cierres del Cerro'])
  })

  it('el nombre sale de las sucursales que se ven si la base no lo manda', () => {
    const [close] = closesOf(
      todayInput({
        summary: summaryOf([notice({ date: '2026-11-24', count: 1, branchId: CERRO_ID })]),
        branch: ALL,
      }),
    )
    expect(close?.title).toBe('Falta el cierre de ayer del Cerro')
  })

  it('sin las sucursales (Tex) y con avisos de dos, igual va una por sucursal, sin el link a cada una', () => {
    const closes = closesOf(todayInput({ summary: summaryOf(BOTH) }))
    expect(closes.map((c) => c.title)).toEqual([
      'Falta el cierre de ayer de Alta Córdoba',
      'Faltan 3 cierres del Cerro',
    ])
    expect(closes[1]?.action).toMatchObject({ href: `${BASE}/ventas/cierre?fecha=2026-11-20` })
  })

  it('con una sucursal elegida, lo de siempre (no hace falta nombrarla) y con lo que dice la base de ella', () => {
    const [close] = closesOf(
      todayInput({
        summary: summaryOf([BOTH[1] as SummaryAttentionItem]),
        branch: ONLY_CERRO,
        // La proyección del Cerro: se deben desde el viernes 20 (antes, todavía no hacía cierres).
        projection: november((day) => ({ closesDue: day >= '2026-11-20' ? 1 : 0 })),
      }),
    )
    expect(close).toEqual({
      id: 'daily_close',
      title: 'Los cierres del día',
      status: 'Faltan 5: empezá por el 20/11.',
      tone: 'warn',
      done: false,
      action: {
        kind: 'href',
        href: `${BASE}/ventas/cierre?fecha=2026-11-20`,
        label: 'Cargar el del viernes 20/11',
      },
      covers: ['missing_daily_close'],
    })
  })

  it('una sucursal que todavía no hace cierres no debe ninguno', () => {
    // El Cerro nunca cargó un cierre: la base dice que no se le debe ninguno, día por día.
    const cerro = november(() => ({ closesDue: 0 }))
    expect(closesOf(todayInput({ branch: ONLY_CERRO, projection: cerro }))[0]).toMatchObject({
      done: true,
      status: 'Al día: no falta ninguno.',
    })
    // Una base de antes (sin `closesDue`): con varias sucursales, un día sin cierre no dice de cuál
    // falta, así que no se reclama nada que la base no avise.
    expect(closesOf(todayInput({ branch: ONLY_CERRO, projection: november() }))[0]).toMatchObject({
      done: true,
    })
    // En un bar de una sola sucursal, la base de antes sigue reclamando los días sin cierre.
    expect(closesOf(todayInput({ projection: november() }))[0]).toMatchObject({
      title: 'Los cierres del día',
      done: false,
    })
  })

  it('la sucursal elegida con el de ayer cargado: hecho, con lo que vendió ella', () => {
    const ac = november((day) => ({
      closesDue: 1,
      closes: day < TODAY ? 1 : 0,
      salonCents: day < TODAY ? 50_000_000 : 0,
    }))
    expect(closesOf(todayInput({ branch: ONLY_AC, projection: ac }))[0]).toMatchObject({
      title: 'El cierre de ayer',
      status: `Cargado · $${NB}500.000`,
      done: true,
    })
  })

  it('en «Todas» sin avisos, un día con el cierre de una sola de las dos que lo deben falta', () => {
    const all = november((day) => ({
      closesDue: 2,
      closes: day < TODAY ? (day === '2026-11-24' ? 1 : 2) : 0,
    }))
    const [close] = closesOf(todayInput({ branch: ALL, projection: all }))
    expect(close).toMatchObject({
      title: 'El cierre de ayer',
      status: 'Falta el del martes 24/11.',
      action: { href: `${BASE}/ventas/cierre?fecha=2026-11-24` },
    })
    expect(close).not.toHaveProperty('branchId')
  })

  it('en un bar de una sola sucursal, el aviso de la base (que dice cuál es) no se nombra', () => {
    const principal = branch('principal', 'Principal', 'principal', true)
    const [close] = closesOf(
      todayInput({
        summary: summaryOf([
          notice({ date: '2026-11-20', count: 3, branchId: 'principal', branchName: 'Principal' }),
        ]),
        branch: { branches: [principal], isAll: false },
        projection: november((day) => ({ closesDue: 1, closes: day < '2026-11-20' ? 1 : 0 })),
      }),
    )
    expect(close).toMatchObject({
      title: 'Los cierres del día',
      status: 'Faltan 5: empezá por el 20/11.',
    })
    expect(close).not.toHaveProperty('branchId')
  })
})

// ─── «Para hoy» ──────────────────────────────────────────────────────────────

const SETUP: SetupStrip = {
  title: 'Puesta en marcha · 5 de 5',
  done: 5,
  total: 5,
  complete: true,
  steps: [],
  next: [],
  guideHref: `${BASE}/guias/como-arrancar#arranque-day1`,
}

function fixedRow(over: Partial<HomeRecurringRow> = {}): HomeRecurringRow {
  return {
    id: 'alquiler',
    name: 'Alquiler del local',
    active: true,
    ended: false,
    monthStatus: 'pending',
    nextDueDate: '2026-11-10',
    loadedDue: null,
    amountCents: 60_000_000,
    remainingDues: null,
    installmentsTotal: null,
    daysToDue: -15,
    remindDaysBefore: 5,
    ...over,
  }
}

const rowsOf = (over: Partial<Parameters<typeof paraHoyRows>[0]> = {}) =>
  paraHoyRows({
    items: buildToday(todayInput({ summary: summaryOf(BOTH), branch: ALL })),
    setup: SETUP,
    setupCountKnown: true,
    summary: summaryOf(BOTH),
    recurring: [],
    weekPlan: null,
    integration: [],
    booksStartDate: '2026-09-01',
    today: TODAY,
    base: BASE,
    ...over,
  })

describe('«Para hoy» por sucursal', () => {
  it('un renglón por cada sucursal que debe cierres, con «Cargar» en el cierre de ESA sucursal', () => {
    expect(rowsOf().filter((row) => row.key === 'close')).toEqual([
      {
        key: 'close',
        title: 'Falta el cierre de ayer de Alta Córdoba',
        detail: 'martes 24/11',
        late: false,
        retry: false,
        action: {
          kind: 'href',
          href: `${BASE}/ventas/cierre?fecha=2026-11-24&sucursal=alta-cordoba`,
          label: 'Cargar',
        },
        branchId: AC_ID,
      },
      {
        key: 'close',
        title: 'Faltan 3 cierres del Cerro',
        detail: 'empezá por el viernes 20/11',
        late: false,
        retry: false,
        action: {
          kind: 'href',
          href: `${BASE}/ventas/cierre?fecha=2026-11-20&sucursal=cerro`,
          label: 'Cargar',
        },
        branchId: CERRO_ID,
      },
    ])
  })

  it('quien solo lee no recibe el renglón (no lo puede cargar)', () => {
    const items = buildToday(todayInput({ summary: summaryOf(BOTH), branch: ALL, canWrite: false }))
    expect(rowsOf({ items }).filter((row) => row.key === 'close')).toEqual([])
  })

  it('un gasto fijo vencido dice de qué sucursal es; una factura de un proveedor, no', () => {
    const fixed = rowsOf({ recurring: [fixedRow({ branchId: CERRO_ID })] }).find(
      (row) => row.key === 'overdue',
    )
    expect(fixed).toMatchObject({ title: 'Alquiler del local', late: true, branchId: CERRO_ID })
    const payable = rowsOf({
      summary: summaryOf([
        notice({
          kind: 'payable_overdue',
          label: 'Coca-Cola · Factura A 0003-00001100',
          amountCents: 12_500_000,
          days: 6,
          partyId: 'p1',
        }),
      ]),
    }).find((row) => row.key === 'overdue')
    expect(payable).toMatchObject({ title: 'Coca-Cola · Factura A 0003-00001100' })
    expect(payable).not.toHaveProperty('branchId')
  })

  it('los cierres van primero, y después lo de siempre en su orden', () => {
    const keys = rowsOf({ recurring: [fixedRow({ branchId: AC_ID })] }).map((row) => row.key)
    expect(keys).toEqual(['close', 'close', 'overdue'])
  })
})

// ─── La parte de cada sucursal en el panel ───────────────────────────────────

function employee(over: Partial<PayrollEmployee>): PayrollEmployee {
  return {
    id: 'e1',
    name: 'Empleado',
    payFrequency: 'monthly',
    active: true,
    notes: null,
    salaryCents: 0,
    advancesCents: 0,
    paidCents: 0,
    movements: [],
    ...over,
  }
}

const soldOf = (cents: number) =>
  november((day) =>
    day === '2026-11-02' ? { closes: 1, closesDue: 1, salonCents: cents } : { closesDue: 1 },
  )

describe('la parte de cada sucursal en los números del panel', () => {
  const input = {
    branchIds: [AC_ID, CERRO_ID],
    today: TODAY,
    debts: {
      [AC_ID]: [{ debtCents: 40_000_000 }, { debtCents: 10_000_000 }],
      [CERRO_ID]: [{ debtCents: 25_000_000 }],
    },
    sold: { [AC_ID]: soldOf(900_000_000), [CERRO_ID]: soldOf(300_000_000) },
    recurring: [
      fixedRow({ id: 'a', branchId: AC_ID, amountCents: 60_000_000 }),
      fixedRow({ id: 'c', branchId: CERRO_ID, amountCents: 30_000_000 }),
    ],
    payments: null,
    employees: [
      employee({ id: 'e1', branchId: AC_ID, salaryCents: 20_000_000, paidCents: 5_000_000 }),
      employee({ id: 'e2', branchId: CERRO_ID, salaryCents: 10_000_000, paidCents: 10_000_000 }),
    ],
  }

  it('lo que se debe, lo que falta de fijos y sueldos y lo vendido, de cada una', () => {
    expect(heroSplits(input)).toEqual({
      debt: { [AC_ID]: 50_000_000, [CERRO_ID]: 25_000_000 },
      fixed: { [AC_ID]: 75_000_000, [CERRO_ID]: 30_000_000 },
      sold: { [AC_ID]: 900_000_000, [CERRO_ID]: 300_000_000 },
    })
  })

  it('si a una sucursal le falta su dato, ese número no se parte; sin nada que partir, tampoco', () => {
    const splits = heroSplits({
      ...input,
      debts: { [AC_ID]: input.debts[AC_ID], [CERRO_ID]: null },
      sold: { [AC_ID]: soldOf(0), [CERRO_ID]: soldOf(0) },
    })
    expect(splits.debt).toBeUndefined()
    expect(splits.sold).toBeUndefined()
    expect(splits.fixed).toBeDefined()
  })

  it('sin gastos fijos ni sueldos que se puedan leer, «falta» no se parte', () => {
    expect(heroSplits({ ...input, recurring: null, employees: null }).fixed).toBeUndefined()
  })
})

// ─── Los avisos del cierre de mes ────────────────────────────────────────────

describe('los avisos del cierre de mes, con lo de cada sucursal', () => {
  const BRANCHES = [AC, CERRO]

  it('los cierres que faltan, por sucursal', () => {
    const detail = {
      count: 4,
      dates: ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-11'],
      branches: [
        {
          branch_id: CERRO_ID,
          name: 'Cerro',
          count: 3,
          dates: ['2026-10-03', '2026-10-04', '2026-10-05'],
        },
        { branch_id: AC_ID, name: 'Alta Córdoba', count: 1, dates: ['2026-10-11'] },
      ],
    }
    expect(closeWarningText('missing_daily_closes', detail, { branches: BRANCHES })).toBe(
      'Faltan 4 cierres del día: 3 en el Cerro (el primero, del 03/10) y 1 en Alta Córdoba (el del 11/10).',
    )
  })

  it('con una sola que debe, en un bar de varias, se dice cuál', () => {
    const one = (count: number, dates: string[]) => ({
      count,
      dates,
      branches: [{ branch_id: CERRO_ID, name: 'Cerro', count, dates }],
    })
    const opts = { branches: BRANCHES }
    expect(closeWarningText('missing_daily_closes', one(1, ['2026-10-03']), opts)).toBe(
      'En el Cerro falta el cierre del día del 03/10.',
    )
    expect(
      closeWarningText('missing_daily_closes', one(2, ['2026-10-03', '2026-10-04']), opts),
    ).toBe('En el Cerro faltan los cierres del día del 03/10 y 04/10.')
    const many = eachIsoDay('2026-10-03', '2026-10-09')
    expect(closeWarningText('missing_daily_closes', one(7, many), opts)).toBe(
      'En el Cerro faltan 7 cierres del día (el primero, del 03/10).',
    )
    // En un bar de una sola sucursal, como siempre.
    expect(closeWarningText('missing_daily_closes', one(1, ['2026-10-03']))).toBe(
      'Falta el cierre del día del 03/10.',
    )
  })

  it('cada caja dice su sucursal, salvo que el nombre ya la diga o sea de todo el bar', () => {
    const detail = {
      count: 3,
      treasuries: [
        { treasury_id: 't1', name: 'Caja Efectivo', branch_id: AC_ID },
        { treasury_id: 't2', name: 'Caja Cerro', branch_id: CERRO_ID },
        { treasury_id: 't3', name: 'Mercado Pago', branch_id: null },
      ],
    }
    expect(closeWarningText('treasuries_not_reconciled', detail, { branches: BRANCHES })).toBe(
      'Sin contar en el mes: Caja Efectivo (Alta Córdoba), Caja Cerro y Mercado Pago.',
    )
    expect(
      closeWarningText(
        'treasury_negative',
        {
          count: 1,
          treasuries: [
            { treasury_id: 't1', name: 'Caja', balance_cents: -500_000, branch_id: CERRO_ID },
          ],
        },
        { branches: BRANCHES },
      ),
    ).toBe(`Caja (Cerro) quedó en descubierto por $${NB}5.000,00 al último día del mes.`)
    // Con una sola sucursal no se nombra.
    expect(closeWarningText('treasuries_not_reconciled', detail, { branches: [AC] })).toBe(
      'Sin contar en el mes: Caja Efectivo, Caja Cerro y Mercado Pago.',
    )
  })

  it('los gastos fijos sin cargar, cada uno con la suya; muchos, cuántos de cada una', () => {
    const items = (names: Array<[string, string]>) => ({
      count: names.length,
      items: names.map(([name, branchId], i) => ({
        recurring_id: `r${i}`,
        name,
        due_date: '2026-10-10',
        branch_id: branchId,
      })),
    })
    const opts = { branches: [AC, CERRO] }
    expect(
      closeWarningText(
        'recurring_not_loaded',
        items([
          ['Alquiler', CERRO_ID],
          ['Internet', AC_ID],
        ]),
        opts,
      ),
    ).toBe('Gastos fijos del mes sin cargar: Alquiler (Cerro) y Internet (Alta Córdoba).')
    expect(
      closeWarningText(
        'recurring_not_loaded',
        items([
          ['A', CERRO_ID],
          ['B', CERRO_ID],
          ['C', CERRO_ID],
          ['D', CERRO_ID],
          ['E', AC_ID],
        ]),
        opts,
      ),
    ).toBe('Hay 5 gastos fijos del mes sin cargar: 4 en el Cerro y 1 en Alta Córdoba.')
  })
})

describe('la pantalla del cierre de mes, con lo de cada sucursal', () => {
  const MISSING = {
    key: 'missing_daily_closes',
    label: '',
    amountCents: null,
    count: 3,
    detail: {
      count: 3,
      dates: ['2026-10-03', '2026-10-04', '2026-10-11'],
      branches: [
        { branch_id: CERRO_ID, name: 'Cerro', count: 2, dates: ['2026-10-03', '2026-10-04'] },
        { branch_id: AC_ID, name: 'Alta Córdoba', count: 1, dates: ['2026-10-11'] },
      ],
    },
  }
  /** Octubre entero con algún cierre cada día: el almanaque (de todo el bar) dice que no falta nada. */
  const FULL_CALENDAR: ReviewInput['calendar'] = {
    days: eachIsoDay('2026-10-01', '2026-10-31').map((date) => ({
      date,
      status: 'loaded' as const,
      totalCents: 100,
    })),
    soldCents: 3100,
    loadedDays: 31,
    missingDays: 0,
    serviceDay: '2026-11-25',
  }
  const reviewOf = (over: Partial<ReviewInput> = {}) =>
    closeReview({
      month: '2026-10',
      base: BASE,
      finished: true,
      today: TODAY,
      canWrite: true,
      checklist: { canClose: true, blockers: [], warnings: [MISSING], info: [] },
      calendar: FULL_CALENDAR,
      settings: { openingStatus: 'posted', cuit: '30-12345678-9' },
      branches: [AC, CERRO],
      ...over,
    })

  it('los cierres del día que faltan van por sucursal (aunque cada día tenga el de alguna)', () => {
    const closes = reviewOf().rows.find((row) => row.id === 'closes')
    expect(closes?.tone).toBe('warn')
    expect(closes?.items).toEqual([
      {
        key: 'missing_daily_closes',
        tone: 'warn',
        title: 'En el Cerro faltan 2 cierres del día',
        detail: 'El primero que falta es el sábado 03/10.',
        actions: [
          {
            kind: 'href',
            label: 'Cargar el del sábado 03/10',
            href: `${BASE}/ventas/cierre?fecha=2026-10-03&sucursal=cerro`,
          },
        ],
      },
      {
        key: 'missing_daily_closes',
        tone: 'warn',
        title: 'En Alta Córdoba falta 1 cierre del día',
        detail: 'El primero que falta es el domingo 11/10.',
        actions: [
          {
            kind: 'href',
            label: 'Cargar el del domingo 11/10',
            href: `${BASE}/ventas/cierre?fecha=2026-10-11&sucursal=alta-cordoba`,
          },
        ],
      },
    ])
  })

  it('en un bar de una sola sucursal, el almanaque como siempre', () => {
    const single = {
      ...MISSING,
      detail: {
        ...MISSING.detail,
        branches: [{ branch_id: AC_ID, name: 'Alta Córdoba', count: 3, dates: [] }],
      },
    }
    const closes = reviewOf({
      branches: [AC],
      checklist: { canClose: true, blockers: [], warnings: [single], info: [] },
    }).rows.find((row) => row.id === 'closes')
    expect(closes?.items).toEqual([])
    expect(closes?.okText).toBe('Los 31 días de octubre tienen su cierre.')
  })

  it('cada caja y cada gasto fijo de la lista dice su sucursal', () => {
    const review = reviewOf({
      checklist: {
        canClose: true,
        blockers: [],
        info: [],
        warnings: [
          {
            key: 'treasuries_not_reconciled',
            label: '',
            amountCents: null,
            count: 2,
            detail: {
              treasuries: [
                {
                  treasury_id: '00000000-0000-4000-8000-0000000000c1',
                  name: 'Caja',
                  branch_id: CERRO_ID,
                },
                {
                  treasury_id: '00000000-0000-4000-8000-0000000000c2',
                  name: 'Mercado Pago',
                  branch_id: null,
                },
              ],
            },
          },
          {
            key: 'recurring_not_loaded',
            label: '',
            amountCents: null,
            count: 1,
            detail: {
              items: [
                {
                  recurring_id: '00000000-0000-4000-8000-0000000000r1',
                  name: 'Alquiler del local',
                  due_date: '2026-10-10',
                  amount_cents: 85_000_000,
                  branch_id: AC_ID,
                },
              ],
            },
          },
        ],
      },
    })
    const money = review.rows.find((row) => row.id === 'money')?.items[0]
    expect(money?.actions.map((a) => a.label)).toEqual([
      'Contar Caja (Cerro)',
      'Contar Mercado Pago',
    ])
    const purchases = review.rows.find((row) => row.id === 'purchases')?.items[0]
    expect(purchases?.recurring?.[0]?.name).toBe('Alquiler del local (Alta Córdoba)')
  })
})

// ─── Ya dibujado ─────────────────────────────────────────────────────────────

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data })
const clean = (markup: string) => markup.replaceAll(NB, ' ').replaceAll('<!-- -->', '')

const SETTINGS = {
  legalName: 'Bar de Ejemplo SAS',
  cuit: '30-71234567-8',
  ivaCondition: 'responsable_inscripto',
  booksStartDate: '2026-09-01',
  openingStatus: 'posted',
  hasDocuments: true,
} as AccountingSettings

function homeData(splits: HomeData['splits'] = Promise.resolve(null)): HomeData {
  const summary: AccSummary = {
    ...summaryOf(BOTH),
    treasuries: [
      {
        id: 'mp',
        name: 'Mercado Pago',
        kind: 'wallet',
        accountCode: null,
        balanceCents: 175_000_000,
        pendingWalletCents: 0,
        lastCheckedOn: TODAY,
        lastMovementDate: TODAY,
      },
    ],
    availableCents: 175_000_000,
    payables: { totalCents: 75_000_000, overdueCents: 0, dueWeekCents: 0, partiesRed: 0 },
  }
  const projection = soldOf(1_200_000_000)
  const recurring = [fixedRow({ branchId: CERRO_ID, daysToDue: 5, nextDueDate: '2026-11-30' })]
  return {
    base: BASE,
    tenantId: 'tenant',
    tenantSlug: 'hub',
    today: TODAY,
    serviceDay: TODAY,
    canWrite: true,
    summary: ok(summary),
    settings: ok(SETTINGS),
    projection: ok(projection),
    splits,
    recurring: ok(recurring as never),
    payments: ok(new Map()),
    payroll: ok({
      count: 0,
      salaryCents: 0,
      advancesCents: 0,
      paidCents: 0,
      balanceCents: 0,
      owedCents: 0,
    }),
    weekPlan: ok({
      debtCents: 0,
      overdueCents: 0,
      purchasedCents: 0,
      budgetCents: 0,
      paidCents: 0,
      remainingCents: 0,
      extraCents: 0,
      percent: 0,
    }),
    onboarding: ok(null),
    integration: ok([]),
    agenda: Promise.resolve({
      today: buildToday(todayInput({ summary, branch: ALL, projection })),
      setup: buildSetup({ summary, settings: SETTINGS, recurring, canWrite: true, base: BASE }),
    }),
  }
}

describe('ya dibujado, mirando «Todas»', () => {
  it('cada renglón de cierres lleva la etiqueta de su sucursal y un solo botón va relleno', async () => {
    ui.context = browserScope(null)
    const html = clean(renderToStaticMarkup(await ParaHoyBlock({ data: homeData() })))
    expect(html).toContain('Falta el cierre de ayer de Alta Córdoba')
    expect(html).toContain('Faltan 3 cierres del Cerro')
    // La etiqueta: el nombre corto de cada sucursal.
    expect(html).toContain('title="Alta Córdoba"')
    expect(html).toContain('title="Cerro"')
    expect(html).toContain(`href="${BASE}/ventas/cierre?fecha=2026-11-20&amp;sucursal=cerro"`)
    expect(html.match(/bg-primary text-primary-foreground/g)).toHaveLength(1)
  })

  it('mirando una sola sucursal, sin etiquetas', async () => {
    ui.context = browserScope(CERRO)
    const html = clean(renderToStaticMarkup(await ParaHoyBlock({ data: homeData() })))
    expect(html).not.toContain('title="Cerro"')
  })

  it('debajo de cada número, la parte de cada sucursal', async () => {
    ui.context = browserScope(null)
    const html = clean(
      renderToStaticMarkup(
        await HeroBlock({
          data: homeData(
            Promise.resolve({
              debt: { [AC_ID]: 50_000_000, [CERRO_ID]: 25_000_000 },
              sold: { [AC_ID]: 900_000_000, [CERRO_ID]: 300_000_000 },
            }),
          ),
        }),
      ),
    )
    expect(html).toContain('A. Córdoba: $ 500.000 · Cerro: $ 250.000')
    expect(html).toContain('A. Córdoba: $ 9.000.000 · Cerro: $ 3.000.000')
  })

  it('un número que no es un dato no lleva barrita', async () => {
    ui.context = browserScope(null)
    const data = homeData(Promise.resolve({ fixed: { [AC_ID]: 1, [CERRO_ID]: 1 } }))
    const html = clean(
      renderToStaticMarkup(
        await HeroBlock({
          data: {
            ...data,
            // Sin sueldos ni gastos fijos que se puedan leer, «Falta de fijos y sueldos» es «—».
            recurring: Promise.resolve({ ok: false, code: 'error', message: 'x' }),
            payroll: Promise.resolve({ ok: false, code: 'error', message: 'x' }),
          },
        }),
      ),
    )
    expect(html).toContain('Sin dato')
    expect(html).not.toContain('A. Córdoba:')
  })
})
