import { describe, expect, it } from 'vitest'
import {
  canOpenPanelPath,
  canOpenSalonPath,
  homePathFor,
  livesInSalon,
  normalizePermissions,
  opensPanel,
  PERMISSIONS,
  type PermissionViewer,
  seesSalonLink,
} from '@/lib/tenant/permissions'
import { TENANT_ROLES, type TenantRole } from '@/lib/tenant/types'
import { factoryPermissions, viewerAs } from './_permissions'

// El proxy usa estas funciones para decidir a dónde cae cada uno al loguearse y qué pantallas puede abrir, y los layouts
// lo repiten con lo que dice la base. Acá, cada rol como viene de fábrica y lo que pasa cuando el bar lo edita.

const opens = (role: TenantRole, rest: string[]) => canOpenPanelPath(viewerAs(role), rest)

describe('homePathFor: por dónde entra cada uno', () => {
  it('la reservista arranca en la lista de reservas', () => {
    expect(homePathFor(viewerAs('host'), 'hub')).toBe('/hub/reservas')
  })

  it('el resto de los roles, donde siempre', () => {
    expect(homePathFor(viewerAs('owner'), 'hub')).toBe('/hub')
    expect(homePathFor(viewerAs('accountant'), 'hub')).toBe('/hub/administracion')
    expect(homePathFor(viewerAs('editor'), 'hub')).toBe('/hub/menu')
    expect(homePathFor(viewerAs('waiter'), 'hub')).toBe('/hub/salon')
    expect(homePathFor(viewerAs('cashier'), 'hub')).toBe('/hub/salon')
    expect(homePathFor(viewerAs('kitchen'), 'hub')).toBe('/hub/salon')
  })

  it('un encargado al que le sacaron todo lo del salón entra por el panel', () => {
    expect(homePathFor(viewerAs('cashier', ['accounting_purchases']), 'hub')).toBe(
      '/hub/administracion/compras',
    )
    expect(homePathFor(viewerAs('cashier', ['menu_availability']), 'hub')).toBe('/hub/menu')
  })

  it('con cualquier permiso suelto y cualquier base, el inicio es una pantalla que puede abrir (sin vueltas del proxy)', () => {
    for (const role of ['cashier', 'waiter', 'kitchen', 'host', 'editor'] as const) {
      for (const permission of PERMISSIONS) {
        // Lo que de verdad se guarda: bajar la planilla sin las reservas no es nada y se descarta.
        const viewer = viewerAs(role, normalizePermissions([permission]))
        if (viewer.permissions.length === 0) continue
        const rest = homePathFor(viewer, 'hub').split('/').filter(Boolean).slice(1)
        const ok =
          rest[0] === 'salon'
            ? canOpenSalonPath(viewer, rest.slice(1))
            : canOpenPanelPath(viewer, rest)
        expect(ok, `${role} con ${permission} → ${rest.join('/')}`).toBe(true)
      }
    }
  })
})

