import { describe, expect, it } from 'vitest'
import {
  buildRecurringPayload,
  type RecurringFormValues,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/gastos-fijos/[id]/_lib/form-payload'
import { buildSheet } from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla'
import {
  advanceLabel,
  payStripBlock,
  recurringEditPayload,
  rowActions,
  rowMenu,
  rowStatus,
  type SheetItem,
  sheetTotals,
  stripParts,
  stripPartsNote,
  tickState,
} from '@/app/(manager)/[tenantSlug]/administracion/gastos-fijos/_lib/planilla-words'
import { fixedProgress } from '@/lib/accounting/home'
import { type RecurringExpenseRow, recurringMonthStatus } from '@/lib/accounting/queries/documents'
import {
  type RecurringAdvance,
  type RecurringDocument,
  type RecurringPaymentFacts,
  recurringLine,
} from '@/lib/accounting/recurring-status'
import { daysBetween } from '@/lib/dates'

// Gastos fijos que se pagan en partes (audio de los socios del 07/12/2026): «nuestros sueldos los cargamos como gasto
// fijo y ahí les hice un pago de 112.500. Necesito que figure como un adelanto». Lo que se paga de menos queda como
// adelanto del vencimiento, que sigue pendiente por lo que falta (lo decide la base: `acc_write_document`).

const TODAY = '2026-12-07'
const DEC = '2026-12'
const JAN = '2027-01'
/** El espacio duro que `lib/money` pone entre el «$» y el número. */
const NB = String.fromCharCode(160)
const $ = (text: string) => `$${NB}${text}`

function mk(over: Partial<RecurringExpenseRow> = {}): RecurringExpenseRow {
  const row = {
    id: 'gf-eze',
    name: 'Sueldo Ezequiel Fuica',
    partyId: null,
    partyName: null,
    accountId: 'acc-honorarios',
    accountName: 'Honorarios profesionales',
    voucherType: 'sin_comprobante',
    vatRateBp: null,
    amountCents: 220_000_000,
    frequency: 'monthly' as const,
    dueDay: 20,
    nextDueDate: '2026-12-20',
    remindDaysBefore: 5,
    treasuryAccountId: null,
    treasuryName: null,
    active: true,
    lastDocumentId: null,
    lastDocumentDate: null,
    notes: null,
    endsOn: null,
    remainingDues: null,
    installmentsTotal: null,
    skippedDue: null,
    loadedDue: null,
    ended: false,
    breakdown: [],
    allowsAdvances: true,
    updatedAt: '2026-12-07T18:16:33.000Z',
    ...over,
  }
  return {
    ...row,
    monthStatus: over.monthStatus ?? recurringMonthStatus({ ...row, today: TODAY }),
    daysToDue: daysBetween(TODAY, row.nextDueDate),
  }
}

const advance = (over: Partial<RecurringAdvance> = {}): RecurringAdvance => ({
  paidCents: 11_250_000,
  count: 1,
  documentId: 'doc-354',
  date: '2026-12-07',
  ...over,
})

const withAdvance = (adv: RecurringAdvance | null = advance()) =>
  new Map<string, RecurringPaymentFacts>([
    ['gf-eze', { document: null, priorOpenCents: 0, advance: adv }],
  ])

function itemOf(
  row: RecurringExpenseRow,
  payments: Map<string, RecurringPaymentFacts>,
  month = DEC,
  today = TODAY,
): SheetItem {
  const sheet = buildSheet([row], payments, { month, today })
  const found = [...sheet.items, ...sheet.later, ...sheet.off][0]
  if (!found) throw new Error('la hoja no devolvió el renglón')
  return found
}

describe('el renglón de un gasto fijo con un adelanto', () => {
  it('sigue pendiente: lo pagado es el adelanto y falta el resto', () => {
    const line = recurringLine(mk(), withAdvance().get('gf-eze'), TODAY)
    expect(line).toMatchObject({
      state: 'partial',
      dueDate: '2026-12-20',
      dueCents: 220_000_000,
      paidCents: 11_250_000,
      remainingCents: 208_750_000,
      documentId: null,
    })
    expect(line.advance?.paidCents).toBe(11_250_000)
  })

  it('pasado el vencimiento, está vencido por lo que falta', () => {
    const line = recurringLine(mk(), withAdvance().get('gf-eze'), '2026-12-22')
    expect(line).toMatchObject({
      state: 'overdue',
      paidCents: 11_250_000,
      remainingCents: 208_750_000,
    })
  })

  it('sin adelantos, como siempre: sin pagar por el monto entero', () => {
    const line = recurringLine(mk(), withAdvance(null).get('gf-eze'), TODAY)
    expect(line).toMatchObject({
      state: 'unpaid',
      paidCents: 0,
      remainingCents: 220_000_000,
      advance: null,
    })
  })

  it('un adelanto que ya llega al monto no deja nada pendiente', () => {
    const line = recurringLine(
      mk(),
      withAdvance(advance({ paidCents: 220_000_000 })).get('gf-eze'),
      TODAY,
    )
    expect(line).toMatchObject({ state: 'paid', remainingCents: 0 })
  })

  it('el vencimiento cargado no muestra el adelanto del próximo', () => {
    const row = mk({
      nextDueDate: '2027-01-20',
      loadedDue: '2026-12-20',
      lastDocumentId: 'doc-400',
      lastDocumentDate: '2026-12-20',
    })
    const document: RecurringDocument = {
      id: 'doc-400',
      kind: 'expense',
      accountingDate: '2026-12-20',
      dueDate: null,
      totalCents: 220_000_000,
      paidCents: 220_000_000,
      openCents: 0,
    }
    const facts: RecurringPaymentFacts = {
      document,
      priorOpenCents: 0,
      advance: advance({ paidCents: 5_000_000, documentId: 'doc-401' }),
    }
    const line = recurringLine(row, facts, TODAY)
    expect(line).toMatchObject({ state: 'paid', paidCents: 220_000_000, advance: null })
    // Mirando enero, el vencimiento de enero trae su adelanto.
    const jan = itemOf(row, new Map([['gf-eze', facts]]), JAN)
    expect(jan.line).toMatchObject({
      state: 'partial',
      paidCents: 5_000_000,
      remainingCents: 215_000_000,
    })
  })

  it('el Resumen y el totalizador cuentan el adelanto como pagado', () => {
    const progress = fixedProgress([mk()], withAdvance(), TODAY)
    expect(progress).toMatchObject({
      paidCents: 11_250_000,
      remainingCents: 208_750_000,
      totalCents: 220_000_000,
    })
    const sheet = buildSheet([mk()], withAdvance(), { month: DEC, today: TODAY })
    expect(sheetTotals(sheet, null)).toMatchObject({
      totalCents: 220_000_000,
      paidCents: 11_250_000,
      pendingCents: 208_750_000,
    })
  })
})

describe('lo que dice el renglón', () => {
  it('«Adelanto $ 112.500 · falta $ 2.087.500», con el casillero a medias', () => {
    const item = itemOf(mk(), withAdvance())
    const status = rowStatus(item, TODAY)
    expect(status.label).toBe(`Adelanto ${$('112.500')}`)
    expect(status.detail).toBe(`falta ${$('2.087.500')}`)
    expect(status.tone).toBe('warn')
    expect(status.short).toBeNull()
    expect(tickState(item)).toBe('half')
  })

  it('con dos adelantos, lo que suman', () => {
    expect(advanceLabel({ paidCents: 21_250_000, count: 2 })).toBe(`Adelantos ${$('212.500')}`)
  })

  it('vencido: «Lo debés» con lo adelantado y lo que falta', () => {
    const late = '2026-12-23'
    const status = rowStatus(itemOf(mk(), withAdvance(), DEC, late), late)
    expect(status.label).toBe('Lo debés')
    expect(status.tone).toBe('bad')
    expect(status.detail).toBe(
      `venció hace 3 días · adelantaste ${$('112.500')}, falta ${$('2.087.500')}`,
    )
  })
})

describe('lo que se ofrece', () => {
  it('tildar paga en el renglón lo que falta; con un adelanto no se saltea el mes', () => {
    const item = itemOf(mk(), withAdvance())
    const actions = rowActions(item, { canWrite: true })
    expect(actions.pay).toEqual({ kind: 'gasto', recurringId: 'gf-eze' })
    expect(actions.payInRow).toBe(true)
    expect(actions.skip).toBe(false)
    expect(actions.ask).toBe(false)
    expect(actions.advance).toBe(false)
    expect(stripParts(item, actions)).toEqual({
      dueCents: 220_000_000,
      paidCents: 11_250_000,
      remainingCents: 208_750_000,
    })
    const menu = rowMenu(item, actions, { tenantSlug: 'hub', month: DEC })
    expect(menu.find((m) => m.key === 'adelanto')).toMatchObject({
      label: 'Ver el adelanto',
      href: expect.stringContaining('doc-354'),
    })
    expect(menu.some((m) => m.key === 'skip')).toBe(false)
  })

  it('sin adelantos, se puede saltear y la tira propone el monto entero', () => {
    const item = itemOf(mk(), withAdvance(null))
    const actions = rowActions(item, { canWrite: true })
    expect(actions.skip).toBe(true)
    expect(stripParts(item, actions)).toEqual({
      dueCents: 220_000_000,
      paidCents: 0,
      remainingCents: 220_000_000,
    })
  })

  it('uno que no se paga en partes paga lo de la celda (sin tira en partes)', () => {
    const item = itemOf(mk({ allowsAdvances: false }), withAdvance(null))
    expect(stripParts(item, rowActions(item, { canWrite: true }))).toBeNull()
  })

  describe('«¿Era eso?» de un pago de menos que dio el mes por pagado (el caso de los socios)', () => {
    const shortRow = (over: Partial<RecurringExpenseRow> = {}) =>
      mk({
        allowsAdvances: false,
        nextDueDate: '2027-01-20',
        loadedDue: '2026-12-20',
        lastDocumentId: 'doc-354',
        lastDocumentDate: '2026-12-07',
        ...over,
      })
    const paid354: RecurringDocument = {
      id: 'doc-354',
      kind: 'expense',
      accountingDate: '2026-12-07',
      dueDate: null,
      totalCents: 11_250_000,
      paidCents: 11_250_000,
      openCents: 0,
    }
    const facts = new Map<string, RecurringPaymentFacts>([
      ['gf-eze', { document: paid354, priorOpenCents: 0, advance: null }],
    ])

    it('ofrece «Sí, dejar $ 112.500» y «No, fue un adelanto»', () => {
      const item = itemOf(shortRow(), facts)
      expect(rowStatus(item, TODAY).short).toEqual({
        expectedCents: 220_000_000,
        paidCents: 11_250_000,
      })
      const actions = rowActions(item, { canWrite: true })
      expect(actions.ask).toBe(true)
      expect(actions.advance).toBe(true)
      const menu = rowMenu(item, actions, { tenantSlug: 'hub', month: DEC })
      const keys = menu.map((m) => m.key)
      expect(keys.indexOf('advance')).toBe(keys.indexOf('keep') + 1)
      expect(menu.find((m) => m.key === 'advance')).toMatchObject({
        label: 'No, fue un adelanto',
        run: 'advance',
        hint: `Los ${$('2.087.500')} que faltan siguen pendientes. Y de ahora en más, lo que pagues de menos queda como adelanto.`,
      })
    })

    it('uno que ya se paga en partes no lo vuelve a ofrecer', () => {
      const item = itemOf(shortRow({ allowsAdvances: true }), facts)
      const actions = rowActions(item, { canWrite: true })
      expect(actions.ask).toBe(true)
      expect(actions.advance).toBe(false)
    })

    it('a quien solo mira, nada', () => {
      const item = itemOf(shortRow(), facts)
      expect(rowActions(item, { canWrite: false }).advance).toBe(false)
    })
  })
})

describe('la tira de pago en partes', () => {
  const parts = { dueCents: 220_000_000, paidCents: 11_250_000, remainingCents: 208_750_000 }

  it('dice si queda como adelanto, si completa o si sobra', () => {
    expect(stripPartsNote(parts, 10_000_000)).toBe(
      `Queda como adelanto: después faltan ${$('1.987.500')}.`,
    )
    expect(stripPartsNote(parts, 208_750_000)).toBe(`Con esto completás los ${$('2.200.000')}.`)
    expect(stripPartsNote(parts, 210_000_000)).toBe(`Son ${$('12.500')} más de lo que falta.`)
    expect(stripPartsNote(parts, null)).toBeNull()
    // Sin adelantos, pagar el monto entero no tiene nada que decir.
    expect(
      stripPartsNote({ ...parts, paidCents: 0, remainingCents: 220_000_000 }, 220_000_000),
    ).toBeNull()
  })

  it('sin monto pide escribirlo en la tira, no en la columna', () => {
    const base = {
      amountCents: null,
      target: { kind: 'account' as const, accountId: 'acc-honorarios' },
      voucher: 'none' as const,
      hasNumber: false,
    }
    expect(payStripBlock({ ...base, parts: true })).toBe('Escribí cuánto pagás.')
    expect(payStripBlock(base)).toBe('Falta el monto: escribilo en la columna Monto.')
  })
})

describe('lo que se manda al guardar', () => {
  const row = mk({ allowsAdvances: false })

  it('«No, fue un adelanto» suma `allowsAdvances` a las 15 claves de siempre', () => {
    const plain = recurringEditPayload(row)
    expect(Object.keys(plain)).not.toContain('allowsAdvances')
    const marked = recurringEditPayload(row, { allowsAdvances: true })
    expect(marked).toEqual({ ...plain, allowsAdvances: true })
  })

  it('la ficha lo manda si lo tiene; quien no lo conoce (Tex) no lo toca', () => {
    const form: RecurringFormValues = {
      id: 'gf-eze',
      updatedAt: row.updatedAt,
      name: row.name,
      partyId: null,
      accountId: row.accountId,
      voucherType: row.voucherType,
      vatRateBp: null,
      amountCents: row.amountCents,
      frequency: 'monthly',
      dueDay: 20,
      nextDueDate: row.nextDueDate,
      remindDaysBefore: 5,
      treasuryAccountId: null,
      active: true,
      notes: '',
      endsOn: null,
      installmentsTotal: null,
      breakdown: [],
    }
    const initial = {
      id: 'gf-eze',
      endsOn: null,
      nextDueDate: row.nextDueDate,
      frequency: 'monthly' as const,
    }
    const without = buildRecurringPayload({ form, initial, dues: null, lines: [] })
    expect(Object.keys(without)).not.toContain('allowsAdvances')
    const withIt = buildRecurringPayload({
      form: { ...form, allowsAdvances: true },
      initial,
      dues: null,
      lines: [],
    })
    expect(withIt).toEqual({ ...without, allowsAdvances: true })
  })
})
