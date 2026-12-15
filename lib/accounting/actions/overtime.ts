'use server'

/**
 * Las acciones de las horas extra (audios de un socio, 14/12/2026): cargar, corregir, anular y «no va a los libros».
 * Cada una pasa por UNA función de la base, que vuelve a decidir quién puede (`private.acc_overtime_level`), valida y deja
 * auditoría adentro. Nunca se loguean nombres ni importes: solo la operación y el código.
 *
 * Pasarla a los libros no está acá: es un comprobante como cualquier otro (`postPayrollMovement` con `overtimeId`).
 */

import { revalidatePath } from 'next/cache'
import {
  type AccFailureState,
  type AccSimpleState,
  invalidState,
} from '@/lib/accounting/action-state'
import {
  ACC_GENERIC_ERROR,
  accErrorMessage,
  mapAccError,
  type PgLikeError,
} from '@/lib/accounting/errors'
import {
  type OvertimeForm,
  type OvertimeSaveInput,
  type OvertimeVoidInput,
  overtimeIdSchema,
  overtimeRpcEntry,
  overtimeSaveSchema,
  overtimeVoidSchema,
  parseOvertimeForm,
} from '@/lib/accounting/overtime'
import { loadsOvertime, overtimeAccess } from '@/lib/accounting/overtime-access'
import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess, UnauthenticatedError } from '@/lib/tenant'

function denied(key: 'forbidden' | 'unauthenticated'): { ok: false; state: AccFailureState } {
  return {
    ok: false,
    state: {
      ok: false,
      code: 'forbidden',
      message:
        key === 'unauthenticated'
          ? accErrorMessage('unauthenticated')
          : 'No tenés permiso para cargar horas extra en este bar.',
      detail: { key },
    },
  }
}

/** Quien llama: con sesión, del bar, y que cargue horas extra (o, para los libros, un socio). */
async function authorize(
  slug: unknown,
  need: 'load' | 'books',
): Promise<{ ok: true; tenantId: string } | { ok: false; state: AccFailureState }> {
  if (typeof slug !== 'string' || slug === '') return denied('forbidden')
  try {
    const access = await requireTenantAccess(slug)
    const level = overtimeAccess(access)
    const allowed = need === 'books' ? level === 'full' : loadsOvertime(level)
    if (!allowed) return denied('forbidden')
    return { ok: true, tenantId: access.tenant.id }
  } catch (error) {
    if (error instanceof UnauthenticatedError) return denied('unauthenticated')
    return denied('forbidden')
  }
}

/** Lo que dice la base que no está en el catálogo de Administración (lo de la caja del salón y los días). */
const OVERTIME_ERRORS: ReadonlyArray<readonly [RegExp, AccFailureState['code'], string]> = [
  [
    /\bshift_not_open\b/,
    'conflict',
    'Ese turno de la caja ya cerró. Cargala sin marcar «Salió del cajón».',
  ],
  [
    /\bclosed_shift_owner_only\b/,
    'forbidden',
    'Salió del cajón de un turno que ya cerró: la anula un socio.',
  ],
  [/\bemployee_(required|not_found)\b/, 'invalid', 'Elegí a quién.'],
  [/\bpos_disabled\b/, 'conflict', 'La caja del salón no está prendida en este bar.'],
]

function mapOvertimeError(error: PgLikeError): AccFailureState {
  const message = error.message ?? ''
  for (const [pattern, code, text] of OVERTIME_ERRORS) {
    if (pattern.test(message))
      return { ok: false, code, message: text, detail: { key: 'overtime' } }
  }
  const state = mapAccError(error)
  // Un día fuera de lo que se puede cargar: lo cuida el formulario, pero la base es la que manda.
  if (state.detail?.key === 'invalid_payload' && /"field"\s*:\s*"day"/.test(error.details ?? '')) {
    return {
      ok: false,
      code: 'invalid',
      message: 'Ese día no se puede cargar: desde 45 días atrás hasta hoy.',
      fieldErrors: { day: 'Elegí un día de los últimos 45.' },
      detail: { key: 'overtime_day' },
    }
  }
  return state
}

function logFailure(op: string, state: AccFailureState, pgCode: string | undefined): void {
  if (state.code === 'error' || state.detail?.bug === true) {
    const key = typeof state.detail?.key === 'string' ? state.detail.key : 'sin_clave'
    console.error(`[accounting.overtime.${op}]`, key, state.code, pgCode ?? '')
  }
}

async function call(
  op: string,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: unknown } | AccFailureState> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc(fn, args)
  if (error) {
    const state = mapOvertimeError(error)
    logFailure(op, state, error.code)
    return state
  }
  return { ok: true, data: data as unknown }
}

function refresh(slug: string): void {
  try {
    revalidatePath(`/${slug}/administracion`, 'layout')
  } catch (error) {
    console.error(
      '[accounting.overtime] revalidate',
      error instanceof Error ? error.name : 'desconocido',
    )
  }
}

function idOf(data: unknown): string | null {
  return typeof data === 'object' && data !== null && 'id' in data && typeof data.id === 'string'
    ? data.id
    : null
}

