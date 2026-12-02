'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { roleMustChoosePassword } from '@/lib/auth/first-password'
import { markMustChangePassword } from '@/lib/auth/first-password-server'
import { forgetPinsOf } from '@/lib/auth/pin-server'
import { emailSchema, passwordSchema } from '@/lib/auth/schemas'
import { sendEmail } from '@/lib/email/send'
import { renderCredentialsEmail } from '@/lib/email/templates/credentials'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import {
  canManageAccountant,
  canManagePurchasesAccess,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import { joinRoleNames, mainBase, roleIdsToStore, sumPermissions } from '@/lib/tenant/team-roles'
import { listTeamRoles } from '@/lib/tenant/team-roles-queries'
import type { TenantRole } from '@/lib/tenant/types'

const idSchema = z.object({ id: z.string().uuid() })
/** Lo que se elige para una persona: «owner» o «accountant» solos, o uno o varios roles del bar (sus ids). */
const pickedRolesSchema = z
  .array(z.string().trim().min(1).max(64))
  .min(1, 'Elegí al menos un rol.')
  .max(6, 'Hasta 6 roles por persona.')
const createMemberSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  role: pickedRolesSchema,
  full_name: z
    .string()
    .trim()
    .max(80)
    .optional()
    .or(z.literal('').transform(() => undefined)),
})

export type CreateMemberState =
  | {
      ok: true
      created: 'new' | 'existing'
      email: string
      /** Con qué quedó, para leer: «Encargado y Contenido». */
      roleLabel: string
      emailSent?: boolean
    }
  | { ok: false; message: string; field?: 'email' | 'password' | 'role' | 'full_name' }

export type ActionState = { ok: true; message?: string } | { ok: false; message: string }

// Guardias de Administración (spec B.5.4). La base tiene sus triggers
// (accountant_requires_acc_admin, protected_accounting_member), pero el cliente
// de servicio (alta con contraseña, cambio de contraseña) los saltea: por eso
// se chequea acá ANTES de tocar nada con él.
const ACCOUNTANT_ADMIN_ONLY =
  'Solo quien administra los accesos de Administración puede sumar o cambiar a la contadora.'
const PROTECTED_MEMBER =
  'Esta persona tiene acceso a Administración: solo quien administra los accesos puede cambiarle el rol o sacarla del equipo.'
const PROTECTED_PASSWORD =
  'Esta persona tiene acceso a Administración: solo quien administra los accesos puede cambiarle la contraseña.'
const USED_ELSEWHERE =
  'Esa cuenta también se usa fuera de este bar: la contraseña la cambia esa persona, desde «¿Olvidaste tu contraseña?».'
// Un rol con «Compras y pagos» entra a esa parte de Administración: con el módulo prendido, darlo o sacarlo es dar o
// quitar ese acceso (la base lo exige con `encargado_requires_acc_admin`).
const PURCHASES_ADMIN_ONLY =
  'Ese rol entra a Compras y pagos de Administración: solo quien administra los accesos puede darlo o sacarlo.'
const LAST_OWNER = 'No podés dejar al bar sin dueños.'

/** Errores de los triggers de gobierno de Administración → texto para el dueño. */
function accountingGuardMessage(error: { message?: string } | null): string | null {
  const message = error?.message ?? ''
  if (message.includes('accountant_requires_acc_admin')) return ACCOUNTANT_ADMIN_ONLY
  if (message.includes('encargado_requires_acc_admin')) return PURCHASES_ADMIN_ONLY
  if (message.includes('last_owner')) return LAST_OWNER
  if (message.includes('role_not_found'))
    return 'Alguno de esos roles ya no existe. Recargá la página.'
  if (message.includes('member_not_found')) {
    return 'Esa persona ya no está en el equipo. Recargá la página.'
  }
  if (message.includes('protected_accounting_member')) return PROTECTED_MEMBER
  return null
}

