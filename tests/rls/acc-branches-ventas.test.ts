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
 * Administración por sucursal, entrega 2 (cierre del día, ventas, objetivos, plan de pagos y «lo que entró»): un
 * cierre del día por sucursal; el efectivo del cierre va a la caja en efectivo de su sucursal y nunca a la de otra;
 * objetivos, plan de pagos y lo que entró se guardan por sucursal y «Todas» suma; una sucursal debe cierres desde su
 * primer cierre (o su apertura). Corre contra el Supabase local del job `rls`.
 */

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserCtx = Awaited<ReturnType<typeof createUserClient>>

function arDate(offsetDays = 0): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000)
  return now.toISOString().slice(0, 10)
}

function booksStart(): string {
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 10)
}

function mondayOf(day: string): string {
  const d = new Date(`${day}T12:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - back)
  return d.toISOString().slice(0, 10)
}

async function createAccountingTenant(name: string, ownerId: string): Promise<string> {
  const service = getServiceClient()
  const { data, error } = await service
    .from('tenants')
    .insert({ name, slug: uniqueSlug('acc-vta'), feature_flags: { accounting: true } })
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
  const { error } = await client.rpc('acc_bootstrap', {
    p_tenant_id: tenantId,
    p_payload: {
      settings: {
        legal_name: 'Bar con dos locales SAS',
        cuit,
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
  if (error) throw new Error(`acc_bootstrap failed: ${error.message}`)
}

type Box = { id: string; accountId: string }

describeIfRls('Administración por sucursal: ventas', () => {
  let owner: UserCtx
  let ownerB: UserCtx
  let tenant: string
  let tenantB: string
  let mainBranch: string
  let cerro: string
  let mainCash: Box
  let cerroCash: Box
  let bank: Box
  let cashMethod: string
  let uninvoicedAccount: string
  let supplier: string

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('vtaOwn') })
    ownerB = await createUserClient({ email: uniqueEmail('vtaOwnB') })
    tenant = await createAccountingTenant('Bar con dos locales', owner.userId)
    tenantB = await createAccountingTenant('Otro bar', ownerB.userId)
    await bootstrap(owner.client, tenant, '30718765435')
    await bootstrap(ownerB.client, tenantB, '30712345671')

    const service = getServiceClient()
    const main = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('is_default', true)
      .single()
    if (main.error || !main.data) throw new Error(`main branch failed: ${main.error?.message}`)
    mainBranch = (main.data as { id: string }).id
    const second = await service
      .from('branches')
      .insert({ tenant_id: tenant, name: 'Cerro', slug: 'cerro', color: '#a8452d', position: 1 })
      .select('id')
      .single()
    if (second.error || !second.data)
      throw new Error(`second branch failed: ${second.error?.message}`)
    cerro = (second.data as { id: string }).id

    const boxes = await service
      .from('acc_treasury_accounts')
      .select('id, account_id, kind, updated_at')
      .eq('tenant_id', tenant)
    if (boxes.error || !boxes.data) throw new Error(`treasuries failed: ${boxes.error?.message}`)
    const rows = boxes.data as {
      id: string
      account_id: string
      kind: string
      updated_at: string
    }[]
    const cashRow = rows.find((r) => r.kind === 'cash')
    const bankRow = rows.find((r) => r.kind === 'bank')
    if (!cashRow || !bankRow) throw new Error('faltan cajas')
    mainCash = { id: cashRow.id, accountId: cashRow.account_id }
    bank = { id: bankRow.id, accountId: bankRow.account_id }
    // La caja en efectivo del bootstrap es de la principal; el Cerro tiene la suya.
    const assigned = await owner.client.rpc('acc_save_treasury_account', {
      p_tenant_id: tenant,
      p_treasury: { id: mainCash.id, branch_id: mainBranch },
      p_expected_updated_at: cashRow.updated_at,
    })
    if (assigned.error) throw new Error(`main cash failed: ${assigned.error.message}`)
    const created = await owner.client.rpc('acc_save_treasury_account', {
      p_tenant_id: tenant,
      p_treasury: { name: 'Caja Cerro', kind: 'cash', branch_id: cerro },
      p_expected_updated_at: null,
    })
    if (created.error || !created.data)
      throw new Error(`cerro cash failed: ${created.error?.message}`)
    const cerroBox = created.data as { id: string; account_id: string }
    cerroCash = { id: cerroBox.id, accountId: cerroBox.account_id }

    const method = await service
      .from('acc_sales_methods')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('kind', 'treasury')
      .eq('treasury_account_id', mainCash.id)
      .limit(1)
      .single()
    if (method.error || !method.data)
      throw new Error(`cash method failed: ${method.error?.message}`)
    cashMethod = (method.data as { id: string }).id

    const accounts = await service
      .from('acc_accounts')
      .select('id, system_key')
      .eq('tenant_id', tenant)
      .in('system_key', ['sales_salon_uninvoiced', 'sales_salon_invoiced'])
    if (accounts.error || !accounts.data)
      throw new Error(`sales accounts failed: ${accounts.error?.message}`)
    const keyed = accounts.data as { id: string; system_key: string }[]
    const account =
      keyed.find((a) => a.system_key === 'sales_salon_uninvoiced') ??
      keyed.find((a) => a.system_key === 'sales_salon_invoiced')
    if (!account) throw new Error('no hay cuenta de ventas del salón')
    uninvoicedAccount = account.id

    const party = await owner.client.rpc('acc_save_party', {
      p_tenant_id: tenant,
      p_party: { kind: 'supplier', name: 'Proveedor de prueba' },
      p_expected_updated_at: null,
    })
    if (party.error || !party.data) throw new Error(`supplier failed: ${party.error?.message}`)
    supplier = (party.data as { id: string }).id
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

  /** Un cierre del día chico: todo en efectivo y sin factura. */
  function closeBundle(day: string, box: Box, branchId: string) {
    return {
      preview_hash: 'a'.repeat(64),
      allocations: [],
      new_parties: [],
      documents: [
        {
          ref: 'c1',
          kind: 'sales_close',
          entry_kind: 'standard',
          issue_date: day,
          accounting_date: day,
          description: 'Cierre de prueba',
          total_cents: 10000,
          warnings_ack: ['treasury_negative', 'possible_duplicate', 'invoiced_exceeds_sold'],
          branch_id: branchId,
          fiscal_vouchers: [],
          lines: [
            {
              line_no: 1,
              role: 'treasury',
              side: 'debit',
              account_id: box.accountId,
              amount_cents: 10000,
              treasury_account_id: box.id,
              sales_method_id: cashMethod,
            },
            {
              line_no: 2,
              role: 'sales_uninvoiced',
              side: 'credit',
              account_id: uninvoicedAccount,
              amount_cents: 10000,
              channel: 'salon',
            },
          ],
        },
      ],
    }
  }

  async function post(bundle: unknown) {
    return owner.client.rpc('acc_post_bundle', {
      p_tenant_id: tenant,
      p_client_ref: randomUUID(),
      p_bundle: bundle,
    })
  }

  it('un cierre por sucursal: el Cerro y la principal cierran el mismo día; repetido frena', async () => {
    const day = arDate(-1)
    const inCerro = await post(closeBundle(day, cerroCash, cerro))
    expect(inCerro.error).toBeNull()
    const inMain = await post(closeBundle(day, mainCash, mainBranch))
    expect(inMain.error).toBeNull()
    const again = await post(closeBundle(day, cerroCash, cerro))
    expect(again.error?.message).toBe('daily_close_exists')
  })

  it('el efectivo del cierre va a la caja de su sucursal, nunca a la de otra', async () => {
    const day = arDate(-2)
    const cerroWithMainCash = await post(closeBundle(day, mainCash, cerro))
    expect(cerroWithMainCash.error?.message).toBe('treasury_other_branch')
    const mainWithCerroCash = await post(closeBundle(day, cerroCash, mainBranch))
    expect(mainWithCerroCash.error?.message).toBe('treasury_other_branch')
  })

  it('el Cerro debe cierres desde su primer cierre; «Todas» cuenta las dos', async () => {
    const day = arDate(-1)
    const before = arDate(-3)
    const starts = await owner.client.rpc('acc_branch_close_starts', { p_tenant_id: tenant })
    expect(starts.error).toBeNull()
    const byBranch = new Map(
      (starts.data as { branch_id: string; starts_on: string | null }[]).map((r) => [
        r.branch_id,
        r.starts_on,
      ]),
    )
    expect(byBranch.get(cerro)).toBe(day)
    expect(byBranch.get(mainBranch)).toBe(booksStart())

    const cerroDays = await owner.client.rpc('acc_report_sales_projection', {
      p_tenant_id: tenant,
      p_from: before,
      p_to: day,
      p_branch_id: cerro,
    })
    expect(cerroDays.error).toBeNull()
    const cerroRows = cerroDays.data as { day: string; closes: number; closes_due: number }[]
    expect(cerroRows.find((r) => r.day === before)?.closes_due).toBe(0)
    expect(cerroRows.find((r) => r.day === day)).toMatchObject({ closes: 1, closes_due: 1 })

    const all = await owner.client.rpc('acc_report_sales_projection', {
      p_tenant_id: tenant,
      p_from: day,
      p_to: day,
    })
    expect(all.error).toBeNull()
    expect((all.data as { closes: number; closes_due: number }[])[0]).toMatchObject({
      closes: 2,
      closes_due: 2,
    })
  })

  it('objetivos por sucursal: cada una el suyo y «Todas» suma', async () => {
    const day = arDate(5)
    const saveCerro = await owner.client.rpc('acc_save_sales_targets', {
      p_tenant_id: tenant,
      p_items: [{ day, target_cents: 300000, note: 'Cerro' }],
      p_branch_id: cerro,
    })
    expect(saveCerro.error).toBeNull()
    const saveMain = await owner.client.rpc('acc_save_sales_targets', {
      p_tenant_id: tenant,
      p_items: [{ day, target_cents: 500000 }],
    })
    expect(saveMain.error).toBeNull()

    const read = async (branchId?: string) => {
      const res = await owner.client.rpc('acc_report_sales_projection', {
        p_tenant_id: tenant,
        p_from: day,
        p_to: day,
        ...(branchId ? { p_branch_id: branchId } : {}),
      })
      expect(res.error).toBeNull()
      return (res.data as { target_cents: number | null; note: string | null }[])[0]
    }
    expect((await read(cerro))?.target_cents).toBe(300000)
    expect((await read(mainBranch))?.target_cents).toBe(500000)
    expect((await read())?.target_cents).toBe(800000)
  })

  it('el plan de pagos de la semana es de cada sucursal', async () => {
    const week = mondayOf(arDate(0))
    const saved = await owner.client.rpc('acc_save_payment_budget', {
      p_tenant_id: tenant,
      p_week_start: week,
      p_items: [{ party_id: supplier, amount_cents: 120000 }],
      p_branch_id: cerro,
    })
    expect(saved.error).toBeNull()
    const budgetOf = async (branchId?: string) => {
      const res = await owner.client.rpc('acc_report_week_plan', {
        p_tenant_id: tenant,
        p_week_start: week,
        ...(branchId ? { p_branch_id: branchId } : {}),
      })
      expect(res.error).toBeNull()
      return (res.data as { party_id: string; budget_cents: number }[])
        .filter((r) => r.party_id === supplier)
        .reduce((sum, r) => sum + r.budget_cents, 0)
    }
    expect(await budgetOf(cerro)).toBe(120000)
    expect(await budgetOf(mainBranch)).toBe(0)
  })

  it('lo que entró: cada sucursal reemplaza solo lo suyo y no carga cajas de la otra', async () => {
    const day = arDate(-1)
    const cerroSave = await owner.client.rpc('acc_save_daily_cash', {
      p_tenant_id: tenant,
      p_day: day,
      p_items: [
        { treasury_account_id: cerroCash.id, amount_cents: 10000 },
        { treasury_account_id: bank.id, amount_cents: 4000 },
      ],
      p_branch_id: cerro,
    })
    expect(cerroSave.error).toBeNull()
    const mainSave = await owner.client.rpc('acc_save_daily_cash', {
      p_tenant_id: tenant,
      p_day: day,
      p_items: [
        { treasury_account_id: mainCash.id, amount_cents: 70000 },
        { treasury_account_id: bank.id, amount_cents: 20000 },
      ],
      p_branch_id: mainBranch,
    })
    expect(mainSave.error).toBeNull()
    // El Cerro vuelve a cargar solo el banco: lo de la principal queda.
    const cerroAgain = await owner.client.rpc('acc_save_daily_cash', {
      p_tenant_id: tenant,
      p_day: day,
      p_items: [{ treasury_account_id: bank.id, amount_cents: 5000 }],
      p_branch_id: cerro,
    })
    expect(cerroAgain.error).toBeNull()
    const wrong = await owner.client.rpc('acc_save_daily_cash', {
      p_tenant_id: tenant,
      p_day: day,
      p_items: [{ treasury_account_id: mainCash.id, amount_cents: 1 }],
      p_branch_id: cerro,
    })
    expect(wrong.error?.message).toBe('treasury_other_branch')

    const counted = async (branchId?: string) => {
      const res = await owner.client.rpc('acc_report_sales_projection', {
        p_tenant_id: tenant,
        p_from: day,
        p_to: day,
        ...(branchId ? { p_branch_id: branchId } : {}),
      })
      expect(res.error).toBeNull()
      return (res.data as { cash_counted_cents: number | null }[])[0]?.cash_counted_cents
    }
    expect(await counted(cerro)).toBe(5000)
    expect(await counted(mainBranch)).toBe(90000)
    expect(await counted()).toBe(95000)
  })

  it('otro bar no guarda objetivos ni lo que entró en este', async () => {
    const targets = await ownerB.client.rpc('acc_save_sales_targets', {
      p_tenant_id: tenant,
      p_items: [{ day: arDate(6), target_cents: 1 }],
      p_branch_id: cerro,
    })
    expect(targets.error).not.toBeNull()
    const counts = await ownerB.client.rpc('acc_save_daily_cash', {
      p_tenant_id: tenant,
      p_day: arDate(-1),
      p_items: [{ treasury_account_id: bank.id, amount_cents: 1 }],
      p_branch_id: cerro,
    })
    expect(counts.error).not.toBeNull()
  })
})
