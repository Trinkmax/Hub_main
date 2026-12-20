import 'server-only'

/**
 * El camino de toda acción que guarda un comprobante (G.3, E.7):
 *
 * 1. `authorizeAccounting(slug, accessNeedOfForm(form))`: dueño con acceso vigente. Las compras, los
 *    gastos y los pagos a proveedores también los guarda quien tiene «solo compras y pagos»
 *    (`buy_write`); todo lo demás pide el acceso completo (`write`).
 * 2. zod del formulario (centavos enteros, fechas reales, avisos conocidos).
 * 3. Contexto DESDE LA BASE (nunca el del navegador) con las partidas que el
 *    formulario referencia, con su abierto de hoy.
 * 4. El mismo `build*` que corrió el formulario. Si el hash no es el que vio la
 *    persona → `preview_stale` con la vista previa nueva y su hash.
 * 5. Avisos del motor sin aceptar → `needs_confirmation`, todos juntos. En un bar sin contabilidad, los que solo
 *    le sirven a la contadora se aceptan solos (`quietWarnings`), acá y con los que devuelve la base en 7.
 * 6. `acc_post_bundle` con SU bundle y `p_client_ref` (doble envío = lo ya
 *    guardado). La RPC vuelve a validar todo y audita adentro (G.5).
 * 7. Avisos que solo ve la base (`warning_requires_ack`) → `needs_confirmation`
 *    con los nombres completados; el formulario los acepta y reenvía igual.
 * 8. Lo que un proveedor del comprobante tenga a favor se imputa solo contra lo que se le debe
 *    (`settleSupplierCredits`), `revalidatePath` de toda la sección y el toast («Factura cargada · …»).
 *
 * **El primer día abierto.** Un gasto o una compra con fecha de un mes cerrado
 * se contabiliza el primer día abierto (`accountingDateFor`, H.5). Si el
 * formulario armó la vista previa sin ese dato, su propuesta caería en un mes
 * cerrado y la RPC la rechazaría: no se manda. Vuelve `period_closed` con el
 * asiento corregido (`preview`) y su `hash`, para ofrecer «Cargarlo el 01/10»
 * (H.2) reenviando con ese hash.
 *
 * Nunca se loguean datos personales: solo la operación, la clave y el código.
 */

import { revalidatePath } from 'next/cache'
import { type AccountingNeed, authorizeAccounting } from '@/lib/accounting/access'
import {
  type AccActionState,
  type AccFailureState,
  invalidState,
} from '@/lib/accounting/action-state'
import { quietWarnings } from '@/lib/accounting/books'
import { purchasesOnlyContext } from '@/lib/accounting/context'
import {
  ACC_ERRORS,
  ACC_GENERIC_ERROR,
  accErrorMessage,
  detailVars,
  engineErrorsState,
  isWarningKey,
  mapAccError,
  type PgLikeError,
  warningCopy,
} from '@/lib/accounting/errors'
import { toRpcPayload } from '@/lib/accounting/posting'
import type {
  EntryPreview,
  IsoDate,
  MessageDetail,
  PostingContext,
  PostingResult,
  PostingWarning,
  WarningKey,
} from '@/lib/accounting/types'
import { branchErrorMessage, branchForWrite } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { createClient } from '@/lib/supabase/server'
import { loadDocumentContext } from './document-context'
import {
  buildIgnoringClosedMonths,
  buildPrimary,
  isDocumentForm,
  type ParsedDocumentForm,
  parseDocumentForm,
  withPreviewMeta,
} from './document-forms'
import type { DocumentForm, PreviewBundleState } from './document-types'
import { parsePostBundleResult } from './rpc-results'
import { savedMessage } from './saved-message'
import { settleSupplierCredits, supplierPartiesOf } from './settle-credits'

// ─── Piezas comunes ──────────────────────────────────────────────────────────

const GENERIC: AccFailureState = { ok: false, code: 'error', message: ACC_GENERIC_ERROR }

const CONFIRM_MESSAGE = ACC_ERRORS.warning_requires_ack.message

/** El toast si no se pudo armar el texto (nunca debería pasar). */
export const SAVED_FALLBACK = 'Listo, quedó guardado.'

/**
 * Lo que corre después de que la base confirmó: si falla, se loguea y se sigue
 * (la persona tiene que ver «guardado», no un error que la haga cargar dos veces).
 */
