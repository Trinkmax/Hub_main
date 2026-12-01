import 'server-only'

import { z } from 'zod'
import { openingForBranch } from '@/app/(manager)/[tenantSlug]/administracion/configurar/_lib/opening-branches'
import { postOpening } from '@/lib/accounting/actions/setup'
import { tryLoadPostingContext } from '@/lib/accounting/context'
import { engineErrorsState, warningCopy } from '@/lib/accounting/errors'
import { buildOpening } from '@/lib/accounting/posting/opening'
import { listOpenings } from '@/lib/accounting/queries/openings'
import { getAccountingSettings } from '@/lib/accounting/queries/settings'
import { openingSchema } from '@/lib/accounting/schemas'
import type { PartyKind } from '@/lib/accounting/types'
import {
  branchName,
  branchToWrite,
  isMultiBranch,
  saidBranch,
  sucursalField,
  withBranchRow,
} from '../../branch'
import { entryLines, failureText, ticketWarnings } from '../../document-action'
import { resolveParty, resolveTreasury } from '../../resolve'
import { texScreenHref } from '../../screens'
import {
  dayField,
  dayText,
  defineTool,
  money,
  pesosField,
  pesosToCents,
  type TexExecutor,
  type TexToolResult,
} from '../types'

/**
 * Los saldos iniciales desde Tex (01/12/2026). El 30/11 Tomás le pegó a Tex la lista vieja de deudas con los
 * proveedores y Tex, sin herramienta para esto, armó un asiento manual: quedó en los libros, pero un asiento
 * manual no arma la deuda de cada proveedor en Compras y pagos, y además era de todo el bar. Esto arma lo mismo
 * que la pantalla de Saldos iniciales (`buildOpening` → `postOpening`): el asiento de apertura de UNA sucursal,
 * con la fecha de arranque de los libros, que deja cada deuda abierta en la cuenta del proveedor.
 *
 * - Cada sucursal los carga una vez; si ya están, lo dice (para cambiarlos se anula el asiento).
 * - Los renglones en $ 0 no van (se cuentan en el tique). Un monto negativo es un saldo a favor del bar.
 * - Un proveedor que no aparece no se inventa: vuelve la lista entera de los que faltan para preguntarlos juntos.
 * - Las cajas, si las dice: las de la sucursal y, en la principal, las de todo el bar.
 */

const fail = (message: string): TexToolResult => ({ kind: 'error', message })

/** El hash todavía no calculado: lo arma el motor. */
const NO_HASH = '0'.repeat(64)

/** A quién se le puede deber al arrancar (los mismos del formulario). */
const PAYABLE_KINDS: readonly PartyKind[] = [
  'supplier',
  'tax_agency',
  'payroll',
  'partner',
  'bank',
  'other',
]

const deudaSchema = z.object({
  proveedor: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(
      'El proveedor: nombre, nombre de fantasía o id. Si la persona dijo que en el sistema figura con otro nombre, ese.',
    ),
  monto: z
    .number()
    .min(-100_000_000_000)
    .max(100_000_000_000)
    .describe(
      'En pesos. Negativo = saldo a favor del bar. Los que están en 0 mandalos igual: se saltean.',
    ),
  vence: dayField('Vencimiento yyyy-MM-dd, solo si lo dijo.').optional(),
  comprobante: z
    .string()
    .trim()
    .max(60)
    .optional()
    .describe('«Factura A 0003-00001234», si lo dijo.'),
})

const cajaSchema = z.object({
  caja: z.string().trim().min(1).max(80).describe('La caja, banco o billetera, por su nombre.'),
  monto: pesosField('Lo que había, en pesos.'),
})

/** Lo que recibe `postOpening` tal cual (sin pasar por la pantalla). */
const openingPayload = z.object({
  clientRef: z.string(),
  previewHash: z.string(),
  warningsAck: z.array(z.string()),
  branchId: z.string().nullable(),
  treasuries: z.array(z.unknown()),
  payables: z.array(z.unknown()),
  receivables: z.array(z.unknown()),
  others: z.array(z.unknown()),
  shareCapitalCents: z.number().nullable(),
})