/**
 * Cargar o corregir una. Con `shiftId`, salió del cajón de ese turno: la base anota también el retiro de la caja (el
 * arqueo cierra) y el día es el del turno. La misma `idempotencyKey` no anota dos veces.
 */
export async function saveOvertime(
  slug: string,
  input: OvertimeSaveInput,
): Promise<AccSimpleState<{ id: string; duplicate: boolean; movementId: string | null }>> {
  try {
    const auth = await authorize(slug, 'load')
    if (!auth.ok) return auth.state
    const parsed = overtimeSaveSchema.safeParse(input)
    if (!parsed.success) return invalidState(parsed.error)
    if (!parsed.data.id && !parsed.data.shiftId && (!parsed.data.branchId || !parsed.data.day)) {
      return {
        ok: false,
        code: 'invalid',
        message: !parsed.data.branchId ? 'Elegí en qué sucursal.' : 'Elegí el día.',
        fieldErrors: !parsed.data.branchId
          ? { branchId: 'Elegí en qué sucursal.' }
          : { day: 'Elegí el día.' },
      }
    }
    const result = await call('save', 'acc_overtime_save', {
      p_tenant_id: auth.tenantId,
      p_entry: overtimeRpcEntry(parsed.data),
    })
    if (!result.ok) return result
    const id = idOf(result.data)
    if (!id) {
      console.error('[accounting.overtime.save]', 'respuesta inesperada')
      return { ok: false, code: 'error', message: ACC_GENERIC_ERROR }
    }
    const data = result.data as { duplicate?: unknown; movement_id?: unknown }
    refresh(slug)
    return {
      ok: true,
      data: {
        id,
        duplicate: data.duplicate === true,
        movementId: typeof data.movement_id === 'string' ? data.movement_id : null,
      },
      message: parsed.data.id ? 'Listo, corregida.' : 'Listo, cargada.',
    }
  } catch (error) {
    console.error(
      '[accounting.overtime.save] inesperado',
      error instanceof Error ? error.name : 'desconocido',
    )
    return { ok: false, code: 'error', message: ACC_GENERIC_ERROR }
  }
}

/** Anular una que todavía no está en los libros (si salió del cajón, también su retiro). Queda a la vista, tachada. */
export async function voidOvertime(
  slug: string,
  input: OvertimeVoidInput,
): Promise<AccSimpleState<{ id: string }>> {
  try {
    const auth = await authorize(slug, 'load')
    if (!auth.ok) return auth.state
    const parsed = overtimeVoidSchema.safeParse(input)
    if (!parsed.success) return invalidState(parsed.error)
    const result = await call('void', 'acc_overtime_void', {
      p_tenant_id: auth.tenantId,
      p_id: parsed.data.id,
      p_reason: parsed.data.reason,
    })
    if (!result.ok) return result
    refresh(slug)
    return { ok: true, data: { id: parsed.data.id }, message: 'Anulada.' }
  } catch (error) {
    console.error(
      '[accounting.overtime.void] inesperado',
      error instanceof Error ? error.name : 'desconocido',
    )
    return { ok: false, code: 'error', message: ACC_GENERIC_ERROR }
  }
}

/** «No va a los libros» (un socio): deja de esperar. Se pagó por otro lado, o no fue plata del bar. */
export async function dismissOvertime(
  slug: string,
  input: { id: string },
): Promise<AccSimpleState<{ id: string }>> {
  try {
    const auth = await authorize(slug, 'books')
    if (!auth.ok) return auth.state
    const parsed = overtimeIdSchema.safeParse(input)
    if (!parsed.success) return invalidState(parsed.error)
    const result = await call('dismiss', 'acc_overtime_dismiss', {
      p_tenant_id: auth.tenantId,
      p_id: parsed.data.id,
    })
    if (!result.ok) return result
    refresh(slug)
    return { ok: true, data: { id: parsed.data.id }, message: 'Listo: no va a los libros.' }
  } catch (error) {
    console.error(
      '[accounting.overtime.dismiss] inesperado',
      error instanceof Error ? error.name : 'desconocido',
    )
    return { ok: false, code: 'error', message: ACC_GENERIC_ERROR }
  }
}

/** Lo que necesita el formulario (el equipo, lo que se suele pagar, los turnos abiertos), pedido desde el navegador. */
export async function loadOvertimeForm(slug: string): Promise<AccSimpleState<OvertimeForm>> {
  try {
    const auth = await authorize(slug, 'load')
    if (!auth.ok) return auth.state
    const result = await call('form', 'acc_overtime_people', { p_tenant_id: auth.tenantId })
    if (!result.ok) return result
    const form = parseOvertimeForm(result.data)
    if (!form) {
      console.error('[accounting.overtime.form]', 'respuesta inesperada')
      return {
        ok: false,
        code: 'error',
        message: 'No pude traer la lista del equipo. Probá de nuevo.',
      }
    }
    return { ok: true, data: form, message: '' }
  } catch (error) {
    console.error(
      '[accounting.overtime.form] inesperado',
      error instanceof Error ? error.name : 'desconocido',
    )
    return {
      ok: false,
      code: 'error',
      message: 'No pude traer la lista del equipo. Probá de nuevo.',
    }
  }
}
