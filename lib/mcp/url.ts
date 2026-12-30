/**
 * Las direcciones del conector (docs/features/claude.md). Puro: lo usan el servidor, la pantalla de permiso, la de
 * «Conectar Claude» y las pruebas.
 *
 * Cada bar tiene la suya (`/mcp/hub`) y va siempre sin `?`: Supabase Auth no acepta una dirección con parámetros, y
 * Claude exige que la que figura acá sea idéntica a la que cargó la persona.
 */

import type { TexBranchView } from '@/lib/tex/tools/types'

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/

export function connectorPath(slug: string): string {
  return `/mcp/${slug}`
}

export function connectorUrl(origin: string, slug: string): string {
  return `${origin}${connectorPath(slug)}`
}

/** La pantalla del panel donde se conecta Claude y donde esperan los tiques. */
export function panelPath(slug: string): string {
  return `/${slug}/claude`
}

/**
 * El tique en el panel: el camino para confirmarlo desde cualquier programa. Un tique no es de una sucursal: el panel lo
 * abre derecho, sin el «¿A dónde entrás hoy?» en el medio (`lib/workspace.ts`).
 */
export function panelTicketUrl(origin: string, slug: string, ticketId: string): string {
  return `${origin}${panelPath(slug)}?tique=${ticketId}`
}

/** Todos los que esperan. */
export function panelTicketsUrl(origin: string, slug: string): string {
  return `${origin}${panelPath(slug)}?sucursal=todas`
}

/**
 * El link a una pantalla, mirando lo mismo que se leyó: esa sucursal, o todas. Sin decirlo se abriría en la que el
 * celular tenía elegida, con otros números que los que se acaban de contar.
 */
export function viewedLink(
  { branch }: { branch: Pick<TexBranchView, 'isAll' | 'currentId' | 'branches'> },
  origin: string,
  path: string,
): string {
  const url = new URL(path, origin)
  if (branch.branches.length > 1) {
    const current = branch.isAll
      ? 'todas'
      : branch.branches.find(({ id }) => id === branch.currentId)?.slug
    if (current) url.searchParams.set('sucursal', current)
  }
  return url.toString()
}

/** Dónde dice el conector quién da el ingreso (RFC 9728). */
export function resourceMetadataUrl(origin: string, slug: string): string {
  return `${origin}/.well-known/oauth-protected-resource${connectorPath(slug)}`
}

/** El servidor de ingreso: el de Supabase Auth de este proyecto. */
export function authorizationServer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/$/, '')}/auth/v1`
}

/**
 * De qué bar es la dirección que pidió Claude, o `null` si no es de este sitio. Es lo que frena que otro servidor use
 * nuestro ingreso para quedarse con el acceso de alguien: su dirección no es la nuestra.
 */
export function slugOfConnector(resource: string | null, origin: string): string | null {
  const prefix = `${origin}/mcp/`
  if (!resource?.startsWith(prefix)) return null
  const slug = resource.slice(prefix.length)
  return SLUG.test(slug) ? slug : null
}

function addParams(name: string, url: string): string {
  return new URLSearchParams({
    modal: 'add-custom-connector',
    connectorName: name,
    connectorUrl: url,
  }).toString()
}

/** El link que abre Claude con el conector ya escrito: solo falta tocar «Agregar». */
export function installLink(name: string, url: string): string {
  return `https://claude.ai/customize/connectors?${addParams(name, url)}`
}

/** Lo mismo en un Claude de empresa (Team o Enterprise): ahí lo agrega quien lo administra, para todos. */
export function teamInstallLink(name: string, url: string): string {
  return `https://claude.ai/admin-settings/connectors?${addParams(name, url)}`
}

/** La línea para quien usa Claude Code. */
export function claudeCodeCommand(name: string, url: string): string {
  const id = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `claude mcp add --transport http ${id || 'hub'} ${url}`
}

/** El origen por el que llegó un pedido, como lo escribió quien lo hizo. */
export function requestOrigin(headers: Headers, fallback: string): string {
  const host = headers.get('x-forwarded-host') ?? headers.get('host')
  if (!host) return new URL(fallback).origin
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
  const proto =
    headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? (local ? 'http' : 'https')
  return `${proto}://${host}`
}
