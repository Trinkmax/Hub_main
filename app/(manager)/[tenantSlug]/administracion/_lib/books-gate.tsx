import 'server-only'

import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { keepsBooks } from '@/lib/accounting/books'
import { requireTenantAccess } from '@/lib/tenant'

/**
 * La puerta de las pantallas de Contabilidad (libros, asientos, plan de cuentas). Con el interruptor `books` apagado
 * no hay 404: quien tenga el link guardado cae en el Resumen de Administración (o en Comprobantes, la contadora).
 * Quién puede leerlas lo sigue decidiendo cada página: esto es solo si el bar las usa.
 */
export async function BooksGate({
  params,
  children,
}: {
  params: Promise<{ tenantSlug: string }>
  children: ReactNode
}) {
  const { tenantSlug } = await params
  const access = await requireTenantAccess(tenantSlug)
  if (!keepsBooks(access.tenant)) {
    redirect(
      access.role === 'accountant'
        ? `/${tenantSlug}/administracion/compras?tab=comprobantes`
        : `/${tenantSlug}/administracion`,
    )
  }
  return <>{children}</>
}
