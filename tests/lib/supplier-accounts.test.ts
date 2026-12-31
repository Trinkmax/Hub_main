import { describe, expect, it } from 'vitest'
import {
  type AccountPeriod,
  accountCountText,
  accountDatePicks,
  accountLegalName,
  accountName,
  accountSentence,
  accountShortName,
  accountSpanOptions,
  columnCents,
  commonOpeningDate,
  type DebtPoint,
  debtOn,
  debtTimeline,
  groupAccounts,
  hasAccount,
  longDay,
  matchesAccount,
  movementAmount,
  movementBranchNote,
  movementColumn,
  movementDetail,
  movementKindOf,
  movementTitle,
  movementVoucher,
  resolveAccountPeriod,
  type SupplierAccount,
  shortDay,
  spotDetail,
  spotPaidWith,
  sumAccounts,
} from '@/lib/accounting/supplier-accounts'
import { bookWordsIn } from './_books-words'
import {
  ALTA_ID,
  BRANCH_NAMES,
  CERRO_ID,
  movement,
  sampleSuppliers,
  spot,
  supplier,
} from './_supplier-accounts'

/**
 * «Cuenta corriente» de los proveedores (Compras y pagos), la parte que piensa: qué fecha se mira, cuánto se debía cada
 * día, cómo se agrupan los proveedores y con qué palabras se dice cada movimiento. La pantalla, su Excel y Tex leen de
 * acá, así que lo que se prueba acá vale para los tres.
 */

const TODAY = '2026-12-31'
/** El espacio duro que va entre el «$» y el número. */
const plain = (text: string) => text.replaceAll(String.fromCharCode(160), ' ')

function at<T>(list: readonly T[], index: number): T {
  const item = list[index]
  if (item === undefined) throw new Error(`no hay un elemento ${index}`)
  return item
}

describe('la fecha que se mira', () => {
  const period = (to: string, from: string | null, span: AccountPeriod['span']) => ({
    to,
    from,
    span,
  })

  it.each([
    ['sin nada, hoy y desde el principio', {}, period(TODAY, null, 'todo')],
    ['un día', { hasta: '2026-11-30' }, period('2026-11-30', null, 'todo')],
    ['uno que todavía no llegó, hoy', { hasta: '2027-01-05' }, period(TODAY, null, 'todo')],
    ['uno que no existe, hoy', { hasta: '2026-02-31' }, period(TODAY, null, 'todo')],
    [
      'el mes de esa fecha',
      { hasta: '2026-11-20', desde: 'mes' },
      period('2026-11-20', '2026-11-01', 'mes'),
    ],
    ['el año', { desde: 'anio' }, period(TODAY, '2026-01-01', 'anio')],
    [
      'desde un día a mano',
      { hasta: '2026-11-30', desde: '2026-11-15' },
      period('2026-11-30', '2026-11-15', 'desde'),
    ],
    [
      'al revés, desde el principio',
      { hasta: '2026-11-30', desde: '2026-12-01' },
      period('2026-11-30', null, 'todo'),
    ],
    ['cualquier otra cosa', { hasta: 'ayer', desde: 'nunca' }, period(TODAY, null, 'todo')],
  ])('%s', (_name, raw, expected) => {
    expect(resolveAccountPeriod(raw, TODAY)).toEqual(expected)
  })

  const options = (
    raw: { hasta?: string; desde?: string },
    firstOn: string | null,
    today = TODAY,
  ) => accountSpanOptions(resolveAccountPeriod(raw, today), firstOn).map((o) => [o.label, o.param])

  it('ofrece el mes solo si hay algo de antes', () => {
    expect(options({}, '2026-10-12')).toEqual([
      ['Todo', null],
      ['Diciembre', 'mes'],
    ])
    expect(options({ hasta: '2026-10-20' }, '2026-10-12')).toEqual([['Todo', null]])
    expect(options({}, null)).toEqual([['Todo', null]])
  })

  it('al año siguiente, también el año; en enero empiezan juntos y va uno solo', () => {
    expect(options({}, '2026-10-12', '2027-03-10')).toEqual([
      ['Todo', null],
      ['Marzo', 'mes'],
      ['2027', 'anio'],
    ])
    expect(options({}, '2026-10-12', '2027-01-10')).toEqual([
      ['Todo', null],
      ['Enero', 'mes'],
    ])
    expect(options({ desde: 'anio' }, '2026-10-12', '2027-01-10')).toEqual([
      ['Todo', null],
      ['2027', 'anio'],
    ])
  })

  it('lo que está elegido siempre está entre las opciones', () => {
    expect(options({ desde: '2026-11-15' }, '2026-10-12')).toContainEqual([
      'Desde el 15/11',
      '2026-11-15',
    ])
    expect(options({ hasta: '2026-10-20', desde: 'mes' }, '2026-10-12')).toContainEqual([
      'Octubre',
      'mes',
    ])
  })

  it('el año va solo si no es el de hoy', () => {
    expect(shortDay('2026-11-30', TODAY)).toBe('30/11')
    expect(shortDay('2025-11-30', TODAY)).toBe('30/11/2025')
    expect(longDay('2026-11-01', TODAY)).toBe('1 de noviembre')
    expect(longDay('2025-12-31', TODAY)).toBe('31 de diciembre de 2025')
  })
})

