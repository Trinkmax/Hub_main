import { describe, expect, it } from 'vitest'
import {
  previewRole,
  roleDescription,
  rolesAsText,
} from '@/app/(manager)/[tenantSlug]/configuracion/roles/_lib/preview'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import { DEFAULT_PERMISSIONS, PERMISSIONS } from '@/lib/tenant/permissions'
import { ROLE_COLORS } from '@/lib/tenant/roles'
import {
  factoryRoles,
  joinRoleNames,
  mainBase,
  ROLE_PALETTE,
  roleIdsToStore,
  rolesOf,
  sumPermissions,
  type TeamRole,
  toTeamRole,
} from '@/lib/tenant/team-roles'

/** Los roles de un bar y los de cada persona (Equipo y Roles). */

type Row = Parameters<typeof toTeamRole>[0]
const row: Row = {
  id: 'r-encargado',
  base: 'cashier',
  is_builtin: true,
  name: 'Encargado',
  description: null,
  color: null,
  permissions: null,
  updated_at: '2026-12-02T22:00:00.123456+00:00',
}
const role = (patch: Partial<Row>): TeamRole => {
  const out = toTeamRole({ ...row, ...patch })
  if (!out) throw new Error('rol inválido')
  return out
}
const ENCARGADO = role({})
const CONTENIDO = role({ id: 'r-contenido', base: 'editor', name: 'Contenido' })
const MOZO = role({ id: 'r-mozo', base: 'waiter', name: 'Mozo' })
const BARRA = role({
  id: 'r-barra',
  base: 'kitchen',
  is_builtin: false,
  name: 'Barra',
  color: '#a8842c',
  permissions: ['kitchen', 'floor'],
})
const ROLES = [ENCARGADO, MOZO, CONTENIDO, BARRA]

describe('toTeamRole', () => {
  it('uno de fábrica sin tocar trae lo suyo y su color; editado, lo que se guardó', () => {
    expect(ENCARGADO.permissions).toEqual(DEFAULT_PERMISSIONS.cashier)
    expect(ENCARGADO.color).toBe(ROLE_COLORS.cashier)
    expect(ENCARGADO.edited).toBe(false)
    const edited = role({ permissions: ['floor', 'cash'] })
    expect(edited.permissions).toEqual(['floor', 'cash'])
    expect(edited.edited).toBe(true)
  })

  it('el nombre de los de fábrica es el de la app, no el que haya en la base', () => {
    expect(role({ name: 'Cajero' }).name).toBe('Encargado')
    expect(BARRA.name).toBe('Barra')
  })

  it('un rol de dueño o de la contadora no es de acá', () => {
    expect(toTeamRole({ ...row, base: 'owner' })).toBeNull()
    expect(toTeamRole({ ...row, base: 'accountant' })).toBeNull()
  })
})

describe('los roles de una persona', () => {
  it('sin lista, el de fábrica de su rol', () => {
    expect(rolesOf({ role: 'waiter', roleIds: null }, ROLES)).toEqual([MOZO])
    expect(rolesOf({ role: 'owner', roleIds: null }, ROLES)).toEqual([])
  })

  it('la Encargada que además hace Contenido: puede lo de los dos', () => {
    const mine = rolesOf({ role: 'cashier', roleIds: ['r-contenido', 'r-encargado'] }, ROLES)
    expect(mine).toEqual([ENCARGADO, CONTENIDO])
    expect(sumPermissions(mine)).toEqual(
      PERMISSIONS.filter(
        (item) =>
          DEFAULT_PERMISSIONS.cashier.includes(item) || DEFAULT_PERMISSIONS.editor.includes(item),
      ),
    )
    expect(mainBase(mine)).toBe('cashier')
    expect(mainBase([CONTENIDO, MOZO])).toBe('waiter')
    expect(mainBase([])).toBeNull()
  })

  it('uno solo de fábrica no lleva lista; uno del bar o más de uno, sí', () => {
    expect(roleIdsToStore([MOZO])).toBeNull()
    expect(roleIdsToStore([BARRA])).toEqual(['r-barra'])
    expect(roleIdsToStore([MOZO, CONTENIDO])).toEqual(['r-mozo', 'r-contenido'])
  })

  it('los nombres, en una frase', () => {
    expect(joinRoleNames(['Encargado'])).toBe('Encargado')
    expect(joinRoleNames(['Encargado', 'Contenido'])).toBe('Encargado y Contenido')
    expect(joinRoleNames(['Mozo', 'Barra', 'Puerta'])).toBe('Mozo, Barra y Puerta')
  })
})

