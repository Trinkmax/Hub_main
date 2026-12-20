/**
 * La carga corta de una compra (bar sin contabilidad, 18/12/2026): lo que se deduce del papel en vez de preguntarlo.
 * Lo que se fija: nada de esto puede frenar una carga, y lo que ya estaba en la ficha del proveedor no se pisa.
 */
import { describe, expect, it } from 'vitest'
import {
  buildPurchaseValues,
  type PurchaseFormState,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/purchase'
import { purchaseRoute } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/purchase-paper'
import {
  cardAfter,
  cuitForParty,
  currentCard,
  dueChoiceOf,
  dueChoices,
  dueWords,
  fallbackAccountId,
  fixOfCard,
  newSupplierCondition,
  OTHER_DUE,
  paperChoices,
  payDay,
  pickedForCuit,
  proposedPaper,
  type SupplierCard,
  settleNumber,
  supplierFix,
  usualTermDays,
  withNumberNote,
  withSupplierFix,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/purchase-simple'
import { buildQuickFromPurchase } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/quick-expense'
import {
  anyVoucherOptions,
  voucherOptionsFor,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/vouchers'
import { boxShortNote, treasuryAfter } from '@/components/administracion/acciones/gasto-papel'
import { quickExpenseHref } from '@/components/administracion/acciones/types'
import {
  buildPrimary,
  parseDocumentForm,
  withPreviewMeta,
} from '@/lib/accounting/server/document-forms'
import type { DocumentForm } from '@/lib/accounting/server/document-types'
import { prepare } from './accounting-fixtures'

const BLANK: PurchaseFormState = {
  party: null,
  voucherType: null,
  pointOfSale: null,
  number: null,
  issueDate: null,
  dueDate: null,
  amountMode: 'total',
  totalCents: null,
  vatRateBp: 2100,
  vatAdjustCents: 0,
  accountId: null,
  nets: {},
  vatAdjust: {},
  grossCents: null,
  nonTaxedCents: null,
  exemptCents: null,
  internalTaxCents: null,
  percIvaCents: null,
  percIibbCents: null,
  iibbJurisdictionCode: 904,
  percGananciasCents: null,
  otherTaxesCents: null,
  otherTaxesAccountId: null,
  controlTotalCents: null,
  relatedDocumentId: null,
  recurringExpenseId: null,
  branchId: null,
  payNow: null,
  notes: '',
}

describe('cuándo vence', () => {
  it('los plazos de siempre, con el del proveedor si es otro', () => {
    expect(dueChoices(0).map((c) => c.label)).toEqual([
      'En el día',
      '7 días',
      '15 días',
      '21 días',
      '30 días',
      'Otra fecha',
    ])
    expect(dueChoices(45).map((c) => c.value)).toEqual([
      '0',
      '7',
      '15',
      '21',
      '30',
      '45',
      OTHER_DUE,
    ])
    expect(dueChoices(21).map((c) => c.value)).toEqual(['0', '7', '15', '21', '30', OTHER_DUE])
  })

  it('queda marcado el que resulta de las dos fechas', () => {
    const choices = dueChoices(0)
    expect(dueChoiceOf('2026-12-18', '2026-12-18', choices)).toBe('0')
    expect(dueChoiceOf('2026-12-18', '2027-01-08', choices)).toBe('21')
    expect(dueChoiceOf('2026-12-18', '2026-12-29', choices)).toBe(OTHER_DUE)
    expect(dueChoiceOf('2026-12-18', null, choices)).toBeNull()
  })

  it('propone el plazo de la ficha; si no tiene, el de las últimas compras', () => {
    expect(usualTermDays(15, 21)).toBe(15)
    expect(usualTermDays(0, 21)).toBe(21)
    expect(usualTermDays(0, null)).toBe(0)
  })

  it('lo dice en palabras', () => {
    expect(dueWords('2026-12-18', '2026-12-18')).toBe('Vence hoy')
    expect(dueWords('2026-12-19', '2026-12-18')).toBe('Vence mañana')
    expect(dueWords('2027-01-08', '2026-12-18')).toBe('Vence el viernes 08/01')
    expect(dueWords('2026-12-14', '2026-12-18')).toBe('Venció el lunes 14/12')
    expect(dueWords(null, '2026-12-18')).toBeNull()
  })
})

describe('qué te dieron', () => {
  it('con proveedor, los cinco; sin proveedor, una factura no se puede', () => {
    expect(paperChoices({ hasParty: true, current: null }).map((p) => p.value)).toEqual([
      'factura_a',
      'factura_b',
      'factura_c',
      'tique',
      'sin_comprobante',
    ])
    expect(paperChoices({ hasParty: false, current: null }).map((p) => p.value)).toEqual([
      'tique',
      'sin_comprobante',
    ])
  })

  it('un papel raro que trajo la foto se ve, primero', () => {
    const [first] = paperChoices({ hasParty: true, current: 'recibo_c' })
    expect(first).toMatchObject({ value: 'recibo_c', label: 'Recibo C' })
  })
})

describe('lo que el papel dice del proveedor', () => {
  it('una Factura A la da un responsable inscripto; una C, un monotributista', () => {
    const base = { taxId: '30718765435', readCuit: null }
    expect(supplierFix({ ...base, voucherType: 'factura_a', condition: 'sin_datos' })).toEqual({
      ivaCondition: 'responsable_inscripto',
    })
    expect(supplierFix({ ...base, voucherType: 'factura_a', condition: 'monotributo' })).toEqual({
      ivaCondition: 'responsable_inscripto',
    })
    expect(
      supplierFix({ ...base, voucherType: 'factura_c', condition: 'responsable_inscripto' }),
    ).toEqual({ ivaCondition: 'monotributo' })
  })

  it('si la ficha ya alcanza, no se toca nada', () => {
    const base = { taxId: '30718765435', readCuit: '30718765435' }
    for (const [voucherType, condition] of [
      ['factura_a', 'responsable_inscripto'],
      ['factura_c', 'monotributo'],
      ['factura_c', 'exento'],
      ['tique', 'sin_datos'],
      ['sin_comprobante', 'sin_datos'],
      [null, 'sin_datos'],
    ] as const) {
      expect(supplierFix({ ...base, voucherType, condition })).toBeNull()
    }
  })

  it('el CUIT de la foto completa una ficha sin CUIT, y nunca pisa el que hay', () => {
    const base = { voucherType: 'tique', condition: 'sin_datos', readCuit: '30718765435' } as const
    expect(supplierFix({ ...base, taxId: null })).toEqual({ taxId: '30718765435' })
    expect(supplierFix({ ...base, taxId: '20111111112' })).toBeNull()
  })

  it('un proveedor nuevo factura según el papel; sin factura, no se sabe', () => {
    expect(newSupplierCondition('factura_a')).toBe('responsable_inscripto')
    expect(newSupplierCondition('factura_c')).toBe('monotributo')
    expect(newSupplierCondition('sin_comprobante')).toBe('sin_datos')
    expect(newSupplierCondition(null)).toBe('sin_datos')
  })
})

describe('el número nunca frena', () => {
  it('entero y con CUIT, va en su lugar', () => {
    expect(
      settleNumber({ voucherType: 'factura_a', pointOfSale: 4, number: 660872, hasCuit: true }),
    ).toEqual({ pointOfSale: 4, number: 660872, note: null })
  })

  it('sin el CUIT del proveedor, queda escrito en la nota', () => {
    expect(
      settleNumber({ voucherType: 'factura_a', pointOfSale: 4, number: 660872, hasCuit: false }),
    ).toEqual({ pointOfSale: null, number: null, note: 'Factura A 0004-00660872' })
  })

  it('a medias también se guarda: el número solo va a la nota; un punto de venta suelto, nada', () => {
    expect(
      settleNumber({ voucherType: 'factura_a', pointOfSale: null, number: 660872, hasCuit: true }),
    ).toEqual({ pointOfSale: null, number: null, note: 'Factura A 660872' })
    expect(
      settleNumber({ voucherType: 'factura_a', pointOfSale: 4, number: null, hasCuit: true }),
    ).toEqual({ pointOfSale: null, number: null, note: null })
  })

  it('el de un remito va a la nota', () => {
    expect(
      settleNumber({
        voucherType: 'sin_comprobante',
        pointOfSale: 1,
        number: 1234,
        hasCuit: true,
      }),
    ).toEqual({ pointOfSale: null, number: null, note: 'N.º 0001-00001234' })
  })

  it('la nota de la persona queda atrás', () => {
    expect(withNumberNote('Factura A 0004-00660872', '  hielo ')).toBe(
      'Factura A 0004-00660872 · hielo',
    )
    expect(withNumberNote(null, ' hielo ')).toBe('hielo')
    expect(withNumberNote('N.º 12', '')).toBe('N.º 12')
  })
})

describe('en qué', () => {
  it('lo que nadie clasificó va a Gastos varios, si se puede', () => {
    const accounts = [
      { id: 'a', systemKey: 'purchases_food' },
      { id: 'b', systemKey: 'misc_expenses' },
    ]
    expect(fallbackAccountId(accounts, new Set(['a', 'b']))).toBe('b')
    expect(fallbackAccountId(accounts, new Set(['a']))).toBeNull()
  })
})

describe('el papel que viene marcado', () => {
  const ask = (patch: Partial<Parameters<typeof proposedPaper>[0]> = {}) =>
    proposedPaper({
      family: 'factura',
      options: anyVoucherOptions('factura'),
      remembered: null,
      condition: null,
      isTaxAgency: false,
      ...patch,
    })

  it('el de siempre con ese proveedor manda', () => {
    expect(ask({ remembered: 'tique', condition: 'responsable_inscripto' })).toBe('tique')
    expect(ask({ remembered: 'factura_a', condition: 'responsable_inscripto' })).toBe('factura_a')
    // No se sabe cómo factura, pero ya dio una Factura A: eso es saberlo.
    expect(ask({ remembered: 'factura_a', condition: 'sin_datos' })).toBe('factura_a')
  })

  it('nunca contradice la ficha: el papel la completa, y la cambiaría sin que nadie tocara nada', () => {
    // La última fue Factura A y después se corrigió como monotributista.
    expect(ask({ remembered: 'factura_a', condition: 'monotributo' })).toBe('factura_c')
    expect(ask({ remembered: 'factura_c', condition: 'responsable_inscripto' })).toBe('factura_a')
    expect(ask({ remembered: 'factura_a', condition: 'consumidor_final' })).toBe('sin_comprobante')
    // Vale para cualquier papel que se proponga.
    for (const condition of [
      'responsable_inscripto',
      'monotributo',
      'exento',
      'consumidor_final',
    ] as const) {
      for (const remembered of [null, ...anyVoucherOptions('factura')]) {
        const voucherType = ask({ remembered, condition })
        expect(
          supplierFix({ voucherType, condition, taxId: null, readCuit: null }),
          `${condition} · ${remembered}`,
        ).toBeNull()
      }
    }
  })

  it('una nota de crédito de quien no se sabe cómo factura no se supone: se elige la letra', () => {
    const nc = { family: 'nc' as const, options: anyVoucherOptions('nc') }
    expect(ask({ ...nc, condition: 'responsable_inscripto' })).toBe('nota_credito_a')
    expect(ask({ ...nc, condition: 'monotributo' })).toBe('nota_credito_c')
    expect(ask({ ...nc, condition: 'sin_datos' })).toBeNull()
    expect(ask({ ...nc, condition: 'consumidor_final' })).toBeNull()
    expect(ask({ ...nc, condition: null })).toBeNull()
  })

  it('sin historia, el que corresponde a cómo factura', () => {
    expect(ask({ condition: 'responsable_inscripto' })).toBe('factura_a')
    expect(ask({ condition: 'monotributo' })).toBe('factura_c')
  })

  it('si no se sabe cómo factura, «Sin factura»: no se afirma nada que nadie dijo', () => {
    expect(ask({ condition: null })).toBe('sin_comprobante')
    expect(ask({ condition: 'sin_datos' })).toBe('sin_comprobante')
  })

  it('un organismo da una boleta de impuesto', () => {
    const options = voucherOptionsFor({ family: 'factura', condition: 'exento', isTaxAgency: true })
    expect(ask({ options, condition: 'exento', isTaxAgency: true })).toBe('ddjj_impuesto')
    expect(paperChoices({ hasParty: true, current: null, isTaxAgency: true })[0]?.label).toBe(
      'Boleta de impuesto',
    )
  })
})

describe('la ficha como va a quedar', () => {
  it('cambia solo lo que dijo el papel, sin tocar el contexto original', () => {
    const { ctx } = prepare()
    const party = [...ctx.parties.values()][0]
    if (!party) throw new Error('falta un proveedor')
    const next = withSupplierFix(ctx, party.id, {
      ivaCondition: 'monotributo',
      taxId: '20304050607',
    })
    expect(next.parties.get(party.id)).toMatchObject({
      ivaCondition: 'monotributo',
      taxIdType: 'cuit',
      taxId: '20304050607',
      name: party.name,
    })
    expect(ctx.parties.get(party.id)).toBe(party)
    expect(withSupplierFix(ctx, 'no-existe', { ivaCondition: 'monotributo' })).toBe(ctx)
  })
})

describe('«Nuevo gasto» es la misma pantalla', () => {
  const from = { pathname: '/bar/administracion/cajas', search: 'accion=gasto&mes=2026-12' }

  it('abre la compra ya pagada, con lo que traía y la vuelta a donde estaba', () => {
    const href = quickExpenseHref('bar', { proveedor: 'p1', 'gasto-fijo': 'g1' }, from)
    const url = new URL(href, 'https://x')
    expect(url.pathname).toBe('/bar/administracion/compras/nueva')
    expect(url.searchParams.get('modo')).toBe('pago')
    expect(url.searchParams.get('proveedor')).toBe('p1')
    expect(url.searchParams.get('gasto-fijo')).toBe('g1')
    expect(url.searchParams.get('volver')).toBe('/bar/administracion/cajas?mes=2026-12')
  })

  it('desde la propia carga no vuelve a sí misma, ni a otra parte del sitio', () => {
    const own = { pathname: '/bar/administracion/compras/nueva', search: '' }
    expect(quickExpenseHref('bar', {}, own)).not.toContain('volver')
    expect(quickExpenseHref('bar', {}, { pathname: '/otro', search: '' })).not.toContain('volver')
  })
})

describe('una compra no le deja nada a la siguiente (revisión del 18/12/2026)', () => {
  it('el CUIT de la foto completa solo la ficha de quien la emitió', () => {
    const read = { cuit: '30718765435', partyId: 'vidrios', stray: false }
    expect(cuitForParty(read, 'vidrios')).toBe('30718765435')
    expect(cuitForParty(read, 'kiosco')).toBeNull()
    expect(cuitForParty(null, 'kiosco')).toBeNull()
  })

  it('si no estaba en la lista, es del que se elija con esa foto puesta; si ya se sabía de quién, no', () => {
    const stray = { cuit: '30718765435', partyId: null, stray: true }
    expect(cuitForParty(stray, 'kiosco')).toBeNull()
    const picked = pickedForCuit(stray, 'kiosco')
    expect(cuitForParty(picked, 'kiosco')).toBe('30718765435')
    // Cambió de idea: va al último.
    expect(cuitForParty(pickedForCuit(picked, 'plomero'), 'kiosco')).toBeNull()
    const known = { cuit: '30718765435', partyId: 'vidrios', stray: false }
    expect(cuitForParty(pickedForCuit(known, 'kiosco'), 'kiosco')).toBeNull()
    expect(pickedForCuit(null, 'kiosco')).toBeNull()
  })

  const card: SupplierCard & { name: string } = {
    name: 'Kiosco',
    ivaCondition: 'sin_datos',
    taxIdType: 'none',
    taxId: null,
    defaultAccountId: null,
    updatedAt: '2026-12-18T15:00:00.000Z',
  }

  it('la ficha completada desde acá vale para la que sigue, con su versión nueva', () => {
    const saved = cardAfter(
      card,
      { fix: { ivaCondition: 'responsable_inscripto', taxId: '30718765435' }, accountId: 'acc-1' },
      '2026-12-18 15:00:01.409274+00',
    )
    const now = currentCard(card, saved)
    expect(now).toMatchObject({
      name: 'Kiosco',
      ivaCondition: 'responsable_inscripto',
      taxIdType: 'cuit',
      taxId: '30718765435',
      defaultAccountId: 'acc-1',
      updatedAt: '2026-12-18 15:00:01.409274+00',
    })
    // Ya alcanza: con el mismo papel no hay nada más que guardarle.
    expect(
      supplierFix({
        voucherType: 'factura_a',
        condition: now.ivaCondition,
        taxId: now.taxId,
        readCuit: '30718765435',
      }),
    ).toBeNull()
    expect(fixOfCard(now)).toEqual({
      ivaCondition: 'responsable_inscripto',
      taxId: '30718765435',
    })
    expect(currentCard(card, undefined)).toBe(card)
  })

  it('si después la cambió otra persona, manda lo que trajeron los datos', () => {
    const saved = cardAfter(
      card,
      { fix: { ivaCondition: 'responsable_inscripto' }, accountId: null },
      '2026-12-18T15:00:01.000Z',
    )
    const fresh = { ...card, ivaCondition: 'monotributo', updatedAt: '2026-12-18T15:00:02.000Z' }
    expect(currentCard(fresh as typeof card, saved)).toBe(fresh)
  })

  it('a un proveedor nuevo le queda una categoría solo si alguien la eligió', () => {
    const { f, ctx } = prepare()
    const misc = f.sys('misc_expenses').id
    const state = (defaultAccountId?: string | null): PurchaseFormState => ({
      ...BLANK,
      party: {
        kind: 'new',
        name: 'Distribuidora Nueva',
        ivaCondition: 'sin_datos',
        taxId: '',
        paymentTermDays: 0,
        ...(defaultAccountId === undefined ? null : { defaultAccountId }),
      },
      voucherType: 'sin_comprobante',
      issueDate: ctx.today,
      dueDate: ctx.today,
      totalCents: 90_000,
      accountId: misc,
    })
    expect(buildPurchaseValues(state(null)).values?.newParty).toMatchObject({
      defaultAccountId: null,
    })
    expect(buildPurchaseValues(state(misc)).values?.newParty).toMatchObject({
      defaultAccountId: misc,
    })
    // Sin decirlo, como siempre (la carga entera): la de la compra.
    expect(buildPurchaseValues(state()).values?.newParty).toMatchObject({ defaultAccountId: misc })

    // Y es lo que llega a la base: el motor completaba la que faltaba con la de la compra.
    const caja = [...ctx.treasuries.values()][0]
    if (!caja) throw new Error('falta una caja')
    const paid = (chosen?: string | null): PurchaseFormState => ({
      ...state(chosen),
      payNow: { treasuryAccountId: caja.id, amountCents: null, date: ctx.today, reference: '' },
    })
    const created = (form: DocumentForm, values: unknown) => {
      const parsed = parseDocumentForm(form, withPreviewMeta(values))
      if (!parsed.ok) throw new Error('no se pudo leer')
      const built = buildPrimary(parsed.value, ctx, null)
      if (!built.ok) throw new Error(JSON.stringify(built.errors))
      return built.bundle.newParties[0]?.defaultAccountId
    }
    const none = { notes: '', remito: '' }
    for (const [chosen, expected] of [
      [null, null],
      [misc, misc],
      [undefined, misc],
    ] as const) {
      expect(created('purchase', buildPurchaseValues(state(chosen)).values)).toBe(expected)
      expect(created('quick_expense', buildQuickFromPurchase(paid(chosen), none).values)).toBe(
        expected,
      )
    }
  })
})

describe('qué día salió la plata', () => {
  const ask = (patch: Partial<Parameters<typeof payDay>[0]>) =>
    payDay({ issueDate: null, own: null, today: '2026-12-18', firstOpenDate: null, ...patch })

  it('el del papel, que es el que se ve; otro, solo si la persona lo dice', () => {
    expect(ask({ issueDate: '2026-12-15' })).toBe('2026-12-15')
    expect(ask({ issueDate: '2026-12-15', own: '2026-12-17' })).toBe('2026-12-17')
    expect(ask({})).toBe('2026-12-18')
    // Un papel con fecha de mañana no saca plata mañana.
    expect(ask({ issueDate: '2026-12-19' })).toBe('2026-12-18')
  })

  it('un papel de un mes cerrado no frena el pago: va el primer día abierto, como la compra', () => {
    expect(ask({ issueDate: '2026-11-20', firstOpenDate: '2026-12-01' })).toBe('2026-12-01')
    expect(ask({ issueDate: '2026-12-05', firstOpenDate: '2026-12-01' })).toBe('2026-12-05')
  })

  it('un gasto sin factura de hace tres días sigue siendo un gasto, con esa fecha', () => {
    const { f, ctx } = prepare()
    const caja = [...ctx.treasuries.values()].find((t) => t.kind === 'cash')
    if (!caja) throw new Error('falta la caja')
    const day = '2026-10-01'
    const state: PurchaseFormState = {
      ...BLANK,
      party: { kind: 'existing', id: f.party('mayorista').id },
      voucherType: 'sin_comprobante',
      issueDate: day,
      dueDate: day,
      totalCents: 90_000,
      accountId: f.sys('misc_expenses').id,
      payNow: { treasuryAccountId: caja.id, amountCents: null, date: day, reference: '' },
    }
    const ask = { family: 'factura' as const, notes: '', remito: '' }
    const paperDay = payDay({ issueDate: day, own: null, today: ctx.today, firstOpenDate: null })
    expect(purchaseRoute(state, { ...ask, today: paperDay })).toBe('quick_expense')
    // Pagada otro día que el del papel, ya no es lo mismo: va la compra con su pago.
    const later = {
      ...state,
      payNow: { ...state.payNow, date: ctx.today } as PurchaseFormState['payNow'],
    }
    expect(purchaseRoute(later, { ...ask, today: paperDay })).toBe('purchase')
  })
})

describe('cuando la caja no alcanza', () => {
  const box = (balanceCents: number, allowNegative = true) => ({
    name: 'Caja',
    kind: 'cash' as const,
    balanceCents,
    allowNegative,
  })
  const note = (balanceCents: number, amountCents: number | null, allowNegative = true) =>
    boxShortNote(
      'Caja',
      'cash',
      treasuryAfter(box(balanceCents, allowNegative), amountCents, 'out'),
    )

  it('lo dice, sin frenar, cuando este pago la deja en rojo', () => {
    expect(note(1_000_000, 5_000_000)?.replaceAll(String.fromCharCode(160), ' ')).toBe(
      'Según el sistema, en Caja hay $ 10.000: no alcanza. ¿Salió de ahí?',
    )
    expect(note(1_000_000, 5_000_000, false)).not.toBeNull()
    expect(note(0, 5_000_000)).toBe('Según el sistema, en Caja no hay plata. ¿Salió de ahí?')
  })

  it('no repite lo que ya se sabe: si alcanza, si ya venía en rojo o si falta el importe, nada', () => {
    expect(note(9_000_000, 5_000_000)).toBeNull()
    expect(note(-10_560_000_000, 5_000_000)).toBeNull()
    expect(note(1_000_000, null)).toBeNull()
  })
})
