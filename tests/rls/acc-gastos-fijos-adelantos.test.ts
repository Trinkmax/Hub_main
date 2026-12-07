import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserClient,
  deleteUser,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

/**
 * Gastos fijos que se pagan en partes (migración `acc_gastos_fijos_adelantos`, 07/12/2026): un pago de menos queda
 * como adelanto y el vencimiento sigue pendiente; el que completa el monto lo da por cargado. Al prender la opción,
 * el pago de menos que ya había dado el mes por pagado pasa a ser un adelanto (el caso de los sueldos de los socios
 * de HUB). Corre contra el Supabase local del job `rls`.
 */

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserCtx = Awaited<ReturnType<typeof createUserClient>>
type Status = {
  recurring_expense_id: string
  document_id: string | null
  total_cents: number | null
  paid_cents: number | null
  advance_cents: number
  advance_count: number
}
type Recurring = {
  id: string
  next_due_date: string
  loaded_due: string | null
  last_document_id: string | null
  allows_advances: boolean
  updated_at: string
}

function cordobaNow(): Date {
  return new Date(Date.now() - 3 * 60 * 60 * 1000)
}

function today(): string {
  return cordobaNow().toISOString().slice(0, 10)
}

/** El día 28 del mes que viene: siempre pendiente y en un mes abierto. */
function nextMonth28(): string {
  const now = cordobaNow()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 28))
    .toISOString()
    .slice(0, 10)
}

function monthAfter(day: string): string {
  const [y, m] = day.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m, 28)).toISOString().slice(0, 10)
}

async function createAccountingTenant(name: string, ownerId: string): Promise<string> {
  const service = getServiceClient()
  const { data, error } = await service
    .from('tenants')
    .insert({ name, slug: uniqueSlug('acc-adel'), feature_flags: { accounting: true } })
    .select('id')
    .single()
  if (error || !data) throw new Error(`create tenant failed: ${error?.message}`)
  const tenantId = (data as { id: string }).id
  const { error: memberError } = await service
    .from('memberships')
    .insert({ tenant_id: tenantId, user_id: ownerId, role: 'owner' })
  if (memberError) throw new Error(`create membership failed: ${memberError.message}`)
  return tenantId
}

async function bootstrap(client: SupabaseClient, tenantId: string, cuit: string): Promise<void> {
  const now = cordobaNow()
  const booksStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 10)
  const { error } = await client.rpc('acc_bootstrap', {
    p_tenant_id: tenantId,
    p_payload: {
      settings: {
        legal_name: 'Bar de los adelantos SAS',
        cuit,
        books_start_date: booksStart,
        iva_condition: 'responsable_inscripto',
        fiscal_year_end_month: 12,
      },
      treasuries: [{ key: 'cash_main', name: 'Caja', kind: 'cash' }],
      sales: { enabled_methods: ['cash'], sales_points: [{ number: 5 }] },
    },
  })
  if (error) throw new Error(`acc_bootstrap failed: ${error.message}`)
}

