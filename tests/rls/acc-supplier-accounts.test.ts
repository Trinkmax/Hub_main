import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserClient,
  deleteUser,
  getAnonClient,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

/**
 * La cuenta corriente de todos los proveedores a una fecha (migración `acc_cuenta_corriente_proveedores`, 31/12/2026).
 *
 * Lo que se prueba: que cada día, mirando todo el bar o una sucursal, dé lo mismo que los dos informes que ya estaban (el
 * saldo de cada proveedor, `acc_report_party_balances`, y su estado de cuenta, `acc_report_party_statement`); que la
 * cuenta cierre renglón por renglón (saldo inicial + compras − pagos − notas de crédito = saldo); y que la lea solo quien
 * tiene el acceso completo a Administración de ese bar. Corre contra el Supabase local del job `rls`.
 */

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserCtx = Awaited<ReturnType<typeof createUserClient>>

const FORBIDDEN = '42501'

/** El primer día del mes pasado: con esa fecha arranca el bar, y todo lo que se carga acá ya pasó. */
function booksStart(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 10)
}

/** `n` días después de arrancar. */
function day(n: number): string {
  return new Date(Date.parse(`${booksStart()}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10)
}

type Movement = {
  line_id: string
  document_id: string
  kind: string
  date: string
  delta_cents: number
  running_cents: number
  open_cents: number
  branch_id: string | null
  share: string | null
  full_cents: number | null
  other_branch_ids: (string | null)[] | null
  boxes: string[] | null
}

type Supplier = {
  id: string
  name: string
  start_cents: number
  opening_cents: number
  opening_on: string | null
  purchases_cents: number
  payments_cents: number
  credit_notes_cents: number
  other_cents: number
  balance_cents: number
  movement_count: number
  spot_count: number
  spot_cents: number
  movements?: Movement[]
  spot?: { document_id: string; total_cents: number; branch_id: string | null }[]
}

type Accounts = {
  to: string
  from: string | null
  first_on: string | null
  days: [string, number][]
  suppliers: Supplier[]
}

type Written = { id: string; line: string }

describeIfRls('La cuenta corriente de los proveedores a una fecha', () => {
  let partner: UserCtx
  let buyer: UserCtx
  let outsider: UserCtx
  let tenant: string
  let main: string
  let cerro: string
  let bank: { id: string; accountId: string }
  const accountOf: Record<string, string> = {}
  let expenseAccount: string
  /** Se les compra y se les paga en las dos sucursales. */
  let norte: string
  /** Arrancó con saldo a favor del bar. */
  let sur: string
  /** Se le paga siempre en el momento. */
  let dia: string

  async function rpc<T>(
    client: SupabaseClient,
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const { data, error } = await client.rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data as T
  }

  const accounts = (args: Record<string, unknown>, client = partner.client) =>
    rpc<Accounts>(client, 'acc_report_supplier_accounts', { p_tenant_id: tenant, ...args })

  function supplier(report: Accounts, id: string): Supplier {
    const row = report.suppliers.find((candidate) => candidate.id === id)
    if (!row) throw new Error('ese proveedor no está en el informe')
    return row
  }

  /** Carga un comprobante y devuelve el renglón que quedó en la cuenta del proveedor (si lo hay). */
  async function post(
    party: string | null,
    doc: Record<string, unknown> & { lines: Record<string, unknown>[]; total_cents: number },
    allocations: Record<string, unknown>[] = [],
  ): Promise<Written> {
    const result = await rpc<{
      documents: { id: string; lines: { line_no: number; journal_line_id: string }[] }[]
    }>(partner.client, 'acc_post_bundle', {
      p_tenant_id: tenant,
      p_client_ref: randomUUID(),
      p_bundle: {
        preview_hash: 'a'.repeat(64),
        new_parties: [],
        allocations,
        documents: [
          {
            ref: 'd1',
            entry_kind: 'standard',
            description: 'De prueba',
            ...(party ? { party: { id: party } } : {}),
            // El banco de un bar recién armado está en cero, y la prueba carga importes redondos.
            warnings_ack: ['treasury_negative', 'possible_duplicate'],
            fiscal_vouchers: [],
            ...doc,
          },
        ],
      },
    })
    const [written] = result.documents
    const [line] = written?.lines ?? []
    if (!written || !line) throw new Error('no se guardó')
    return { id: written.id, line: line.journal_line_id }
  }

  const control = (party: string, side: 'debit' | 'credit', cents: number, due?: string) => ({
    line_no: 1,
    role: 'control',
    side,
    account_id: accountOf.payable_suppliers,
    amount_cents: cents,
    party: { id: party },
    ...(due ? { due_date: due } : {}),
  })
  const spend = (side: 'debit' | 'credit', cents: number) => ({
    line_no: 2,
    role: 'gross',
    side,
    account_id: expenseAccount,
    amount_cents: cents,
  })
  const fromBank = (cents: number) => ({
    line_no: 2,
    role: 'treasury',
    side: 'credit',
    account_id: bank.accountId,
    treasury_account_id: bank.id,
    amount_cents: cents,
  })
  const dated = (date: string) => ({ issue_date: date, accounting_date: date })

  const buy = (party: string, date: string, branch: string, cents: number) =>
    post(party, {
      kind: 'purchase',
      voucher_type: 'sin_comprobante',
      ...dated(date),
      due_date: date,
      branch_id: branch,
      total_cents: cents,
      control_account_id: accountOf.payable_suppliers,
      lines: [control(party, 'credit', cents, date), spend('debit', cents)],
    })

  beforeAll(async () => {
    partner = await createUserClient({ email: uniqueEmail('ccSocio') })
    buyer = await createUserClient({ email: uniqueEmail('ccCompras') })
    outsider = await createUserClient({ email: uniqueEmail('ccAfuera') })

    const service = getServiceClient()
    const created = await service
      .from('tenants')
      .insert({
        name: 'Bar con cuenta corriente',
        slug: uniqueSlug('acc-cc'),
        feature_flags: { accounting: true },
      })
      .select('id')
      .single()
    if (created.error || !created.data) {
      throw new Error(`create tenant failed: ${created.error?.message}`)
    }
    tenant = (created.data as { id: string }).id
    const members = await service.from('memberships').insert([
      { tenant_id: tenant, user_id: partner.userId, role: 'owner' },
      { tenant_id: tenant, user_id: buyer.userId, role: 'owner' },
    ])
    if (members.error) throw new Error(`create memberships failed: ${members.error.message}`)

    await rpc(partner.client, 'acc_bootstrap', {
      p_tenant_id: tenant,
      p_payload: {
        settings: {
          legal_name: 'Bar con cuenta corriente SAS',
          cuit: '30718765435',
          books_start_date: booksStart(),
          iva_condition: 'responsable_inscripto',
          fiscal_year_end_month: 12,
        },
        treasuries: [
          { key: 'cash_main', name: 'Caja', kind: 'cash' },
          { key: 'bank_main', name: 'Banco', kind: 'bank' },
        ],
        sales: {
          transfer_destination: 'bank_main',
          enabled_methods: ['cash', 'transfer', 'debit', 'credit'],
          sales_points: [{ number: 5 }],
        },
      },
    })
    await rpc(partner.client, 'acc_set_access', {
      p_tenant_id: tenant,
      p_user_id: buyer.userId,
      p_scope: 'purchases',
    })

    const first = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('is_default', true)
      .single()
    if (first.error || !first.data) throw new Error(`main branch failed: ${first.error?.message}`)
    main = (first.data as { id: string }).id
    const second = await service
      .from('branches')
      .insert({ tenant_id: tenant, name: 'Cerro', slug: 'cerro', color: '#a8452d', position: 1 })
      .select('id')
      .single()
    if (second.error || !second.data) {
      throw new Error(`second branch failed: ${second.error?.message}`)
    }
    cerro = (second.data as { id: string }).id

    const system = await service
      .from('acc_accounts')
      .select('id, system_key')
      .eq('tenant_id', tenant)
      .in('system_key', ['payable_suppliers', 'opening_equity'])
    if (system.error) throw new Error(`accounts failed: ${system.error.message}`)
    for (const row of system.data as { id: string; system_key: string }[]) {
      accountOf[row.system_key] = row.id
    }
    const expense = await service
      .from('acc_accounts')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('type', 'expense')
      .eq('postable', true)
      .eq('active', true)
      .eq('requires_party', false)
      .eq('purchase_selectable', true)
      .is('system_key', null)
      .limit(1)
      .single()
    if (expense.error || !expense.data) {
      throw new Error(`expense account failed: ${expense.error?.message}`)
    }
    expenseAccount = (expense.data as { id: string }).id
    const box = await service
      .from('acc_treasury_accounts')
      .select('id, account_id')
      .eq('tenant_id', tenant)
      .eq('kind', 'bank')
      .single()
    if (box.error || !box.data) throw new Error(`bank failed: ${box.error?.message}`)
    const row = box.data as { id: string; account_id: string }
    bank = { id: row.id, accountId: row.account_id }

    const save = async (name: string) =>
      (
        await rpc<{ id: string }>(partner.client, 'acc_save_party', {
          p_tenant_id: tenant,
          // Monotributista: así una nota de crédito «C» es válida.
          p_party: { kind: 'supplier', name, iva_condition: 'monotributo' },
          p_expected_updated_at: null,
        })
      ).id
    norte = await save('Distribuidora Norte')
    sur = await save('Bebidas Sur')
    dia = await save('Verdulería al día')
    await save('Nunca le compramos')

    // Los saldos iniciales, de la principal: a Norte se le debían $ 1.000 y Sur tenía $ 200 a favor del bar.
    const opening = await post(null, {
      kind: 'opening',
      entry_kind: 'opening',
      ...dated(day(0)),
      branch_id: main,
      total_cents: 100_000,
      lines: [
        { ...control(norte, 'credit', 100_000), role: 'opening' },
        { ...control(sur, 'debit', 20_000), role: 'opening', line_no: 2 },
        {
          line_no: 3,
          role: 'opening',
          side: 'debit',
          account_id: accountOf.opening_equity,
          amount_cents: 80_000,
        },
      ],
    })
    const inCerro = await buy(norte, day(5), cerro, 50_000)
    await buy(norte, day(6), main, 30_000)
    // Un pago de la principal que canceló el saldo inicial y, con lo que sobró, una parte de la compra del Cerro.
    await post(
      norte,
      {
        kind: 'payment',
        ...dated(day(10)),
        branch_id: main,
        total_cents: 110_000,
        control_account_id: accountOf.payable_suppliers,
        lines: [control(norte, 'debit', 110_000), fromBank(110_000)],
      },
      [
        {
          debit: { doc: 'd1', line_no: 1 },
          credit: { line_id: opening.line },
          amount_cents: 100_000,
          kind: 'payment',
        },
        {
          debit: { doc: 'd1', line_no: 1 },
          credit: { line_id: inCerro.line },
          amount_cents: 10_000,
          kind: 'payment',
        },
      ],
    )
    await post(
      norte,
      {
        kind: 'purchase_credit_note',
        voucher_type: 'nota_credito_c',
        afip_voucher_code: 13,
        ...dated(day(12)),
        branch_id: cerro,
        total_cents: 5_000,
        control_account_id: accountOf.payable_suppliers,
        lines: [control(norte, 'debit', 5_000), spend('credit', 5_000)],
      },
      [
        {
          debit: { doc: 'd1', line_no: 1 },
          credit: { line_id: inCerro.line },
          amount_cents: 5_000,
          kind: 'credit_note',
        },
      ],
    )
    // Comprado y pagado en el momento: no deja deuda.
    await post(dia, {
      kind: 'expense',
      voucher_type: 'sin_comprobante',
      ...dated(day(5)),
      branch_id: main,
      total_cents: 7_000,
      lines: [{ ...spend('debit', 7_000), line_no: 1 }, fromBank(7_000)],
    })
  }, 60_000)

  afterAll(async () => {
    const service = getServiceClient()
    if (tenant) await service.from('tenants').delete().eq('id', tenant)
    for (const user of [partner, buyer, outsider]) {
      if (user) await deleteUser(user.userId)
    }
  })

  /** Lo que se debía cada día, según el informe de saldos que ya estaba. */
  async function balances(date: string, branch: string | null): Promise<Map<string, number>> {
    const rows = await rpc<{ party_id: string; party_kind: string; net_cents: number }[]>(
      partner.client,
      'acc_report_party_balances',
      { p_tenant_id: tenant, p_as_of: date, p_group: 'payables', p_branch_id: branch },
    )
    return new Map(
      rows
        .filter((r) => r.party_kind === 'supplier' && Number(r.net_cents) !== 0)
        .map((r) => [r.party_id, Number(r.net_cents)]),
    )
  }

  const nonZero = (report: Accounts) =>
    new Map(
      report.suppliers.filter((s) => s.balance_cents !== 0).map((s) => [s.id, s.balance_cents]),
    )

  it('cada fecha, lo que se debía ese día y cómo se llega', async () => {
    const at = async (n: number) => supplier(await accounts({ p_to: day(n) }), norte).balance_cents
    expect(await at(0)).toBe(100_000)
    expect(await at(5)).toBe(150_000)
    expect(await at(6)).toBe(180_000)
    expect(await at(10)).toBe(70_000)
    expect(await at(12)).toBe(65_000)

    const report = await accounts({ p_to: day(20) })
    expect(report).toMatchObject({ to: day(20), from: null, first_on: day(0) })
    expect(supplier(report, norte)).toMatchObject({
      name: 'Distribuidora Norte',
      start_cents: 0,
      opening_cents: 100_000,
      opening_on: day(0),
      purchases_cents: 80_000,
      payments_cents: 110_000,
      credit_notes_cents: 5_000,
      other_cents: 0,
      balance_cents: 65_000,
      movement_count: 5,
      spot_count: 0,
    })
    expect(supplier(report, sur)).toMatchObject({ opening_cents: -20_000, balance_cents: -20_000 })
    // Quien solo cobró en el momento no debe nada, pero lo que se le compró está.
    expect(supplier(report, dia)).toMatchObject({
      balance_cents: 0,
      movement_count: 0,
      spot_count: 1,
      spot_cents: 7_000,
    })
    // A quien nunca se le compró, no aparece.
    expect(report.suppliers).toHaveLength(3)
  })

  it('todos los días da lo mismo que los saldos de siempre, en el bar y en cada sucursal', async () => {
    for (const branch of [null, main, cerro]) {
      const whole = await accounts({ p_to: day(20), p_branch_id: branch })
      for (const n of [0, 4, 5, 6, 9, 10, 11, 12, 20]) {
        const report = await accounts({ p_to: day(n), p_branch_id: branch })
        expect(nonZero(report), `${branch ?? 'todas'} · día ${n}`).toEqual(
          await balances(day(n), branch),
        )
        // La línea de tiempo dice el mismo total ese día.
        const line = whole.days.filter(([date]) => date <= day(n)).pop()?.[1] ?? 0
        expect(line).toBe(report.suppliers.reduce((sum, s) => sum + s.balance_cents, 0))
      }
    }
  })

  it('una sucursal: la compra cuenta en la suya y el pago, donde estaba la deuda', async () => {
    const inMain = supplier(await accounts({ p_to: day(20), p_branch_id: main }), norte)
    expect(inMain).toMatchObject({
      opening_cents: 100_000,
      purchases_cents: 30_000,
      payments_cents: 100_000,
      credit_notes_cents: 0,
      balance_cents: 30_000,
    })
    const inCerro = supplier(await accounts({ p_to: day(20), p_branch_id: cerro }), norte)
    expect(inCerro).toMatchObject({
      opening_cents: 0,
      purchases_cents: 50_000,
      payments_cents: 10_000,
      credit_notes_cents: 5_000,
      balance_cents: 35_000,
    })
  })

  it('los movimientos dan el saldo renglón por renglón, igual que el estado de cuenta de siempre', async () => {
    for (const branch of [null, main, cerro]) {
      const report = await accounts({
        p_to: day(20),
        p_branch_id: branch,
        p_party_id: norte,
        p_movements: true,
      })
      expect(report.days).toEqual([])
      expect(report.suppliers).toHaveLength(1)
      const mine = supplier(report, norte)
      const movements = mine.movements ?? []
      let running = 0
      for (const movement of movements) {
        running += movement.delta_cents
        expect(movement.running_cents).toBe(running)
      }
      expect(running).toBe(mine.balance_cents)

      const statement = await rpc<
        {
          row_kind: string
          line_id: string | null
          increase_cents: number
          decrease_cents: number
          running_balance_cents: number
          open_cents: number | null
        }[]
      >(partner.client, 'acc_report_party_statement', {
        p_tenant_id: tenant,
        p_party_id: norte,
        p_account_id: null,
        p_from: day(0),
        p_to: day(20),
        p_branch_id: branch,
      })
      const theirs = statement
        .filter((r) => r.line_id !== null)
        .map((r) => [
          r.line_id,
          Number(r.increase_cents) - Number(r.decrease_cents),
          Number(r.running_balance_cents),
        ])
      expect(movements.map((m) => [m.line_id, m.delta_cents, m.running_cents])).toEqual(theirs)
    }
  })

  it('un pago que se repartió entre las dos dice cuánto fue a cada una', async () => {
    const find = async (branch: string) => {
      const report = await accounts({
        p_to: day(20),
        p_branch_id: branch,
        p_party_id: norte,
        p_movements: true,
      })
      return supplier(report, norte).movements?.find((m) => m.kind === 'payment')
    }
    expect(await find(main)).toMatchObject({
      delta_cents: -100_000,
      share: 'part',
      full_cents: 110_000,
      other_branch_ids: [cerro],
      boxes: ['Banco'],
    })
    expect(await find(cerro)).toMatchObject({
      delta_cents: -10_000,
      share: 'other_branch',
      full_cents: 110_000,
      branch_id: main,
      open_cents: 0,
    })
  })

  it('con «desde», lo de antes queda en un solo número y el saldo es el mismo', async () => {
    const report = await accounts({ p_to: day(20), p_from: day(6), p_movements: true })
    const mine = supplier(report, norte)
    expect(mine).toMatchObject({
      start_cents: 150_000,
      opening_cents: 0,
      purchases_cents: 30_000,
      payments_cents: 110_000,
      credit_notes_cents: 5_000,
      balance_cents: 65_000,
      movement_count: 3,
    })
    // El saldo de cada renglón cuenta también lo de antes.
    expect(mine.movements?.map((m) => m.running_cents)).toEqual([180_000, 70_000, 65_000])
    // Lo que se pagó en el momento antes de esa fecha no va.
    expect(report.suppliers.find((s) => s.id === dia)).toBeUndefined()
  })

  it('un comprobante anulado no cuenta, tampoco en las fechas de antes', async () => {
    const extra = await buy(norte, day(7), cerro, 9_900)
    expect(supplier(await accounts({ p_to: day(8) }), norte).balance_cents).toBe(189_900)
    await rpc(partner.client, 'acc_void_document', {
      p_tenant_id: tenant,
      p_document_id: extra.id,
      p_reason: 'estaba repetida',
      p_options: {},
    })
    const report = await accounts({ p_to: day(8), p_movements: true })
    expect(supplier(report, norte).balance_cents).toBe(180_000)
    expect(nonZero(report)).toEqual(await balances(day(8), null))
    expect(supplier(report, norte).movements?.some((m) => m.document_id === extra.id)).toBe(false)
  })

  it('una fecha al revés o un proveedor que no es, no se contestan', async () => {
    const reversed = await partner.client.rpc('acc_report_supplier_accounts', {
      p_tenant_id: tenant,
      p_to: day(3),
      p_from: day(4),
    })
    expect(reversed.error?.message).toBe('range_invalid')
    const stranger = await partner.client.rpc('acc_report_supplier_accounts', {
      p_tenant_id: tenant,
      p_to: day(3),
      p_party_id: randomUUID(),
    })
    expect(stranger.error?.message).toBe('party_not_found')
  })

  it('la lee solo quien tiene el acceso completo de ese bar', async () => {
    const ask = (client: SupabaseClient) =>
      client.rpc('acc_report_supplier_accounts', { p_tenant_id: tenant, p_to: day(20) })
    // «Solo compras y pagos» carga compras, pero no ve lo que se le debe a cada uno.
    expect((await ask(buyer.client)).error?.code).toBe(FORBIDDEN)
    expect((await ask(outsider.client)).error?.code).toBe(FORBIDDEN)
    const anon = await ask(getAnonClient())
    expect(anon.data).toBeNull()
    expect(anon.error?.code).toBe(FORBIDDEN)
  })
})