async function authorizeOwner(slug: string): Promise<TenantAccess | null> {
  try {
    const access = await requireTenantAccess(slug)
    requireRole(access.role, ['owner'])
    return access
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

type PickedRoles = {
  /** Quién es (`memberships.role`): el de más peso. */
  role: TenantRole
  /** Los ids elegidos (vacío en «Dueño»). */
  ids: string[]
  /** Lo que va a `memberships.role_ids`. */
  roleIds: string[] | null
  names: string[]
  label: string
  /** Alguno entra a Compras y pagos de Administración. */
  purchases: boolean
}

/** Lo que se eligió en el formulario → los roles de este bar. `null`: alguno no es de acá o se borró. */
async function resolveRoles(
  tenantId: string,
  asked: ReadonlyArray<string>,
): Promise<PickedRoles | null> {
  // Dueño y Contabilidad no se combinan con nada: uno ve todo y la otra, solo Administración.
  const alone = asked.find((item) => item === 'owner' || item === 'accountant')
  if (alone === 'owner' || alone === 'accountant') {
    const label = ROLE_LABELS[alone]
    return asked.length === 1
      ? { role: alone, ids: [], roleIds: null, names: [label], label, purchases: false }
      : null
  }
  const wanted = new Set(asked)
  const { roles } = await listTeamRoles(tenantId)
  const picked = roles.filter((role) => wanted.has(role.id))
  const role = mainBase(picked)
  if (!role || picked.length !== wanted.size) return null
  const names = picked.map((item) => item.name)
  return {
    role,
    ids: picked.map((item) => item.id),
    roleIds: roleIdsToStore(picked),
    names,
    label: joinRoleNames(names),
    purchases: sumPermissions(picked).includes('accounting_purchases'),
  }
}

// ──────────────────────────────────────────────────────────
// Crear miembro con contraseña directa
//   - Si el email ya tiene cuenta: reusa y solo crea la membership
//     (no le toca la contraseña existente).
//   - Si no existe: crea cuenta confirmada y agrega membership.
// ──────────────────────────────────────────────────────────
export async function createMemberWithPassword(
  slug: string,
  _prev: CreateMemberState | { ok: false; message: '' } | null,
  formData: FormData,
): Promise<CreateMemberState> {
  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'No tenés permiso.' }
  const tenant = access.tenant

  const parsed = createMemberSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
    role: formData.getAll('role'),
    full_name: formData.get('full_name'),
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path[0] as CreateMemberState extends { field?: infer F } ? F : never
    return { ok: false, message: issue?.message ?? 'Datos inválidos', field }
  }

  const picked = await resolveRoles(tenant.id, parsed.data.role)
  if (!picked) {
    return { ok: false, field: 'role', message: 'Ese rol ya no existe. Recargá la página.' }
  }
  // La contadora y un rol con «Compras y pagos» solo los da quien administra los accesos: el alta usa el cliente de
  // servicio, que los disparadores de la base no frenan (B.5.4).
  if (picked.role === 'accountant' && !canManageAccountant(access.accounting)) {
    return { ok: false, field: 'role', message: ACCOUNTANT_ADMIN_ONLY }
  }
  if (picked.purchases && !canManagePurchasesAccess(access.accounting)) {
    return { ok: false, field: 'role', message: PURCHASES_ADMIN_ONLY }
  }

  const service = createServiceClient()

  // 1. Buscar usuario por email (security definer).
  const { data: existingId, error: findErr } = await service.rpc('find_user_id_by_email', {
    p_email: parsed.data.email,
  })
  if (findErr) {
    console.error('[equipo.create] find_user_id_by_email', findErr)
    return { ok: false, message: 'No pudimos verificar el email. Probá de nuevo.' }
  }

  let userId: string
  let createdNew = false

  if (existingId) {
    userId = existingId
  } else {
    // 2a. Crear el usuario con email confirmado y password.
    const { data: created, error: createErr } = await service.auth.admin.createUser({
      email: parsed.data.email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: parsed.data.full_name ? { full_name: parsed.data.full_name } : {},
    })
    if (createErr || !created.user) {
      const msg = createErr?.message ?? ''
      if (/already.*registered|exists/i.test(msg)) {
        // Carrera: alguien lo creó entre el find y el createUser.
        const { data: refoundId } = await service.rpc('find_user_id_by_email', {
          p_email: parsed.data.email,
        })
        if (!refoundId) {
          return { ok: false, message: 'El email ya estaba en uso.', field: 'email' }
        }
        userId = refoundId
      } else {
        console.error('[equipo.create] admin.createUser', createErr)
        return { ok: false, message: 'No pudimos crear la cuenta. Probá de nuevo.' }
      }
    } else {
      userId = created.user.id
      createdNew = true
    }
  }

  // 3. Insertar membership. Nunca upsert: si la persona ya es parte del equipo
  //    no se le pisa el rol en silencio (y con el cliente de servicio ningún
  //    trigger frenaría bajar de rol a quien tiene acceso a Administración).
  const { error: memErr } = await service.from('memberships').insert({
    tenant_id: tenant.id,
    user_id: userId,
    role: picked.role,
    role_ids: picked.roleIds,
  })
  if (memErr?.code === '23505') {
    return {
      ok: false,
      field: 'email',
      message: 'Esa persona ya es parte del equipo. Cambiale el rol desde la lista.',
    }
  }
  if (memErr) {
    console.error('[equipo.create] memberships insert', memErr.code, memErr.message)
    return { ok: false, message: 'No pudimos asignar el rol al miembro.' }
  }

  // La contraseña que le pone el dueño es para arrancar: al entrar tiene que elegir la suya. (La cuenta
  // de la cocina no: es de una pantalla, no de una persona.) Si la persona ya tenía cuenta, no se le
  // tocó la contraseña y tampoco se la marca.
  let mustChoose = false
  if (createdNew && roleMustChoosePassword(picked.role)) {
    mustChoose = await markMustChangePassword(userId)
  }

  // 4. Mandar credenciales por email solo si la cuenta es nueva. Si ya existía
  //    no pisamos su contraseña, así que no tiene sentido mandarle credenciales.
  let emailSent = false
  if (createdNew) {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
    const { subject, html, text } = await renderCredentialsEmail({
      tenantName: tenant.name,
      fullName: parsed.data.full_name ?? null,
      email: parsed.data.email,
      password: parsed.data.password,
      roleLabel: picked.label,
      loginUrl: `${appUrl}/login`,
    })
    const emailResult = await sendEmail({
      to: parsed.data.email,
      subject,
      html,
      text,
      tag: 'team_credentials',
    })
    emailSent = emailResult.ok
    if (!emailResult.ok) {
      console.warn('[equipo.create] email no enviado:', emailResult.reason, emailResult.error)
    }
  }

  await logAudit({
    tenantId: tenant.id,
    userId: access.user.id,
    action: createdNew ? 'membership.created_with_password' : 'membership.granted_existing_user',
    entity: 'membership',
    payload: {
      target_user_id: userId,
      role: picked.role,
      roles: picked.names,
      email_sent: emailSent,
      must_change_password: mustChoose,
    },
  })

  revalidatePath(`/${slug}/configuracion/equipo`)
  return {
    ok: true,
    created: createdNew ? 'new' : 'existing',
    email: parsed.data.email,
    roleLabel: picked.label,
    emailSent,
  }
}