describe('canOpenPanelPath: las pantallas del panel', () => {
  it('la reservista abre la lista, el alta y la ficha de reservas, y el calendario', () => {
    expect(opens('host', ['reservas'])).toBe(true)
    expect(opens('host', ['reservas', 'nuevo'])).toBe(true)
    expect(opens('host', ['reservas', '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f'])).toBe(true)
    expect(opens('host', ['eventos', 'programados'])).toBe(true)
    expect(opens('host', ['eventos', 'programados', 'importar'])).toBe(true)
  })

  it('abre Ventas online, pero no la cartelera ni Mercado Pago (Marketing › Entradas)', () => {
    expect(opens('host', ['ventas-online'])).toBe(true)
    expect(opens('host', ['entradas'])).toBe(false)
    expect(opens('editor', ['ventas-online'])).toBe(false)
    expect(opens('accountant', ['ventas-online'])).toBe(false)
  })

  it('no entra a lo del dueño ni al inicio del panel', () => {
    expect(opens('host', ['clientes'])).toBe(false)
    expect(opens('host', [])).toBe(false)
  })

  it('Contenido ve la carta y marketing; el dueño navega libre', () => {
    for (const path of ['menu', 'tareas', 'enlaces', 'paginas']) {
      expect(opens('editor', [path]), path).toBe(true)
    }
    expect(opens('editor', ['eventos', 'programados'])).toBe(false)
    expect(opens('owner', ['lo-que-sea'])).toBe(true)
  })

  it('quien solo prende y apaga productos abre la carta, no los precios ni la cocina', () => {
    const viewer = viewerAs('waiter', ['menu_availability'])
    expect(canOpenPanelPath(viewer, ['menu'])).toBe(true)
    expect(canOpenPanelPath(viewer, ['menu', 'precios'])).toBe(false)
    expect(canOpenPanelPath(viewer, ['menu', 'cocina'])).toBe(false)
  })

  it('«Cómo nos fue» se puede dar sin el resto de Estadísticas, y al revés', () => {
    const events = viewerAs('cashier', ['event_results'])
    expect(canOpenPanelPath(events, ['estadisticas', 'como-nos-fue'])).toBe(true)
    expect(canOpenPanelPath(events, ['estadisticas'])).toBe(false)
    expect(canOpenPanelPath(events, ['estadisticas', 'senas'])).toBe(false)
    const stats = viewerAs('cashier', ['stats'])
    expect(canOpenPanelPath(stats, ['estadisticas', 'comisiones', 'abc'])).toBe(true)
    expect(canOpenPanelPath(stats, ['estadisticas', 'como-nos-fue'])).toBe(false)
  })

  it('lo que es solo del dueño no lo abre nadie, ni con todos los permisos', () => {
    for (const role of TENANT_ROLES.filter((item) => item !== 'owner')) {
      const all: PermissionViewer = viewerAs(role, PERMISSIONS)
      for (const rest of [
        [],
        ['local', 'hoy'],
        ['local', 'sucursales'],
        ['local', 'mesas'],
        ['configuracion'],
        ['configuracion', 'equipo'],
        ['configuracion', 'roles'],
        ['entradas'],
        ['entradas', '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f'],
        ['mensajeria', 'canales'],
        ['una-pantalla-nueva'],
      ]) {
        expect(canOpenPanelPath(all, rest), `${role} /${rest.join('/')}`).toBe(false)
      }
    }
  })

  it('la contadora, solo Administración', () => {
    expect(opens('accountant', ['administracion', 'libros'])).toBe(true)
    expect(opens('accountant', ['menu'])).toBe(false)
    expect(canOpenSalonPath(viewerAs('accountant'), [])).toBe(false)
  })
})

describe('canOpenSalonPath: la app del salón', () => {
  it('cada uno lo suyo', () => {
    expect(canOpenSalonPath(viewerAs('waiter'), ['mapa'])).toBe(true)
    // El mostrador es de quien atiende; la cocina mira el mapa pero no vende.
    expect(canOpenSalonPath(viewerAs('waiter'), ['mostrador'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('cashier'), ['mostrador'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('kitchen'), ['mostrador'])).toBe(false)
    expect(canOpenSalonPath(viewerAs('waiter'), ['mesa', 'abc'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('waiter'), ['caja'])).toBe(false)
    expect(canOpenSalonPath(viewerAs('cashier'), ['caja'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('cashier'), ['plano'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('kitchen'), ['tele'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('kitchen'), ['escanear'])).toBe(false)
    expect(canOpenSalonPath(viewerAs('host'), ['puerta'])).toBe(true)
    expect(canOpenSalonPath(viewerAs('editor'), ['mapa'])).toBe(false)
    expect(canOpenSalonPath(viewerAs('owner'), ['lo-que-sea'])).toBe(true)
  })

  it('sin nada del salón, ni la raíz', () => {
    expect(canOpenSalonPath(viewerAs('editor'), [])).toBe(false)
    expect(canOpenSalonPath(viewerAs('waiter'), [])).toBe(true)
  })
})

describe('dónde trabaja', () => {
  it('quien atiende, cobra o cocina vive en el salón; la reservista, en el panel', () => {
    expect(livesInSalon(viewerAs('waiter'))).toBe(true)
    expect(livesInSalon(viewerAs('cashier'))).toBe(true)
    expect(livesInSalon(viewerAs('kitchen'))).toBe(true)
    expect(livesInSalon(viewerAs('host'))).toBe(false)
    expect(livesInSalon(viewerAs('editor'))).toBe(false)
  })

  it('la cocina no entra al panel: ni menú ni vuelta al salón', () => {
    expect(opensPanel(viewerAs('kitchen'))).toBe(false)
    expect(seesSalonLink(viewerAs('kitchen'))).toBe(false)
    const withMenu = viewerAs('kitchen', [...factoryPermissions('kitchen'), 'menu_availability'])
    expect(opensPanel(withMenu)).toBe(true)
    expect(seesSalonLink(withMenu)).toBe(true)
  })

  it('el encargado y el mozo tienen cómo volver al salón; la reservista y Contenido no lo necesitan', () => {
    expect(seesSalonLink(viewerAs('cashier'))).toBe(true)
    expect(seesSalonLink(viewerAs('waiter'))).toBe(true)
    expect(seesSalonLink(viewerAs('host'))).toBe(false)
    expect(seesSalonLink(viewerAs('editor'))).toBe(false)
    expect(seesSalonLink(viewerAs('owner'))).toBe(false)
  })
})
