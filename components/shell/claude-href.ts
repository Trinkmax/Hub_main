import { gateAllows, type NavViewer } from './nav-gate'

/**
 * «HUB en Claude», para el menú de tu cuenta (docs/features/claude.md): a quien le toca (el permiso) y en un bar que lo
 * tiene prendido. `null`: no se muestra.
 */
export function claudeHref(slug: string, viewer: NavViewer): string | null {
  return gateAllows({ need: 'claude', feature: 'claude' }, viewer) ? `/${slug}/claude` : null
}
