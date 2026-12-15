import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { formatCentsShort } from '@/lib/money'
import { decimalEsAr, groupThousands } from '@/lib/money/decimal'
import { DEFAULT_TZ, formatDayMonth, weekdayLong, weekdayShort } from './dates'
import { adLabel, CHANNEL_HINT, CHANNEL_LABEL, type VisitChannel } from './visit-source'

/**
 * Marketing › Píxel, como se lee (11/12/2026): el período, la cuenta y las oraciones. Puro: lo usan la página y las pruebas.
 *
 * Reglas de la pantalla (las mismas de «Cómo nos fue»):
 *   · Una visita es una pestaña hasta 30 minutos sin moverse; se cuenta una vez por paso aunque mire tres películas.
 *   · Las compras son las aprobadas que empezaron en el período y vienen de una visita medida (las del equipo no).
 *   · «De cada 100» = compras ÷ visitas. Nunca más de 100: si da más (una compra de una visita de ayer), se dice 100.
 *   · Lo que no se midió no es cero: antes del primer paso medido el período se recorta y se dice desde cuándo se mide.
 */

// ─── El período ──────────────────────────────────────────────────────────────

export const PIXEL_PERIODS = ['hoy', 'semana', 'mes'] as const
export type PixelPeriod = (typeof PIXEL_PERIODS)[number]

export const PERIOD_PILL: Record<PixelPeriod, string> = {
  hoy: 'Hoy',
  semana: '7 días',
  mes: '30 días',
}

export const PERIOD_WORDS: Record<PixelPeriod, string> = {
  hoy: 'hoy',
  semana: 'los últimos 7 días',
  mes: 'los últimos 30 días',
}

const PERIOD_BACK: Record<PixelPeriod, number> = { hoy: 0, semana: 6, mes: 29 }

export function parsePeriod(value: unknown): PixelPeriod {
  return typeof value === 'string' && (PIXEL_PERIODS as readonly string[]).includes(value)
    ? (value as PixelPeriod)
    : 'semana'
}

/** `2026-12-11` + n días (n puede ser negativo). */
export function addDays(day: string, n: number): string {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + n))
  return date.toISOString().slice(0, 10)
}

export type PixelRange = { from: Date; to: Date; days: string[] }

/** Desde la medianoche del primer día (en el reloj del bar) hasta ahora. */
export function periodRange(period: PixelPeriod, now: Date, tz: string = DEFAULT_TZ): PixelRange {
  const today = formatInTimeZone(now, tz, 'yyyy-MM-dd')
  const first = addDays(today, -PERIOD_BACK[period])
  const days: string[] = []
  for (let day = first; day <= today; day = addDays(day, 1)) days.push(day)
  return {
    from: fromZonedTime(`${first}T00:00:00`, tz),
    // Un minuto de aire: lo que pasó recién (con el reloj de la base un poco adelantado) también entra.
    to: new Date(now.getTime() + 60_000),
    days,
  }
}

// ─── Lo que devuelve la base ─────────────────────────────────────────────────

type Counts = { orders: number; tickets: number; value_cents: number }

export type VisitReportRaw = Counts & {
  first_at: string | null
  last_at: string | null
  visits: number
  content: number
  checkout: number
  mobile: number
  channels: Array<
    Counts & { channel: VisitChannel; visits: number; content: number; checkout: number }
  >
  campaigns: Array<
    Counts & {
      channel: VisitChannel
      campaign: string | null
      ad: string | null
      visits: number
      checkout: number
    }
  >
  experiences: Array<Counts & { experience_id: string; content: number; checkout: number }>
  landings: Array<Counts & { landing_page_id: string; visits: number }>
  days: Array<{ day: string; visits: number; orders: number; tickets: number }>
}

export type ExperienceMeta = {
  id: string
  slug: string
  title: string
  posterUrl: string | null
  accent: string | null
}

export type LandingMeta = { id: string; slug: string; title: string }

// ─── Cómo se dicen los números ───────────────────────────────────────────────

/** `1234` → `1.234`. */
export function count(n: number): string {
  return groupThousands(String(Math.max(0, Math.round(n))))
}

/** Un porcentaje: con un decimal por debajo de 10 (3,5) y entero arriba (45). `null` sin base. */
export function percent(part: number, whole: number): string | null {
  if (!(whole > 0)) return null
  const value = Math.min(100, Math.max(0, (part / whole) * 100))
  if (value > 0 && value < 0.1) return '0,1'
  return value < 10 ? decimalEsAr(value, 1, false).replace(/,0$/, '') : String(Math.round(value))
}