export const saldosInicialesActionTools = [
  defineTool({
    name: 'preparar_saldos_iniciales',
    description:
      'Prepara los saldos iniciales de una sucursal (la puesta en marcha): lo que se les debía a los proveedores al arrancar los libros y, si los dice, lo que había en cada caja. Es la herramienta para «cargar los saldos iniciales» o «la deuda vieja con los proveedores» (una lista pegada): deja la deuda de cada proveedor en Compras y pagos. Cada sucursal los carga una vez. No guarda nada: muestra un tique para confirmar.',
    input: z.object({
      sucursal: sucursalField,
      deudas: z.array(deudaSchema).max(300).optional(),
      cajas: z.array(cajaSchema).max(20).optional(),
    }),
    need: 'poster',
    mood: 'working',
    doing: () => 'Armando los saldos iniciales',
    done: () => 'Armé los saldos iniciales',
    run: async (input, ctx) => {
      const deudas = input.deudas ?? []
      const cajas = input.cajas ?? []
      const conMonto = deudas.filter((d) => pesosToCents(d.monto) !== 0)
      const enCero = deudas.length - conMonto.length
      if (conMonto.length === 0 && cajas.length === 0) {
        return fail(
          enCero > 0
            ? 'Todos los de la lista están en $ 0: no hay nada que cargar.'
            : 'Pasame los proveedores con lo que se les debía (y las cajas, si los tenés).',
        )
      }

      const settings = await getAccountingSettings(ctx.tenantId)
      if (!settings) return fail('Administración todavía no está configurada.')
      if (settings.openingStatus === 'skipped') {
        return fail(
          'Este bar arrancó en cero: los saldos iniciales ya no se cargan. Una deuda de antes se carga como compra.',
        )
      }

      // La sucursal: la que dijo, la que mira o la única. En «Todas», la pregunta.
      const said = saidBranch(ctx.branch, input.sucursal)
      if (!said.ok) return fail(said.message)
      const pick = branchToWrite(ctx.branch, { said: said.id })
      if (!pick.ok) return fail(pick.message)
      const branchId = pick.branchId
      const multi = isMultiBranch(ctx.branch)
      const where = multi && branchId ? branchName(ctx.branch, branchId) : null

      const docs = await listOpenings(ctx.tenantId)
      const existing = branchId ? openingForBranch(docs, branchId) : (docs[0] ?? null)
      if (existing || (!branchId && settings.openingStatus === 'posted')) {
        const which = where ? `de ${where}` : 'del bar'
        return fail(
          `Los saldos iniciales ${which} ya están cargados${existing?.seq ? ` (el asiento #${existing.seq})` : ''}. Se cargan una vez${multi ? ' por sucursal' : ''}: para cambiarlos hay que anular ese asiento y cargarlos de nuevo. Llevalo a puesta_en_marcha con ir_a.`,
        )
      }

      const loaded = await tryLoadPostingContext(ctx.tenantId)
      if (!loaded.ok) return fail(failureText(loaded.state))
      const engine = loaded.ctx

      // Los proveedores: todos los que no aparecen, juntos (preguntarlos de a uno es una charla eterna).
      const missing: string[] = []
      const resolved: Array<{
        partyId: string
        name: string
        cents: number
        vence: string | null
        ref: string | null
      }> = []
      for (const deuda of conMonto) {
        const found = await resolveParty(ctx, deuda.proveedor, PAYABLE_KINDS)
        if (!found.ok) {
          missing.push(found.message)
          continue
        }
        resolved.push({
          partyId: found.value.id,
          name: found.value.name,
          cents: pesosToCents(deuda.monto),
          vence: deuda.vence ?? null,
          ref: deuda.comprobante?.trim() || null,
        })
      }
      if (missing.length > 0) {
        return fail(
          `${missing.length === 1 ? 'Falta uno' : `Faltan ${missing.length}`}: ${missing.join(' ')} Cuando te conteste, volvé a armar la lista entera.`,
        )
      }

      // Las cajas: las de la sucursal; las de todo el bar, solo en la principal (tienen un solo saldo).
      const main = ctx.branch.branches.find((b) => b.isDefault) ?? null
      const treasuries: Array<{ treasuryAccountId: string; balanceCents: number; name: string }> =
        []
      for (const caja of cajas) {
        const found = await resolveTreasury(ctx, caja.caja, { prefer: branchId })
        if (!found.ok) return fail(found.message)
        const box = found.value
        if (multi && branchId) {
          if (box.branchId && box.branchId !== branchId) {
            return fail(
              `«${box.name}» es de ${branchName(ctx.branch, box.branchId)}: va con sus saldos iniciales.`,
            )
          }
          if (!box.branchId && main && main.id !== branchId) {
            return fail(
              `«${box.name}» es de todo el bar: va con los saldos iniciales de ${main.name}.`,
            )
          }
        }
        treasuries.push({
          treasuryAccountId: box.id,
          balanceCents: pesosToCents(caja.monto),
          name: box.name,
        })
      }

      const payables = resolved
        .filter((r) => r.cents > 0)
        .map((r) => ({
          partyId: r.partyId,
          accountId: null,
          amountCents: r.cents,
          dueDate: r.vence,
          reference: r.ref,
        }))
      // A favor del bar: el mismo proveedor, del otro lado de su cuenta (como «A favor» en Compras y pagos).
      const receivables = resolved
        .filter((r) => r.cents < 0)
        .map((r) => ({
          partyId: r.partyId,
          accountId: engine.parties.get(r.partyId)?.payableAccountId || null,
          amountCents: -r.cents,
          dueDate: r.vence,
          reference: r.ref,
        }))

      const clientRef = crypto.randomUUID()
      const parsed = openingSchema.safeParse({
        clientRef,
        previewHash: NO_HASH,
        warningsAck: [],
        branchId,
        treasuries: treasuries.map(({ treasuryAccountId, balanceCents }) => ({
          treasuryAccountId,
          balanceCents,
        })),
        payables,
        receivables,
        others: [],
        shareCapitalCents: null,
      })
      if (!parsed.success) {
        return fail(parsed.error.issues[0]?.message ?? 'Algo de la lista no está bien. Revisala.')
      }
      const { clientRef: ref, previewHash: _hash, ...values } = parsed.data
      const built = buildOpening(values, engine, { clientRef: ref, branchId })
      if (!built.ok) return fail(failureText(engineErrorsState(built.errors)))

      const debtCents = payables.reduce((sum, p) => sum + p.amountCents, 0)
      const favorCents = receivables.reduce((sum, r) => sum + r.amountCents, 0)
      const parties = new Set(resolved.map((r) => r.partyId)).size
      const rows = withBranchRow(
        [
          {
            label: 'Al',
            value: `${dayText(settings.booksStartDate) ?? settings.booksStartDate} (cuando arrancan los libros)`,
          },
          ...(payables.length > 0
            ? [
                {
                  label: 'Proveedores',
                  value: `${parties === 1 ? '1 proveedor' : `${parties} proveedores`} · ${money(debtCents)}`,
                },
              ]
            : []),
          ...(favorCents > 0 ? [{ label: 'A favor', value: money(favorCents) }] : []),
          ...(treasuries.length > 0
            ? [
                {
                  label: 'Cajas',
                  value: treasuries.map((t) => `${t.name} ${money(t.balanceCents)}`).join(' · '),
                },
              ]
            : []),
          ...(enCero > 0 ? [{ label: 'En $ 0', value: `${enCero} no van` }] : []),
        ],
        ctx.branch,
        branchId,
      )
      return {
        kind: 'prepared',
        prepared: {
          executor: 'contabilidad.saldos_iniciales',
          payload: {
            ...values,
            clientRef: ref,
            previewHash: built.hash,
            warningsAck: built.warnings.map((w) => w.key),
            branchId,
          },
          ticket: {
            kind: 'saldos_iniciales',
            title: 'Saldos iniciales',
            subtitle: where,
            rows,
            total: debtCents > 0 ? { label: 'Les debías', value: money(debtCents) } : null,
            entry: entryLines(built.preview),
            warnings: ticketWarnings(built.warnings.map(warningCopy)),
            confirmLabel: where ? `Cargar los saldos de ${where}` : 'Cargar los saldos iniciales',
          },
        },
      }
    },
  }),
]

export const saldosInicialesExecutors: Readonly<Record<string, TexExecutor>> = {
  'contabilidad.saldos_iniciales': {
    run: async (raw, ctx) => {
      const parsed = openingPayload.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, kind: 'failed', message: 'El tique está roto: armalo de nuevo.' }
      }
      const payload = parsed.data
      const state = await postOpening(ctx.slug, payload)
      if (state.ok) {
        const documentId = state.result.documents[0]?.id ?? null
        const link = documentId ? texScreenHref(ctx.slug, 'comprobante', { id: documentId }) : null
        return {
          ok: true,
          message: state.message,
          documentId,
          href: link?.ok ? link.href : null,
          point: null,
          // Se anula desde el asiento (como en la pantalla): no hay «Deshacer» de un toque.
          undoUntil: null,
        }
      }
      if (state.code === 'needs_confirmation' && state.warnings) {
        return {
          ok: false,
          kind: 'review',
          message: state.message,
          warnings: ticketWarnings(state.warnings),
          payload: {
            ...payload,
            warningsAck: [
              ...new Set([...payload.warningsAck, ...state.warnings.map((w) => w.key)]),
            ],
          },
        }
      }
      if (state.code === 'preview_stale' && state.hash && state.preview) {
        return {
          ok: false,
          kind: 'review',
          message: state.message,
          warnings: [{ key: 'changed', title: state.message, body: null }],
          entry: entryLines(state.preview),
          payload: { ...payload, previewHash: state.hash },
        }
      }
      return { ok: false, kind: 'failed', message: failureText(state) }
    },
  },
}
