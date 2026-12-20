import { actionHrefFrom } from '@/components/administracion/acciones/types'
import type { NavViewer } from '@/components/shell/nav-gate'
import { STRICT_FEATURES } from '@/lib/platform/features'
import { canOpenPanelPath, meetsNeed } from '@/lib/tenant/permissions'
import type { AccountingAccess } from '@/lib/tenant/types'
import { type CommandEntry, commandEntries } from './command-config'

/**
 * Qué entradas de ⌘K ve quién mira, y adónde lleva cada una. Lo comparten el ⌘K de la compu y el buscador
 * de «Más» en el celular: las dos puertas muestran lo mismo con las mismas reglas.
 */

export const COMMAND_GROUPS_ORDER = [
  'Acciones rápidas',
  'Administración',
  'Operación',
  'Ir a',
] as const

/** ¿Alcanza el acceso a Administración para esta entrada? (el flag ya viene adentro). */
function accountingOk(entry: CommandEntry, accounting: AccountingAccess): boolean {
  if (!entry.accounting) return true
  if (!accounting.enabled) return false
  if (entry.accounting === 'write') return accounting.write
  if (entry.accounting === 'read') return accounting.read
  // Compras y pagos: también con el nivel «solo compras y pagos» (si la base todavía no manda esas
  // claves, faltan y vale el acceso completo).
  if (entry.accounting === 'buy_write') return accounting.write || accounting.buyWrite === true
  if (entry.accounting === 'buy_read') return accounting.read || accounting.buyRead === true
  return accounting.read || accounting.canSetUp
}

/**
 * ¿Puede abrirla? Por defecto, si puede abrir la pantalla a la que lleva (la misma regla que el proxy: una entrada nueva
 * nunca le ofrece a alguien algo que después le rebota). `need` la aprieta cuando la pantalla la ven más personas que la
 * acción, o cuando no es una pantalla del panel.
 */
function canOpenEntry(entry: CommandEntry, viewer: NavViewer): boolean {
  if (entry.notOwner && viewer.role === 'owner') return false
  if (entry.need !== undefined) return meetsNeed(viewer, entry.need)
  const path = entry.href('_').split(/[?#]/)[0] ?? ''
  return canOpenPanelPath(viewer, path.split('/').filter(Boolean).slice(1))
}

export function visibleCommandEntries(viewer: NavViewer): CommandEntry[] {
  return commandEntries.filter((entry) => {
    // Administración y Contabilidad no se saltean por ser superadmin.
    const featureOk =
      !entry.feature ||
      (!STRICT_FEATURES.has(entry.feature) && viewer.isPlatformAdmin) ||
      viewer.features[entry.feature]
    return canOpenEntry(entry, viewer) && featureOk && accountingOk(entry, viewer.accounting)
  })
}

/**
 * Adónde lleva una entrada. Las hojas de Administración se abren sobre la pantalla actual si ya se está en
 * la sección (conservando ?tab=, ?mes=…); si no, sobre el Resumen.
 */
export function commandEntryHref(
  entry: CommandEntry,
  tenantSlug: string,
  pathname: string,
  search: string,
): string {
  return entry.accountingAction
    ? actionHrefFrom(tenantSlug, pathname, search, entry.accountingAction)
    : entry.href(tenantSlug)
}

/** Sin acentos ni mayúsculas: «administracion» encuentra «Administración». */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/**
 * Las entradas que coinciden con lo escrito, las mejores primero: todas las palabras tienen que aparecer
 * (en el nombre o en sus palabras clave). Gana lo que empieza igual, después lo que está en el nombre y al
 * final lo que solo está en las palabras clave.
 */
export function searchCommandEntries(
  entries: readonly CommandEntry[],
  query: string,
  limit = 24,
): CommandEntry[] {
  const words = foldText(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const scored: { entry: CommandEntry; score: number; index: number }[] = []
  entries.forEach((entry, index) => {
    const label = foldText(entry.label)
    const haystack = `${label} ${foldText(entry.keywords?.join(' ') ?? '')}`
    if (!words.every((word) => haystack.includes(word))) return
    const first = words[0] ?? ''
    const score = label.startsWith(first) ? 0 : words.every((word) => label.includes(word)) ? 1 : 2
    scored.push({ entry, score, index })
  })
  return scored
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, limit)
    .map((item) => item.entry)
}