describe('la deuda día por día', () => {
  const DAYS: DebtPoint[] = [
    ['2026-10-12', 100_00],
    ['2026-10-14', 50_00],
    ['2026-11-30', 80_00],
  ]

  it('cada día vale lo del último cambio; antes del primero, nada', () => {
    expect(debtOn(DAYS, '2026-10-11')).toBe(0)
    expect(debtOn(DAYS, '2026-10-12')).toBe(100_00)
    expect(debtOn(DAYS, '2026-10-13')).toBe(100_00)
    expect(debtOn(DAYS, '2026-11-29')).toBe(50_00)
    expect(debtOn(DAYS, TODAY)).toBe(80_00)
    expect(debtOn([], TODAY)).toBe(0)
  })

  it('un casillero por día y un tramo por mes, que se elige por su último día', () => {
    const line = debtTimeline({
      days: DAYS,
      firstOn: '2026-10-12',
      today: '2026-11-02',
      to: '2026-11-02',
    })
    expect(line?.start).toBe('2026-10-12')
    expect(line?.values).toHaveLength(22)
    expect(line?.values.slice(0, 4)).toEqual([100_00, 100_00, 50_00, 50_00])
    expect(line?.months).toEqual([
      { key: '2026-10', label: 'oct', from: 0, to: 20, pick: '2026-10-31' },
      { key: '2026-11', label: 'nov', from: 20, to: 22, pick: '2026-11-02' },
    ])
  })

  it('con más de un año arranca un año atrás, ya con lo que se debía; si se mira antes, desde ahí', () => {
    const days: DebtPoint[] = [['2025-01-10', 70_00]]
    const line = debtTimeline({ days, firstOn: '2025-01-10', today: TODAY, to: TODAY })
    expect(line?.start).toBe('2025-12-01')
    expect(line?.values[0]).toBe(70_00)
    expect(
      debtTimeline({ days, firstOn: '2025-01-10', today: TODAY, to: '2025-03-20' })?.start,
    ).toBe('2025-03-01')
  })

  it('con un solo día, o sin nada, no hay línea', () => {
    expect(debtTimeline({ days: DAYS, firstOn: TODAY, today: TODAY, to: TODAY })).toBeNull()
    expect(debtTimeline({ days: [], firstOn: null, today: TODAY, to: TODAY })).toBeNull()
  })

  it('las fechas de siempre, con lo que se debía cada una', () => {
    expect(accountDatePicks({ days: DAYS, firstOn: '2026-10-12', today: TODAY })).toEqual([
      { iso: TODAY, label: 'Hoy', cents: 80_00 },
      { iso: '2026-11-30', label: 'Fin de noviembre', cents: 80_00 },
      { iso: '2026-10-31', label: 'Fin de octubre', cents: 50_00 },
    ])
    expect(accountDatePicks({ days: [], firstOn: null, today: TODAY })).toHaveLength(1)
  })

  it('el cierre del año se llama por el año, y queda aunque ya esté lejos', () => {
    const labels = (today: string) =>
      accountDatePicks({ days: DAYS, firstOn: '2026-10-12', today }).map((pick) => pick.label)
    expect(labels('2027-01-05')).toEqual([
      'Hoy',
      'Fin de 2026',
      'Fin de noviembre',
      'Fin de octubre',
    ])
    expect(labels('2027-09-10')).toEqual([
      'Hoy',
      'Fin de agosto',
      'Fin de julio',
      'Fin de junio',
      'Fin de mayo',
      'Fin de abril',
      'Fin de 2026',
    ])
  })
})

