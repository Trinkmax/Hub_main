import { isoDayInCordoba } from '@/lib/dates'
import type { LandingPageRow, LandingViewPoint } from '@/lib/landings/queries'
import { FEATURE_KEYS, FEATURE_REGISTRY, type TenantFeatures } from '@/lib/platform/features'
import type { PublicLinkPage, PublicLinkRow } from '@/lib/public-links/queries'
import type { ReviewSettings } from '@/lib/reviews/queries'
import type { SegmentEditorData } from '@/lib/salon/segment-queries'
import { CONFIGURABLE_SEGMENT_KEYS } from '@/lib/salon/segments'
import { SEGMENT_LABELS } from '@/lib/salon/segments-copy'
import { permissionsForFeatures, roleSummary } from '@/lib/tenant/permissions'
import { roleLabel } from '@/lib/tenant/roles'
import { joinRoleNames, rolesOf, type TeamRole } from '@/lib/tenant/team-roles'
import type { TeamMember } from '@/lib/tenant/team-roles-queries'
import type { WelcomeRewardConfigWithReward } from '@/lib/welcome-reward/queries'
import { compact, shortText } from '../read/common'
import { capped, dayText, type TexBranch } from '../types'

/**
 * Lo que Tex lee de la configuración y del marketing del bar, puro. Sin secretos ni contactos: del
 * WhatsApp de feedback se dice si está cargado, no cuál es; del equipo, el nombre y el rol, nunca el
 * mail. Lo prueba `tex-negocio.test.ts`.
 */

const DOW_NAMES = [
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
  'domingo',
] as const
const OVERRIDES_MAX = 15

// ─── Configuración ───────────────────────────────────────────────────────────

export function barData(input: {
  name: string
  timezone: string
  currency: string
  features: TenantFeatures
  cartaUrl: string
}) {
  return compact({
    nombre: input.name,
    zona_horaria: input.timezone,
    moneda: input.currency,
    carta_publica: input.cartaUrl,
    funciones_prendidas: FEATURE_KEYS.filter((key) => input.features[key]).map(
      (key) => FEATURE_REGISTRY[key].label,
    ),
  })
}

export function appearanceData(input: { logoUrl: string | null; brandAccent: string | null }) {
  return {
    logo: input.logoUrl ? 'Cargado' : 'Sin cargar: se muestra el nombre',
    color_de_marca: input.brandAccent ?? 'El de siempre',
  }
}

export function welcomeData(config: WelcomeRewardConfigWithReward) {
  return compact({
    regalo: config.enabled ? 'Activo' : 'Apagado',
    recompensa: config.reward?.name ?? null,
    titulo: config.headline,
    texto: config.subtext,
    puntos_de_regalo: config.bonus_points || null,
  })
}

export function reviewSettingsData(settings: ReviewSettings) {
  return {
    enlace_de_google: settings.googleMapsReviewUrl ?? 'Sin cargar',
    whatsapp_de_feedback: settings.feedbackWhatsappPhone ? 'Cargado' : 'Sin cargar',
    derivar_solo_5_estrellas: settings.reviewGatingEnabled,
    puntos_por_opinar: settings.reviewRewardPoints,
  }
}

/**
 * El salón es el de la sucursal principal (la única con plantas); de las otras, cuánta gente entra. Sus cupos por servicio
 * no se mezclan: los da ver_cupo.
 */
export function salonData(input: {
  totalSeats: number | null
  zones: { planta_alta: number; planta_baja: number }
  editor: SegmentEditorData
  branches?: ReadonlyArray<Pick<TexBranch, 'name' | 'isDefault' | 'seatCapacity'>>
}) {
  const several = input.branches && input.branches.length > 1 ? input.branches : []
  const others = several.filter((branch) => !branch.isDefault)
  const { editor } = input
  const weekly = CONFIGURABLE_SEGMENT_KEYS.flatMap((segment) => {
    const cells = editor.weekly.filter((cell) => cell.segment === segment)
    const setting = editor.settings.find((row) => row.segment === segment)
    if (cells.length === 0 && !setting) return []
    return [
      compact({
        servicio: SEGMENT_LABELS[segment],
        hora_sugerida: setting?.default_time ?? null,
        cupo_por_dia: Object.fromEntries(
          cells
            .sort((a, b) => a.iso_dow - b.iso_dow)
            .map((cell) => [DOW_NAMES[cell.iso_dow - 1] ?? cell.iso_dow, cell.capacity]),
        ),
      }),
    ]
  })
  const special = capped(
    editor.overrides.map((row) =>
      compact({
        fecha: dayText(row.override_date),
        servicio: SEGMENT_LABELS[row.segment],
        cupo: row.capacity,
        motivo: shortText(row.reason, 60),
      }),
    ),
    OVERRIDES_MAX,
  )
  return compact({
    sucursal: several.find((branch) => branch.isDefault)?.name ?? null,
    capacidad_total: input.totalSeats,
    planta_alta: input.zones.planta_alta,
    planta_baja: input.zones.planta_baja,
    cupo_general_por_servicio: editor.fallbackTotal,
    cupo_por_servicio: weekly.length > 0 ? weekly : null,
    cupos_especiales: special.filas.length > 0 ? special : null,
    otras_sucursales:
      others.length > 0
        ? others.map((branch) => ({
            sucursal: branch.name,
            capacidad_total: branch.seatCapacity ?? 'Sin cargar',
          }))
        : null,
  })
}