describe('los de fábrica, si no se pudieron leer', () => {
  it('están los cinco, con lo suyo y sin editar', () => {
    const list = factoryRoles()
    expect(list.map((item) => item.name)).toEqual([
      'Encargado',
      'Mozo',
      'Cocina',
      'Reservista',
      'Contenido',
    ])
    expect(list.every((item) => item.builtin && !item.edited)).toBe(true)
  })

  it('los colores para elegir no se repiten y son hexadecimales', () => {
    expect(new Set(ROLE_PALETTE).size).toBe(ROLE_PALETTE.length)
    for (const color of ROLE_PALETTE) expect(color).toMatch(/^#[0-9a-f]{6}$/)
    for (const item of factoryRoles()) expect(ROLE_PALETTE).toContain(item.color)
  })
})

describe('la vista previa: el menú que le queda', () => {
  const HUB: TenantFeatures = {
    ...getTenantFeatures({ feature_flags: {} }),
    pos: true,
    purchasing: true,
    ticket_door: true,
    accounting: true,
  }
  const bar = { features: HUB, accounting: true }
  const labels = (preview: ReturnType<typeof previewRole>) =>
    preview.panel.map((entry) => entry.label)

  it('el Encargado: «le dejo con esas pestañitas» (Reservas, Carta, Administración y Salón)', () => {
    const preview = previewRole('cashier', DEFAULT_PERMISSIONS.cashier, bar)
    // Abajo de todo, los tutoriales de su rol: los tiene cualquiera que use el panel (04/12/2026).
    expect(labels(preview)).toEqual(['Reservas', 'Carta', 'Administración', 'Salón', 'Tutoriales'])
    expect(preview.panel[0]?.tabs).toEqual(['Reservas', 'Operativo', 'Calendario'])
    expect(preview.salon?.home).toBe(true)
    expect(preview.salon?.bar.map((tab) => tab.label)).toEqual([
      'Salón',
      'Caja',
      'Reservas',
      'Proveedores',
    ])
    expect(preview.salon?.more[0]?.key).toBe('carta')
  })

  it('la cocina no entra al panel; Contenido no tiene nada en el salón', () => {
    const kitchen = previewRole('kitchen', DEFAULT_PERMISSIONS.kitchen, bar)
    expect(kitchen.panel).toEqual([])
    expect(kitchen.salon?.bar.map((tab) => tab.key)).toEqual(['tele', 'stock'])
    const editor = previewRole('editor', DEFAULT_PERMISSIONS.editor, bar)
    expect(editor.salon).toBeNull()
    expect(editor.panel.find((entry) => entry.home)?.label).toBe('Carta')
  })

  it('sin Administración en marcha, «Compras y pagos» no le suma nada', () => {
    const preview = previewRole('cashier', DEFAULT_PERMISSIONS.cashier, {
      ...bar,
      accounting: false,
    })
    expect(labels(preview)).not.toContain('Administración')
    expect(preview.salon?.bar.map((tab) => tab.key)).not.toContain('compras')
  })

  it('siempre hay un solo lugar por donde entra', () => {
    for (const base of ['cashier', 'waiter', 'kitchen', 'host', 'editor'] as const) {
      const preview = previewRole(base, DEFAULT_PERMISSIONS[base], bar)
      const homes = preview.panel.filter((entry) => entry.home && entry.key !== 'salon')
      expect(homes.length + (preview.salon?.home ? 1 : 0), base).toBe(1)
    }
  })

  it('el resumen para mandar por WhatsApp', () => {
    const text = rolesAsText('HUB!', [ENCARGADO, BARRA], HUB)
    expect(text.startsWith('Qué ve cada rol en HUB!')).toBe(true)
    expect(text).toContain('*Encargado*\n• Salón: mesas, caja')
    expect(text).toContain('• Carta: prende y apaga productos')
    expect(text).toContain('*Barra*\n• Salón: mesas y las comandas')
    expect(text).toContain('*Dueño*')
  })

  it('para qué es cada uno', () => {
    expect(roleDescription(ENCARGADO)).toContain('turno')
    expect(roleDescription(BARRA)).toBe('Un rol del bar, parecido a Cocina.')
    expect(roleDescription({ ...BARRA, description: 'Hace los tragos.' })).toBe('Hace los tragos.')
  })
})
