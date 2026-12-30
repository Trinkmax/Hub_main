/**
 * A dónde puede volver un ingreso. Puro.
 *
 * Cualquiera puede registrar una app en el servidor de ingreso de Supabase y ponerle de nombre «Claude»: el nombre no
 * prueba nada. Lo que no se puede falsear es a dónde vuelve la respuesta. Por eso la lista es cerrada: la dirección de
 * Claude, o esta misma compu (Claude Code). Cualquier otra se rechaza sin preguntarle nada a la persona.
 */

export type ClaudeSurface = 'claude' | 'claude_code'

/** La de claude.ai en la web, la compu, el celular y Cowork (docs de conectores, «Callback URLs»). */
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1'])

export function surfaceOf(redirectUri: string): ClaudeSurface | null {
  if (redirectUri === CLAUDE_CALLBACK) return 'claude'
  let url: URL
  try {
    url = new URL(redirectUri)
  } catch {
    return null
  }
  // Claude Code abre un puerto distinto cada vez (RFC 8252). `@` y parecidos no pasan: se mira el host ya leído.
  const loopback =
    url.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    url.pathname === '/callback' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === ''
  return loopback ? 'claude_code' : null
}

export const SURFACE_LABELS: Readonly<Record<ClaudeSurface, string>> = {
  claude: 'Claude',
  claude_code: 'Claude Code',
}

/** A dónde vuelve la respuesta, como se le muestra a la persona: «claude.ai», «localhost:45454». */
export function returnsTo(redirectUri: string): string | null {
  try {
    return new URL(redirectUri).host || null
  } catch {
    return null
  }
}

/**
 * La vuelta con un «no», a partir de una que ya traía el pase: se le saca el pase y se deja lo que Claude necesita para
 * saber de qué pedido se trata. `null` si no es una dirección.
 */
export function denialUrl(redirectUrl: string): string | null {
  let url: URL
  try {
    url = new URL(redirectUrl)
  } catch {
    return null
  }
  url.searchParams.delete('code')
  url.searchParams.set('error', 'access_denied')
  url.searchParams.set('error_description', 'La persona no dio permiso')
  return url.toString()
}