describeIfRls('Gastos fijos que se pagan en partes', () => {
  let owner: UserCtx
  let ownerB: UserCtx
  let tenant: string
  let tenantB: string
  let expenseAccount: string
  let cash: { id: string; accountId: string }
  let salary: string

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('adelOwn') })
    ownerB = await createUserClient({ email: uniqueEmail('adelOwnB') })
    tenant = await createAccountingTenant('Bar de los adelantos', owner.userId)
    tenantB = await createAccountingTenant('Otro bar', ownerB.userId)
    await bootstrap(owner.client, tenant, '30718760018')
    await bootstrap(ownerB.client, tenantB, '30718760026')

    const service = getServiceClient()
    const account = await service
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
    if (account.error || !account.data)
      throw new Error(`expense account failed: ${account.error?.message}`)
    expenseAccount = (account.data as { id: string }).id
    const box = await service
      .from('acc_treasury_accounts')
      .select('id, account_id')
      .eq('tenant_id', tenant)
      .eq('kind', 'cash')
      .limit(1)
      .single()
    if (box.error || !box.data) throw new Error(`treasury failed: ${box.error?.message}`)
    const row = box.data as { id: string; account_id: string }
    cash = { id: row.id, accountId: row.account_id }

    const created = await owner.client.rpc('acc_save_recurring_expense', {
      p_tenant_id: tenant,
      p_expense: {
        name: 'Sueldo de un socio',
        account_id: expenseAccount,
        amount_cents: 220_000_000,
        due_day: 28,
        next_due_date: nextMonth28(),
      },
      p_expected_updated_at: null,
    })
    if (created.error || !created.data)
      throw new Error(`recurring failed: ${created.error?.message}`)
    salary = (created.data as { id: string }).id
  })

  afterAll(async () => {
    const service = getServiceClient()
    for (const id of [tenant, tenantB]) {
      if (id) await service.from('tenants').delete().eq('id', id)
    }
    for (const user of [owner, ownerB]) {
      if (user) await deleteUser(user.userId)
    }
  })

  async function pay(cents: number) {
    return owner.client.rpc('acc_post_bundle', {
      p_tenant_id: tenant,
      p_client_ref: randomUUID(),
      p_bundle: {
        preview_hash: 'a'.repeat(64),
        allocations: [],
        new_parties: [],
        documents: [
          {
            ref: 'd1',
            kind: 'expense',
            entry_kind: 'standard',
            voucher_type: 'sin_comprobante',
            issue_date: today(),
            accounting_date: today(),
            description: 'Pago del sueldo',
            total_cents: cents,
            recurring_expense_id: salary,
            // Una caja recién armada está en cero y hay varios pagos iguales el mismo día.
            warnings_ack: ['treasury_negative', 'possible_duplicate'],
            fiscal_vouchers: [],
            lines: [
              {
                line_no: 1,
                role: 'gross',
                side: 'debit',
                account_id: expenseAccount,
                amount_cents: cents,
              },
              {
                line_no: 2,
                role: 'treasury',
                side: 'credit',
                account_id: cash.accountId,
                amount_cents: cents,
                treasury_account_id: cash.id,
              },
            ],
          },
        ],
      },
    })
  }

  async function recurring(): Promise<Recurring> {
    const { data, error } = await getServiceClient()
      .from('acc_recurring_expenses')
      .select('id, next_due_date, loaded_due, last_document_id, allows_advances, updated_at')
      .eq('id', salary)
      .single()
    if (error || !data) throw new Error(`recurring read failed: ${error?.message}`)
    return data as Recurring
  }

  async function status(): Promise<Status> {
    const { data, error } = await owner.client.rpc('acc_report_recurring_status', {
      p_tenant_id: tenant,
    })
    if (error) throw new Error(`status failed: ${error.message}`)
    const found = (data as Status[]).find((r) => r.recurring_expense_id === salary)
    if (!found) throw new Error('el gasto fijo no está en el informe')
    return found
  }

  it('sin la opción, un pago de menos da el mes por pagado (como siempre)', async () => {
    const due = (await recurring()).next_due_date
    expect((await pay(11_250_000)).error).toBeNull()
    const row = await recurring()
    expect(row.loaded_due).toBe(due)
    expect(row.next_due_date).toBe(monthAfter(due))
    expect(await status()).toMatchObject({ total_cents: 11_250_000, advance_cents: 0 })
  })

  it('al prender «se paga en partes», ese pago pasa a ser un adelanto y el mes vuelve a estar pendiente', async () => {
    const before = await recurring()
    const saved = await owner.client.rpc('acc_save_recurring_expense', {
      p_tenant_id: tenant,
      p_expense: { id: salary, allows_advances: true },
      p_expected_updated_at: before.updated_at,
    })
    expect(saved.error).toBeNull()
    const row = await recurring()
    expect(row.allows_advances).toBe(true)
    expect(row.next_due_date).toBe(before.loaded_due)
    expect(row.last_document_id).toBeNull()
    expect(await status()).toMatchObject({
      document_id: null,
      advance_cents: 11_250_000,
      advance_count: 1,
    })
  })

  it('otro pago de menos es otro adelanto: el vencimiento no se mueve', async () => {
    const due = (await recurring()).next_due_date
    expect((await pay(10_000_000)).error).toBeNull()
    expect((await recurring()).next_due_date).toBe(due)
    expect(await status()).toMatchObject({ advance_cents: 21_250_000, advance_count: 2 })
  })

  it('el que completa el monto da el mes por pagado, con todo lo que lo cubrió', async () => {
    const due = (await recurring()).next_due_date
    expect((await pay(198_750_000)).error).toBeNull()
    const row = await recurring()
    expect(row.loaded_due).toBe(due)
    expect(row.next_due_date).toBe(monthAfter(due))
    expect(await status()).toMatchObject({
      total_cents: 220_000_000,
      paid_cents: 220_000_000,
      advance_cents: 0,
      advance_count: 0,
    })
  })

  it('nadie cambia por fuera qué vencimiento cubre un comprobante', async () => {
    const doc = (await recurring()).last_document_id
    const { error } = await owner.client
      .from('acc_documents')
      .update({ recurring_due: '2030-01-28' })
      .eq('id', doc ?? '')
    expect(error).not.toBeNull()
  })

  it('el dueño de otro bar no lo lee', async () => {
    const { error } = await ownerB.client.rpc('acc_report_recurring_status', {
      p_tenant_id: tenant,
    })
    expect(error).not.toBeNull()
  })
})
