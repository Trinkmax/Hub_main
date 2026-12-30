import 'server-only'

import { z } from 'zod'
import { SALES_METHOD_KIND_LABELS } from '@/app/(manager)/[tenantSlug]/administracion/ajustes/_lib/labels'
import {
  receivableArrival,
  receivableTranches,
  walletBoxes,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/_lib/incoming'
import {
  netTotals,
  netVisibleRows,
} from '@/app/(manager)/[tenantSlug]/administracion/ventas/_lib/net-view'
import { closeCashBox } from '@/lib/accounting/branch'
import { DAY_TYPE_LABELS, type DayType, dayTypes } from '@/lib/accounting/day-type'
import { monthPace, monthSentence, monthTitle } from '@/lib/accounting/home'
import {
  buildProjection,
  cashDiffText,
  complianceText,
  missingCloseDays,
  type Projection,
  type ProjectionDay,
  type ProjectionSourceDay,
} from '@/lib/accounting/projection'
import { getNetByMethod, type NetByMethodRow } from '@/lib/accounting/queries/books'
import { type DailyCloseCalendar, getDailyCloseCalendar } from '@/lib/accounting/queries/documents'
import { CHANNEL_LABELS, PARTY_KIND_LABELS, vatRateLabel } from '@/lib/accounting/queries/labels'
import { listParties, type PartyList } from '@/lib/accounting/queries/parties'
import { getSalesProjection } from '@/lib/accounting/queries/projection'
import { listSalesMethods, type SalesMethodRow } from '@/lib/accounting/queries/settings'
import { settleQuery } from '@/lib/accounting/queries/shared'
import { listTreasuryAccounts } from '@/lib/accounting/queries/treasury'
import {
  addDays,
  formatMonthLabel,
  monthName,
  monthOf,
  monthRange,
  serviceDayInCordoba,
  WEEKDAY_NAMES_SHORT,
  weekdayOf,
} from '@/lib/dates'
import {
  branchName,
  branchReadId,
  isAllBranches,
  noCashBoxMessage,
  withViewedBranch,
} from '../../branch'
import {
  capped,
  dayText,
  defineTool,
  money,
  monthField,
  noInput,
  type TexBranchView,
  type TexToolContext,
} from '../types'
import { compact, moneyIf, periodFields, plain, shortText, texMonth, texPeriod } from './common'

/** Lo que se muestra de una lista. */
const LIST_MAX = 40
/** Días de más adelante que entran en el resumen de la proyección. */
const NEXT_DAYS = 3

// ─── Lo puro: la proyección ──────────────────────────────────────────────────

/** Los números del mes: los mismos de Ventas › Proyección y del Resumen. Un mes sin cierres no vendió cero. */
export function monthFigures(projection: Pick<Projection, 'summary' | 'days'>, month: string) {
  const { summary, days } = projection
  const pace = monthPace(projection)
  // Con cierre o, en un bar con punto de venta, con lo que cobró.
  const anySales = days.some((day) => day.hasSales)
  const fromPos = days.filter((day) => day.posCents > 0).length
  return compact({
    titulo: plain(monthTitle(summary, monthName(Number(month.slice(5, 7))))),
    oracion: plain(monthSentence(projection)),
    vendido: anySales ? money(summary.soldCents) : null,
    objetivo: summary.hasTargets ? money(summary.monthTargetCents) : null,
    // «¿Cómo venimos?» es esto: lo vendido contra el objetivo de los MISMOS días, los que ya terminaron.
    contra_objetivo_a_hoy: summary.pace ? plain(complianceText(summary.pace) ?? '') : null,
    vendido_a_hoy: summary.pace ? money(summary.soldToDateCents) : null,
    objetivo_a_hoy: summary.pace ? money(summary.targetToDateCents) : null,
    a_hoy_llega_hasta: summary.pace && summary.throughDay ? dayText(summary.throughDay) : null,
    a_hoy_no_cuenta:
      summary.pace && summary.pending.length > 0
        ? summary.pending.map((pending) => dayText(pending.day))
        : null,
    // Contra el mes entero: es cuánto se lleva del total, no cómo viene.
    parte_vendida_del_objetivo_del_mes:
      summary.monthPercent === null ? null : `${summary.monthPercent} %`,
    falta: moneyIf(summary.remainingCents),
    por_arriba: moneyIf(summary.surplusCents),
    por_dia_para_llegar: moneyIf(pace.perDayCents),
    dias_que_quedan: pace.daysLeft,
    // Si alguno tomó la venta del punto de venta, ya no son todos «con cierre».
    ...(pace.fromPos ? { dias_con_ventas: pace.loadedDays } : { dias_con_cierre: pace.loadedDays }),
    promedio_por_dia: moneyIf(pace.averageCents),
    dias_tomados_del_punto_de_venta: fromPos || null,
    nota_punto_de_venta:
      fromPos > 0
        ? 'A esos días les falta el cierre: el número es lo que cobró el punto de venta. A los libros va el cierre.'
        : null,
  })
}

/**
 * Cuántos cierres le faltan a un día que ya pasó, si la base dice cuántos se debían (`closes_due`, entrega 2 de
 * sucursales): una sucursal debe cierres desde que abrió o desde su primer cierre, y en «Todas» un día puede tener
 * el de una y deber el de otra. `null`: la base no lo dice (falta el día sin cierre, como siempre).
 */
export function dayMissingCloses(
  day: Pick<ProjectionDay, 'moment' | 'closes' | 'closesDue'>,
): number | null {
  if (day.closesDue === null) return null
  if (day.moment !== 'past') return 0
  return Math.max(0, day.closesDue - Math.max(0, day.closes))
}

export function projectionDayRow(day: ProjectionDay, type: DayType) {
  const missing = dayMissingCloses(day)
  return compact({
    fecha: dayText(day.day),
    dia: WEEKDAY_NAMES_SHORT[weekdayOf(day.day)],
    tipo: type === 'none' ? null : DAY_TYPE_LABELS[type],
    objetivo: day.targetCents === null ? null : money(day.targetCents),
    // Un día sin cargar no es un cero.
    vendido: day.hasSales ? money(day.netCents) : null,
    // Ya están adentro de lo vendido: son de la noche en que se descontaron, aunque se cobraron antes.
    senas_incluidas: moneyIf(day.depositCents),
    // Sin cierre, lo vendido es lo que cobró el punto de venta: provisorio hasta que se cargue.
    origen:
      day.posCents > 0
        ? day.moment === 'today'
          ? 'punto de venta, la noche sigue abierta'
          : day.hasClose
            ? 'una parte es del punto de venta: a una sucursal le falta el cierre'
            : 'punto de venta, sin cierre todavía'
        : null,
    // Un día que no debía cierre (la sucursal todavía no los hacía) no está «sin cierre».
    cumplimiento:
      missing === 0 && day.compliance.kind === 'no_close'
        ? null
        : plain(complianceText(day.compliance) ?? '') || null,
    // Mirando «Todas», un día con el cierre de una sucursal y sin el de otra suma solo lo cargado.
    faltan_cierres: missing ? missing : null,
    nota: shortText(day.note, 60),
    caja: day.cash.kind === 'compared' ? plain(cashDiffText(day.cash.diffCents)) : null,
  })
}

/**
 * Los días que importan cuando se pide un resumen, sin repetir: hoy, los próximos con objetivo, los
 * que ya pasaron sin cierre, el que más vendió, y el mejor y el peor contra su objetivo. Cada uno dice
 * por qué está.
 */
export function daysThatMatter(days: readonly ProjectionDay[]): Array<{
  day: ProjectionDay
  por_que: string
}> {
  const picked = new Map<string, { day: ProjectionDay; por_que: string }>()
  const pick = (day: ProjectionDay | undefined, why: string) => {
    if (!day) return
    const known = picked.get(day.day)
    if (known) known.por_que = `${known.por_que} y ${why}`
    else picked.set(day.day, { day, por_que: why })
  }
  pick(
    days.find((day) => day.moment === 'today'),
    'hoy',
  )
  // Los días terminados con ventas: con cierre, o los que tomaron lo del punto de venta. Un día al que le
  // falta la venta de otra sucursal («Todas») suma a medias: no compite.
  const partial = (day: ProjectionDay) =>
    day.partial || (day.closes > 0 && day.posCents === 0 && (dayMissingCloses(day) ?? 0) > 0)
  const closed = days.filter((day) => day.hasSales && !day.live && !partial(day))
  const bySales = [...closed].sort((a, b) => b.netCents - a.netCents)
  pick(bySales[0], 'el que más vendió')
  const measured = closed.filter((day) => day.compliance.kind === 'value')
  const percent = (day: ProjectionDay) =>
    day.compliance.kind === 'value' ? day.compliance.percent : 0
  const byCompliance = [...measured].sort((a, b) => percent(a) - percent(b))
  pick(byCompliance[0], 'el peor contra su objetivo')
  if (byCompliance.length > 1) pick(byCompliance.at(-1), 'el mejor contra su objetivo')
  for (const day of days) {
    const missing = dayMissingCloses(day)
    if (missing === null) {
      if (day.compliance.kind === 'no_close') pick(day, 'sin cierre')
    } else if (missing > 0) {
      pick(
        day,
        day.closes === 0
          ? 'sin cierre'
          : missing === 1
            ? 'le falta un cierre'
            : `le faltan ${missing} cierres`,
      )
    }
  }
  for (const day of days
    .filter((d) => d.moment === 'future' && d.targetCents !== null)
    .slice(0, NEXT_DAYS)) {
    pick(day, 'lo que viene')
  }
  return [...picked.values()].sort((a, b) => a.day.day.localeCompare(b.day.day))
}

/** El mes entero, o solo los días que importan: los totales son los de `buildProjection`, siempre. */
export function projectionData(projection: Projection, month: string, summaryOnly: boolean) {
  const types = dayTypes(projection.days)
  const typeOf = (day: ProjectionDay) => types[day.day] ?? 'none'
  const { totals, cash } = projection
  return compact({
    mes: formatMonthLabel(month),
    ...monthFigures(projection, month),
    totales: compact({
      venta_bar: money(totals.barCents),
      senas_incluidas_en_venta_bar: moneyIf(totals.depositCents),
      venta_delivery: moneyIf(totals.deliveryCents),
      comision_delivery: moneyIf(totals.deliveryCommissionCents),
      comision_posnet: moneyIf(totals.posnetCommissionCents),
      venta_real: money(totals.realCents),
      venta_neta: money(totals.netCents),
      eventos: moneyIf(totals.eventsCents),
    }),
    caja:
      cash.comparedDays + cash.missingCountDays + cash.missingCloseDays > 0
        ? compact({
            dias_comparados: cash.comparedDays,
            diferencia: cash.comparedDays > 0 ? plain(cashDiffText(cash.diffCents)) : null,
            dias_sin_contar_lo_que_entro: cash.missingCountDays || null,
            dias_con_lo_que_entro_y_sin_cierre: cash.missingCloseDays || null,
          })
        : null,
    dias: summaryOnly
      ? daysThatMatter(projection.days).map(({ day, por_que }) => ({
          ...projectionDayRow(day, typeOf(day)),
          por_que,
        }))
      : projection.days.map((day) => projectionDayRow(day, typeOf(day))),
  })
}

// ─── Lo puro: los cierres ────────────────────────────────────────────────────

/** Hasta cuántos días atrás se busca el cierre más viejo que falta (el mismo tope del calendario de cierres). */
const MISSING_LOOKBACK_DAYS = 30

/** Lo que se lee para saber qué cierres faltan: el mes y, si es el del día de servicio, los 30 días de antes. */
export function closesWindow(month: string, serviceDay: string): { from: string; to: string } {
  const range = monthRange(month)
  if (month !== monthOf(serviceDay)) return range
  const back = addDays(serviceDay, -MISSING_LOOKBACK_DAYS)
  return { from: back < range.from ? back : range.from, to: range.to }
}

/** Los cierres que le faltan a una sucursal (o a todo el bar), contados con lo que debía cada día. */
export type BranchMissing = {
  /** Los días del mes que faltan, del más viejo al más nuevo. */
  days: string[]
  /** El más viejo que falta, aunque sea del mes pasado (en el mes en curso, hasta 30 días atrás). */
  oldest: string | null
  /** No debía ningún cierre ni cargó ninguno: todavía no los hace (el Cerro hasta su primer cierre). */
  none: boolean
}

/**
 * Lo que falta según la base (`closes_due`): un día que ya pasó falta si tiene menos cierres de los que debía, y una
 * sucursal debe cierres desde que abrió o desde su primer cierre. `null` si la base no dice cuántos se debían: se
 * usa el calendario, como siempre.
 */
export function branchMissing(
  rows: ReadonlyArray<Pick<ProjectionSourceDay, 'day' | 'closes' | 'closesDue'>>,
  month: string,
  serviceDay: string,
): BranchMissing | null {
  const missing = missingCloseDays(rows, serviceDay)
  if (missing === null) return null
  const { from, to } = monthRange(month)
  return {
    days: missing.filter((day) => day >= from && day <= to),
    oldest: missing[0] ?? null,
    none: rows.every((row) => (row.closesDue ?? 0) === 0 && row.closes === 0),
  }
}

/**
 * Lo que falta con `closes_due`: lo de la sucursal que se mira (`one`) o, mirando «Todas» con más de una, lo de
 * cada sucursal (`each`), porque cada cierre tiene dueño.
 */
export type ClosesDue =
  | { kind: 'one'; missing: BranchMissing }
  | { kind: 'each'; branches: ReadonlyArray<{ name: string; missing: BranchMissing }> }

function dayItem(iso: string) {
  return { fecha: dayText(iso), dia: WEEKDAY_NAMES_SHORT[weekdayOf(iso)] }
}

/** Por qué una sucursal no tiene cierres que falten aunque no cargó ninguno. */
function noneNote(month: string, serviceDay: string): string {
  return month === monthOf(serviceDay)
    ? 'Todavía no hace cierres: se piden desde el primero que se cargue.'
    : 'Ese mes no debía cierres.'
}

/** Lo que falta de una sucursal (o de lo que se mira), en palabras para Tex. */
function missingRow(missing: BranchMissing, month: string, serviceDay: string) {
  return compact({
    faltan: missing.days.length,
    dias: missing.days.map(dayItem),
    el_mas_viejo_que_falta: dayText(missing.oldest),
    nota: missing.none ? noneNote(month, serviceDay) : null,
  })
}

/**
 * Los días del mes que faltan cargar, y el más viejo que falta (puede ser del mes pasado). Con `due` (la base dice
 * cuántos cierres debía cada día) manda eso; mirando «Todas», lo de cada sucursal. Sin `due`, el calendario.
 */
export function missingClosesData(calendar: DailyCloseCalendar, due: ClosesDue | null = null) {
  const month = monthOf(calendar.month)
  const common = {
    cargados: calendar.loadedDays,
    vendido: money(calendar.soldCents),
    hoy_se_carga_despues: calendar.days.some((day) => day.status === 'pending') ? true : null,
    libros_desde: dayText(calendar.booksStartDate),
  }
  if (due?.kind === 'one') {
    return compact({
      mes: formatMonthLabel(calendar.month),
      ...missingRow(due.missing, month, calendar.serviceDay),
      ...common,
    })
  }
  if (due?.kind === 'each') {
    return compact({
      mes: formatMonthLabel(calendar.month),
      faltan: due.branches.reduce((sum, branch) => sum + branch.missing.days.length, 0),
      por_sucursal: due.branches.map((branch) => ({
        sucursal: branch.name,
        ...missingRow(branch.missing, month, calendar.serviceDay),
      })),
      ...common,
    })
  }
  const missing = calendar.days.filter((day) => day.status === 'missing')
  return compact({
    mes: formatMonthLabel(calendar.month),
    faltan: calendar.missingDays,
    dias: missing.map((day) => dayItem(day.date)),
    el_mas_viejo_que_falta: dayText(calendar.firstMissingDate),
    ...common,
  })
}

/**
 * Lo que falta según `closes_due`, de la sucursal que se mira o, mirando «Todas», de cada una (una lectura por
 * sucursal: el total no dice de cuál falta). `null` si alguna lectura falla o la base no lo dice: queda el calendario.
 */
export async function readClosesDue(
  ctx: TexToolContext,
  month: string,
  serviceDay: string,
): Promise<ClosesDue | null> {
  const window = closesWindow(month, serviceDay)
  const each = isAllBranches(ctx.branch)
  const targets = each
    ? ctx.branch.branches.map((branch) => ({ id: branch.id, name: branch.name }))
    : [{ id: branchReadId(ctx.branch), name: '' }]
  const reads = await Promise.all(
    targets.map((target) => settleQuery(getSalesProjection(ctx.tenantId, window, {}, target.id))),
  )
  const branches: Array<{ name: string; missing: BranchMissing }> = []
  for (const [index, read] of reads.entries()) {
    const missing = read.ok ? branchMissing(read.data, month, serviceDay) : null
    if (!missing) return null
    branches.push({ name: targets[index]?.name ?? '', missing })
  }
  const [only] = branches
  if (each) return { kind: 'each', branches }
  return only ? { kind: 'one', missing: only.missing } : null
}

// ─── Lo puro: lo que te deben ────────────────────────────────────────────────

type WalletTreasury = Parameters<typeof walletBoxes>[1][number]

/**
 * Tarjetas, plataformas y clientes. Lo de Mercado Pago nunca está «atrasado»: ya está en la app y lo
 * que falta es contarla. Mismos tramos y las mismas palabras que Ventas › Por cobrar.
 */
export function receivablesData(
  list: PartyList,
  treasuries: readonly WalletTreasury[],
  today: string,
) {
  const wallets = walletBoxes(list.rows, treasuries)
  const tranches = receivableTranches(list.rows, new Set(wallets.keys()))
  const open = list.rows.filter((row) => row.debtCents > 0 || row.creditCents > 0)
  const { filas, hay_mas } = capped(
    open.map((row) => {
      const arrival = receivableArrival(row, { today, wallet: wallets.has(row.partyId) })
      return compact({
        id: row.partyId,
        nombre: row.tradeName ?? row.partyName,
        tipo: PARTY_KIND_LABELS[row.partyKind] ?? row.partyKind,
        te_debe: money(row.debtCents),
        a_favor: moneyIf(row.creditCents),
        llega: arrival.kind === 'none' ? null : arrival.text,
        detalle: arrival.note ? plain(arrival.note) : null,
      })
    }),
    LIST_MAX,
  )
  return compact({
    total: money(tranches.totalCents),
    atrasado: money(tranches.lateCents),
    llega_esta_semana: moneyIf(tranches.weekCents),
    mas_adelante: moneyIf(tranches.laterCents),
    en_billetera_falta_contar: moneyIf(tranches.walletCents),
    a_favor: moneyIf(list.totals.creditCents),
    cuantos: open.length,
    filas,
    hay_mas,
  })
}

// ─── Lo puro: lo que llegó y los medios ──────────────────────────────────────

export function netData(rows: readonly NetByMethodRow[], label: string) {
  const visible = netVisibleRows(rows)
  const totals = netTotals(visible)
  const { filas, hay_mas } = capped(
    visible.map((row) =>
      compact({
        medio: row.methodName,
        medio_id: row.methodId,
        canal: CHANNEL_LABELS[row.channel] ?? row.channel,
        vendido: money(row.soldCents),
        llego: money(row.creditedCents),
        comision: moneyIf(row.commissionCents + row.commissionVatCents),
        retenciones: moneyIf(row.withholdingsCents),
        otros_descuentos: moneyIf(row.otherChargesCents + row.unexplainedCents),
        descuento: row.discountBp === null ? null : vatRateLabel(row.discountBp),
        en_camino: moneyIf(row.pendingCents),
      }),
    ),
    LIST_MAX,
  )
  return {
    periodo: label,
    vendido: money(totals.soldCents),
    llego: money(totals.creditedCents),
    se_quedaron: money(totals.deductedCents),
    en_camino: money(totals.pendingCents),
    nota: 'Son cifras por separado: una liquidación puede ser de ventas de otro período.',
    filas,
    hay_mas,
  }
}

/** A dónde entra un medio en la sucursal que se mira, cuando no es su caja de siempre. */
export type MethodCash = { caja: string | null; aviso: string | null }

type CashBoxRow = {
  id: string
  name: string
  kind: string
  active: boolean
  branchId?: string | null
}

/**
 * El efectivo de un cierre entra a la caja en efectivo de la sucursal del cierre (`closeCashBox`, la misma cuenta
 * del motor): mirando una sucursal, a la suya (o no se puede cargar); mirando «Todas», a la de cada una. `null`: va
 * a su caja de siempre.
 */
export function methodCash(
  row: Pick<SalesMethodRow, 'kind' | 'treasuryAccountId'>,
  treasuries: readonly CashBoxRow[],
  view: TexBranchView,
): MethodCash | null {
  if (row.kind !== 'treasury' || !row.treasuryAccountId) return null
  const branchId = branchReadId(view)
  if (isAllBranches(view)) {
    const own = treasuries.find((t) => t.id === row.treasuryAccountId)
    return own?.kind === 'cash' && own.branchId
      ? {
          caja: own.name,
          aviso: `${own.name} es de ${branchName(view, own.branchId)}: en el cierre de cada sucursal, el efectivo entra a su caja en efectivo.`,
        }
      : null
  }
  const box = closeCashBox(treasuries, row.treasuryAccountId, branchId)
  if (!box || box.kind === 'own') return null
  return box.kind === 'branch'
    ? { caja: box.treasury.name, aviso: null }
    : { caja: null, aviso: noCashBoxMessage(view, branchId) }
}

export function salesMethodRow(row: SalesMethodRow, cash: MethodCash | null = null) {
  return compact({
    id: row.id,
    nombre: row.name,
    como: SALES_METHOD_KIND_LABELS[row.kind] ?? row.kind,
    canal: CHANNEL_LABELS[row.channel] ?? row.channel,
    caja: cash ? cash.caja : row.treasuryName,
    aviso: cash?.aviso ?? null,
    quien_paga: row.partyName,
    dias_para_acreditar: row.settlementDays > 0 ? row.settlementDays : null,
  })
}

// ─── Las herramientas ────────────────────────────────────────────────────────

/**
 * La proyección, los cierres, lo que te deben y lo que llegó. Ventas es de cada sucursal (entrega 2): todo se lee
 * con la que se mira; en «Todas», la suma, y lo que tiene dueño (los cierres que faltan) dice de cuál es.
 */
export const ventasReadTools = [
  defineTool({
    name: 'ver_proyeccion',
    description:
      'Cómo vienen las ventas del mes contra el objetivo de los mismos días, cuánto se vendió (con señas), cuánto falta y, por día, objetivo, tipo, vendido y cumplimiento. Con resumen, solo los días que importan. En «Todas», suma las sucursales.',
    input: z.object({
      mes: monthField('Mes yyyy-MM. Si no se dice, el actual.').optional(),
      resumen: z
        .boolean()
        .optional()
        .describe('Solo hoy, lo que viene, lo que falta cargar, el mejor y el peor día.'),
    }),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando la proyección',
    done: () => 'Miré la proyección',
    run: async (input, ctx) => {
      const month = texMonth(input.mes, ctx.today)
      if (!month.ok) return { kind: 'error', message: month.message }
      const rows = await getSalesProjection(
        ctx.tenantId,
        monthRange(month.month),
        {
          // Como en la pantalla: en un bar con punto de venta, los días sin cierre toman lo que cobró y las
          // señas cuentan; en «Todas», cada día se resuelve de a una sucursal.
          pos: ctx.role === 'owner' && ctx.features.pos === true,
          ...(isAllBranches(ctx.branch)
            ? { branchIds: ctx.branch.branches.map((branch) => branch.id) }
            : {}),
        },
        branchReadId(ctx.branch),
      )
      const projection = buildProjection(rows, { serviceDay: serviceDayInCordoba() })
      return {
        kind: 'data',
        data: withViewedBranch(
          projectionData(projection, month.month, input.resumen === true),
          ctx.branch,
        ),
      }
    },
  }),

  defineTool({
    name: 'ver_cierres_faltantes',
    description:
      'Qué cierres del día faltan cargar en un mes, y el más viejo. Hoy todavía no falta (se carga al terminar el servicio). En «Todas», los de cada sucursal; cada una los debe desde que abrió o desde su primer cierre.',
    input: z.object({
      mes: monthField('Mes yyyy-MM. Si no se dice, el actual.').optional(),
    }),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando los cierres',
    done: () => 'Miré los cierres',
    run: async (input, ctx) => {
      const month = texMonth(input.mes, ctx.today)
      if (!month.ok) return { kind: 'error', message: month.message }
      const serviceDay = serviceDayInCordoba()
      const [calendar, due] = await Promise.all([
        getDailyCloseCalendar(ctx.tenantId, month.month, {
          serviceDay,
          branchId: branchReadId(ctx.branch),
        }),
        readClosesDue(ctx, month.month, serviceDay),
      ])
      return { kind: 'data', data: withViewedBranch(missingClosesData(calendar, due), ctx.branch) }
    },
  }),

  defineTool({
    name: 'ver_por_cobrar',
    description:
      'Lo que te deben las tarjetas, las plataformas y los clientes, y cuándo llega. Lo de una billetera no está atrasado: falta contarla. De la sucursal que se mira; en «Todas», de todas.',
    input: noInput,
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando lo que te deben',
    done: () => 'Miré lo que te deben',
    run: async (_input, ctx) => {
      const [list, treasuries] = await Promise.all([
        listParties(ctx.tenantId, {
          group: 'receivables',
          asOf: ctx.today,
          branchId: branchReadId(ctx.branch),
        }),
        listTreasuryAccounts(ctx.tenantId),
      ])
      return {
        kind: 'data',
        data: withViewedBranch(receivablesData(list, treasuries, ctx.today), ctx.branch),
      }
    },
  }),

  defineTool({
    name: 'ver_lo_que_llego',
    description:
      'De cada medio de cobro en un período: cuánto se vendió, cuánto llegó, cuánto se quedaron en comisiones y retenciones y cuánto sigue en camino. De la sucursal que se mira; en «Todas», de todas.',
    input: z.object(periodFields),
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando lo que llegó',
    done: () => 'Miré lo que llegó',
    run: async (input, ctx) => {
      const period = texPeriod(input, ctx.today)
      if (!period.ok) return { kind: 'error', message: period.message }
      const rows = await getNetByMethod(
        ctx.tenantId,
        { from: period.from, to: period.to },
        branchReadId(ctx.branch),
      )
      return { kind: 'data', data: withViewedBranch(netData(rows, period.label), ctx.branch) }
    },
  }),

  defineTool({
    name: 'ver_medios_de_cobro',
    description:
      'Los medios de cobro del bar con su id, en el orden del cierre del día, y a dónde va cada uno. Hacen falta para cargar un cierre. El efectivo va a la caja en efectivo de la sucursal del cierre.',
    input: noInput,
    need: 'read',
    byBranch: true,
    doing: () => 'Mirando los medios de cobro',
    done: () => 'Miré los medios de cobro',
    run: async (_input, ctx) => {
      const [rows, treasuries] = await Promise.all([
        listSalesMethods(ctx.tenantId),
        // A dónde entra el efectivo en la sucursal que se mira. Si no se puede leer, la caja de siempre.
        settleQuery(listTreasuryAccounts(ctx.tenantId)),
      ])
      const boxes = treasuries.ok ? treasuries.data : null
      const methods = capped(
        rows.map((row) => salesMethodRow(row, boxes ? methodCash(row, boxes, ctx.branch) : null)),
        LIST_MAX,
      )
      return { kind: 'data', data: withViewedBranch(methods, ctx.branch) }
    },
  }),
]
