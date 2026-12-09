import 'server-only'

/**
 * **A un proveedor nunca le queda plata a favor mientras se le deba algo** (pedido de Tomás del
 * 01/12/2026: «necesito que todos los pagos se imputen a las deudas, nunca vamos a tener saldo a
 * favor con ningún proveedor»).
 *
 * La hoja «Pago» y Tex ya mandan cada pago imputado a las deudas (`planPayment` con `others`). Esto
 * cubre lo demás: después de guardar CUALQUIER comprobante de un proveedor (una compra que llega
 * después de un pago a cuenta, una nota de crédito suelta, un saldo inicial, lo que entra por un
 * importador), lo que tenga a favor se imputa solo contra lo que se le debe, el saldo a favor más
 * viejo contra la deuda más vieja (`settlementPairs`), con `acc_allocate` y la sesión de quien guardó
 * (la base vuelve a validar todo y audita).
 *
 * Corre después de que la base confirmó el comprobante: si algo falla se loguea y se sigue (el
 * comprobante quedó guardado; lo que no se imputó se imputa con el próximo, o desde «Pago»).
 */

import { settlementPairs } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/payment-plan'
import { loadOpenItems } from '@/lib/accounting/context'
import type { PostingContext, ProposedBundle } from '@/lib/accounting/types'
import { createClient } from '@/lib/supabase/server'

/** Cuántos pares manda `acc_allocate` por llamada (la base acepta hasta 100). */
const PAIRS_PER_CALL = 100
/** Tope de proveedores por comprobante (un importador puede traer varios). */
const MAX_PARTIES = 20
/**
 * Los saldos iniciales de una sucursal traen a todos sus proveedores de una vez (HUB: 28, hasta 200 deudas y
 * 200 créditos). Con el tope de 20, al volver a cargarlos (la única forma de corregirlos: anular el asiento y
 * cargarlo de nuevo) los pagos de los proveedores del 21 en adelante quedaban «a favor» (09/12/2026).
 */
export const OPENING_MAX_PARTIES = 400

/**
 * Los proveedores que ya existían y aparecen en el bundle (en el documento o en un renglón). Uno
 * creado en el mismo bundle no tiene nada a favor todavía.
 */
export function supplierPartiesOf(
  bundles: ReadonlyArray<Pick<ProposedBundle, 'documents'>>,
  parties: PostingContext['parties'],
): string[] {
  const ids = new Set<string>()
  for (const bundle of bundles) {
    for (const doc of bundle.documents) {
      for (const key of [doc.party, ...doc.lines.map((l) => l.partyRef)]) {
        if (key && 'id' in key && parties.get(key.id)?.kind === 'supplier') ids.add(key.id)
      }
    }
  }
  return [...ids]
}

/**
 * Imputa lo que cada proveedor tenga a favor contra lo que se le debe. Devuelve cuánto imputó (en
 * centavos). Nunca tira.
 */
export async function settleSupplierCredits(
  op: string,
  tenantId: string,
  partyIds: readonly string[],
  ctx: Pick<PostingContext, 'today' | 'sys'>,
  opts: { maxParties?: number } = {},
): Promise<number> {
  if (partyIds.length === 0) return 0
  const maxParties = Math.max(1, Math.floor(opts.maxParties ?? MAX_PARTIES))
  let settled = 0
  try {
    const supabase = await createClient()
    // El IVA que espera la factura no es deuda con el proveedor: no se toca (como en sus saldos).
    const skip = ctx.sys.vat_credit_pending?.id ?? null
    for (const partyId of [...new Set(partyIds)].slice(0, maxParties)) {
      const items = await loadOpenItems(tenantId, { openItemsOf: [{ partyId }] })
      const pairs = settlementPairs(
        items.filter((i) => i.accountId !== skip),
        ctx.today,
      )
      if (pairs.length === 0) continue

      const byDate = new Map<string, typeof pairs>()
      for (const pair of pairs) byDate.set(pair.date, [...(byDate.get(pair.date) ?? []), pair])
      for (const [date, group] of byDate) {
        for (let i = 0; i < group.length; i += PAIRS_PER_CALL) {
          const chunk = group.slice(i, i + PAIRS_PER_CALL)
          const call = (pDate: string) =>
            supabase.rpc('acc_allocate', {
              p_tenant_id: tenantId,
              p_pairs: chunk.map((p) => ({
                debit_line_id: p.debitLineId,
                credit_line_id: p.creditLineId,
                amount_cents: p.amountCents,
              })),
              p_date: pDate,
            })
          let { error } = await call(date)
          // Un mes ya cerrado: se imputa hoy.
          if (error && date !== ctx.today) ({ error } = await call(ctx.today))
          if (error) {
            console.error(
              `[accounting.${op}] imputar lo que quedó a favor`,
              error.code ?? '',
              error.message,
            )
            continue
          }
          settled += chunk.reduce((sum, p) => sum + p.amountCents, 0)
        }
      }
    }
  } catch (error) {
    console.error(
      `[accounting.${op}] imputar lo que quedó a favor`,
      error instanceof Error ? error.name : 'unknown',
    )
  }
  return settled
}