export function afterCommit<T>(op: string, run: () => T): T | null {
  try {
    return run()
  } catch (error) {
    console.error(`[accounting.documents.${op}] después de guardar`, errorName(error))
    return null
  }
}

/** Toda escritura revalida la sección entera (G.6): Resumen, listas, fichas y libros. */
export function revalidateAdministracion(slug: string): void {
  revalidatePath(`/${slug}/administracion`, 'layout')
}

/**
 * Log sin datos personales (CLAUDE.md §9): operación, clave y código. Solo lo
 * que no es un error de carga (bugs y errores desconocidos).
 */
export function logFailure(op: string, state: AccFailureState, pgCode?: string | null): void {
  const key = typeof state.detail?.key === 'string' ? state.detail.key : null
  if (state.detail?.bug === true || (state.code === 'error' && key !== 'offline')) {
    console.error(`[accounting.documents.${op}]`, key ?? 'sin_clave', state.code, pgCode ?? '')
  }
}

export function errorName(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function forbiddenState(): AccFailureState {
  return {
    ok: false,
    code: 'forbidden',
    message: accErrorMessage('forbidden'),
    detail: { key: 'forbidden' },
  }
}

/**
 * La sucursal que mandó el formulario, si la persona la tiene (`branchForWrite`). Sin sucursal no se mira nada:
 * la decide la base (la del gasto fijo, la principal, ninguna en un asiento manual). Una que no es suya vuelve
 * como error del campo, con el texto de siempre.
 */
export async function checkFormBranch(
  slug: string,
  branchId: string | null,
): Promise<AccFailureState | null> {
  if (!branchId) return null
  try {
    branchForWrite(await getBranchScope(slug), branchId)
    return null
  } catch (error) {
    const message = branchErrorMessage(error)
    if (!message) throw error
    return { ok: false, code: 'invalid', message, fieldErrors: { branchId: message } }
  }
}

/** Dos envíos iguales a la vez: el segundo choca con el `client_ref` del primero. */
function isClientRefRace(error: PgLikeError): boolean {
  if (error.code !== '23505') return false
  return `${error.message ?? ''} ${error.details ?? ''}`.includes('abd_client_ref_uq')
}

/**
 * Los avisos de `warning_requires_ack` (C.0: `detail = {"warnings":[…]}`), con
 * los nombres que la base no manda (la caja, el proveedor) sacados del
 * contexto, para que el texto diga «Caja quedaría en −$ 40.000» y no «la caja».
 */
export function dbWarnings(
  details: string | null | undefined,
  ctx: Pick<PostingContext, 'treasuries' | 'parties' | 'accounts'>,
): PostingWarning[] {
  if (!details) return []
  let raw: unknown
  try {
    raw = JSON.parse(details)
  } catch {
    return []
  }
  const list = isRecord(raw) ? raw.warnings : null
  if (!Array.isArray(list)) return []
  const out: PostingWarning[] = []
  for (const item of list) {
    if (isWarningKey(item)) {
      out.push({ key: item })
      continue
    }
    if (!isRecord(item)) continue
    const key = item.key ?? item.warning
    if (!isWarningKey(key)) continue
    const detail: Record<string, string | number | boolean | null> = {}
    for (const [k, v] of Object.entries(item)) {
      if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        detail[k] = v
      }
    }
    const treasuryId =
      typeof item.treasury_id === 'string'
        ? item.treasury_id
        : typeof item.treasury === 'string'
          ? item.treasury
          : null
    if (treasuryId && typeof detail.treasury_name !== 'string') {
      const name = ctx.treasuries.get(treasuryId)?.name
      if (name) detail.treasury_name = name
    }
    const partyId =
      typeof item.party_id === 'string'
        ? item.party_id
        : typeof item.party === 'string'
          ? item.party
          : null
    if (partyId && typeof detail.party_name !== 'string') {
      const party = ctx.parties.get(partyId)
      if (party) detail.party_name = party.tradeName ?? party.name
    }
    // «Posible duplicado» de un gasto sin proveedor: la cuenta hace de nombre.
    const accountId = typeof item.account_id === 'string' ? item.account_id : null
    if (accountId && typeof detail.account_name !== 'string') {
      const account = ctx.accounts.get(accountId)
      if (account) detail.account_name = account.name
    }
    if (detail.amount_cents === undefined && typeof detail.total_cents === 'number') {
      detail.amount_cents = detail.total_cents
    }
    out.push({ key, detail: detail as MessageDetail })
  }
  return out
}

