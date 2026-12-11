import {
  EMPTY_TOUCH,
  isBareMetaReferrer,
  isCampaignTouch,
  isDirectTouch,
  isMetaClick,
  sameTouch,
  touchFromLocation,
  type VisitStep,
  type VisitTouch,
} from './visit-source'

/**
 * Cada paso de una visita a las páginas de entradas, contado acá además de en el píxel de Meta (Marketing › Píxel). Del lado
 * del navegador: nada de esto puede frenar una compra, todo va en un `try` y sin almacenamiento se cuenta lo que se pueda.
 *
 * - Una visita es una pestaña hasta 30 minutos sin moverse (`sessionStorage`). Su id lo inventa el navegador: no dice quién es.
 * - Un link con campaña (un anuncio, una página del bar) se recuerda 7 días (`localStorage`), como hace Meta con un clic:
 *   quien vio el anuncio el lunes y vuelve el miércoles con el link pelado, vino por el anuncio.
 * - No se cuenta a quien tiene sesión del equipo (lo decide el layout, igual que el píxel).
 */

const VISIT_KEY = 'hub-entradas-visita'
const CAMPAIGN_KEY = 'hub-entradas-campana'
const ENDPOINT = '/api/entradas/paso'
export const VISIT_IDLE_MS = 30 * 60_000
export const CAMPAIGN_KEEP_MS = 7 * 24 * 60 * 60_000
/** El mismo paso dos veces seguidas en menos de esto es uno solo (React en desarrollo corre los efectos dos veces). */
const REPEAT_MS = 1_500

/** `load`: la carga de la página en la que se vio la visita por última vez (ver `nextVisit`). */
export type StoredVisit = { id: string; at: number; touch: VisitTouch; load?: string }
export type StoredCampaign = { at: number; touch: VisitTouch }

/**
 * La visita que sigue, dado lo que había guardado y lo que se vio al entrar en esta carga de la página. Pura.
 *
 * - Sigue la misma si no pasaron 30 minutos y el link no trae una campaña distinta.
 * - Si venció por quedarse quieta en la misma carga (miró la película, se fue a preguntar por WhatsApp y volvió a comprar),
 *   la que empieza viene de lo mismo: la persona no volvió a entrar.
 * - Si no, empieza otra con lo que trae este link. Si entra con el link pelado, o desde Instagram o Facebook sin nada (atrás,
 *   recargar) después de un clic de Meta, y hay una campaña de menos de 7 días, es de esa campaña.
 * - `remember`: la campaña para guardar (la de este link, si trae).
 */
export function nextVisit(input: {
  stored: StoredVisit | null
  current: VisitTouch
  campaign: StoredCampaign | null
  now: number
  newId: () => string
  /** Esta carga de la página. */
  load?: string
}): { visit: StoredVisit; fresh: boolean; remember: StoredCampaign | null } {
  const { stored, current, campaign, now, load } = input
  const remember = isCampaignTouch(current) ? { at: now, touch: current } : null
  const alive = stored && now - stored.at <= VISIT_IDLE_MS && now >= stored.at
  // Un link con campaña distinta empieza otra visita, aunque esté a mitad de una (otro anuncio, otra página).
  if (alive && (!isCampaignTouch(current) || sameTouch(stored.touch, current))) {
    return { visit: { ...stored, at: now, load }, fresh: false, remember }
  }
  if (stored && load && stored.load === load && !isCampaignTouch(current)) {
    return {
      visit: { id: input.newId(), at: now, touch: stored.touch, load },
      fresh: true,
      remember,
    }
  }
  const recent = campaign && now - campaign.at <= CAMPAIGN_KEEP_MS && now >= campaign.at
  const resumes =
    recent &&
    (isDirectTouch(current) || (isBareMetaReferrer(current) && isMetaClick(campaign.touch)))
  const touch = resumes ? campaign.touch : current
  return { visit: { id: input.newId(), at: now, touch, load }, fresh: true, remember }
}

function readJson<T>(
  storage: Storage,
  key: string,
  valid: (value: unknown) => value is T,
): T | null {
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const value = JSON.parse(raw) as unknown
    return valid(value) ? value : null
  } catch {
    return null
  }
}

function isTouch(value: unknown): value is VisitTouch {
  if (!value || typeof value !== 'object') return false
  const touch = value as Record<string, unknown>
  return typeof touch.fbclid === 'boolean' && typeof touch.self === 'boolean'
}

function isStoredVisit(value: unknown): value is StoredVisit {
  if (!value || typeof value !== 'object') return false
  const visit = value as Record<string, unknown>
  return typeof visit.id === 'string' && typeof visit.at === 'number' && isTouch(visit.touch)
}

