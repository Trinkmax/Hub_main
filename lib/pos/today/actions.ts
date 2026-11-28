'use server'

import { z } from 'zod'
import { isFeatureEnabled } from '@/lib/platform/features'
import { POS_SETUP_ROLES } from '@/lib/pos/branches/authorize'
import { seesSalonNumbers } from '@/lib/pos/cash/blind'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { LiveReport } from './live'
import { loadLiveDay } from './load'

export type LiveRead =
  | { ok: true; report: LiveReport }
  | { ok: false; code: 'invalid' | 'no_access' | 'read_failed'; message: string }

const ReadInput = z.object({
  tenantSlug: z.string().trim().min(1).max(80),
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  branch: z.string().trim().min(1).max(80).nullable(),
})

/**
 * «En vivo» vuelve a leer el día: la llama la pantalla cada vez que el salón avisa que algo cambió (y,
 * por las dudas, cada tanto). Mismas puertas que la página: dueño, el bar con punto de venta y que sea
 * socio (quien opera a ciegas no ve cuánto se vendió). Solo lee.
 */
export async function readLiveDay(input: {
  tenantSlug: string
  day: string | null
  branch: string | null
}): Promise<LiveRead> {
  const parsed = ReadInput.safeParse(input)
  if (!parsed.success) {
    return { ok: false, code: 'invalid', message: 'No se entendió qué día leer.' }
  }
  const { tenantSlug, day, branch } = parsed.data
  try {
    const access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, POS_SETUP_ROLES)
    if (!isFeatureEnabled(access.tenant, 'pos') && !access.isPlatformAdmin) {
      return { ok: false, code: 'no_access', message: 'Este bar no usa el punto de venta.' }
    }
    if (!seesSalonNumbers(access)) {
      return { ok: false, code: 'no_access', message: 'Las ventas del salón son de los socios.' }
    }
    const { report } = await loadLiveDay(access.tenant, { day, branch })
    return { ok: true, report }
  } catch (error) {
    if (
      error instanceof UnauthenticatedError ||
      error instanceof TenantNotFoundError ||
      error instanceof RoleRequiredError
    ) {
      return { ok: false, code: 'no_access', message: 'No tenés acceso a esta pantalla.' }
    }
    // La lectura ya dejó el detalle en el log; acá solo el tipo, sin datos de nadie.
    console.error('[pos.today.read]', error instanceof Error ? error.name : 'unknown')
    return {
      ok: false,
      code: 'read_failed',
      message: 'No se pudo actualizar. Se vuelve a intentar sola en un momento.',
    }
  }
}
