/**
 * La lectura de lo pagado de cada gasto fijo (`acc_report_recurring_status`) con lo adelantado del vencimiento
 * pendiente (07/12/2026). Una base de antes no trae las columnas nuevas: queda en nada. Sin red.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

import { listRecurringPayments } from '@/lib/accounting/queries/recurring'
import { createClient } from '@/lib/supabase/server'

const rpc = vi.fn()

beforeEach(() => {
  rpc.mockReset()
  vi.mocked(createClient).mockResolvedValue({ rpc } as never)
})

const BASE = {
  recurring_expense_id: 'gf-eze',
  document_id: null,
  document_kind: null,
  accounting_date: null,
  due_date: null,
  total_cents: null,
  paid_cents: null,
  open_cents: null,
  prior_open_cents: 0,
}

describe('lo adelantado de un gasto fijo', () => {
  it('trae cuánto, cuántos y el último', async () => {
    rpc.mockResolvedValue({
      data: [
        {
          ...BASE,
          advance_cents: 21_250_000,
          advance_count: 2,
          advance_document_id: 'doc-360',
          advance_date: '2026-12-15',
        },
      ],
      error: null,
    })
    const facts = (await listRecurringPayments('t-1')).get('gf-eze')
    expect(facts).toEqual({
      document: null,
      priorOpenCents: 0,
      advance: { paidCents: 21_250_000, count: 2, documentId: 'doc-360', date: '2026-12-15' },
    })
  })

  it('sin adelantos, o con una base de antes, nada', async () => {
    rpc.mockResolvedValue({
      data: [
        {
          ...BASE,
          advance_cents: 0,
          advance_count: 0,
          advance_document_id: null,
          advance_date: null,
        },
        { ...BASE, recurring_expense_id: 'gf-viejo' },
      ],
      error: null,
    })
    const facts = await listRecurringPayments('t-1')
    expect(facts.get('gf-eze')?.advance).toBeNull()
    expect(facts.get('gf-viejo')?.advance).toBeNull()
  })
})