// ──────────────────────────────────────────────────────────
// Los roles de una persona: «Dueño», o uno o varios del bar (la Encargada que además hace Contenido)
//   - Con varios, puede lo de todos. Lo valida y lo audita la base (set_member_roles).
// ──────────────────────────────────────────────────────────
export async function setMemberRoles(
  slug: string,
  membershipId: string,
  roles: string[],
): Promise<ActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'No tenés permiso.' }
  const tenant = access.tenant

  const id = idSchema.safeParse({ id: membershipId })
  const asked = pickedRolesSchema.safeParse(roles)
  if (!id.success) return { ok: false, message: 'Datos inválidos.' }
  if (!asked.success) {
    return { ok: false, message: asked.error.issues[0]?.message ?? 'Datos inválidos.' }
  }
  const picked = await resolveRoles(tenant.id, asked.data)
  if (!picked) return { ok: false, message: 'Ese rol ya no existe. Recargá la página.' }

  const supabase = await createClient()
  const { data: target } = await supabase
    .from('memberships')
    .select('user_id, role')
    .eq('id', id.data.id)
    .eq('tenant_id', tenant.id)
    .maybeSingle()
  if (!target) return { ok: false, message: 'Esa persona ya no está en el equipo.' }

  // La contadora es gobierno de los accesos (B.5.3): pasar a alguien a ese rol pide el módulo prendido y administrar;
  // sacarla, administrar. El resto de las reglas (quién da «Compras y pagos», no quedarse sin dueños, quién tiene
  // acceso por persona) las pone la base y se traducen abajo.
  if (picked.role === 'accountant' && !canManageAccountant(access.accounting)) {
    return { ok: false, message: ACCOUNTANT_ADMIN_ONLY }
  }
  if (target.role === 'accountant' && !access.accounting.admin) {
    return { ok: false, message: ACCOUNTANT_ADMIN_ONLY }
  }
  if (target.role === 'owner' && picked.role === 'accountant') {
    const { count } = await supabase
      .from('memberships')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenant.id)
      .eq('role', 'owner')
    if ((count ?? 0) <= 1) return { ok: false, message: LAST_OWNER }
  }

  const { error } =
    picked.ids.length === 0
      ? await supabase
          .from('memberships')
          .update({ role: picked.role })
          .eq('id', id.data.id)
          .eq('tenant_id', tenant.id)
      : await supabase.rpc('set_member_roles', {
          p_tenant_id: tenant.id,
          p_user_id: target.user_id,
          p_role_ids: picked.ids,
        })
  if (error) {
    const guard = accountingGuardMessage(error)
    if (guard) return { ok: false, message: guard }
    console.error('[equipo.setMemberRoles]', error.code, error.message)
    return { ok: false, message: 'No pudimos cambiar el rol. Probá de nuevo.' }
  }

  // Los demás los audita la base; pasar a dueño o a Contabilidad va por el camino de siempre.
  if (picked.ids.length === 0) {
    await logAudit({
      tenantId: tenant.id,
      userId: access.user.id,
      action: 'membership.role_updated',
      entity: 'membership',
      entityId: id.data.id,
      payload: { role: picked.role, target_user_id: target.user_id },
    })
  }

  revalidatePath(`/${slug}/configuracion`, 'layout')
  return { ok: true, message: picked.label }
}

