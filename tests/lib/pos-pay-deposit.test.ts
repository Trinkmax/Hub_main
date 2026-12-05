import { describe, expect, it } from 'vitest'
import { composeCharge, toChargeInput } from '@/lib/pos/pay/charge'
import { depositState, depositSuggestions, NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf, reconcileDeposit } from '@/lib/pos/pay/split'
import { billDoc } from '@/lib/pos/print/bill'
import type { PrintDoc } from '@/lib/pos/print/doc'
import { paymentDoc } from '@/lib/pos/print/payment'
import { line, makeBill, payment, pesos } from './pos-pay-fixtures'

/**
 * La seña, cobro por cobro (HUB, Cerro, 04–05/12/2026): «para cobrar se pueda poner Seña y que nosotros escribamos
 * manual cuánto señaron»; «que muestre el monto total de seña y que se vaya descontando a medida que se va aplicando».
 */

/** El papel, renglón por renglón: «izquierda | derecha». */
const renderText = (doc: PrintDoc): string =>
  doc.lines
    .map((entry) => {
      if (entry.kind === 'row') return `${entry.left} | ${entry.right}`
      if ('text' in entry && typeof entry.text === 'string') return entry.text
      return ''
    })
    .join('\n')

/** Una mesa de cuatro con seña cargada a mano: 2.000 cada uno. */
const fourWithSena = (payments = [] as ReturnType<typeof payment>[]) => {
  const lines = [
    line('Bacon burger TRIPLE', 4, 17_500),
    line('Coca-Cola 1,25 L', 2, 11_000),
    line('Lomito', 1, 21_000),
  ]
  const bill = makeBill({
    lines,
    payments,
    // La seña cargada en la cuenta (no hay reserva): la base la suma a la seña de la mesa.
    overrides: { session: { manual_deposit_cents: pesos(8_000) } },
  })
  // `makeBill` arma la cuenta como la base; la seña cargada a mano entra en `deposit_cents`.
  const deposit = Math.min(pesos(8_000), bill.bill.subtotal_cents - bill.bill.discount_cents)
  const due = bill.bill.subtotal_cents - bill.bill.discount_cents - deposit
  const paid = payments.filter((p) => p.status === 'ok').reduce((s, p) => s + p.amount_cents, 0)
  return {
    lines,
    bill: {
      ...bill,
      bill: {
        ...bill.bill,
        deposit_cents: deposit,
        due_cents: due,
        remaining_cents: Math.max(due - paid, 0),
      },
    },
  }
}

describe('la seña de la mesa', () => {
  it('dice cuánta hay, cuánta se usó y cuánta queda', () => {
    const { bill } = fourWithSena([
      payment('cash', 33_000, { deposit_cents: pesos(2_000) }),
      payment('qr', 9_000, { deposit_cents: pesos(2_000) }),
      payment('cash', 1_000, { deposit_cents: pesos(2_000), status: 'voided' }),
    ])
    expect(depositState(bill)).toMatchObject({
      totalCents: pesos(8_000),
      usedCents: pesos(4_000),
      leftCents: pesos(4_000),
      manualCents: pesos(8_000),
      usedIn: 2,
    })
  })

  it('la de cada uno sale de la reserva cuando da pesos enteros (96.006 entre 48 → 2.000)', () => {
    const bill = makeBill({ lines: [line('Pizza', 1, 200_000)], depositPesos: 96_006 })
    const withGuests = {
      ...bill,
      reservation: bill.reservation && { ...bill.reservation, guests: 48 },
    }
    expect(depositState(withGuests).perPersonCents).toBe(pesos(2_000))
    const odd = { ...bill, reservation: bill.reservation && { ...bill.reservation, guests: 7 } }
    // 96.006 entre 7 no da pesos enteros con un peso por persona de tolerancia: no se inventa.
    expect(depositState(odd).perPersonCents).toBeNull()
  })

  it('sugiere lo de una y dos personas y lo que ya se usó, sin pasarse', () => {
    const { bill } = fourWithSena([payment('cash', 15_500, { deposit_cents: pesos(4_000) })])
    const state = { ...depositState(bill), perPersonCents: pesos(2_000) }
    expect(depositSuggestions(state, bill.payments, pesos(10_000))).toEqual([
      pesos(2_000),
      pesos(4_000),
    ])
    expect(depositSuggestions(state, bill.payments, pesos(3_000))).toEqual([pesos(2_000)])
  })
})