describe('los proveedores', () => {
  const rows = sampleSuppliers()
  const names = (list: readonly SupplierAccount[]) => list.map(accountShortName)

  it('primero a quienes se les debe; los de a favor, los que están en cero y los que nunca quedaron debiendo, aparte', () => {
    const groups = groupAccounts(rows)
    expect(names(groups.owed)).toEqual(['Norte'])
    expect(names(groups.credit)).toEqual(['Bebidas López'])
    expect(names(groups.settled)).toEqual(['Panadería Güemes'])
    expect(names(groups.spotOnly)).toEqual(['Taxi del Centro'])
    expect(rows.map(hasAccount)).toEqual([true, true, true, false])
  })

  it('de mayor a menor; con lo mismo, por nombre', () => {
    const owing = (name: string, cents: number) =>
      supplier(name, [movement('purchase', '2026-12-01', cents)])
    const groups = groupAccounts([owing('Zeta', 500), owing('Ñandú', 500), owing('Beta', 900)])
    expect(names(groups.owed)).toEqual(['Beta', 'Ñandú', 'Zeta'])
  })

  it('para cada uno y para todos, los términos dan el saldo', () => {
    for (const from of [undefined, '2026-12-01']) {
      const list = sampleSuppliers(from)
      for (const totals of [...list, sumAccounts(list)]) {
        const value =
          columnCents(totals, 'start') +
          columnCents(totals, 'purchases') -
          columnCents(totals, 'payments') -
          columnCents(totals, 'credit_notes') +
          columnCents(totals, 'other')
        expect(value).toBe(totals.balanceCents)
      }
    }
  })

  it('la fecha de los saldos iniciales, solo si es una para todos', () => {
    expect(commonOpeningDate(rows)).toBe('2026-10-12')
    const later = supplier('Otro', [movement('opening', '2026-12-01', 100)])
    expect(commonOpeningDate([...rows, later])).toBeNull()
    expect(commonOpeningDate([])).toBeNull()
  })

  it('el nombre con el que se lo conoce, y la razón social si dice otra cosa', () => {
    const norte = at(rows, 0)
    expect(accountName(norte)).toBe('Norte (Distribuidora Norte SRL)')
    expect(accountShortName(norte)).toBe('Norte')
    expect(accountLegalName(norte)).toBe('Distribuidora Norte SRL')
    const same = { name: 'Vivero Prueba', tradeName: 'vivero prueba' }
    expect(accountName(same)).toBe('Vivero Prueba')
    expect(accountLegalName({ name: 'Bebidas López', tradeName: null })).toBeNull()
  })

  it('se busca sin tildes, por la fantasía, la razón social o el CUIT', () => {
    const found = (query: string) => names(rows.filter((row) => matchesAccount(row, query)))
    expect(found('lopez')).toEqual(['Bebidas López'])
    expect(found('NORTE')).toEqual(['Norte'])
    expect(found('distribuidora')).toEqual(['Norte'])
    expect(found('30-71876543')).toEqual(['Norte'])
    // Dos números no alcanzan: estarían en cualquier CUIT.
    expect(found('30')).toEqual([])
    expect(found('  ')).toHaveLength(4)
  })
})

