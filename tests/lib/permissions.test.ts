import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FEATURE_KEYS, getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import {
  can,
  DEFAULT_PERMISSIONS,
  EDITABLE_BASES,
  isPermission,
  meetsNeed,
  normalizePermissions,
  opensPanel,
  PERMISSION_GROUPS,
  PERMISSION_INFO,
  PERMISSION_NEEDS,
  PERMISSIONS,
  type Permission,
  permissionsForFeatures,
  readPermissions,
  roleSummary,
  SALON_PERMISSIONS,
  samePermissions,
  togglePermission,
} from '@/lib/tenant/permissions'
import { ROLE_COLORS, ROLE_DESCRIPTIONS, ROLE_LABELS, roleNamesLabel } from '@/lib/tenant/roles'
import { TENANT_ROLES, type TenantRole } from '@/lib/tenant/types'
import { viewerAs } from './_permissions'

/**
 * Roles y permisos (reunión con los socios, 02/12/2026). La base es la que manda y la app la espeja: si alguien suma un
 * permiso o cambia lo de fábrica en un lado solo, esto lo dice.
 */

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const file = readdirSync(MIGRATIONS).find((name) => name.endsWith('_roles_y_permisos.sql'))
if (!file) throw new Error('falta la migración roles_y_permisos')
const SQL = readFileSync(join(MIGRATIONS, file), 'utf8')

/** Las migraciones que vinieron después y suman un permiso lo hacen por fragmento (`…_patch(función, $a$…$a$, $b$…$b$)`). */
const LATER = readdirSync(MIGRATIONS)
  .filter((name) => name > file && name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(join(MIGRATIONS, name), 'utf8'))

const body = (name: string) => {
  const start = SQL.indexOf(`create function private.${name}(`)
  expect(start, name).toBeGreaterThan(-1)
  let text = SQL.slice(start, SQL.indexOf('\n$$;', start))
  const patch = new RegExp(
    `_patch\\('private\\.${name}\\([^']*\\)'::regprocedure,\\s*\\$a\\$([^$]*)\\$a\\$,\\s*\\$b\\$([^$]*)\\$b\\$\\)`,
    'g',
  )
  for (const sql of LATER) {
    for (const [, before = '', after = ''] of sql.matchAll(patch)) {
      expect(text, `${name}: ${before}`).toContain(before)
      text = text.replace(before, after)
    }
  }
  return text
}
const words = (text: string) => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => match[1] ?? '')

describe('la app y la base dicen lo mismo', () => {
  it('el catálogo', () => {
    expect(words(body('all_permissions'))).toEqual([...PERMISSIONS])
  })

  it('lo que trae cada rol de fábrica', () => {
    const sql = body('role_permissions')
    const fromSql = (role: TenantRole) => {
      const match = new RegExp(`when '${role}' then array\\[([^\\]]*)\\]`).exec(sql)
      return words(match?.[1] ?? '').sort()
    }
    for (const base of EDITABLE_BASES) {
      expect(fromSql(base), base).toEqual([...DEFAULT_PERMISSIONS[base]].sort())
    }
    // El dueño, todo; la contadora cae en el `else` vacío.
    expect(sql).toContain("when 'owner' then private.all_permissions()")
    expect(DEFAULT_PERMISSIONS.owner).toEqual([...PERMISSIONS])
    expect(sql).not.toContain("when 'accountant'")
    expect(DEFAULT_PERMISSIONS.accountant).toEqual([])
  })

  it('quién charla con Tex: quien abre algo del panel', () => {
    const start = SQL.indexOf('create function public.my_panel_tenants()')
    expect(start).toBeGreaterThan(-1)
    const sql = SQL.slice(start, SQL.indexOf('\n$$;', start))
    const salonOnly = words(/<@ array\[([^\]]*)\]/.exec(sql)?.[1] ?? '')
    expect([...salonOnly].sort()).toEqual([...SALON_PERMISSIONS].sort())
    for (const permission of PERMISSIONS) {
      const alone = normalizePermissions([permission])
      // La planilla y los formatos no existen sin Reservas.
      if (alone.length === 0) continue
      const inPanel = alone.some((item) => !salonOnly.includes(item))
      expect(opensPanel({ role: 'kitchen', permissions: alone }), permission).toBe(inPanel)
    }
  })

  it('lo que un permiso arrastra y lo que no es nada suelto', () => {
    const sql = body('normalize_permissions')
    expect(sql).toContain("where p in ('cash', 'floor_plan')")
    expect(sql).toContain("where p = 'menu'")
    expect(sql).toContain("not in ('reservations_export', 'event_formats')")
    expect(PERMISSION_NEEDS).toEqual({
      cash: 'floor',
      floor_plan: 'floor',
      menu: 'menu_availability',
      reservations_export: 'reservations',
      event_formats: 'reservations',
    })
  })

  it('los de fábrica ya vienen normalizados', () => {
    for (const base of EDITABLE_BASES) {
      expect(normalizePermissions(DEFAULT_PERMISSIONS[base]), base).toEqual(
        PERMISSIONS.filter((item) => DEFAULT_PERMISSIONS[base].includes(item)),
      )
    }
  })
})