function isStoredCampaign(value: unknown): value is StoredCampaign {
  if (!value || typeof value !== 'object') return false
  const campaign = value as Record<string, unknown>
  return typeof campaign.at === 'number' && isTouch(campaign.touch)
}

function newId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    // Un navegador muy viejo: un id al azar con la misma forma.
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
      Math.floor(Math.random() * 16).toString(16),
    )
  }
}

// ─── El estado de esta pestaña ───────────────────────────────────────────────

let tenantId: string | null = null
let enabled = false
/** Esta carga de la página: con React se pasa de pantalla sin recargar, y la dirección pierde los parámetros del anuncio. */
let loadId: string | null = null
/** Lo que se vio al entrar en esta carga: la dirección y el sitio de donde venía, una sola vez. */
let arrival: VisitTouch | null = null
let configured = false
let memoryVisit: StoredVisit | null = null
/** Lo que se quiso contar antes de saber de qué bar es (los efectos de la página corren antes que los del layout). */
let waiting: Array<{ step: VisitStep; experienceId: string | null }> = []
let lastSent: { key: string; at: number } | null = null

/** La visita de esta pestaña: la sigue o empieza otra. Guarda lo que haga falta. */
function currentVisit(now: number): StoredVisit {
  let session: Storage | null = null
  let local: Storage | null = null
  try {
    session = window.sessionStorage
    local = window.localStorage
  } catch {
    // Almacenamiento bloqueado: la visita vive mientras la pestaña no se recargue.
  }
  const stored = (session && readJson(session, VISIT_KEY, isStoredVisit)) ?? memoryVisit
  const campaign = local ? readJson(local, CAMPAIGN_KEY, isStoredCampaign) : null
  if (!arrival) {
    try {
      arrival = touchFromLocation(window.location.href, document.referrer)
    } catch {
      // Sin ubicación: se cuenta como link directo.
      arrival = EMPTY_TOUCH
    }
  }
  loadId ??= newId()
  const next = nextVisit({ stored, current: arrival, campaign, now, newId, load: loadId })
  memoryVisit = next.visit
  try {
    session?.setItem(VISIT_KEY, JSON.stringify(next.visit))
    if (next.remember) local?.setItem(CAMPAIGN_KEY, JSON.stringify(next.remember))
  } catch {
    // Lleno o bloqueado: se cuenta igual.
  }
  return next.visit
}

function send(step: VisitStep, experienceId: string | null): void {
  if (!tenantId) return
  try {
    const now = Date.now()
    const key = `${step}|${experienceId ?? ''}|${window.location.pathname}`
    if (lastSent && lastSent.key === key && now - lastSent.at < REPEAT_MS) return
    lastSent = { key, at: now }
    const visit = currentVisit(now)
    const body = JSON.stringify({
      tenant: tenantId,
      visit: visit.id,
      step,
      experience: experienceId,
      touch: visit.touch,
    })
    // Como texto: un `sendBeacon` con JSON lo frenan algunos navegadores.
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(ENDPOINT, body)) return
    void fetch(ENDPOINT, {
      method: 'POST',
      body,
      keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    }).catch(() => {})
  } catch {
    // Un bloqueador o la red: se compra igual.
  }
}

/** Lo llama el layout de las entradas, una vez por pantalla: de qué bar es y si se cuenta (no, con sesión del equipo). */
export function startVisits(input: { tenantId: string | null; enabled: boolean }): void {
  tenantId = input.tenantId
  enabled = input.enabled && Boolean(input.tenantId)
  configured = true
  const pending = waiting
  waiting = []
  if (!enabled) return
  for (const item of pending) send(item.step, item.experienceId)
}

/** Un paso de la visita: entró a una pantalla, miró una función, empezó a comprar. */
export function markStep(step: VisitStep, experienceId: string | null = null): void {
  if (!configured) {
    if (waiting.length < 10) waiting.push({ step, experienceId })
    return
  }
  if (enabled) send(step, experienceId)
}

/** De dónde vino esta visita, para guardarlo con la compra. `null` si no se cuenta (sesión del equipo). */
export function visitTouch(): VisitTouch | null {
  if (!enabled) return null
  try {
    return currentVisit(Date.now()).touch
  } catch {
    return null
  }
}

/** Solo para pruebas. */
export function _resetVisits(): void {
  tenantId = null
  enabled = false
  configured = false
  memoryVisit = null
  waiting = []
  lastSent = null
  loadId = null
  arrival = null
}
