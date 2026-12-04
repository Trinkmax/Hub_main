import type { CommissionBonusRuleRow } from '@/lib/salon/types'

/**
 * El extra por función llena de lo que se vende online, dicho para una persona.
 *
 * Cómo lo contó Nacho Badra (02/12/2026): si la película se llena sola, sin publicidad, no hay extra; si el 65 % o más
 * compró solo por la web, tampoco; hay extra cuando se gastó en pauta y quien reserva llenó más de lo que se vendió solo.
 *
 * Si corresponde o no lo decide la base (`private.event_extra`, la misma función que liquida); acá solo se lo pone en
 * palabras, así el número y la explicación no se pueden contradecir. `extraApplies` repite la cuenta para la vista previa
 * de una reserva que todavía no se guardó: si cambia una, cambia la otra.
 */

export type EventExtraReason = 'off' | 'no_ads' | 'direct' | 'not_full' | 'ok'

export type EventExtra = {
  eventId: string
  /** Valen las condiciones de lo que se vende online. En false, el extra es solo por llenarse. */
  ruled: boolean
  capacity: number
  /** De a cuántos se vende: con menos lugares que esto, la función está llena. */
  minParty: number
  /** Personas con reserva, hayan venido o no (la seña no se devuelve). */
  sold: number
  /** Las que compraron solas por la web. */
  direct: number
  isFull: boolean
  /** null = nadie dijo si tuvo pauta: para el extra es que no. */
  advertised: boolean | null
  requiresAds: boolean
  maxDirectPct: number | null
  bonusPerGuestCents: number
  applies: boolean
  reason: EventExtraReason
  /** A nombre de quién quedan las compras de la web mientras nadie las toma: el de ahora y los que hubo antes. */
  onlineManagerIds: string[]
}

const REASONS: ReadonlySet<string> = new Set(['off', 'no_ads', 'direct', 'not_full', 'ok'])

/** Una fila de `public.event_extras`. */
export function parseEventExtra(row: Record<string, unknown>): EventExtra {
  const number = (value: unknown) => {
    const n = Number(value ?? 0)
    return Number.isFinite(n) ? n : 0
  }
  const reason = String(row.reason ?? 'off')
  return {
    eventId: String(row.scheduled_event_id),
    ruled: row.ruled === true,
    capacity: number(row.capacity),
    minParty: Math.max(1, number(row.min_party)),
    sold: number(row.sold),
    direct: number(row.direct),
    isFull: row.is_full === true,
    advertised: typeof row.advertised === 'boolean' ? row.advertised : null,
    requiresAds: row.requires_ads === true,
    maxDirectPct: row.max_direct_pct === null ? null : number(row.max_direct_pct),
    bonusPerGuestCents: number(row.bonus_per_guest_cents),
    applies: row.applies === true,
    reason: (REASONS.has(reason) ? reason : 'off') as EventExtraReason,
    onlineManagerIds: Array.isArray(row.online_manager_ids)
      ? row.online_manager_ids.filter((id): id is string => typeof id === 'string')
      : [],
  }
}

/**
 * Qué parte compró sola. Para abajo a propósito: con 64,9 % el tope de 65 no se alcanzó, y decir «65 %» al lado de «hay
 * extra» se leería como un error.
 */
export function directPct(extra: Pick<EventExtra, 'direct' | 'sold'>): number {
  return extra.sold > 0 ? Math.floor((extra.direct * 100) / extra.sold) : 0
}

type ExtraConditions = Pick<
  EventExtra,
  'capacity' | 'minParty' | 'sold' | 'direct' | 'advertised' | 'requiresAds' | 'maxDirectPct'
>

/** PARIDAD con `private.event_extra`, para una función con condiciones (`ruled`). */
export function extraApplies(extra: ExtraConditions): boolean {
  if (extra.requiresAds && extra.advertised !== true) return false
  if (
    extra.maxDirectPct !== null &&
    extra.sold > 0 &&
    extra.direct * 100 >= extra.maxDirectPct * extra.sold
  ) {
    return false
  }
  return extra.sold > extra.capacity - extra.minParty
}

/** Una reserva vista desde la cuenta del extra: cuánta gente, quién la gestionó y si entró por la web. */
type CountedReservation = { guests: number; managerId: string | null | undefined; web: boolean }

/**
 * Cómo queda la función con la reserva que se está cargando, para que la comisión estimada sea la que después se paga. Cuenta lo
 * vendido y no lo que vino, como la base. Y tomar como propia una compra de la web la saca de las que se vendieron solas.
 */
export function extraWithReservation(
  extra: EventExtra,
  change: {
    /** Cómo estaba guardada, si ya era de esta función. `null`: es nueva acá. */
    before: CountedReservation | null
    after: CountedReservation
  },
): EventExtra {
  const alone = (reservation: CountedReservation) =>
    reservation.web &&
    reservation.managerId &&
    extra.onlineManagerIds.includes(reservation.managerId)
      ? reservation.guests
      : 0
  const { before, after } = change
  const sold = extra.sold - (before?.guests ?? 0) + after.guests
  const direct = extra.direct - (before ? alone(before) : 0) + alone(after)
  return { ...extra, sold: Math.max(0, sold), direct: Math.max(0, direct) }
}

export type ExtraCheck = {
  key: 'ads' | 'direct' | 'full'
  ok: boolean
  /** «Compró sola el 30 %» */
  text: string
  /** Lo que ayuda a entenderlo: «el tope es 65 %». */
  hint?: string
}

/**
 * Las condiciones, una por una y en el orden en que se cumplen. `past`: la función ya fue (cambia el tiempo del verbo).
 */