/**
 * Quién está, con qué roles y qué ve cada rol en este bar (los edita el dueño: docs/features/roles-y-permisos.md). El mail
 * no: viaja a la API de un tercero y acá no hace falta.
 */
export function teamData(input: {
  members: ReadonlyArray<Pick<TeamMember, 'fullName' | 'role' | 'roleIds'>>
  roles: ReadonlyArray<TeamRole>
  features: TenantFeatures
}) {
  const available = permissionsForFeatures(input.features)
  return {
    cuantos: input.members.length,
    filas: input.members.map((member) => ({
      nombre: member.fullName?.trim() || 'Sin nombre cargado',
      rol:
        member.role === 'owner' || member.role === 'accountant'
          ? roleLabel(member.role)
          : joinRoleNames(rolesOf(member, input.roles).map((role) => role.name)),
    })),
    que_ve_cada_rol: [
      ...input.roles.map((role) => ({
        rol: role.name,
        ve:
          roleSummary(role.permissions, available)
            .map((line) => `${line.label}: ${line.detail}`)
            .join('. ') || 'Todavía nada',
      })),
      { rol: roleLabel('owner'), ve: 'Todo. Administración se le da aparte a cada socio.' },
      { rol: roleLabel('accountant'), ve: 'Solo Administración, para mirar.' },
    ],
  }
}

// ─── Marketing ───────────────────────────────────────────────────────────────

const when = (iso: string | null) => dayText(isoDayInCordoba(iso))

export function landingRow(page: LandingPageRow, base: string) {
  return compact({
    id: page.id,
    titulo: page.title,
    link: `${base}/${page.slug}`,
    publicada: page.published,
    visitas: page.views,
    ultima_visita: when(page.lastViewedAt),
    publicada_el: when(page.publishedAt),
    editada_el: when(page.updatedAt),
  })
}

export function landingsData(pages: readonly LandingPageRow[], base: string) {
  return {
    cuantas: pages.length,
    publicadas: pages.filter((page) => page.published).length,
    ...capped(
      pages.map((page) => landingRow(page, base)),
      40,
    ),
  }
}

/** Una página, con sus visitas de los últimos días. Nunca su HTML: es largo y no se edita desde acá. */
export function landingDetail(
  page: LandingPageRow,
  base: string,
  series: readonly LandingViewPoint[],
) {
  const days = series.filter((point) => point.views > 0)
  return {
    ...landingRow(page, base),
    visitas_ultimos_dias: series.reduce((total, point) => total + point.views, 0),
    por_dia: days.map((point) => ({ fecha: dayText(point.day), visitas: point.views })),
  }
}

export function publicLinksData(
  page: PublicLinkPage,
  links: readonly PublicLinkRow[],
  publicUrl: string,
) {
  return compact({
    link: publicUrl,
    pagina_prendida: page.active,
    titulo: page.headline,
    bio: page.bio,
    botones: links.map((link) =>
      compact({
        id: link.id,
        texto: link.label,
        a_donde: link.url,
        descripcion: link.description,
        destacado: link.highlight ? true : null,
        apagado: link.active ? null : true,
      }),
    ),
  })
}

// ─── Lo que se prepara ───────────────────────────────────────────────────────

/** Lo que recibe `updateWelcomeRewardConfig`, ya validado con su esquema. */
export type WelcomeForm = {
  enabled: boolean
  reward_id: string | null
  headline: string
  subtext: string
  bonus_points: number
}

/** El mismo FormData que arma `welcome-reward-form.tsx`. */
export function welcomeFormData(values: WelcomeForm): FormData {
  const form = new FormData()
  form.set('enabled', values.enabled ? 'true' : 'false')
  form.set('reward_id', values.reward_id ?? '')
  form.set('headline', values.headline)
  form.set('subtext', values.subtext)
  form.set('bonus_points', String(values.bonus_points))
  return form
}
