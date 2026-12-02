import 'server-only'

import { opensPanel, type PermissionViewer } from '@/lib/tenant/permissions'

/** Tex aparece solo si está la clave de la API de Claude: sin ella no se dibuja nada. */
export function texEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY)
}

/**
 * Quién usa a Tex: quien entra al panel de gestión por algo. La cocina vive en el salón y no lo tiene. El encargado y el
 * mozo sí, desde el 01/12/2026: entran al panel a las reservas (como cuando entraban de dueños) y eran los que más le
 * preguntaban por las mesas y las reservas. Cada uno ve solo lo suyo: lo deciden `visible` de cada área y `need` de cada
 * herramienta, y después, al leer o escribir, la RLS y las acciones de siempre.
 */
export const usesTex: (viewer: PermissionViewer) => boolean = opensPanel

/** ¿Esta persona tiene a Tex en el panel? */
export function texAvailableFor(viewer: PermissionViewer): boolean {
  return texEnabled() && usesTex(viewer)
}
