import { type NavViewer, NO_ACCOUNTING, resolveNavGroups } from '@/components/shell/nav-config'
import type { NavIconKey } from '@/components/shell/nav-icons'
import { type SalonTab, splitSalonTabs, visibleSalonTabs } from '@/components/shell/salon/salon-nav'
import { resolveSection } from '@/components/shell/section-tabs-config'
import type { TenantFeatures } from '@/lib/platform/features'
import {
  type EditableBase,
  homePathFor,
  livesInSalon,
  type Permission,
  type PermissionViewer,
  permissionsForFeatures,
  roleSummary,
  seesSalonLink,
} from '@/lib/tenant/permissions'
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/lib/tenant/roles'
import type { TeamRole } from '@/lib/tenant/team-roles'

/**
 * Cómo ve el sistema alguien con un rol, para mostrarlo mientras se edita. Sale de las MISMAS funciones que dibujan el
 * menú del panel y la barra del salón (no es un dibujo aparte que se pueda desactualizar). Puro.
 */

export type PreviewEntry = {
  key: string
  label: string
  iconKey: NavIconKey
  /** Las pestañas de adentro que tiene, si son más de una. */
  tabs: string[]
  /** Por acá entra. */
  home: boolean
}

export type RolePreview = {
  /** El menú del panel de gestión (vacío: no entra al panel). */
  panel: PreviewEntry[]
  /** La app del salón, si la usa. */
  salon: { bar: SalonTab[]; more: SalonTab[]; home: boolean } | null
}

/** El bar, para la vista previa: lo que tiene prendido y si Administración está en marcha. */
export type PreviewBar = { features: TenantFeatures; accounting: boolean }

const SLUG = 'bar'

export function previewRole(
  base: EditableBase,
  permissions: ReadonlyArray<Permission>,
  bar: PreviewBar,
): RolePreview {
  const person: PermissionViewer = { role: base, permissions }
  const buys = bar.accounting && permissions.includes('accounting_purchases')
  const viewer: NavViewer = {
    ...person,
    features: bar.features,
    isPlatformAdmin: false,
    accounting: buys
      ? { ...NO_ACCOUNTING, enabled: true, setUp: true, buyRead: true, buyWrite: true }
      : NO_ACCOUNTING,
  }
  const home = homePathFor(person, SLUG)
  const panel = resolveNavGroups(
    base,
    SLUG,
    bar.features,
    false,
    viewer.accounting,
    permissions,
  ).flatMap((group) =>
    group.items.map((item): PreviewEntry => {
      const tabs = item.section ? resolveSection(item.section, SLUG, viewer).tabs : []
      return {
        key: item.key,
        label: item.label,
        iconKey: item.iconKey,
        tabs: tabs.length > 1 ? tabs.map((tab) => tab.label) : [],
        home: item.href === home || tabs.some((tab) => tab.href === home),
      }
    }),
  )
  const usesSalon = livesInSalon(person) || seesSalonLink(person)
  const tabs = usesSalon
    ? visibleSalonTabs({
        viewer: person,
        features: bar.features,
        isPlatformAdmin: false,
        canBuy: buys,
        canOvertime: bar.accounting && permissions.includes('overtime'),
      })
    : []
  return {
    panel,
    salon: tabs.length > 0 ? { ...splitSalonTabs(tabs), home: livesInSalon(person) } : null,
  }
}

/** En una línea, quién es: lo que escribió el dueño o, si no, la descripción de siempre. */
export function roleDescription(role: Pick<TeamRole, 'description' | 'base' | 'builtin'>): string {
  if (role.description) return role.description
  return role.builtin
    ? ROLE_DESCRIPTIONS[role.base]
    : `Un rol del bar, parecido a ${ROLE_LABELS[role.base]}.`
}

/**
 * El resumen para mandar por WhatsApp: cada rol con lo que ve. Es lo que pidió Tomás para repartirlos («un pequeño resumen
 * de la parte de roles»: «el rol este ve todo esto, el rol este ve esto»).
 */
export function rolesAsText(
  barName: string,
  roles: ReadonlyArray<TeamRole>,
  features: TenantFeatures,
): string {
  const available = permissionsForFeatures(features)
  const blocks = roles.map((role) => {
    const lines = roleSummary(role.permissions, available)
    return [
      `*${role.name}*`,
      ...(lines.length > 0
        ? lines.map((line) => `• ${line.label}: ${line.detail}`)
        : ['• Todavía no ve nada']),
    ].join('\n')
  })
  return [
    `Qué ve cada rol en ${barName}`,
    ...blocks,
    `*${ROLE_LABELS.owner}*\n• Todo, y es quien arma el equipo y los roles`,
    'Se puede tener más de un rol: ve lo de todos.',
  ].join('\n\n')
}