describe('las palabras', () => {
  it('la oración dice cuándo y de qué lado', () => {
    const say = (to: string, balanceCents: number) => {
      const s = accountSentence({ to, today: TODAY, balanceCents })
      return `${s.lead} ${s.day} ${s.tail}`
    }
    expect(say(TODAY, 100)).toBe('Hoy, 31 de diciembre les debés')
    expect(say('2026-11-30', 100)).toBe('Al 30 de noviembre les debías')
    expect(say(TODAY, -100)).toBe('Hoy, 31 de diciembre tenés a favor')
    expect(say('2026-11-30', -100)).toBe('Al 30 de noviembre tenías a favor')
  })

  it('a cuántos, sin lo que no hay', () => {
    const rows = sampleSuppliers()
    expect(plain(accountCountText(groupAccounts(rows)))).toBe(
      'a 1 proveedor · 1 con $ 2 a tu favor · 1 en cero',
    )
    expect(accountCountText(groupAccounts([at(rows, 2)]))).toBe('1 proveedor en cero')
    expect(accountCountText(groupAccounts([]))).toBe('')
  })

  it('cada movimiento se llama por su comprobante; sin él, por lo que fue', () => {
    const purchase = movement('purchase', TODAY, 100)
    expect(movementTitle(purchase)).toBe('Factura A 0003-00001234')
    expect(movementTitle({ ...purchase, hasVoucher: false })).toBe('Compra sin factura')
    expect(movementTitle(movement('payment', TODAY, -100))).toBe('Pago')
    expect(movementTitle(movement('opening', TODAY, 100))).toBe('Saldo inicial')
    expect(movementTitle(movement('other', TODAY, 100))).toBe('Ajuste')
    expect(movementVoucher(purchase)).toBe('Factura A 0003-00001234')
    expect(movementVoucher({ ...purchase, hasVoucher: false })).toBe('Sin factura')
    expect(movementVoucher(movement('payment', TODAY, -100))).toBe('')
  })

  it('en qué fue, con qué se pagó y la nota', () => {
    expect(
      movementDetail(
        movement('purchase', TODAY, 100, {
          categories: ['Compras: carne', 'Compras: bebidas', 'Limpieza'],
          notes: 'para el evento',
        }),
      ),
    ).toBe('Carne, Bebidas y Limpieza · para el evento')
    expect(movementDetail(movement('payment', TODAY, -100))).toBe('Con Mercado Pago')
    expect(movementDetail(movement('payment', TODAY, -100, { boxes: [] }))).toBe('')
    expect(movementDetail(movement('opening', TODAY, 100))).toBe('Lo que se le debía al arrancar')
    expect(movementDetail(movement('opening', TODAY, -100))).toBe(
      'Lo que tenías a favor al arrancar',
    )
  })

  it('cada tipo va a su columna, y ahí el importe va en positivo', () => {
    expect(
      (['opening', 'purchase', 'debit_note', 'payment', 'credit_note', 'other'] as const).map(
        movementColumn,
      ),
    ).toEqual(['start', 'purchases', 'purchases', 'payments', 'credit_notes', 'other'])
    expect(movementAmount({ kind: 'payment', deltaCents: -500 })).toBe(500)
    expect(movementAmount({ kind: 'purchase', deltaCents: 500 })).toBe(500)
    expect(movementAmount({ kind: 'opening', deltaCents: -200 })).toBe(-200)
    // Un pago que fue entero a otra sucursal no puede salir como «−0,00».
    expect(Object.is(movementAmount({ kind: 'payment', deltaCents: 0 }), 0)).toBe(true)
  })

  it('un tipo que no conoce es un ajuste, no una compra', () => {
    expect(movementKindOf('purchase_credit_note')).toBe('credit_note')
    expect(movementKindOf('purchase_debit_note')).toBe('debit_note')
    expect(movementKindOf('manual_entry')).toBe('other')
  })

  it('mirando una sucursal, un pago repartido dice cuánto fue a la otra y a cuál', () => {
    const nameOf = (id: string) => BRANCH_NAMES.get(id)
    const part = movement('payment', TODAY, -361_285_00, {
      share: 'part',
      fullCents: 971_063_00,
      otherBranchIds: [CERRO_ID],
    })
    expect(plain(movementBranchNote(part, nameOf) ?? '')).toContain('$ 971.063')
    expect(movementBranchNote(part, nameOf)).toContain('Cerro')
    const other = movement('payment', TODAY, -100_00, {
      share: 'other_branch',
      fullCents: 300_00,
      branchId: ALTA_ID,
    })
    expect(movementBranchNote(other, nameOf)).toContain('Alta Córdoba')
    expect(movementBranchNote(movement('payment', TODAY, -100), nameOf)).toBeNull()
  })

  it('lo que se pagó en el momento: en qué fue y con qué', () => {
    const purchase = spot(TODAY, 100, { boxes: ['Caja Bar', 'Mercado Pago'], notes: 'apurado' })
    expect(spotDetail(purchase)).toBe('Verdulería · apurado')
    expect(spotPaidWith(purchase)).toBe('Caja Bar y Mercado Pago')
  })

  it('ninguna es de los libros', () => {
    const kinds = ['opening', 'purchase', 'debit_note', 'payment', 'credit_note', 'other'] as const
    const said = kinds.flatMap((kind) => {
      const m = movement(kind, TODAY, kind === 'payment' ? -100 : 100, { hasVoucher: false })
      return [movementTitle(m), movementDetail(m), movementVoucher(m)]
    })
    expect(bookWordsIn(said.join(' · '))).toEqual([])
  })
})
