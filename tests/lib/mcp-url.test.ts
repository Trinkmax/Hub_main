/**
 * Las direcciones del conector y a dónde puede volver un ingreso (docs/features/claude.md): lo que separa a Claude de
 * cualquier otro que quiera quedarse con el acceso de alguien.
 */
import { describe, expect, it } from 'vitest'
import { CLAUDE_CALLBACK, denialUrl, returnsTo, surfaceOf } from '@/lib/mcp/redirects'
import {
  authorizationServer,
  claudeCodeCommand,
  connectorUrl,
  installLink,
  panelTicketUrl,
  requestOrigin,
  resourceMetadataUrl,
  slugOfConnector,
  teamInstallLink,
  viewedLink,
} from '@/lib/mcp/url'
import { isValidSlug } from '@/lib/tenant/slugify'
import type { TexBranchView } from '@/lib/tex/tools/types'
import { CERRO, viewing, viewingAll } from './tex-branch-kit'

const SITE = 'https://www.hubbar.com.ar'

describe('las direcciones', () => {
  it('cada bar tiene la suya, sin parámetros', () => {
    expect(connectorUrl(SITE, 'hub')).toBe(`${SITE}/mcp/hub`)
    expect(connectorUrl(SITE, 'hub')).not.toContain('?')
    expect(resourceMetadataUrl(SITE, 'hub')).toBe(
      `${SITE}/.well-known/oauth-protected-resource/mcp/hub`,
    )
    expect(authorizationServer('https://abc.supabase.co/')).toBe('https://abc.supabase.co/auth/v1')
  })

  it('el tique no nombra ninguna sucursal: confundía a quien leía «todas» en uno del Cerro', () => {
    expect(panelTicketUrl(SITE, 'hub', 'abc')).toBe(`${SITE}/hub/claude?tique=abc`)
  })

  it('el link a una pantalla mira la misma sucursal que la lectura', () => {
    const link = (branch: TexBranchView) => viewedLink({ branch }, SITE, '/hub/ganancia?dia=x')
    expect(link(viewing(CERRO))).toBe(`${SITE}/hub/ganancia?dia=x&sucursal=cerro`)
    expect(link(viewingAll())).toBe(`${SITE}/hub/ganancia?dia=x&sucursal=todas`)
    // Con una sola no hay qué elegir.
    expect(link(viewing(CERRO, [CERRO]))).toBe(`${SITE}/hub/ganancia?dia=x`)
  })

  it('los links para agregarlo llevan el nombre y la dirección escritos', () => {
    for (const link of [installLink, teamInstallLink]) {
      const url = new URL(link('HUB', `${SITE}/mcp/hub`))
      expect(url.origin).toBe('https://claude.ai')
      expect(url.searchParams.get('connectorName')).toBe('HUB')
      expect(url.searchParams.get('connectorUrl')).toBe(`${SITE}/mcp/hub`)
    }
  })

  it('el comando de Claude Code sale con un nombre que se puede escribir', () => {
    const command = (name: string) => claudeCodeCommand(name, 'https://x.test/mcp/b')
    expect(command('hub')).toBe('claude mcp add --transport http hub https://x.test/mcp/b')
    expect(command('Peñón & Cía')).toContain(' penon-cia ')
    expect(command('«»')).toContain(' hub ')
  })

  it('«mcp» y «oauth» no pueden ser un bar', () => {
    expect(isValidSlug('mcp')).toBe(false)
    expect(isValidSlug('oauth')).toBe(false)
  })
})

describe('de qué bar es la dirección que pidió Claude', () => {
  it('solo las de este sitio, escritas igual', () => {
    expect(slugOfConnector(`${SITE}/mcp/hub`, SITE)).toBe('hub')
    expect(slugOfConnector(`${SITE}/mcp/gusti-bar`, SITE)).toBe('gusti-bar')
  })

  it.each([
    null,
    '',
    'https://hubbar.com.ar/mcp/hub',
    'https://www.hubbar.com.ar.evil.test/mcp/hub',
    'http://www.hubbar.com.ar/mcp/hub',
    `${SITE}/mcp/hub/`,
    `${SITE}/mcp/hub/otra-cosa`,
    `${SITE}/mcp/hub?x=1`,
    `${SITE}/mcp/hub#x`,
    `${SITE}/mcp/`,
    `${SITE}/mcp/../hub`,
    `${SITE}/mcp/HUB`,
    `${SITE}/hub`,
  ])('%j no es de ninguno', (resource) => {
    expect(slugOfConnector(resource, SITE)).toBeNull()
  })
})

describe('por qué sitio entró el pedido', () => {
  const from = (headers: Record<string, string>) =>
    requestOrigin(new Headers(headers), 'https://hub.example/x')

  it('el que escribió quien lo hizo, detrás de Vercel o en una compu', () => {
    expect(from({ 'x-forwarded-host': 'www.hubbar.com.ar', 'x-forwarded-proto': 'https' })).toBe(
      SITE,
    )
    expect(from({ host: 'www.hubbar.com.ar' })).toBe(SITE)
    expect(from({ host: 'localhost:3000' })).toBe('http://localhost:3000')
    expect(from({ 'x-forwarded-host': 'a.test', 'x-forwarded-proto': 'https,http' })).toBe(
      'https://a.test',
    )
  })

  it('sin nada, el de siempre', () => {
    expect(from({})).toBe('https://hub.example')
  })
})

describe('a dónde puede volver un ingreso', () => {
  it('a Claude o a esta misma compu', () => {
    expect(surfaceOf(CLAUDE_CALLBACK)).toBe('claude')
    expect(surfaceOf('http://localhost:45454/callback')).toBe('claude_code')
    expect(surfaceOf('http://127.0.0.1:3118/callback')).toBe('claude_code')
  })

  it.each([
    'https://claude.ai/api/mcp/auth_callback/',
    'https://claude.ai/api/mcp/auth_callback?next=https://evil.test',
    'https://claude.ai.evil.test/api/mcp/auth_callback',
    'https://evil.test/api/mcp/auth_callback',
    'http://claude.ai/api/mcp/auth_callback',
    'https://localhost:45454/callback',
    'http://localhost:45454/otra',
    'http://localhost:45454/callback?x=1',
    'http://localhost:45454/callback#x',
    'http://localhost@evil.test/callback',
    'http://user:clave@localhost:1/callback',
    'http://localhost.evil.test/callback',
    'http://[::1]:45454/callback',
    'javascript:alert(1)',
    'claude://callback',
    'nada',
    '',
  ])('%j no es Claude', (uri) => {
    expect(surfaceOf(uri)).toBeNull()
  })

  it('a la persona se le muestra el sitio, no la dirección entera', () => {
    expect(returnsTo(CLAUDE_CALLBACK)).toBe('claude.ai')
    expect(returnsTo('http://localhost:45454/callback')).toBe('localhost:45454')
    expect(returnsTo('https://evil.test/x?y=claude.ai')).toBe('evil.test')
    expect(returnsTo('nada')).toBeNull()
  })

  it('un «no» vuelve sin el pase', () => {
    const url = new URL(denialUrl(`${CLAUDE_CALLBACK}?code=secreto&state=abc&iss=x`) ?? '')
    expect(url.searchParams.has('code')).toBe(false)
    expect(url.searchParams.get('error')).toBe('access_denied')
    expect(url.searchParams.get('state')).toBe('abc')
    expect(denialUrl('nada')).toBeNull()
  })
})