// ──────────────────────────────────────────────────────────
// Remover miembro del bar (solo borra membership, no borra la cuenta auth)
// ──────────────────────────────────────────────────────────
export async function removeMember(slug: string, membershipId: string): Promise<ActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'No tenés permiso.' }
  const tenant = access.tenant

  const parsed = idSchema.safeParse({ id: membershipId })
  if (!parsed.success) return { ok: false, message: 'Inválido.' }

  const supabase = await createClient()

  const { data: target } = await supabase
    .from('memberships')
    .select('user_id, role')
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)
    .maybeSingle()

  if (!target) return { ok: false, message: 'No existe.' }
  if (target.user_id === access.user.id) {
    return { ok: false, message: 'No te podés remover a vos mismo.' }
  }
  if (target.role === 'owner') {
    const { count } = await supabase
      .from('memberships')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenant.id)
      .eq('role', 'owner')
    if ((count ?? 0) <= 1) {
      return { ok: false, message: LAST_OWNER }
    }
  }

  const { error } = await supabase
    .from('memberships')
    .delete()
    .eq('id', parsed.data.id)
    .eq('tenant_id', tenant.id)

  if (error) {
    const guard = accountingGuardMessage(error)
    if (guard) return { ok: false, message: guard }
    return { ok: false, message: 'No pudimos remover.' }
  }

  await logAudit({
    tenantId: tenant.id,
    userId: access.user.id,
    action: 'membership.removed',
    entity: 'membership',
    entityId: parsed.data.id,
    payload: { target_user_id: target.user_id },
  })

  revalidatePath(`/${slug}/configuracion/equipo`)
  return { ok: true }
}

/**
 * ¿Esa cuenta se usa fuera de este bar? La cuenta es de la persona, no del bar: ponerle otra contraseña es poder entrar a todo
 * lo suyo. Y a un equipo se lo puede sumar con solo saber su mail: alcanzaba con abrir un bar propio, sumar a alguien de otro
 * y «cambiarle» la contraseña para entrar como esa persona. `null` = no se pudo saber.
 */
async function usedElsewhere(userId: string, tenantId: string): Promise<boolean | null> {
  const service = createServiceClient()
  const [others, account] = await Promise.all([
    service
      .from('memberships')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .neq('tenant_id', tenantId),
    service.auth.admin.getUserById(userId),
  ])
  if (others.error || account.error) return null
  if ((others.count ?? 0) > 0) return true
  const email = account.data.user?.email
  if (!email) return false
  const { data: admin, error } = await service
    .from('platform_admins')
    .select('id')
    .eq('email', email)
    .maybeSingle()
  if (error) return null
  return admin !== null
}

