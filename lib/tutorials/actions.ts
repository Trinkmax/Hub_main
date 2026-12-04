'use server'

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { listTeamRoles } from '@/lib/tenant/team-roles-queries'
import { lookupVideo } from './oembed'
import {
  TITLE_MAX,
  type TutorialFormInput,
  tutorialFormSchema,
  tutorialIdSchema,
  tutorialOrderSchema,
  videoLinkSchema,
} from './schemas'
import { canonicalVideoUrl, sameVideo } from './youtube'

/**
 * Lo que se escribe en Tutoriales. Los carga, ordena y borra un dueño (la política `tutorials_owner_write` dice lo mismo);
 * lo único que escribe el resto es «lo vi», y solo de los suyos (`mark_tutorial_seen`).
 */

export type TutorialActionResult =
  | { ok: true; id?: string }
  | { ok: false; message: string; field?: string }

type Failure = Extract<TutorialActionResult, { ok: false }>

const SESSION_GONE: Failure = { ok: false, message: 'Se cerró tu sesión. Volvé a entrar.' }
const OWNERS_ONLY: Failure = { ok: false, message: 'Los tutoriales los maneja un dueño del bar.' }
const GONE: Failure = {
  ok: false,
  message: 'Ese tutorial ya no está. Puede que lo haya borrado otro dueño.',
}
const NOT_SAVED: Failure = {
  ok: false,
  message: 'No se guardó. Revisá la conexión y probá de nuevo.',
}

/** Quien llama, si es del bar. `owner`: además tiene que ser dueño (y no estar mirando como otro rol). */
async function authorize(slug: string, owner: boolean): Promise<TenantAccess | Failure> {
  try {
    const access = await requireTenantAccess(slug)
    if (owner) requireRole(access.role, ['owner'])
    // La contadora entra solo a Administración.
    else if (access.role === 'accountant') return OWNERS_ONLY
    return access
  } catch (error) {
    if (error instanceof UnauthenticatedError) return SESSION_GONE
    if (error instanceof RoleRequiredError || error instanceof TenantNotFoundError) {
      return OWNERS_ONLY
    }
    throw error
  }
}

const isFailure = (value: TenantAccess | Failure): value is Failure => 'ok' in value

function revalidateTutorials(slug: string) {
  revalidatePath(`/${slug}/tutoriales`)
  revalidatePath(`/${slug}/salon/tutoriales`)
}

// ─── El video que se está cargando ───────────────────────────────────────────

export type VideoLookupResult =
  | {
      ok: true
      /** Cómo se llama en YouTube, para no escribirlo de nuevo. `null`: no se pudo saber. */
      title: string | null
      /** Algo que va a hacer que no se vea acá. No frena el alta: se arregla en YouTube. */
      warning: string | null
    }
  | { ok: false; message: string }

/** El nombre del video en YouTube y si se va a poder ver. Se llama al pegar el link. */
export async function lookupTutorialVideo(slug: string, link: string): Promise<VideoLookupResult> {
  const access = await authorize(slug, true)
  if (isFailure(access)) return { ok: false, message: access.message }
  const parsed = videoLinkSchema.safeParse(link)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Revisá el link.' }
  }
  const found = await lookupVideo(parsed.data)
  switch (found.status) {
    case 'ok':
      return { ok: true, title: shorten(found.title, TITLE_MAX), warning: null }
    case 'hidden':
      return {
        ok: true,
        title: null,
        warning:
          'YouTube no deja verlo acá. Si lo subiste como «Privado», cambialo a «No listado»: así lo ve solo quien tiene el link.',
      }
    case 'missing':
      return {
        ok: true,
        title: null,
        warning: 'YouTube no encuentra ese video. Fijate que el link esté entero.',
      }
    default:
      return { ok: true, title: null, warning: null }
  }
}

