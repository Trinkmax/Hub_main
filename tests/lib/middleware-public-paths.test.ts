import { describe, expect, it } from 'vitest'
import { isMachinePath, isPublicPath } from '@/lib/supabase/middleware'
import { RESERVED_SLUGS } from '@/lib/tenant/types'

// Regresión: el proxy redirigía /api/cron/* a /login (sin sesión) → pg_cron/Vercel
// nunca corrían los jobs. Las rutas de cron se auto-protegen con Bearer CRON_SECRET,
// así que deben ser públicas a nivel proxy.
describe('isPublicPath', () => {
  it('las rutas de cron son públicas (self-auth con CRON_SECRET)', () => {
    expect(isPublicPath('/api/cron/dispatch')).toBe(true)
    expect(isPublicPath('/api/cron/process-jobs')).toBe(true)
  })

  it('los webhooks siguen públicos', () => {
    expect(isPublicPath('/api/webhooks/whatsapp')).toBe(true)
  })

  it('el link público del bar (bio de Instagram) es público', () => {
    expect(isPublicPath('/l/hub')).toBe(true)
    // Y NO se lo traga la ruta de tenant: 'l' está en RESERVED_SLUGS.
    expect(isPublicPath('/lomas/clientes')).toBe(false)
  })

  it('las páginas HTML del bar son públicas', () => {
    // Sin esto, quien abre la landing desde Instagram cae en el login.
    expect(isPublicPath('/p/halloween-2026')).toBe(true)
    // Y 'p' está en RESERVED_SLUGS, así que no se la come el ruteo por tenant.
    expect(isPublicPath('/parana/clientes')).toBe(false)
  })

  it('la cartelera y las entradas online son públicas', () => {
    // La abre gente sin cuenta desde WhatsApp o Instagram para comprar.
    expect(isPublicPath('/entradas/hub')).toBe(true)
    expect(isPublicPath('/entradas/hub/shrek-2')).toBe(true)
    expect(isPublicPath('/entradas/hub/mi-entrada/3f1c2b9e-0000-4000-8000-000000000000')).toBe(true)
    expect(RESERVED_SLUGS.has('entradas')).toBe(true)
    // El panel de Entradas del dueño sigue cerrado.
    expect(isPublicPath('/hub/entradas')).toBe(false)
  })

  it('la foto del comprobante por QR es pública: el celular no tiene sesión', () => {
    // El QR se escanea con cualquier celular: sin esto caería en el login.
    expect(isPublicPath('/subir/aBcD_123-token')).toBe(true)
    // Y 'subir' está en RESERVED_SLUGS, así que no se la come el ruteo por tenant.
    expect(RESERVED_SLUGS.has('subir')).toBe(true)
    expect(isPublicPath('/subiendo/clientes')).toBe(false)
  })

  it('la pregunta «¿qué versión está publicada?» es pública y no hace trabajo de sesión', () => {
    // La hace cada pantalla abierta una vez por minuto, también en la pantalla de entrar.
    expect(isPublicPath('/api/version')).toBe(true)
    expect(isMachinePath('/api/version')).toBe(true)
    // El resto de la API sigue cerrado.
    expect(isPublicPath('/api/stats')).toBe(false)
    expect(isMachinePath('/api/stats')).toBe(false)
  })

  it('el conector de Claude entra con su token, sin la sesión del navegador', () => {
    // Un redirect al login acá se lee como «no hay conector»: tiene que contestar 401 (lib/mcp/gate.ts).
    for (const path of ['/mcp/hub', '/.well-known/oauth-protected-resource/mcp/hub']) {
      expect(isPublicPath(path), path).toBe(true)
      expect(isMachinePath(path), path).toBe(true)
    }
    expect(RESERVED_SLUGS.has('mcp')).toBe(true)
    // El permiso sí es de una persona con sesión: sin ella pasa por el login y vuelve.
    expect(isPublicPath('/oauth/consent')).toBe(false)
    expect(RESERVED_SLUGS.has('oauth')).toBe(true)
    // La pantalla «Claude» del panel, como cualquier otra.
    expect(isPublicPath('/hub/claude')).toBe(false)
  })

  it('las rutas de tenant NO son públicas', () => {
    expect(isPublicPath('/acme/clientes')).toBe(false)
    expect(isPublicPath('/acme/mensajeria/difusiones')).toBe(false)
  })

  it('login y assets son públicos', () => {
    expect(isPublicPath('/login')).toBe(true)
    expect(isPublicPath('/icons/logo.png')).toBe(true)
  })
})
