import 'server-only'
import { createClient } from '@/lib/supabase/server'
import type { TenantAccess } from '@/lib/tenant'
import { rolesOf } from '@/lib/tenant/team-roles'
import { listTeamMembers, listTeamRoles } from '@/lib/tenant/team-roles-queries'
import type { ViewAsTarget } from '@/lib/tenant/view-as'
import { isForRoles, sortTutorials } from './audience'
import { toTutorialSection } from './sections'
import type { Tutorial, TutorialSeen, TutorialsData, TutorialsManage, TutorialView } from './types'
import { parseVideoLink } from './youtube'

/**
 * Lecturas de Tutoriales, siempre con la sesión de quien mira: la base decide cuáles ve cada uno (`tutorials_select`) y
 * que cada uno vea solo lo que vio él (`tutorial_views_select`; un dueño, lo de todos).
 *
 * «Ver como» es la excepción: la sesión sigue siendo la del dueño, así que acá se repite la regla con el rol que se está
 * mirando, y se muestra como lo vería alguien que recién entra: sin nada visto y sin administrar.
 */

type TutorialDbRow = {
  id: string
  title: string
  description: string | null
  video_url: string
  section: string
  for_everyone: boolean
  role_ids: string[] | null
  position: number
  published: boolean
  created_at: string
}

type ViewDbRow = {
  tutorial_id: string
  user_id: string
  last_seen_at: string
  finished_at: string | null
}

const COLUMNS =
  'id, title, description, video_url, section, for_everyone, role_ids, position, published, created_at'

/** `null`: un link que ya no se entiende (no debería pasar: se guarda siempre escrito igual). Se saltea, no rompe la lista. */
function toTutorial(row: TutorialDbRow): Tutorial | null {
  const video = parseVideoLink(row.video_url)
  if (!video) return null
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    videoId: video.id,
    vertical: video.vertical,
    section: toTutorialSection(row.section),
    forEveryone: row.for_everyone,
    roleIds: row.role_ids ?? [],
    position: row.position,
    published: row.published,
    createdAt: row.created_at,
  }
}

async function listTutorials(tenantId: string): Promise<Tutorial[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tutorials')
    .select(COLUMNS)
    .eq('tenant_id', tenantId)
    .order('position', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) {
    console.error('[tutorials.list]', { tenantId, code: error.code })
    throw new Error('No pudimos cargar los tutoriales.')
  }
  return sortTutorials(
    ((data as TutorialDbRow[] | null) ?? [])
      .map(toTutorial)
      .filter((tutorial): tutorial is Tutorial => tutorial !== null),
  )
}

/** PostgREST corta en 1.000 filas: 40 videos por 30 personas ya lo pasan, y faltaría gente en «Lo vieron». */
const PAGE = 1000
const MAX_PAGES = 10

/** Quién abrió y quién terminó cada uno. Para un dueño, los de todo el equipo; para el resto, lo suyo. `null`: no se sabe. */
async function listViews(tenantId: string): Promise<TutorialView[] | null> {
  const supabase = await createClient()
  const views: TutorialView[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await supabase
      .from('tutorial_views')
      .select('tutorial_id, user_id, last_seen_at, finished_at')
      .eq('tenant_id', tenantId)
      .order('tutorial_id', { ascending: true })
      .order('user_id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) {
      // La pantalla sirve igual: los videos se ven, solo no se marca cuáles ya se vieron.
      console.error('[tutorials.views]', { tenantId, code: error.code })
      return null
    }
    const rows = (data as ViewDbRow[] | null) ?? []
    for (const row of rows) {
      views.push({
        tutorialId: row.tutorial_id,
        userId: row.user_id,
        openedAt: row.last_seen_at,
        finishedAt: row.finished_at,
      })
    }
    if (rows.length < PAGE) break
  }
  return views
}

/** Los roles del bar y la gente, para decir para quiénes es cada uno y quién falta. Sin la contadora: no los ve. */
async function loadManage(
  tenantId: string,
  views: TutorialView[] | null,
): Promise<TutorialsManage> {
  const [{ roles, ok: rolesOk }, { members, ok }] = await Promise.all([
    listTeamRoles(tenantId),
    listTeamMembers(tenantId),
  ])
  // Sin los roles, «Mozo y Encargado» se leería como «Solo dueños» y guardar desde ahí les sacaría el video: mejor reintentar.
  if (!rolesOk) throw new Error('No pudimos cargar los roles del bar.')
  return {
    roles: roles.map(({ id, name, color }) => ({ id, name, color })),
    people: members
      .filter((member) => member.role !== 'accountant')
      .map((member) => ({
        userId: member.userId,
        name: member.name,
        owner: member.role === 'owner',
        roleIds: member.role === 'owner' ? [] : rolesOf(member, roles).map((role) => role.id),
      })),
    views: views ?? [],
    viewsOk: ok && views !== null,
  }
}

function seenBy(views: TutorialView[] | null, userId: string): Record<string, TutorialSeen> {
  const seen: Record<string, TutorialSeen> = {}
  for (const view of views ?? []) {
    if (view.userId !== userId) continue
    seen[view.tutorialId] = { openedAt: view.openedAt, finishedAt: view.finishedAt }
  }
  return seen
}

/** El rol que se está mirando, como está guardado en el bar. `null`: ya no existe (ve solo los de todos). */
async function viewedRoleId(tenantId: string, target: ViewAsTarget): Promise<string | null> {
  const { roles } = await listTeamRoles(tenantId)
  const role =
    roles.find(({ id }) => id === target.key) ??
    roles.find(({ builtin, base }) => builtin && base === target.key)
  return role?.id ?? null
}

/** Todo lo de la pantalla para quien mira. `manage`: en el panel, un dueño además los administra. */
export async function loadTutorials(
  access: Pick<TenantAccess, 'tenant' | 'role' | 'viewAs' | 'user'>,
  opts: { manage?: boolean } = {},
): Promise<TutorialsData> {
  const tenantId = access.tenant.id

  if (access.viewAs) {
    const [tutorials, roleId] = await Promise.all([
      listTutorials(tenantId),
      viewedRoleId(tenantId, access.viewAs),
    ])
    return {
      tutorials: tutorials.filter((tutorial) => isForRoles(tutorial, roleId ? [roleId] : [])),
      seen: {},
      owner: false,
      manage: null,
    }
  }

  const owner = access.role === 'owner'
  const [tutorials, views] = await Promise.all([listTutorials(tenantId), listViews(tenantId)])
  const seen = seenBy(views, access.user.id)
  if (!owner || !opts.manage) {
    // Afuera de la pantalla donde se administran (el salón), los apagados no le sirven ni a un dueño.
    return { tutorials: tutorials.filter((t) => t.published), seen, owner, manage: null }
  }

  const manage = await loadManage(tenantId, views)
  const known = new Set(manage.roles.map((role) => role.id))
  return {
    // Un rol que se borró no cuenta: si era el único, hoy lo ven solo los dueños, y así tiene que decirlo.
    tutorials: tutorials.map((tutorial) => ({
      ...tutorial,
      roleIds: tutorial.roleIds.filter((id) => known.has(id)),
    })),
    seen,
    owner,
    manage,
  }
}