/** Corta en una palabra entera: un título de YouTube puede tener 100 letras. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

// ─── Cargar, cambiar y borrar ────────────────────────────────────────────────

/** `id` en null: uno nuevo, que va al final de su tema. */
export async function saveTutorial(
  slug: string,
  id: string | null,
  input: TutorialFormInput,
): Promise<TutorialActionResult> {
  const access = await authorize(slug, true)
  if (isFailure(access)) return access
  if (id !== null && !tutorialIdSchema.safeParse(id).success) return GONE
  const parsed = tutorialFormSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path[0]
    return {
      ok: false,
      message: issue?.message ?? 'Revisá lo que está marcado.',
      ...(typeof field === 'string' ? { field } : {}),
    }
  }
  const form = parsed.data
  const tenantId = access.tenant.id

  // Solo roles de este bar, y que sigan existiendo: pudieron borrar uno con el formulario abierto.
  let roleIds: string[] = []
  if (form.audience === 'roles') {
    const { roles, ok } = await listTeamRoles(tenantId)
    if (!ok) return NOT_SAVED
    const known = new Set(roles.map((role) => role.id))
    roleIds = [...new Set(form.roleIds)].filter((roleId) => known.has(roleId))
    if (roleIds.length === 0) {
      return {
        ok: false,
        field: 'roleIds',
        message: 'Ese rol ya no existe. Elegí otro, o «Todos».',
      }
    }
  }

  // El lugar: un tutorial nuevo, o uno que cambió de tema, va al final de los de ese tema.
  const current = id === null ? null : await currentPlace(tenantId, id)
  if (current === 'error') return NOT_SAVED
  if (id !== null && current === null) return GONE

  const supabase = await createClient()
  const values = {
    title: form.title,
    description: form.description,
    video_url: canonicalVideoUrl(form.link, current?.videoUrl),
    section: form.section,
    for_everyone: form.audience === 'everyone',
    role_ids: roleIds,
    published: form.published,
    updated_by: access.user.id,
  }
  const moves = current === null || current.section !== form.section
  const position = moves ? await lastPlace(tenantId, form.section) : null
  if (position === 'error') return NOT_SAVED

  const payload = { ...values, ...(position === null ? {} : { position: position + 1 }) }
  const { data, error } =
    id === null
      ? await supabase
          .from('tutorials')
          .insert({ ...payload, tenant_id: tenantId, created_by: access.user.id })
          .select('id')
          .single()
      : await supabase
          .from('tutorials')
          .update(payload)
          .eq('tenant_id', tenantId)
          .eq('id', id)
          .select('id')
          .maybeSingle()
  if (error) {
    console.error('[tutorials.save]', { tenantId, code: error.code })
    return NOT_SAVED
  }
  const savedId = (data as { id: string } | null)?.id
  if (!savedId) return GONE

  await logAudit({
    tenantId,
    userId: access.user.id,
    action: id === null ? 'tutorial.created' : 'tutorial.updated',
    entity: 'tutorial',
    entityId: savedId,
    payload: {
      title: form.title,
      section: form.section,
      audience: form.audience,
      role_ids: roleIds,
      published: form.published,
      ...(current && !sameVideo(current.videoUrl, values.video_url) ? { new_video: true } : {}),
    },
  })
  revalidateTutorials(slug)
  return { ok: true, id: savedId }
}

async function currentPlace(
  tenantId: string,
  id: string,
): Promise<{ section: string; videoUrl: string } | null | 'error'> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tutorials')
    .select('section, video_url')
    .eq('tenant_id', tenantId)
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[tutorials.current]', { tenantId, code: error.code })
    return 'error'
  }
  const row = data as { section: string; video_url: string } | null
  return row ? { section: row.section, videoUrl: row.video_url } : null
}

async function lastPlace(tenantId: string, section: string): Promise<number | 'error'> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tutorials')
    .select('position')
    .eq('tenant_id', tenantId)
    .eq('section', section)
    .order('position', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('[tutorials.lastPlace]', { tenantId, code: error.code })
    return 'error'
  }
  return (data as { position: number } | null)?.position ?? 0
}