/** Lo que la base dice de la sucursal se marca en el campo «Sucursal» del formulario. */
const BRANCH_FIELD_KEYS: ReadonlySet<string> = new Set([
  'branch_required',
  'branch_forbidden',
  'branch_not_found',
  'recurring_branch_mismatch',
])

/** Error de `acc_post_bundle` → estado del formulario (avisos de la base incluidos). */
function postFailure(op: string, error: PgLikeError, ctx: PostingContext): AccFailureState {
  const mapped = mapAccError(error)
  const mappedKey = mapped.detail?.key
  const state: AccFailureState =
    typeof mappedKey === 'string' && BRANCH_FIELD_KEYS.has(mappedKey)
      ? { ...mapped, fieldErrors: { branchId: mapped.message } }
      : mapped
  if (state.detail?.key === 'warning_requires_ack') {
    const warnings = dbWarnings(error.details, ctx)
    if (warnings.length > 0) {
      return {
        ok: false,
        code: 'needs_confirmation',
        message: CONFIRM_MESSAGE,
        warnings: warnings.map(warningCopy),
        detail: { key: 'warning_requires_ack' },
      }
    }
  }
  logFailure(op, state, error.code)
  return state
}

/**
 * La vista previa que vio la persona no es la que se guardaría. Si es la
 * misma propuesta armada sin el primer día abierto (fecha de un mes cerrado),
 * `period_closed` con el asiento corregido; si no, cambió algo en la base
 * mientras se cargaba (`preview_stale`). Las dos traen el asiento y el hash
 * nuevos: reenviando con ese hash se guarda lo que muestran.
 */
function staleState(
  input: ParsedDocumentForm,
  ctx: PostingContext,
  firstOpenDate: IsoDate | null,
  preview: EntryPreview[],
  hash: string,
): AccFailureState {
  if (firstOpenDate) {
    const plain = buildIgnoringClosedMonths(input, ctx)
    if (plain.ok && plain.hash === input.previewHash) {
      const closed =
        plain.bundle.documents.map((d) => d.accountingDate).find((d) => d < firstOpenDate) ??
        firstOpenDate
      const month = closed.slice(0, 7)
      return {
        ok: false,
        code: ACC_ERRORS.period_closed.code,
        message: accErrorMessage('period_closed', detailVars({ month })),
        preview,
        hash,
        detail: { key: 'period_closed', month, first_open_date: firstOpenDate },
      }
    }
  }
  return {
    ok: false,
    code: 'preview_stale',
    message: ACC_ERRORS.preview_stale.message,
    preview,
    hash,
    detail: { key: 'preview_stale' },
  }
}

// ─── Quién guarda qué ────────────────────────────────────────────────────────

/**
 * Los formularios de Compras y pagos: un gasto, una compra (con o sin pago), su nota de crédito y un
 * pago a un proveedor. Son los únicos que guarda quien tiene el nivel «solo compras y pagos».
 */
export const PURCHASE_FORMS: readonly DocumentForm[] = [
  'quick_expense',
  'purchase',
  'purchase_credit_note',
  'payment',
]

/**
 * El acceso que pide guardar (o ver el asiento de) cada formulario. La contadora graba asientos
 * manuales (reunión del 29/10/2026); las compras y los pagos, también quien tiene «solo compras y
 * pagos»; todo lo demás es de los dueños con acceso completo. La base lo vuelve a decidir en
 * `acc_post_bundle` (`private.acc_assert_poster`), comprobante por comprobante. Puro.
 */
export function accessNeedOfForm(form: DocumentForm): AccountingNeed {
  if (form === 'manual_entry') return 'read'
  return PURCHASE_FORMS.includes(form) ? 'buy_write' : 'write'
}

// ─── Guardar ─────────────────────────────────────────────────────────────────

/** El mismo envío con esos avisos aceptados además de los que ya venían. */
function acceptAlso(form: DocumentForm, raw: unknown, keys: readonly WarningKey[]) {
  const record = isRecord(raw) ? raw : {}
  const acked = Array.isArray(record.warningsAck) ? record.warningsAck.filter(isWarningKey) : []
  return parseDocumentForm(form, { ...record, warningsAck: [...new Set([...acked, ...keys])] })
}