describe('lo que se pidió en la reunión, de fábrica', () => {
  it('el Encargado: el salón, las reservas, la carta para prender y apagar, y compras y pagos', () => {
    expect(can(viewerAs('cashier'), 'menu_availability')).toBe(true)
    expect(can(viewerAs('cashier'), 'menu')).toBe(false)
    expect(can(viewerAs('cashier'), 'reservations')).toBe(true)
    expect(can(viewerAs('cashier'), 'accounting_purchases')).toBe(true)
  })

  it('Contenido: «que vea la parte de marketing»', () => {
    expect(can(viewerAs('editor'), 'tasks')).toBe(true)
    expect(can(viewerAs('editor'), 'publishing')).toBe(true)
  })

  it('usar HUB desde Claude, solo dueños: a un rol se lo da un dueño, y solo si el bar lo tiene', () => {
    for (const base of EDITABLE_BASES)
      expect(DEFAULT_PERMISSIONS[base], base).not.toContain('claude')
    expect(can(viewerAs('cashier', ['reservations', 'claude']), 'claude')).toBe(true)
    const offered = (claude: boolean) =>
      permissionsForFeatures(getTenantFeatures({ feature_flags: { claude } }))
    expect(offered(true)).toContain('claude')
    expect(offered(false)).not.toContain('claude')
  })

  it('Estadísticas y Cómo nos fue, solo dueños (se le puede dar a un rol)', () => {
    for (const role of EDITABLE_BASES) {
      expect(can(viewerAs(role), 'stats', 'event_results', 'reviews'), role).toBe(false)
    }
  })

  it('la cocina, la cocina: si hay que bajar algo de la carta, le avisa al encargado', () => {
    expect(DEFAULT_PERMISSIONS.kitchen).toEqual(['kitchen', 'stock'])
  })
})

describe('normalizePermissions y togglePermission', () => {
  it('sin repetir, sin cosas que no existen y en el orden del catálogo', () => {
    expect(normalizePermissions(['menu', 'inventado', 'door', 'door', 7, null])).toEqual([
      'door',
      'menu',
      'menu_availability',
    ])
  })

  it('la caja y el plano se abren desde las mesas', () => {
    expect(normalizePermissions(['cash'])).toEqual(['floor', 'cash'])
    expect(normalizePermissions(['floor_plan'])).toEqual(['floor', 'floor_plan'])
  })

  it('la planilla y los formatos, sin Reservas, no son nada', () => {
    expect(normalizePermissions(['reservations_export', 'event_formats', 'tasks'])).toEqual([
      'tasks',
    ])
  })

  it('prender trae lo que hace falta; apagar se lleva lo que dependía', () => {
    expect(togglePermission([], 'cash', true)).toEqual(['floor', 'cash'])
    expect(togglePermission(['floor', 'cash', 'floor_plan', 'loyalty'], 'floor', false)).toEqual([
      'loyalty',
    ])
    expect(togglePermission(['menu', 'menu_availability'], 'menu', false)).toEqual([
      'menu_availability',
    ])
    expect(
      togglePermission(['reservations', 'event_formats', 'tasks'], 'reservations', false),
    ).toEqual(['tasks'])
  })

  it('lo que sale del editor, la base lo guarda igual', () => {
    for (const permission of PERMISSIONS) {
      const on = togglePermission([], permission, true)
      expect(normalizePermissions(on), permission).toEqual(on)
      const off = togglePermission(PERMISSIONS, permission, false)
      expect(normalizePermissions(off), `sin ${permission}`).toEqual(off)
    }
  })

  it('samePermissions compara sin mirar el orden', () => {
    expect(samePermissions(['menu', 'tasks'], ['tasks', 'menu'])).toBe(true)
    expect(samePermissions(['menu'], ['menu', 'tasks'])).toBe(false)
    expect(samePermissions([], [])).toBe(true)
  })
})