/** Mostrarlo o dejarlo apagado (lo siguen viendo solo los dueños). */
export async function setTutorialPublished(
  slug: string,
  id: string,
  published: boolean,
): Promise<TutorialActionResult> {
  const access = await authorize(slug, true)
  if (isFailure(access)) return access
  if (!tutorialIdSchema.safeParse(id).success || typeof published !== 'boolean') return GONE
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tutorials')
    .update({ published, updated_by: access.user.id })
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .select('title')
    .maybeSingle()
  if (error) {
    console.error('[tutorials.publish]', { tenantId: access.tenant.id, code: error.code })
    return NOT_SAVED
  }
  if (!data) return GONE
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: published ? 'tutorial.published' : 'tutorial.unpublished',
    entity: 'tutorial',
    entityId: id,
    payload: { title: (data as { title: string }).title },
  })
  revalidateTutorials(slug)
  return { ok: true, id }
}

/** Sacarlo de la lista. El video sigue en YouTube. */
export async function deleteTutorial(slug: string, id: string): Promise<TutorialActionResult> {
  const access = await authorize(slug, true)
  if (isFailure(access)) return access
  if (!tutorialIdSchema.safeParse(id).success) return GONE
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('tutorials')
    .delete()
    .eq('tenant_id', access.tenant.id)
    .eq('id', id)
    .select('title, video_url')
    .maybeSingle()
  if (error) {
    console.error('[tutorials.delete]', { tenantId: access.tenant.id, code: error.code })
    return NOT_SAVED
  }
  if (!data) return GONE
  const gone = data as { title: string; video_url: string }
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'tutorial.deleted',
    entity: 'tutorial',
    entityId: id,
    // Con el link: si se borró sin querer, se vuelve a cargar.
    payload: { title: gone.title, video_url: gone.video_url },
  })
  revalidateTutorials(slug)
  return { ok: true, id }
}

/** El orden de los de un tema, de arriba para abajo. */
export async function reorderTutorials(
  slug: string,
  orderedIds: string[],
): Promise<TutorialActionResult> {
  const access = await authorize(slug, true)
  if (isFailure(access)) return access
  const parsed = tutorialOrderSchema.safeParse(orderedIds)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'No pudimos ordenar.' }
  }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('reorder_tutorials', {
    p_tenant_id: access.tenant.id,
    p_ordered_ids: parsed.data,
  })
  if (error) {
    console.error('[tutorials.reorder]', { tenantId: access.tenant.id, code: error.code })
    return { ok: false, message: 'No pudimos guardar el orden. Probá de nuevo.' }
  }
  if (Number(data ?? 0) > 0) {
    await logAudit({
      tenantId: access.tenant.id,
      userId: access.user.id,
      action: 'tutorial.reordered',
      entity: 'tutorial',
      payload: { order: parsed.data },
    })
    revalidateTutorials(slug)
  }
  return { ok: true }
}

// ─── «Lo vi» ─────────────────────────────────────────────────────────────────

/**
 * Anota que quien mira lo abrió o, con `finished`, que lo terminó. Mirando como otro rol no se anota nada: la sesión es la
 * del dueño y quedaría visto por él.
 */
export async function markTutorialSeen(
  slug: string,
  id: string,
  finished: boolean,
): Promise<TutorialActionResult> {
  const access = await authorize(slug, false)
  if (isFailure(access)) return access
  if (!tutorialIdSchema.safeParse(id).success || typeof finished !== 'boolean') return GONE
  if (access.viewAs) return { ok: true, id }
  const supabase = await createClient()
  const { error } = await supabase.rpc('mark_tutorial_seen', {
    p_tutorial_id: id,
    p_finished: finished,
  })
  if (error) {
    if (error.message.includes('tutorial_not_found')) return GONE
    console.error('[tutorials.seen]', { tenantId: access.tenant.id, code: error.code })
    return NOT_SAVED
  }
  // Abrirlo no cambia nada de lo que se ve; terminarlo, sí («Te faltan N», y la cuenta del dueño).
  if (finished) revalidateTutorials(slug)
  return { ok: true, id }
}