/** El camino completo de G.3 para un formulario de comprobante. */
export async function runPostDocument(
  slug: unknown,
  form: DocumentForm,
  raw: unknown,
): Promise<AccActionState> {
  const op = `post.${form}`
  try {
    if (typeof slug !== 'string' || slug === '') return forbiddenState()
    const auth = await authorizeAccounting(slug, accessNeedOfForm(form))
    if (!auth.ok) return auth.state

    const parsed = parseDocumentForm(form, raw)
    if (!parsed.ok) return invalidState(parsed.error)
    const input = parsed.value
    const branchFailure = await checkFormBranch(slug, input.branchId)
    if (branchFailure) return branchFailure

    const loaded = await loadDocumentContext(auth.tenantId, input.refs)
    if (!loaded.ok) {
      logFailure(op, loaded.state)
      return loaded.state
    }
    const { firstOpenDate } = loaded
    // El mismo contexto con que el formulario armó la vista previa (`loadSheetData`).
    const ctx = auth.purchasesOnly === true ? purchasesOnlyContext(loaded.ctx) : loaded.ctx

    const built = buildPrimary(input, ctx, firstOpenDate)
    if (!built.ok) {
      const state = engineErrorsState(built.errors)
      logFailure(op, state)
      return state
    }
    if (built.hash !== input.previewHash) {
      return staleState(input, ctx, firstOpenDate, built.preview, built.hash)
    }

    // Sin contabilidad en el sistema hay avisos que no se le preguntan a nadie (la caja en negativo, el IVA): se
    // aceptan solos cuando aparecen y quedan anotados en el comprobante. Los demás se preguntan como siempre.
    const quiet = quietWarnings(auth.access.tenant)
    const unanswered = built.warnings.filter((w) => !input.warningsAck.includes(w.key))
    const pending = unanswered.filter((w) => !quiet.has(w.key))
    if (pending.length > 0) {
      return {
        ok: false,
        code: 'needs_confirmation',
        message: CONFIRM_MESSAGE,
        warnings: pending.map(warningCopy),
      }
    }

    const post = async (accepted: readonly WarningKey[]): Promise<AccActionState> => {
      let bundle = built
      if (accepted.length > 0) {
        // Lo mismo, con esos avisos aceptados: no cambian el asiento ni su hash (`lib/accounting/preview.ts`).
        const again = acceptAlso(form, raw, accepted)
        if (!again.ok) return invalidState(again.error)
        const rebuilt = buildPrimary(again.value, ctx, firstOpenDate)
        if (!rebuilt.ok) return engineErrorsState(rebuilt.errors)
        bundle = rebuilt
      }
      return postBuiltBundle(op, slug, auth.tenantId, input.clientRef, bundle, ctx, form)
    }
    const accepted = unanswered.map((w) => w.key)
    const state = await post(accepted)
    if (state.ok || quiet.size === 0) return state
    // Un reintento después de una respuesta que se perdió: ese pedido ya está guardado, pero lo que quedó en la caja
    // cambió si le corresponde la marca de «en negativo», y con otra marca la base cree que es otro pedido. Se lo
    // vuelve a pedir como pudo haber quedado la primera vez (con la marca o sin ella) y devuelve lo guardado. Si
    // tampoco coincide así, es de verdad otra cosa y se dice.
    if (state.detail?.key === 'idempotency_conflict') {
      const asFirst = accepted.filter((key) => key !== 'treasury_negative')
      const replay = await post(
        asFirst.length < accepted.length ? asFirst : [...accepted, 'treasury_negative'],
      )
      return replay.ok ? replay : state
    }
    if (state.code !== 'needs_confirmation') return state
    // Los que solo ve la base: igual. Si además hay uno de los que sí se preguntan, se pregunta solo ese.
    const asked = state.warnings ?? []
    const toAsk = asked.filter((w) => !quiet.has(w.key))
    if (toAsk.length > 0) return { ...state, warnings: toAsk }
    return await post([...accepted, ...asked.map((w) => w.key)])
  } catch (error) {
    console.error(`[accounting.documents.${op}] inesperado`, errorName(error))
    return GENERIC
  }
}