/** «1 visita» / «3 visitas». */
export function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`
}

/** «recién», «hace 3 minutos», «hace 2 horas», «el jueves 11/12 a las 14:02». */
export function agoLabel(at: string | null, now: Date, tz: string = DEFAULT_TZ): string | null {
  if (!at) return null
  const then = new Date(at)
  const ms = now.getTime() - then.getTime()
  if (!Number.isFinite(ms)) return null
  if (ms < 60_000) return 'recién'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return minutes === 1 ? 'hace 1 minuto' : `hace ${minutes} minutos`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? 'hace 1 hora' : `hace ${hours} horas`
  const day = formatInTimeZone(then, tz, 'yyyy-MM-dd')
  return `el ${weekdayLong(day)} ${formatDayMonth(day)} a las ${formatInTimeZone(then, tz, 'HH:mm')}`
}

// ─── La vista ────────────────────────────────────────────────────────────────

export type FunnelKey = 'visits' | 'content' | 'checkout' | 'orders'

export type FunnelStep = {
  key: FunnelKey
  label: string
  detail: string
  value: number
  /** De los del paso anterior, cuántos siguieron (`45`). `null` en el primero o sin base. */
  keptPct: string | null
  /** Cuántos se fueron en este paso. */
  lost: number
  /** El paso donde se va la mayor parte (de 5 o más visitas). */
  worst: boolean
}

export type MosaicStage = 'bought' | 'started' | 'looked' | 'only'

export type Mosaic = {
  /** Cuántas visitas vale cada cuadradito. */
  unit: number
  cells: MosaicStage[]
  stages: Array<{ stage: MosaicStage; label: string; value: number }>
}

export type ChannelRow = {
  channel: VisitChannel
  label: string
  hint: string
  visits: number
  orders: number
  tickets: number
  valueCents: number
  /** Parte de todas las visitas (`0..1`), para la barra. */
  share: number
  sharePct: string | null
  per100: string | null
  /** Las campañas y los anuncios de este origen, o las páginas que mandaron gente. */
  details: Array<{
    key: string
    label: string
    sublabel: string | null
    visits: number
    orders: number
    tickets: number
    valueCents: number
  }>
}

export type ExperienceRow = ExperienceMeta & {
  content: number
  checkout: number
  orders: number
  tickets: number
  valueCents: number
  /** De cada 100 que miraron esta función, cuántos compraron. */
  per100: string | null
}

export type DayBar = { day: string; label: string; visits: number; orders: number; today: boolean }

export type PixelView = {
  period: PixelPeriod
  periodWords: string
  /** Nunca se midió nada en este bar. */
  empty: boolean
  /** El período empieza antes de que se midiera: desde cuándo se mide. */
  since: string | null
  /** La última visita medida: «hace 3 minutos». */
  last: string | null
  visits: number
  orders: number
  tickets: number
  valueCents: number
  value: string
  per100: string | null
  sentence: string
  funnel: FunnelStep[]
  worstHint: string | null
  mosaic: Mosaic
  channels: ChannelRow[]
  experiences: ExperienceRow[]
  days: DayBar[]
  mobilePct: string | null
  /** Ya llegó gente con los parámetros de los anuncios: el recordatorio de cómo ponerlos se achica. */
  adsTagged: boolean
  /** Llegaron de Instagram o Facebook sin parámetros. */
  metaUntagged: number
}

const FUNNEL_TEXT: Record<FunnelKey, { label: string; detail: string }> = {
  visits: { label: 'Entraron', detail: 'a la cartelera o a una función' },
  content: { label: 'Miraron una función', detail: 'abrieron la película o el evento' },
  checkout: { label: 'Empezaron a comprar', detail: 'eligieron fecha y fueron a pagar' },
  orders: { label: 'Compraron', detail: 'y el pago se aprobó' },
}

/** Qué mirar donde se va la mayoría. Sugerencias, no diagnósticos: la pantalla no sabe por qué. */
const WORST_HINT: Record<Exclude<FunnelKey, 'visits'>, string> = {
  content:
    'La mayoría mira la cartelera y no abre ninguna función. ¿Los afiches invitan a tocar? ¿Las fechas que más se buscan están agotadas?',
  checkout:
    'Abren la función y no empiezan a comprar. Revisá que el precio y las fechas con lugar se entiendan de un vistazo en el celular.',
  orders:
    'Empiezan a comprar y no pagan. Mirá en Ventas online las que quedaron sin pagar: puede ser un pago rechazado o el total al final.',
}

const MOSAIC_MAX = 400

const STAGE_LABEL: Record<MosaicStage, string> = {
  bought: 'Compraron',
  started: 'Empezaron a comprar',
  looked: 'Miraron una función',
  only: 'Solo la cartelera',
}

/**
 * Reparte las visitas en cuadraditos de `unit` visitas cada uno, en proporción (resto mayor). Una parte que existe nunca
 * desaparece por redondeo: lleva al menos un cuadradito, sobre todo las compras. Si por eso no alcanzan, sobra alguno
 * (como mucho uno por parte): mejor eso que una compra escondida.
 */
export function apportion(parts: number[], unit: number): number[] {
  const total = parts.reduce((sum, part) => sum + part, 0)
  const target = Math.ceil(total / unit)
  const exact = parts.map((part) => part / unit)
  const sizes = exact.map((value, index) =>
    (parts[index] ?? 0) > 0 ? Math.max(1, Math.floor(value)) : 0,
  )
  let diff = target - sizes.reduce((sum, value) => sum + value, 0)
  const byRest = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .filter(({ index }) => (parts[index] ?? 0) > 0)
    .sort((a, b) => b.rest - a.rest)
  for (const { index } of byRest) {
    if (diff <= 0) break
    sizes[index] = (sizes[index] ?? 0) + 1
    diff -= 1
  }
  // El mínimo de uno puede pasarse: se descuenta de la parte más grande.
  while (diff < 0) {
    let biggest = 0
    sizes.forEach((value, index) => {
      if (value > (sizes[biggest] ?? 0)) biggest = index
    })
    if ((sizes[biggest] ?? 0) <= 1) break
    sizes[biggest] = (sizes[biggest] ?? 0) - 1
    diff += 1
  }
  return sizes
}

export function buildMosaic(input: {
  visits: number
  content: number
  checkout: number
  orders: number
}): Mosaic {
  const visits = Math.max(0, input.visits)
  // Cada escalón es parte del anterior (una compra de una visita de ayer no puede hacer que haya más compras que visitas).
  const bought = Math.min(input.orders, visits)
  const started = Math.max(Math.min(input.checkout, visits), bought)
  const looked = Math.max(Math.min(input.content, visits), started)
  const parts = [bought, started - bought, looked - started, visits - looked]
  const unit = Math.max(1, Math.ceil(visits / MOSAIC_MAX))
  const sizes = unit === 1 ? parts : apportion(parts, unit)
  const order: MosaicStage[] = ['bought', 'started', 'looked', 'only']
  const cells: MosaicStage[] = []
  order.forEach((stage, index) => {
    for (let i = 0; i < (sizes[index] ?? 0); i++) cells.push(stage)
  })
  return {
    unit,
    cells,
    stages: order.map((stage, index) => ({
      stage,
      label: STAGE_LABEL[stage],
      value: parts[index] ?? 0,
    })),
  }
}

export function buildFunnel(input: {
  visits: number
  content: number
  checkout: number
  orders: number
}): { steps: FunnelStep[]; worstHint: string | null } {
  const keys: FunnelKey[] = ['visits', 'content', 'checkout', 'orders']
  const values = keys.map((key) => Math.max(0, input[key]))
  let worst = -1
  let worstShare = 0
  const steps = keys.map((key, index): FunnelStep => {
    const value = values[index] ?? 0
    const prev = index > 0 ? (values[index - 1] ?? 0) : null
    const lost = prev === null ? 0 : Math.max(0, prev - value)
    if (prev !== null && prev >= 5 && lost / prev > worstShare) {
      worstShare = lost / prev
      worst = index
    }
    return {
      key,
      ...FUNNEL_TEXT[key],
      value,
      keptPct: prev === null ? null : percent(value, prev),
      lost,
      worst: false,
    }
  })
  const worstStep = worst > 0 ? steps[worst] : undefined
  if (worstStep) worstStep.worst = true
  const worstKey = worstStep?.key
  return {
    steps,
    worstHint: worstKey && worstKey !== 'visits' ? WORST_HINT[worstKey] : null,
  }
}

function heroSentence(view: {
  visits: number
  orders: number
  per100: string | null
  value: string
  periodWords: string
  since: string | null
}): string {
  if (view.visits === 0 && view.orders === 0) {
    return view.since
      ? `Todavía no entró nadie a la cartelera desde que se mide (${view.since}).`
      : `Nadie entró a la cartelera ${view.periodWords}.`
  }
  const visits = plural(view.visits, 'visita', 'visitas')
  if (view.orders === 0) return `${visits} a la cartelera y todavía ninguna compra.`
  const bought = view.orders === 1 ? 'terminó en una compra' : `terminaron en una compra`
  return `De ${visits} a la cartelera, ${count(view.orders)} ${bought}: ${view.per100 ?? '0'} de cada 100. Suman ${view.value} en entradas.`
}

export function buildPixelView(input: {
  raw: VisitReportRaw
  period: PixelPeriod
  range: PixelRange
  experiences: ExperienceMeta[]
  landings: LandingMeta[]
  now: Date
  tz?: string
}): PixelView {
  const { raw, period, range, now } = input
  const tz = input.tz ?? DEFAULT_TZ
  const empty = !raw.first_at
  const firstAt = raw.first_at ? new Date(raw.first_at) : null
  const since =
    firstAt && firstAt.getTime() > range.from.getTime()
      ? (() => {
          const day = formatInTimeZone(firstAt, tz, 'yyyy-MM-dd')
          return `desde el ${weekdayLong(day)} ${formatDayMonth(day)} a las ${formatInTimeZone(firstAt, tz, 'HH:mm')}`
        })()
      : null
  const per100 = percent(raw.orders, raw.visits)
  const value = formatCentsShort(raw.value_cents)
  const periodWords = PERIOD_WORDS[period]
  const { steps, worstHint } = buildFunnel(raw)

  const campaignsOf = (channel: VisitChannel) =>
    raw.campaigns
      .filter((row) => row.channel === channel)
      .map((row) => ({
        key: `${row.campaign ?? ''}|${row.ad ?? ''}`,
        label: adLabel(row.ad) ?? adLabel(row.campaign) ?? 'Sin nombre',
        sublabel: row.ad && row.campaign ? row.campaign : null,
        visits: row.visits,
        orders: row.orders,
        tickets: row.tickets,
        valueCents: row.value_cents,
      }))
  const landingTitle = new Map(input.landings.map((landing) => [landing.id, landing]))
  const pagesDetails = raw.landings.flatMap((row) => {
    const landing = landingTitle.get(row.landing_page_id)
    if (!landing) return []
    return [
      {
        key: row.landing_page_id,
        label: landing.title,
        sublabel: landing.slug,
        visits: row.visits,
        orders: row.orders,
        tickets: row.tickets,
        valueCents: row.value_cents,
      },
    ]
  })

  const channels = raw.channels
    .map(
      (row): ChannelRow => ({
        channel: row.channel,
        label: CHANNEL_LABEL[row.channel] ?? row.channel,
        hint: CHANNEL_HINT[row.channel] ?? '',
        visits: row.visits,
        orders: row.orders,
        tickets: row.tickets,
        valueCents: row.value_cents,
        share: raw.visits > 0 ? row.visits / raw.visits : 0,
        sharePct: percent(row.visits, raw.visits),
        per100: percent(row.orders, row.visits),
        details: row.channel === 'pages' ? pagesDetails : campaignsOf(row.channel),
      }),
    )
    .sort((a, b) => b.visits - a.visits || b.orders - a.orders)

  const meta = new Map(input.experiences.map((experience) => [experience.id, experience]))
  const experiences = raw.experiences
    .flatMap((row): ExperienceRow[] => {
      const known = meta.get(row.experience_id)
      if (!known) return []
      return [
        {
          ...known,
          content: row.content,
          checkout: row.checkout,
          orders: row.orders,
          tickets: row.tickets,
          valueCents: row.value_cents,
          per100: percent(row.orders, row.content),
        },
      ]
    })
    .sort((a, b) => b.content - a.content || b.orders - a.orders)

  const byDay = new Map(raw.days.map((row) => [row.day, row]))
  const today = range.days.at(-1)
  const days = range.days.map((day) => {
    const row = byDay.get(day)
    return {
      day,
      label: `${weekdayShort(day)} ${formatDayMonth(day)}`,
      visits: row?.visits ?? 0,
      orders: row?.orders ?? 0,
      today: day === today,
    }
  })

  return {
    period,
    periodWords,
    empty,
    since,
    last: agoLabel(raw.last_at, now, tz),
    visits: raw.visits,
    orders: raw.orders,
    tickets: raw.tickets,
    valueCents: raw.value_cents,
    value,
    per100,
    sentence: heroSentence({
      visits: raw.visits,
      orders: raw.orders,
      per100,
      value,
      periodWords,
      since,
    }),
    funnel: steps,
    worstHint,
    mosaic: buildMosaic(raw),
    channels,
    experiences,
    days,
    mobilePct: percent(raw.mobile, raw.visits),
    adsTagged: raw.channels.some((row) => row.channel === 'meta_ads' && row.visits > 0),
    metaUntagged: raw.channels.find((row) => row.channel === 'meta')?.visits ?? 0,
  }
}
