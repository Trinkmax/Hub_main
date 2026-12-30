import 'server-only'

import { loadHome } from '@/app/(manager)/[tenantSlug]/administracion/_resumen/home-data'
import {
  type HeroPayroll,
  type HeroSplits,
  heroAccounts,
  heroNumbers,
  type ParaHoyRow,
  paraHoyRows,
} from '@/app/(manager)/[tenantSlug]/administracion/_resumen/para-hoy'
import {
  type ReceivableTranches,
  receivableTranches,
  walletBoxes,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/_lib/incoming'
import {
  fixedDueRows,
  type HomeRecurringRow,
  heroState,
  ivaStrip,
  noticeAttention,
  payablesTranches,
  type RecurringPayments,
} from '@/lib/accounting/home'
import type { Projection } from '@/lib/accounting/projection'
import { type DailyCloseCalendar, getDailyCloseCalendar } from '@/lib/accounting/queries/documents'
import { listParties } from '@/lib/accounting/queries/parties'
import type { AccountingSettings } from '@/lib/accounting/queries/settings'
import { settleQuery } from '@/lib/accounting/queries/shared'
import type {
  AccSummary,
  SummaryAttentionItem,
  SummaryAttentionKind,
} from '@/lib/accounting/queries/summary'
import { listTreasuryAccounts } from '@/lib/accounting/queries/treasury'
import { monthOf, serviceDayInCordoba } from '@/lib/dates'
import {
  boxLabel,
  branchName,
  branchReadId,
  branchSplitRows,
  isAllBranches,
  isMultiBranch,
  texAccBranch,
  withViewedBranch,
} from '../../branch'
import {
  capped,
  dayText,
  defineTool,
  money,
  noInput,
  type TexBranchView,
  type TexToolContext,
} from '../types'
import { compact, moneyIf, plain } from './common'
import { type ClosesDue, monthFigures, readClosesDue } from './ventas'

/** Los gastos fijos que se listan en «lo que toca». */
const FIXED_MAX = 15

// ─── Lo puro: el panorama ────────────────────────────────────────────────────

export type ResumenFacts = {
  today: string
  canWrite: boolean
  summary: AccSummary
  settings: AccountingSettings | null
  /** `null`: no se pudo leer. Lo que no se pudo leer se dice «—», nunca `$ 0`. */
  projection: Projection | null
  recurring: readonly HomeRecurringRow[] | null
  payments: RecurringPayments | null
  payroll: HeroPayroll | null
  /** Los tramos de Por cobrar; `null`: no se pudo leer y quedan los de la base. */
  receivables: ReceivableTranches | null
  /** La sucursal que se mira. Sin ella, como un bar sin sucursales. */
  branch?: TexBranchView
  /** Mirando «Todas»: la parte de cada sucursal en los tres números del panel (`heroSplits`). */
  splits?: HeroSplits | null
}

/**
 * El panorama: lo mismo que el panel del Resumen, más lo que te deben. Todas las cuentas son las de
 * `lib/accounting/home.ts` y `_resumen/para-hoy.ts`, así Tex y la pantalla nunca dicen otra cosa.
 *
 * Es de la sucursal que se mira (las cajas: las suyas y las de todo el bar). Mirando «Todas», cada caja dice de
 * dónde es y los tres números llevan la parte de cada sucursal, como la barrita del panel. El IVA es de la empresa.
 */
export function resumenData(facts: ResumenFacts) {
  const { summary, settings, today } = facts
  const branch = facts.branch ?? null
  const all = branch !== null && isAllBranches(branch)
  const openingPending = settings?.openingStatus === 'pending'
  const hero = heroState(summary, settings, { canWrite: facts.canWrite })
  const { accounts, more } = heroAccounts(summary, '')
  // Mirando «Todas» pueden ser dos «Caja»: cada una con su sucursal (las de todo el bar, «todo el bar»).
  const boxBranch = new Map(summary.treasuries.map((t) => [t.id, t.branchId ?? null]))
  const accountName = (account: { id: string; name: string }) =>
    all && branch
      ? boxLabel(branch, { name: account.name, branchId: boxBranch.get(account.id) ?? null })
      : account.name
  const numbers = heroNumbers({
    base: '',
    today,
    summary,
    openingPending,
    recurring: facts.recurring,
    payments: facts.payments,
    payroll: facts.payroll,
    projection: facts.projection,
  })
  const fixed = numbers.find((number) => number.key === 'fixed')
  // La parte de cada sucursal, solo debajo de un número que es un dato (como el panel).
  const splitOf = (key: 'debt' | 'fixed' | 'sold') => {
    const cents = numbers.find((number) => number.key === key)?.cents ?? null
    return branch && cents !== null && cents > 0
      ? branchSplitRows(branch, facts.splits?.[key] ?? null)
      : null
  }
  const debts = payablesTranches(summary.payables, { openingPending })
  const trancheOf = (key: 'overdue' | 'week' | 'later') =>
    debts?.tranches.find((tranche) => tranche.key === key)?.cents ?? 0
  const iva = ivaStrip(summary.ivaMonth, {
    registered: settings ? settings.ivaCondition === 'responsable_inscripto' : true,
  })
  const ivaText = plain('note' in iva ? `${iva.sentence}. ${iva.note}` : iva.sentence)
  const { receivables } = facts
  return compact({
    plata_hoy: hero.kind === 'normal' ? money(hero.cents) : null,
    plata_en_palabras:
      hero.kind === 'normal' ? plain(hero.sentence) : `${hero.title}. ${hero.sentence}`,
    en_descubierto: hero.kind === 'normal' && hero.overdrawn ? true : null,
    cuentas: accounts.map((account) => `${accountName(account)}: ${plain(account.text)}`),
    otras_cuentas: more || null,
    le_debes: debts
      ? debts.unknown
        ? `${debts.title}. ${debts.sentence}`
        : compact({
            total: money(debts.totalCents),
            vencido: money(trancheOf('overdue')),
            vence_esta_semana: money(trancheOf('week')),
            mas_adelante: money(trancheOf('later')),
            con_algo_vencido: debts.partiesRed || null,
            nota: debts.note,
            por_sucursal: splitOf('debt'),
          })
      : 'No se pudo calcular.',
    te_deben: receivables
      ? compact({
          total: money(receivables.totalCents),
          atrasado: money(receivables.lateCents),
          llega_esta_semana: moneyIf(receivables.weekCents),
          mas_adelante: moneyIf(receivables.laterCents),
          en_billetera_falta_contar: moneyIf(receivables.walletCents),
        })
      : summary.receivables
        ? { total: money(summary.receivables.totalCents) }
        : 'No se pudo calcular.',
    falta_de_fijos_y_sueldos: fixed
      ? compact({
          falta: fixed.cents === null ? null : money(fixed.cents),
          nota: fixed.hint ? plain(fixed.hint) : null,
          por_sucursal: splitOf('fixed'),
        })
      : null,
    ventas_del_mes: facts.projection
      ? compact({
          ...monthFigures(facts.projection, monthOf(today)),
          por_sucursal: splitOf('sold'),
        })
      : 'No se pudieron leer.',
    compras_y_gastos_del_mes: money(summary.monthToDate.purchasesAndExpensesCents),
    // El IVA es de la empresa: mirando una sucursal, no es solo de ella.
    iva_del_mes:
      branch && isMultiBranch(branch) && !branch.isAll
        ? `${ivaText} Es de toda la empresa.`
        : ivaText,
  })
}

// ─── Lo puro: lo que toca ────────────────────────────────────────────────────

/** A qué pantalla lleva cada renglón de «Para hoy», para que Tex la abra con `ir_a`. */
function screenOfRow(row: ParaHoyRow): string | null {
  switch (row.key) {
    case 'close':
      return 'ventas.cierre'
    case 'plan':
      return 'compras.semana'
    case 'overdue':
      return row.action?.kind === 'sheet' && row.action.sheet === 'gasto'
        ? 'gastos.fijos'
        : 'compras.proveedores'
    case 'integration':
      return row.retry ? null : 'importar'
    case 'setup':
      return 'puesta_en_marcha'
  }
}

/**
 * Un renglón de «Para hoy». `sucursal`: de cuál es, cuando es de una sola mirando «Todas» (los cierres que le
 * faltan, un gasto fijo vencido), como la etiqueta de la pantalla.
 */
export function paraHoyRow(row: ParaHoyRow, sucursal: string | null = null) {
  const params = row.action?.kind === 'sheet' ? row.action.params : null
  return compact({
    que: plain(row.title),
    detalle: row.detail ? plain(row.detail) : null,
    sucursal,
    vencido: row.late ? true : null,
    pantalla: screenOfRow(row),
    participe_id: params?.proveedor,
    gasto_fijo_id: params?.['gasto-fijo'],
  })
}

const ATTENTION_WORDS: Readonly<Record<SummaryAttentionKind, string>> = {
  payable_overdue: 'Pago vencido',
  payable_due_week: 'Vence esta semana',
  recurring_due: 'Gasto fijo por cargar',
  missing_daily_close: 'Faltan cierres',
  receivable_overdue: 'Cobro atrasado',
  treasury_unchecked: 'Caja sin contar',
  month_ready: 'Mes listo para cerrar',
  opening_unassigned: 'Patrimonio inicial sin asignar',
  vat_pending_documentation: 'IVA a documentar',
  sas_cuit_missing: 'Falta el CUIT',
  other: 'Aviso',
}

export function attentionRow(item: SummaryAttentionItem) {
  return compact({
    que: ATTENTION_WORDS[item.kind],
    texto: item.label ? plain(item.label) : null,
    // De qué sucursal es, si la base lo dice (los cierres que faltan, uno por sucursal en «Todas»).
    sucursal: item.branchName ?? null,
    importe: item.amountCents === null ? null : money(item.amountCents),
    fecha: dayText(item.date),
    dias: item.days,
    cuantos: item.count,
    participe_id: item.partyId,
    id: item.refId,
  })
}

/** Un gasto fijo que toca. `sucursal`: la suya, mirando «Todas» (se paga siempre desde ahí). */
export function fixedDueRow(row: HomeRecurringRow, sucursal: string | null = null) {
  return compact({
    id: row.id,
    nombre: row.name,
    sucursal,
    monto: row.amountCents === null ? 'Sin monto' : money(row.amountCents),
    vence: dayText(row.nextDueDate),
    dias: row.daysToDue,
    vencido: row.daysToDue < 0 ? true : null,
  })
}

/** Los cierres que faltan según el calendario (una base que no dice cuántos se debían). */
export function missingCloses(calendar: DailyCloseCalendar) {
  const dates = calendar.days.filter((day) => day.status === 'missing').map((day) => day.date)
  return compact({
    faltan: dates.length,
    dias: dates.map(dayText),
    el_mas_viejo_que_falta: dayText(calendar.firstMissingDate),
  })
}

/**
 * Los cierres que faltan según lo que debía cada día (`closes_due`): una sucursal debe cierres desde que abrió o
 * desde su primer cierre. Mirando «Todas», los de cada sucursal; las que están al día no se nombran.
 */
export function dueCloses(due: ClosesDue) {
  if (due.kind === 'one') {
    const { missing } = due
    return compact({
      faltan: missing.days.length,
      dias: missing.days.map(dayText),
      el_mas_viejo_que_falta: dayText(missing.oldest),
      nota: missing.none
        ? 'Todavía no hace cierres: se piden desde el primero que se cargue.'
        : null,
    })
  }
  const owing = due.branches.filter((branch) => branch.missing.days.length > 0)
  return compact({
    faltan: owing.reduce((sum, branch) => sum + branch.missing.days.length, 0),
    por_sucursal: owing.map((branch) =>
      compact({
        sucursal: branch.name,
        faltan: branch.missing.days.length,
        dias: branch.missing.days.map(dayText),
        el_mas_viejo_que_falta: dayText(branch.missing.oldest),
      }),
    ),
  })
}

/**
 * Lo que toca hacer: los renglones de «Para hoy» (hasta cinco, los mismos de la pantalla) y el
 * detalle para seguir: qué cierres faltan, qué vence y a quién, y los avisos de la base. Lo que no se
 * pudo leer se dice: «no hay nada» y «no se pudo mirar» no son lo mismo.
 *
 * Con `branch` mirando «Todas», lo que es de una sola sucursal (un renglón de cierres, un gasto fijo) dice de
 * cuál es. Con `due`, los cierres que faltan salen de lo que debía cada sucursal; si no, del calendario.
 */
export function pendientesData(input: {
  rows: readonly ParaHoyRow[]
  summary: AccSummary | null
  recurring: readonly HomeRecurringRow[] | null
  calendar: DailyCloseCalendar | null
  due?: ClosesDue | null
  branch?: TexBranchView
}) {
  const { summary, recurring, calendar } = input
  const due = input.due ?? null
  const branch = input.branch ?? null
  // De qué sucursal es lo que tiene dueño, solo mirando «Todas» (mirando una, todo es de esa).
  const ownerOf = (branchId: string | null | undefined): string | null =>
    branch && isAllBranches(branch) && branchId ? branchName(branch, branchId) : null
  const attention = summary?.attention ?? []
  // Cada cosa en un solo lado: los gastos fijos y los cierres tienen su propia lista.
  const payables = attention.filter(
    (item) => item.kind === 'payable_overdue' || item.kind === 'payable_due_week',
  )
  const notices = noticeAttention(attention).filter(
    (item) => item.kind !== 'recurring_due' && item.kind !== 'missing_daily_close',
  )
  const fixed = capped(
    fixedDueRows(recurring).map((row) => fixedDueRow(row, ownerOf(row.branchId))),
    FIXED_MAX,
  )
  const unread = [
    summary === null ? 'el resumen' : null,
    recurring === null ? 'los gastos fijos' : null,
    calendar === null && due === null ? 'los cierres' : null,
  ].filter((part) => part !== null)
  return compact({
    para_hoy: input.rows.map((row) => paraHoyRow(row, ownerOf(row.branchId))),
    cierres: due ? dueCloses(due) : calendar ? missingCloses(calendar) : null,
    vencimientos: payables.map(attentionRow),
    gastos_fijos: fixed.filas,
    gastos_fijos_hay_mas: fixed.hay_mas || null,
    avisos: notices.map(attentionRow),
    no_pude_leer: unread.length > 0 ? unread : null,
  })
}

// ─── Las herramientas ────────────────────────────────────────────────────────

/**
 * Las lecturas del Resumen, las mismas de la pantalla (`loadHome`) con la sucursal que se mira: con una elegida,
 * lo suyo; en «Todas», la suma y la parte de cada una.
 */
function homeOf(ctx: TexToolContext, serviceDay: string) {
  return loadHome({
    tenantId: ctx.tenantId,
    tenantSlug: ctx.slug,
    today: ctx.today,
    serviceDay,
    canWrite: ctx.access.write,
    pos: ctx.role === 'owner' && ctx.features.pos === true,
    branch: texAccBranch(ctx.branch),
    books: ctx.features.books === true,
  })
}

/**
 * Lo que arma `loadHome` y Tex no espera (en el panorama, «Para hoy»; en lo que toca, la parte de cada sucursal)
 * se pide igual: si se rompe, que no quede un rechazo suelto. Las lecturas en sí nunca rechazan (`settleQuery`).
 */
function unawaited(promise: Promise<unknown> | null | undefined): void {
  promise?.catch(() => undefined)
}

/** El panorama: Resumen y lo que toca hacer. */
export const resumenReadTools = [
  defineTool({
    name: 'ver_resumen',
    description:
      'El panorama de hoy: la plata, lo que se debe, lo que te deben, lo que falta de fijos y sueldos, y las ventas del mes contra el objetivo. Usala para «cómo estamos». En «Todas», suma y dice la parte de cada sucursal.',
    input: noInput,
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando el resumen',
    done: () => 'Miré el resumen',
    run: async (_input, ctx) => {
      const { tenantId, today } = ctx
      const home = homeOf(ctx, serviceDayInCordoba())
      unawaited(home.agenda)
      const [
        summary,
        settings,
        projection,
        recurring,
        payments,
        payroll,
        splits,
        receivables,
        boxes,
      ] = await Promise.all([
        home.summary,
        home.settings,
        home.projection,
        home.recurring,
        home.payments,
        home.payroll,
        // Mirando «Todas»: la parte de cada sucursal. Si no se puede armar, los números van sin ella.
        (home.splits ?? Promise.resolve(null)).catch(() => null),
        settleQuery(
          listParties(tenantId, {
            group: 'receivables',
            asOf: today,
            branchId: branchReadId(ctx.branch),
          }),
        ),
        settleQuery(listTreasuryAccounts(tenantId)),
      ])
      // Sin esto no hay panorama. Lo demás se dice que no se pudo leer.
      if (!summary.ok) return { kind: 'error', message: summary.message }
      return {
        kind: 'data',
        data: withViewedBranch(
          resumenData({
            today,
            canWrite: ctx.access.write,
            summary: summary.data,
            settings: settings.ok ? settings.data : null,
            projection: projection.ok ? projection.data : null,
            recurring: recurring.ok ? recurring.data : null,
            payments: payments.ok ? payments.data : null,
            payroll: payroll.ok ? payroll.data : null,
            receivables:
              receivables.ok && boxes.ok
                ? receivableTranches(
                    receivables.data.rows,
                    new Set(walletBoxes(receivables.data.rows, boxes.data).keys()),
                  )
                : null,
            branch: ctx.branch,
            splits,
          }),
          ctx.branch,
        ),
      }
    },
  }),

  defineTool({
    name: 'ver_pendientes',
    description:
      'Lo que toca hacer hoy: el cierre que falta, el plan de la semana, lo vencido, lo de ARCA, los gastos fijos por vencer y los avisos. Usala para «qué tengo que hacer». En «Todas», cada cosa dice de qué sucursal es.',
    input: noInput,
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando lo que toca',
    done: () => 'Miré lo que toca',
    run: async (_input, ctx) => {
      const serviceDay = serviceDayInCordoba()
      const month = monthOf(serviceDay)
      // Las mismas lecturas y el mismo armado que el bloque «Para hoy».
      const home = homeOf(ctx, serviceDay)
      unawaited(home.splits)
      const [
        agenda,
        summary,
        settings,
        recurring,
        weekPlan,
        onboarding,
        integration,
        calendar,
        due,
      ] = await Promise.all([
        home.agenda,
        home.summary,
        home.settings,
        home.recurring,
        home.weekPlan,
        home.onboarding,
        home.integration,
        settleQuery(
          getDailyCloseCalendar(ctx.tenantId, month, {
            serviceDay,
            branchId: branchReadId(ctx.branch),
          }),
        ),
        // Los cierres que faltan, de cada sucursal: el calendario cuenta desde el arranque de los libros.
        readClosesDue(ctx, month, serviceDay),
      ])
      const summaryData = summary.ok ? summary.data : null
      const recurringData = recurring.ok ? recurring.data : null
      const rows = paraHoyRows({
        items: agenda.today,
        setup: agenda.setup,
        setupCountKnown: summary.ok || (onboarding.ok && onboarding.data !== null),
        summary: summaryData,
        recurring: recurringData,
        weekPlan: weekPlan.ok ? weekPlan.data : null,
        // Quien solo lee no recibe estos avisos; si fallaron, se dice.
        integration: integration === null ? [] : integration.ok ? integration.data : null,
        booksStartDate: settings.ok ? (settings.data?.booksStartDate ?? null) : null,
        today: ctx.today,
        base: home.base,
      })
      return {
        kind: 'data',
        data: withViewedBranch(
          pendientesData({
            rows,
            summary: summaryData,
            recurring: recurringData,
            calendar: calendar.ok ? calendar.data : null,
            due,
            branch: ctx.branch,
          }),
          ctx.branch,
        ),
      }
    },
  }),
]