/**
 * Pasos 6 a 8 de G.3 con un bundle ya armado (y ya comparado con la vista previa
 * que vio la persona): `acc_post_bundle` con SU bundle y `clientRef` (un reintento
 * con la misma referencia devuelve lo ya guardado), los avisos que solo ve la base
 * → `needs_confirmation`, la revalidación de la sección y el texto del toast.
 *
 * Lo usa también la emisión con ARCA (`lib/arca/emit.ts`): contabiliza la factura
 * autorizada con el `client_ref` de su fila de `acc_arca_vouchers`, así «Cargarla
 * ahora» nunca la guarda dos veces. Puede tirar si falla la red hacia la base:
 * quien llama lo envuelve (como `runPostDocument`).
 */
export async function postBuiltBundle(
  op: string,
  slug: string,
  tenantId: string,
  clientRef: string,
  built: Extract<PostingResult, { ok: true }>,
  ctx: PostingContext,
  form?: DocumentForm,
): Promise<AccActionState> {
  const supabase = await createClient()
  const args = {
    p_tenant_id: tenantId,
    p_client_ref: clientRef,
    p_bundle: toRpcPayload(built.bundle, built.hash),
  }
  let result = await supabase.rpc('acc_post_bundle', args)
  // Dos envíos iguales al mismo tiempo: el reintento devuelve lo que guardó el primero.
  if (result.error && isClientRefRace(result.error)) {
    result = await supabase.rpc('acc_post_bundle', args)
  }
  if (result.error) return postFailure(op, result.error, ctx)

  // Ya está guardado (la base confirmó): nada de acá en adelante puede volverlo un error.
  // Lo que un proveedor tenga a favor se imputa solo contra lo que se le debe (nunca tira).
  await settleSupplierCredits(op, tenantId, supplierPartiesOf([built.bundle], ctx.parties), ctx)
  afterCommit(op, () => revalidateAdministracion(slug))
  const message = form ? afterCommit(op, () => savedMessage(form, built.bundle, ctx)) : null
  return {
    ok: true,
    result: parsePostBundleResult(result.data),
    message: message ?? SAVED_FALLBACK,
  }
}

// ─── Vista previa en el servidor ─────────────────────────────────────────────

/**
 * «Ver asiento» armado en el servidor, sin guardar nada: el asiento, su hash
 * (lo que el formulario manda como `previewHash`) y los avisos que va a pedir
 * confirmar. Sirve para los formularios que no tienen todo el contexto en el
 * navegador (partidas abiertas que se eligen después, la factura de comisiones).
 */
export async function runPreviewDocument(
  slug: unknown,
  request: unknown,
): Promise<PreviewBundleState> {
  const form = isRecord(request) ? request.form : null
  const op = `preview.${isDocumentForm(form) ? form : 'desconocido'}`
  try {
    if (typeof slug !== 'string' || slug === '') return forbiddenState()
    // La vista previa de una compra o un pago, también con «solo compras y pagos»; el resto, como siempre.
    const auth = await authorizeAccounting(
      slug,
      isDocumentForm(form) && PURCHASE_FORMS.includes(form) ? 'buy_write' : 'write',
    )
    if (!auth.ok) return auth.state
    if (!isRecord(request) || !isDocumentForm(form)) {
      return { ok: false, code: 'invalid', message: 'Revisá los datos.' }
    }

    const parsed = parseDocumentForm(form, withPreviewMeta(request.values))
    if (!parsed.ok) return invalidState(parsed.error)
    const input = parsed.value
    const branchFailure = await checkFormBranch(slug, input.branchId)
    if (branchFailure) return branchFailure

    const loaded = await loadDocumentContext(auth.tenantId, input.refs)
    if (!loaded.ok) {
      logFailure(op, loaded.state)
      return loaded.state
    }
    const ctx = auth.purchasesOnly === true ? purchasesOnlyContext(loaded.ctx) : loaded.ctx
    const built = buildPrimary(input, ctx, loaded.firstOpenDate)
    if (!built.ok) return engineErrorsState(built.errors)
    return {
      ok: true,
      preview: built.preview,
      hash: built.hash,
      warnings: built.warnings.map(warningCopy),
    }
  } catch (error) {
    console.error(`[accounting.documents.${op}] inesperado`, errorName(error))
    return GENERIC
  }
}