describe('el cobro con seña', () => {
  it('por producto: 4 hamburguesas son 70.000, y con 2.000 de seña se cobran 68.000', () => {
    const { bill, lines } = fourWithSena()
    const groups = groupLines(lines)
    const bacon = groups[0]
    if (!bacon) throw new Error('falta la hamburguesa')
    const chosen = { [bacon.key]: 4 }
    expect(portionOf({ kind: 'items', chosen }, bill, groups)).toMatchObject({
      valueCents: pesos(70_000),
      amountCents: pesos(70_000),
      depositCents: 0,
    })
    const portion = portionOf({ kind: 'items', chosen }, bill, groups, {
      kind: 'pool',
      cents: pesos(2_000),
    })
    expect(portion).toMatchObject({
      valueCents: pesos(70_000),
      amountCents: pesos(68_000),
      depositCents: pesos(2_000),
      depositMethod: null,
      closes: false,
    })
    // Viaja la seña que se usa de la mesa.
    const charge = composeCharge({
      method: 'cash',
      portion,
      tip: { kind: 'none' },
      tender: { kind: 'exact' },
      invoice: null,
      settings: bill.settings,
      remainingCents: bill.bill.remaining_cents,
    })
    expect(toChargeInput('session-1', charge, { key: 'clave-12345', portion })).toMatchObject({
      amountCents: pesos(68_000),
      depositCents: pesos(2_000),
      depositMethod: null,
    })
  })

  it('nunca más seña que la que queda, y siempre queda algo para cobrar', () => {
    const { bill, lines } = fourWithSena()
    const groups = groupLines(lines)
    const coca = groups[1]
    if (!coca) throw new Error('falta la gaseosa')
    // Pide 50.000 de seña: hay 8.000.
    expect(
      portionOf({ kind: 'items', chosen: { [coca.key]: 1 } }, bill, groups, {
        kind: 'pool',
        cents: pesos(50_000),
      }),
    ).toMatchObject({
      valueCents: pesos(11_000),
      depositCents: pesos(8_000),
      amountCents: pesos(3_000),
    })
  })

  it('el último cobro se lleva la seña que nadie usó', () => {
    const { bill, lines } = fourWithSena()
    const groups = groupLines(lines)
    const chosen = Object.fromEntries(groups.map((group) => [group.key, group.quantity]))
    // Se lleva todo: lo que falta en plata, y toda la seña descontada aunque no la haya elegido.
    expect(portionOf({ kind: 'items', chosen }, bill, groups)).toMatchObject({
      amountCents: bill.bill.remaining_cents,
      depositCents: pesos(8_000),
      valueCents: bill.bill.remaining_cents + pesos(8_000),
      closes: true,
      depositAuto: true,
    })
  })

  it('una seña que no figuraba: se suma a la de la mesa y baja lo que falta', () => {
    const lines = [line('Bacon burger TRIPLE', 2, 17_500)]
    const bill = makeBill({ lines })
    const groups = groupLines(lines)
    const bacon = groups[0]
    if (!bacon) throw new Error('falta la hamburguesa')
    const portion = portionOf({ kind: 'items', chosen: { [bacon.key]: 1 } }, bill, groups, {
      kind: 'new',
      cents: pesos(4_000),
      method: 'transfer',
    })
    expect(portion).toMatchObject({
      valueCents: pesos(17_500),
      amountCents: pesos(13_500),
      depositCents: pesos(4_000),
      depositNewCents: pesos(4_000),
      depositMethod: 'transfer',
      closes: false,
    })
    const charge = composeCharge({
      method: 'cash',
      portion,
      tip: { kind: 'none' },
      tender: { kind: 'exact' },
      invoice: null,
      settings: bill.settings,
      remainingCents: bill.bill.remaining_cents,
    })
    // Después de este faltan 35.000 − 4.000 de seña − 13.500 = 17.500.
    expect(charge.afterCents).toBe(pesos(17_500))
    expect(toChargeInput('session-1', charge, { key: 'clave-12345', portion })).toMatchObject({
      depositCents: pesos(4_000),
      depositNewCents: pesos(4_000),
      depositMethod: 'transfer',
    })
  })

  it('una seña nueva que cubre todo lo de esa persona no se cobra (y no se recorta)', () => {
    const lines = [line('Mojito', 1, 9_000), line('Bacon burger TRIPLE', 1, 17_500)]
    const bill = makeBill({ lines })
    const groups = groupLines(lines)
    const mojito = groups[0]
    if (!mojito) throw new Error('falta el mojito')
    expect(
      portionOf({ kind: 'items', chosen: { [mojito.key]: 1 } }, bill, groups, {
        kind: 'new',
        cents: pesos(10_000),
        method: 'transfer',
      }),
    ).toMatchObject({ amountCents: 0, blocked: 'deposit_covers', depositNewCents: pesos(10_000) })
  })

  it('una seña nueva en el último cobro viaja con lo que se señó, no con toda la seña', () => {
    const lines = [line('Mojito', 1, 9_000)]
    const bill = makeBill({ lines, overrides: { session: { manual_deposit_cents: 0 } } })
    const groups = groupLines(lines)
    const mojito = groups[0]
    if (!mojito) throw new Error('falta el mojito')
    const portion = portionOf({ kind: 'items', chosen: { [mojito.key]: 1 } }, bill, groups, {
      kind: 'new',
      cents: pesos(2_000),
      method: 'transfer',
    })
    expect(portion).toMatchObject({
      amountCents: pesos(7_000),
      closes: true,
      depositNewCents: pesos(2_000),
    })
    const charge = composeCharge({
      method: 'qr',
      portion,
      tip: { kind: 'none' },
      tender: { kind: 'exact' },
      invoice: null,
      settings: bill.settings,
      remainingCents: bill.bill.remaining_cents,
    })
    expect(toChargeInput('session-1', charge, { key: 'clave-12345', portion })).toMatchObject({
      amountCents: pesos(7_000),
      depositCents: pesos(2_000),
      depositNewCents: pesos(2_000),
      depositMethod: 'transfer',
    })
  })

  it('todo junto: toda la seña, sin preguntar', () => {
    const { bill, lines } = fourWithSena([payment('cash', 15_500, { deposit_cents: pesos(2_000) })])
    expect(portionOf({ kind: 'all' }, bill, groupLines(lines))).toMatchObject({
      amountCents: bill.bill.remaining_cents,
      depositCents: pesos(6_000),
      depositAuto: true,
      closes: true,
    })
  })

  it('partes iguales: cada parte, su parte pareja de la seña; la última, la que queda', () => {
    const lines = [line('Bacon burger TRIPLE', 2, 17_500)]
    const base = makeBill({ lines })
    const bill = {
      ...base,
      bill: {
        ...base.bill,
        deposit_cents: pesos(4_000),
        due_cents: pesos(31_000),
        remaining_cents: pesos(31_000),
      },
    }
    const groups = groupLines(lines)
    expect(portionOf({ kind: 'equal', parts: 2 }, bill, groups)).toMatchObject({
      amountCents: pesos(15_500),
      depositCents: pesos(2_000),
      valueCents: pesos(17_500),
      closes: false,
    })
    const after = {
      ...bill,
      payments: [
        payment('cash', 15_500, { payer_label: 'Parte 1 de 2', deposit_cents: pesos(2_000) }),
      ],
      bill: { ...bill.bill, paid_cents: pesos(15_500), remaining_cents: pesos(15_500) },
    }
    expect(portionOf({ kind: 'equal', parts: 2 }, after, groups)).toMatchObject({
      amountCents: pesos(15_500),
      depositCents: pesos(2_000),
      closes: true,
    })
  })

  it('un monto suelto vale lo suyo: puede ser más que la plata que falta si hay seña', () => {
    const { bill, lines } = fourWithSena()
    const groups = groupLines(lines)
    const owed = bill.bill.remaining_cents + pesos(8_000)
    expect(
      portionOf({ kind: 'amount', cents: pesos(20_000) }, bill, groups, {
        kind: 'pool',
        cents: pesos(2_000),
      }),
    ).toMatchObject({
      valueCents: pesos(20_000),
      amountCents: pesos(18_000),
      depositCents: pesos(2_000),
    })
    expect(portionOf({ kind: 'amount', cents: owed + pesos(1) }, bill, groups)).toMatchObject({
      amountCents: bill.bill.remaining_cents,
      closes: true,
    })
  })

  it('si otro cobro usó la seña, lo elegido se achica a la que queda', () => {
    const { bill } = fourWithSena([payment('cash', 15_500, { deposit_cents: pesos(7_000) })])
    expect(reconcileDeposit({ kind: 'pool', cents: pesos(2_000) }, bill)).toEqual({
      kind: 'pool',
      cents: pesos(1_000),
    })
    const { bill: none } = fourWithSena([payment('cash', 15_500, { deposit_cents: pesos(8_000) })])
    expect(reconcileDeposit({ kind: 'pool', cents: pesos(2_000) }, none)).toBe(NO_DEPOSIT)
  })
})

