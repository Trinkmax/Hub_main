import 'server-only'
import { serviceDayAt } from '@/lib/pos/cash/screen'
import type { Tenant } from '@/lib/tenant/types'
import { buildLiveReport, type LiveReport } from './live'
import { getSalesDays, getToday } from './queries'
import { isDay, salesPeriod, shiftDay } from './summary'
import type { SalesPeriod } from './types'

/** Cuántos días muestra la tira de abajo. */
export const RECENT_DAYS = 14

export type LiveDay = {
  report: LiveReport
  /** El día de servicio en curso (`2026-11-28`). */
  today: string
  /** La sucursal que se mira, si existe (`?sucursal=`). */
  branchSlug: string | null
}

/**
 * Lee y arma «En vivo» para un día y una sucursal (`null` = todas). Un día que todavía no llegó, o mal
 * escrito, es hoy. El día es el de servicio: hasta las 5 de la mañana sigue siendo la noche anterior.
 *
 * Lo usan la página (al entrar) y `readLiveDay` (cada vez que el salón avisa que algo cambió). Tira
 * `TodayReadError` si una lectura falla: quien llama decide cómo decirlo.
 */
export async function loadLiveDay(
  tenant: Pick<Tenant, 'id' | 'timezone'>,
  query: { day: string | null; branch: string | null },
): Promise<LiveDay> {
  const timeZone = tenant.timezone || 'America/Argentina/Cordoba'
  const now = Date.now()
  const today =
    serviceDayAt(new Date(now).toISOString(), timeZone) ?? new Date(now).toISOString().slice(0, 10)
  const day = isDay(query.day) && query.day <= today ? query.day : today
  const data = await getToday(tenant.id, day, day === today)
  const branch = data.branches.find((item) => item.slug === query.branch) ?? null
  return {
    report: buildLiveReport(data, { branchId: branch?.id ?? null, now, timeZone }),
    today,
    branchSlug: branch?.slug ?? null,
  }
}

/**
 * Los últimos catorce días, para ver el de hoy en contexto (`pos_sales_days`). `null` si no se pudo
 * leer: la pantalla va sin la tira.
 */
export async function loadRecentDays(
  tenantId: string,
  today: string,
  branchId: string | null,
): Promise<SalesPeriod | null> {
  const since = shiftDay(today, -(RECENT_DAYS - 1))
  const rows = await getSalesDays(tenantId, since, today, branchId)
  return rows === null ? null : salesPeriod(rows, since, today)
}