describe('quién puede', () => {
  it('el dueño puede todo aunque la lista venga vacía; el resto, lo que tiene', () => {
    expect(can({ role: 'owner', permissions: [] }, 'menu')).toBe(true)
    expect(can({ role: 'waiter', permissions: [] }, 'floor')).toBe(false)
    expect(can({ role: 'waiter', permissions: ['floor'] }, 'cash', 'floor')).toBe(true)
  })

  it('meetsNeed: un permiso, alguno de varios, o ser el dueño', () => {
    const waiter = viewerAs('waiter')
    expect(meetsNeed(waiter, 'floor')).toBe(true)
    expect(meetsNeed(waiter, ['cash', 'floor'])).toBe(true)
    expect(meetsNeed(waiter, 'cash')).toBe(false)
    // Ni con todos los permisos se es dueño.
    expect(meetsNeed(viewerAs('cashier', PERMISSIONS), 'owner')).toBe(false)
    expect(meetsNeed(viewerAs('owner'), 'owner')).toBe(true)
  })

  it('sin la lista (base o token de antes), lo de fábrica: nadie queda afuera ni gana nada', () => {
    for (const role of TENANT_ROLES) {
      expect(readPermissions(undefined, role), role).toEqual(DEFAULT_PERMISSIONS[role])
      expect(readPermissions('menu', role), role).toEqual(DEFAULT_PERMISSIONS[role])
    }
    expect(readPermissions([], 'cashier')).toEqual([])
    expect(readPermissions(['menu'], 'accountant')).toEqual([])
    expect(isPermission('menu')).toBe(true)
    expect(isPermission('root')).toBe(false)
  })
})

describe('cómo se cuentan', () => {
  it('cada permiso está en un solo grupo del editor y tiene nombre y explicación', () => {
    const grouped = PERMISSION_GROUPS.flatMap((group) => group.permissions)
    expect([...grouped].sort()).toEqual([...PERMISSIONS].sort())
    for (const permission of PERMISSIONS) {
      const info = PERMISSION_INFO[permission]
      expect(info.label.length, permission).toBeGreaterThan(2)
      expect(info.what.endsWith('.'), permission).toBe(true)
      if (info.feature) expect(FEATURE_KEYS, permission).toContain(info.feature)
    }
  })

  it('los de una función apagada no se ofrecen en ese bar', () => {
    const off: TenantFeatures = getTenantFeatures({ feature_flags: {} })
    const on = { ...off, pos: true, purchasing: true }
    expect(permissionsForFeatures(off)).not.toContain('floor')
    expect(permissionsForFeatures(off)).not.toContain('purchasing')
    expect(permissionsForFeatures(off)).toContain('reservations')
    expect(permissionsForFeatures(on)).toContain('floor')
    expect(permissionsForFeatures(on)).toContain('stock')
  })

  it('el resumen del Encargado, sección por sección', () => {
    const text = roleSummary(DEFAULT_PERMISSIONS.cashier).map((l) => `${l.label}: ${l.detail}`)
    expect(text).toEqual([
      'Salón: mesas, caja, el plano, stock, puntos y puerta',
      'Reservas: la lista, el operativo, el calendario y la planilla para bajar',
      'Carta: prende y apaga productos',
      'Administración: solo compras y pagos a proveedores y las horas extra',
    ])
  })

  it('la carta completa no repite que también prende y apaga', () => {
    expect(roleSummary(['menu', 'menu_availability'])).toEqual([
      { key: 'carta', label: 'Carta', detail: 'la edita entera' },
    ])
  })

  it('sin lo que el bar tiene apagado', () => {
    expect(roleSummary(DEFAULT_PERMISSIONS.kitchen, ['stock'])).toEqual([
      { key: 'salon', label: 'Salón', detail: 'stock' },
    ])
    expect(roleSummary(DEFAULT_PERMISSIONS.kitchen, [])).toEqual([])
  })

  it('cada permiso aparece en el resumen de quien lo tiene', () => {
    for (const permission of PERMISSIONS) {
      expect(roleSummary([permission] satisfies Permission[]).length, permission).toBe(1)
    }
  })

  it('cada rol tiene su nombre, su color y su línea', () => {
    for (const role of TENANT_ROLES) {
      expect(ROLE_LABELS[role]).toBeTruthy()
      expect(ROLE_COLORS[role]).toMatch(/^#[0-9a-f]{6}$/)
      expect(ROLE_DESCRIPTIONS[role].length).toBeGreaterThan(20)
    }
    expect(roleNamesLabel('cashier', null)).toBe('Encargado')
    expect(roleNamesLabel('cashier', ['Encargado', 'Contenido'])).toBe('Encargado · Contenido')
  })
})
