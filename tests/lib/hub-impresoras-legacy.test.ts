// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  legacyImport,
  legacySummary,
  scriptHome,
  startupHome,
} from '@/desktop/hub-impresoras/src/engine/legacy'
import { isLegacyUnixCommand } from '@/desktop/hub-impresoras/src/main/legacy'

/**
 * Pasar lo del programa de antes (la ventana negra) a la app: las mismas comanderas, la misma sesión y lo
 * ya impreso, para no configurar nada de nuevo ni repetir tiques.
 */

const OLD_CONFIG = {
  version: 1,
  tenant: {
    id: 't1',
    slug: 'hub',
    name: 'HUB',
    logoUrl: '/hub-logo.png',
    timeZone: 'America/Argentina/Cordoba',
  },
  branch: { id: 'b1', name: 'Cerro' },
  codepage: 'ascii',
  printers: [
    {
      id: 'p1-192.168.0.50',
      name: 'Cocina + Plancha',
      host: '192.168.0.50',
      port: 9100,
      stations: ['st-cocina', 'st-plancha'],
      split: true,
      copies: 1,
      paper: 80,
      since: 1_764_000_000_000,
    },
    {
      id: 'p2-192.168.0.51',
      name: 'Barra',
      host: '192.168.0.51',
      port: 9100,
      stations: ['st-barra'],
      split: false,
      copies: 1,
      paper: 80,
      since: 1_764_000_000_000,
      pauseMs: 3000,
    },
    { id: 'rota', host: '' },
  ],
  auth: { 'sb-abc-auth-token': '{"access_token":"x","refresh_token":"y"}', otra: 3 },
}

describe('la configuración del programa de antes', () => {
  it('trae el bar, la sucursal, las comanderas buenas, la sesión y lo impreso', () => {
    const found = legacyImport(OLD_CONFIG, {
      'p1-192.168.0.50': { 't9:st-cocina': 1_764_000_100_000, mal: 'x' },
      'de-otra': { t1: 1 },
    })
    if (!found) throw new Error('no la leyó')
    expect(found.config).toMatchObject({
      version: 2,
      tenant: { id: 't1', name: 'HUB', logoUrl: '/hub-logo.png' },
      branch: { id: 'b1', name: 'Cerro' },
      codepage: 'ascii',
      billPrinterId: null,
      stations: [],
    })
    expect(found.config.printers.map((printer) => printer.id)).toEqual([
      'p1-192.168.0.50',
      'p2-192.168.0.51',
    ])
    expect(found.config.printers[1]?.pauseMs).toBe(3000)
    expect(found.auth).toEqual({ 'sb-abc-auth-token': '{"access_token":"x","refresh_token":"y"}' })
    expect(found.printed).toEqual({
      'p1-192.168.0.50': { 't9:st-cocina': 1_764_000_100_000 },
      'p2-192.168.0.51': {},
    })
    expect(legacySummary(found)).toEqual({
      bar: 'HUB',
      branch: 'Cerro',
      printers: [
        { name: 'Cocina + Plancha', host: '192.168.0.50' },
        { name: 'Barra', host: '192.168.0.51' },
      ],
      hasSession: true,
    })
  })

  it('un archivo que no es suyo no se usa', () => {
    expect(legacyImport(null, null)).toBeNull()
    expect(legacyImport({ ...OLD_CONFIG, version: 2 }, null)).toBeNull()
    expect(legacyImport({ ...OLD_CONFIG, branch: undefined }, null)).toBeNull()
    expect(legacyImport([], null)).toBeNull()
  })
})

describe('dónde estaba el programa de antes', () => {
  it('lo dice su acceso de «Inicio»', () => {
    const cmd = [
      '@echo off',
      'chcp 65001 >nul',
      'title HUB Impresoras',
      'cd /d "C:\\Users\\Cocina\\Documents\\HUB"',
      ':otra',
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Cocina\\Documents\\HUB\\hub-impresoras.js"',
      'timeout /t 5 >nul',
      'goto otra',
    ].join('\r\n')
    expect(startupHome(cmd)).toBe('C:\\Users\\Cocina\\Documents\\HUB')
    expect(startupHome('echo hola')).toBeNull()
  })

  it('o cómo se lo llamó, si fue con la carpeta', () => {
    expect(
      scriptHome(
        '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Cocina\\Downloads\\hub-impresoras (1).js"',
      ),
    ).toBe('C:\\Users\\Cocina\\Downloads')
    expect(scriptHome('node C:\\HUB\\hub-impresoras.js')).toBe('C:\\HUB')
    expect(scriptHome('node  hub-impresoras.js')).toBeNull()
  })

  it('en Mac o Linux solo es él si Node corre su archivo (no una terminal que lo nombra)', () => {
    expect(isLegacyUnixCommand('node /Users/x/HUB/hub-impresoras.js')).toBe(true)
    expect(
      isLegacyUnixCommand('/opt/homebrew/bin/node /Users/x/hub-impresoras.js configurar'),
    ).toBe(true)
    expect(isLegacyUnixCommand('/bin/zsh -c node /Users/x/hub-impresoras.js')).toBe(false)
    expect(isLegacyUnixCommand('grep hub-impresoras.js')).toBe(false)
    expect(isLegacyUnixCommand('node scripts/hub-impresoras/build.mjs')).toBe(false)
    expect(isLegacyUnixCommand('node')).toBe(false)
  })
})