describe('los papeles cierran', () => {
  it('el tique del cobro: productos, seña y lo pagado suman', () => {
    const { bill, lines } = fourWithSena()
    const bacon = lines[0]
    if (!bacon) throw new Error('falta la hamburguesa')
    const paid = payment('cash', 68_000, {
      item_ids: [bacon.id, bacon.id, bacon.id, bacon.id],
      deposit_cents: pesos(2_000),
    })
    const text = renderText(
      paymentDoc(bill, paid, { barName: 'HUB!', timeZone: 'America/Argentina/Cordoba' }),
    )
    expect(text).toContain('4 Bacon burger TRIPLE | $ 70.000')
    expect(text).toContain('Seña (ya pagada) | −$ 2.000')
    expect(text).toContain('PAGADO | $ 68.000')
    expect(text).not.toContain('Descuentos')
  })

  it('la cuenta dice a quién se le descontó la seña', () => {
    const { bill } = fourWithSena([
      payment('cash', 68_000, {
        payer_label: '4 Bacon burger TRIPLE',
        deposit_cents: pesos(2_000),
      }),
    ])
    const text = renderText(
      billDoc(bill, { barName: 'HUB!', branch: 'Cerro', timeZone: 'America/Argentina/Cordoba' }),
    )
    expect(text).toContain('Seña (ya pagada) | −$ 8.000')
    expect(text).toContain('con $ 2.000 de su seña')
  })
})

describe('seña nueva que ya cubre lo que falta de la mesa (revisión del 05/12/2026)', () => {
  it('no se cobra y se dice (antes volvía a «¿Cómo dividen?» sin decir nada)', () => {
    const lines = [line('Mojito', 1, 9_000), line('Bacon burger TRIPLE', 1, 17_500)]
    const base = makeBill({
      lines,
      overrides: { session: { manual_deposit_cents: pesos(20_000) } },
    })
    // Con $ 20.000 de seña de la mesa faltan $ 6.500.
    const bill = {
      ...base,
      bill: {
        ...base.bill,
        deposit_cents: pesos(20_000),
        due_cents: pesos(6_500),
        remaining_cents: pesos(6_500),
      },
    }
    const groups = groupLines(lines)
    const bacon = groups[1]
    if (!bacon) throw new Error('falta la hamburguesa')
    expect(
      portionOf({ kind: 'items', chosen: { [bacon.key]: 1 } }, bill, groups, {
        kind: 'new',
        cents: pesos(8_000),
        method: 'transfer',
      }),
    ).toMatchObject({ amountCents: 0, blocked: 'deposit_covers_table' })
  })
})