export function extraChecks(extra: EventExtra, past: boolean): ExtraCheck[] {
  const checks: ExtraCheck[] = []
  if (extra.requiresAds) {
    checks.push({
      key: 'ads',
      ok: extra.advertised === true,
      text: extra.advertised === true ? (past ? 'Tuvo pauta' : 'Con pauta') : 'Sin pauta',
    })
  }
  if (extra.maxDirectPct !== null) {
    checks.push({
      key: 'direct',
      ok: extra.sold === 0 || extra.direct * 100 < extra.maxDirectPct * extra.sold,
      text: extra.sold === 0 ? 'Sin reservas' : `Compró sola el ${directPct(extra)} %`,
      hint: `tiene que ser menos del ${extra.maxDirectPct} %`,
    })
  }
  checks.push({
    key: 'full',
    ok: extra.isFull,
    text: extra.isFull ? 'Se llenó' : past ? 'No se llenó' : 'Falta llenarse',
    // Con 1 libre y vendiéndose de a 2 ya no entra nadie más: está llena, y conviene decir por qué.
    hint:
      extra.isFull && extra.sold < extra.capacity
        ? `${extra.sold} de ${extra.capacity}, y se vende de a ${extra.minParty}`
        : `${extra.sold} de ${extra.capacity}`,
  })
  return checks
}

/**
 * La misma respuesta en una línea, para la lista de funciones. `null` si ahí el extra no tiene condiciones que contar.
 */
export function extraLine(extra: EventExtra): string | null {
  if (!extra.ruled || extra.reason === 'off') return null
  const alone = extra.maxDirectPct !== null && extra.sold > 0 ? directPct(extra) : null
  const aloneText = alone === null ? '' : ` · compró sola el ${alone} %`
  switch (extra.reason) {
    case 'no_ads':
      return `Sin pauta, no hay extra${aloneText}`
    case 'direct':
      return `No hay extra: el ${alone ?? 0} % compró solo`
    case 'not_full':
      return `Hay extra si se llena${aloneText}`
    default:
      // «Queda 1 lugar» al lado de «se llenó» se leería como un error: de a 2, ese lugar ya no se vende.
      return extra.sold < extra.capacity
        ? `Con extra: llena, se vende de a ${extra.minParty}${aloneText}`
        : `Con extra: se llenó${aloneText}`
  }
}

/** Las condiciones del bar, en una frase, para «¿Cómo se calcula?» y Configuración. */
export function extraRuleText(
  rule: Pick<
    CommissionBonusRuleRow,
    'online_requires_ads' | 'online_max_direct_pct' | 'online_from'
  > | null,
): string | null {
  if (!rule?.online_from) return null
  const conditions = [
    'se llenó',
    rule.online_requires_ads ? 'tuvo pauta' : null,
    rule.online_max_direct_pct !== null
      ? `menos del ${rule.online_max_direct_pct} % de la gente compró sola por la web`
      : null,
  ].filter((text) => text !== null)
  if (conditions.length === 1) return null
  const last = conditions.pop()
  return `En lo que se vende online, el extra es solo si la función ${conditions.join(', ')} y ${last}.`
}

// ─── Por gestor ──────────────────────────────────────────────────────────────

export type ExtraFunction = {
  eventId: string
  title: string
  /** YYYY-MM-DD */
  date: string
  /** HH:MM */
  time: string
  branchId: string | null
}

export type ManagerExtra = EventExtra &
  ExtraFunction & {
    /** Ya fue: lo que falte no se va a cumplir solo. */
    past: boolean
    /** Las personas que gestionó ahí. */
    guests: number
    /** Lo que suma de extra esa función, ya repartido si fue a medias. */
    bonusCents: number
    /** Lo que sumaría si se cumple todo: para la que todavía se puede llenar. */
    potentialCents: number
    /** Alguna de sus reservas de esa noche ya se pagó: eso no cambia más. */
    paid: boolean
  }

/** La parte de este gestor: entera, o la mitad si la reserva fue a medias. */
function share(cents: number, entry: ExtraEntry): number {
  return Math.round(
    (cents * entry.split_factor_numerator) / Math.max(1, entry.split_factor_denominator),
  )
}

type ExtraEntry = {
  guests_billed: number
  bonus_total_cents: number
  split_factor_numerator: number
  split_factor_denominator: number
  paid_at: string | null
  reservation: { scheduled_event_id: string | null }
}

/** Lo de cada función, de la más nueva a la más vieja (como el resto de las comisiones). */
export function groupManagerExtras(input: {
  functions: ReadonlyArray<ExtraFunction>
  extras: ReadonlyMap<string, EventExtra>
  entries: ReadonlyArray<ExtraEntry>
  today: string
}): ManagerExtra[] {
  return input.functions
    .flatMap((fn): ManagerExtra[] => {
      const extra = input.extras.get(fn.eventId)
      if (!extra) return []
      const own = input.entries.filter((e) => e.reservation.scheduled_event_id === fn.eventId)
      return [
        {
          ...extra,
          ...fn,
          past: fn.date < input.today,
          guests: own.reduce((sum, e) => sum + e.guests_billed, 0),
          bonusCents: own.reduce((sum, e) => sum + share(Number(e.bonus_total_cents), e), 0),
          potentialCents: own.reduce(
            (sum, e) =>
              e.paid_at === null ? sum + share(extra.bonusPerGuestCents * e.guests_billed, e) : sum,
            0,
          ),
          paid: own.some((e) => e.paid_at !== null),
        },
      ]
    })
    .sort((a, b) =>
      a.date === b.date ? b.time.localeCompare(a.time) : b.date.localeCompare(a.date),
    )
}