// ──────────────────────────────────────────────────────────
// Resetear contraseña de un miembro (genera link efímero)
//   El owner lo copia y se lo pasa al miembro por WhatsApp / SMS.
// ──────────────────────────────────────────────────────────
export async function setMemberPassword(
  slug: string,
  membershipId: string,
  newPassword: string,
): Promise<ActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'No tenés permiso.' }
  const tenant = access.tenant

  const parsedId = idSchema.safeParse({ id: membershipId })
  if (!parsedId.success) return { ok: false, message: 'Inválido.' }
  const parsedPwd = passwordSchema.safeParse(newPassword)
  if (!parsedPwd.success) {
    return { ok: false, message: parsedPwd.error.issues[0]?.message ?? 'Contraseña inválida' }
  }

  const supabase = await createClient()
  const { data: target } = await supabase
    .from('memberships')
    .select('user_id, role')
    .eq('id', parsedId.data.id)
    .eq('tenant_id', tenant.id)
    .maybeSingle()
  if (!target) return { ok: false, message: 'No existe.' }

  // Cambiarle la contraseña a alguien es poder entrar como esa persona: a quien
  // tiene acceso a Administración (o es la contadora) solo se la cambia un
  // administrador. Se pregunta con el cliente DEL USUARIO (la función exige que
  // quien llama sea dueño del bar) y, si no se puede saber, no se cambia.
  const { data: isProtected, error: protectedErr } = await supabase.rpc('acc_member_is_protected', {
    p_tenant_id: tenant.id,
    p_user_id: target.user_id,
  })
  if (protectedErr) {
    console.error('[equipo.setPassword] acc_member_is_protected', protectedErr.code)
    return { ok: false, message: 'No pudimos verificar los permisos. Probá de nuevo.' }
  }
  if (isProtected === true && !access.accounting.admin && target.user_id !== access.user.id) {
    return { ok: false, message: PROTECTED_PASSWORD }
  }
  if (target.user_id !== access.user.id && !access.isPlatformAdmin) {
    const elsewhere = await usedElsewhere(target.user_id, tenant.id)
    if (elsewhere === null) {
      return { ok: false, message: 'No pudimos verificar los permisos. Probá de nuevo.' }
    }
    if (elsewhere) return { ok: false, message: USED_ELSEWHERE }
  }

  const service = createServiceClient()
  const { error } = await service.auth.admin.updateUserById(target.user_id, {
    password: parsedPwd.data,
  })
  if (error) {
    console.error('[equipo.setPassword]', error.code ?? error.status, error.message)
    return { ok: false, message: 'No pudimos actualizar la contraseña.' }
  }

  // Con otra contraseña, los PIN que tenía en sus equipos dejan de valer.
  await forgetPinsOf(target.user_id)

  // La contraseña que le pone otra persona es para arrancar: al entrar tiene que elegir la suya. No
  // vale para la propia (el dueño que se cambia la suya ya la eligió) ni para la cuenta de la cocina.
  const mustChoose =
    target.user_id !== access.user.id && roleMustChoosePassword(target.role)
      ? await markMustChangePassword(target.user_id)
      : false

  await logAudit({
    tenantId: tenant.id,
    userId: access.user.id,
    action: 'membership.password_reset',
    entity: 'membership',
    entityId: parsedId.data.id,
    payload: { target_user_id: target.user_id, must_change_password: mustChoose },
  })

  revalidatePath(`/${slug}/configuracion/equipo`)
  return {
    ok: true,
    message: mustChoose
      ? 'Contraseña actualizada. Cuando entre, va a tener que elegir la suya.'
      : 'Contraseña actualizada.',
  }
}

// ──────────────────────────────────────────────────────────
// Sucursales de una persona (docs/features/sucursales.md)
//   - Solo un dueño. A otro dueño o a la contadora no se le asigna: ven todas.
//   - Vacío = solo la principal. Lo valida y lo audita la base (set_membership_branches).
// ──────────────────────────────────────────────────────────

const branchAssignment = z.object({
  userId: z.uuid(),
  branchIds: z.array(z.uuid()).max(50),
})

export async function setMemberBranches(
  slug: string,
  userId: string,
  branchIds: string[],
): Promise<ActionState> {
  const parsed = branchAssignment.safeParse({ userId, branchIds })
  if (!parsed.success) return { ok: false, message: 'Faltan datos o hay alguno mal.' }

  const access = await authorizeOwner(slug)
  if (!access) return { ok: false, message: 'Solo un dueño puede cambiar dónde trabaja cada uno.' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('set_membership_branches', {
    p_tenant_id: access.tenant.id,
    p_user_id: parsed.data.userId,
    p_branch_ids: parsed.data.branchIds,
  })
  if (error) {
    const message = error.message ?? ''
    if (message.includes('role_sees_all')) {
      return {
        ok: false,
        message: 'Un dueño o la contadora ven todas las sucursales: no se les asigna.',
      }
    }
    if (message.includes('member_not_found')) {
      return { ok: false, message: 'Esa persona ya no está en el equipo. Recargá la página.' }
    }
    if (message.includes('branch_not_found')) {
      return { ok: false, message: 'Alguna de esas sucursales está apagada o ya no existe.' }
    }
    console.error('[equipo.setMemberBranches]', error.code, error.message)
    return { ok: false, message: 'No pudimos guardar las sucursales. Probá de nuevo.' }
  }

  revalidatePath(`/${slug}/configuracion/equipo`)
  return { ok: true, message: 'Sucursales actualizadas.' }
}
