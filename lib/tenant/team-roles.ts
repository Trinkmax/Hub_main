import {
  DEFAULT_PERMISSIONS,
  EDITABLE_BASES,
  type EditableBase,
  isEditableBase,
  PERMISSIONS,
  type Permission,
  readPermissions,
} from './permissions'
import { ROLE_COLORS, ROLE_LABELS } from './roles'
import type { TenantRole } from './types'

/**
 * Los roles de un bar (`tenant_roles`) y los de cada persona, para Equipo y Roles. Puro: lo usan el servidor, los
 * formularios y las pruebas.
 */
export type TeamRole = {
  id: string
  /** A quién se parece: dónde arranca y cómo lo trata el punto de venta. */
  base: EditableBase
  /** Encargado, Mozo, Cocina, Reservista o Contenido: no se borran ni se les cambia el nombre. */
  builtin: boolean
  name: string
  description: string | null
  color: string
  permissions: ReadonlyArray<Permission>
  /** Uno de fábrica al que el dueño le cambió algo (tiene «Volver a como viene»). */
  edited: boolean
  updatedAt: string | null
}

type Row = {
  id: string
  base: string
  is_builtin: boolean
  name: string
  description: string | null
  color: string | null
  permissions: string[] | null
  updated_at: string
}

/** Los colores para elegir en un rol propio: los del diseño, que se distinguen entre sí en una ficha chica. */
export const ROLE_PALETTE: ReadonlyArray<string> = [
  '#2f5d50',
  '#b4632b',
  '#3d6ea8',
  '#9a3f38',
  '#7a5aa6',
  '#4c8a57',
  '#a8842c',
  '#b0507a',
  '#4f7f8c',
  '#5f6b76',
]

export function toTeamRole(row: Row): TeamRole | null {
  if (!isEditableBase(row.base)) return null
  return {
    id: row.id,
    base: row.base,
    builtin: row.is_builtin,
    name: row.is_builtin ? ROLE_LABELS[row.base] : row.name,
    description: row.description,
    color: row.color ?? ROLE_COLORS[row.base],
    permissions: readPermissions(row.permissions, row.base),
    edited: row.is_builtin && row.permissions !== null,
    updatedAt: row.updated_at,
  }
}

/** Los de fábrica, para un bar del que no se pudieron leer. El id es el nombre del rol: no se pueden editar así. */
export function factoryRoles(): TeamRole[] {
  return EDITABLE_BASES.map((base) => ({
    id: base,
    base,
    builtin: true,
    name: ROLE_LABELS[base],
    description: null,
    color: ROLE_COLORS[base],
    permissions: DEFAULT_PERMISSIONS[base],
    edited: false,
    updatedAt: null,
  }))
}

/** Los roles de una persona: los suyos o, si no tiene una lista, el de fábrica de su rol. Dueño y contadora: ninguno. */
export function rolesOf(
  member: { role: TenantRole; roleIds: ReadonlyArray<string> | null },
  roles: ReadonlyArray<TeamRole>,
): TeamRole[] {
  if (member.roleIds && member.roleIds.length > 0) {
    const mine = new Set(member.roleIds)
    return roles.filter((role) => mine.has(role.id))
  }
  return roles.filter((role) => role.builtin && role.base === member.role)
}

/** Lo que puede con esos roles: la suma. */
export function sumPermissions(roles: ReadonlyArray<TeamRole>): Permission[] {
  const all = new Set(roles.flatMap((role) => role.permissions))
  return PERMISSIONS.filter((permission) => all.has(permission))
}

/** El orden en que pesan al juntar roles: quién es en el salón. El mismo que `set_member_roles`. */
const WEIGHT: ReadonlyArray<EditableBase> = ['cashier', 'waiter', 'host', 'kitchen', 'editor']

/** Quién es alguien con esos roles (`memberships.role`): el de más peso. */
export function mainBase(roles: ReadonlyArray<TeamRole>): EditableBase | null {
  return WEIGHT.find((base) => roles.some((role) => role.base === base)) ?? null
}

/** Lo que va a `memberships.role_ids`: uno solo de fábrica no lleva lista (es el rol de siempre). */
export function roleIdsToStore(roles: ReadonlyArray<TeamRole>): string[] | null {
  const only = roles.length === 1 ? roles[0] : undefined
  return only?.builtin ? null : roles.map((role) => role.id)
}

/** «Encargado», «Encargado y Contenido», «Encargado, Contenido y Puerta». */
export function joinRoleNames(names: ReadonlyArray<string>): string {
  if (names.length < 2) return names.join('')
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`
}
