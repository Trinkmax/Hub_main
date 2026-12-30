// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentClient, storedAccount } from '@/desktop/hub-impresoras/src/engine/supabase'

/**
 * La cuenta de HUB Impresoras al prender la compu. Si prende antes que internet, la sesión vencida no se puede
 * renovar y el programa creía que no había cuenta (30/12/2026, el Cerro: un día entero sin comandas en papel).
 * Se prueba contra la librería de verdad: el arreglo se apoya en cuándo borra la sesión y cuándo no.
 */

const KEY = 'sb-hub-de-prueba-auth-token'
const HOUR = 60 * 60

function saved(expiresAt: number) {
  return {
    access_token: 'viejo',
    refresh_token: 'renovar',
    token_type: 'bearer',
    expires_in: HOUR,
    expires_at: expiresAt,
    user: { id: 'u1', email: 'cocina@bar.test', aud: 'authenticated' },
  }
}

/** Lo que guarda la app en el disco, y el cliente que lo lee. */
function setup(record: Record<string, string>) {
  const store = { ...record }
  const client = createAgentClient('https://hub-de-prueba.test', 'publica', {
    getItem: (key) => store[key] ?? null,
    setItem: (key, value) => {
      store[key] = value
    },
    removeItem: (key) => {
      delete store[key]
    },
  })
  return { client, store }
}

/** Lo que contesta la librería, pasando por alto las esperas entre un intento y otro. */
async function sessionOf(client: ReturnType<typeof setup>['client']) {
  const asked = client.auth.getSession()
  await vi.advanceTimersByTimeAsync(120_000)
  const { data } = await asked
  await client.auth.stopAutoRefresh()
  return data.session
}

const yesterday = () => Math.floor(Date.now() / 1000) - 8 * HOUR

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('al prender la compu', () => {
  it('sin internet no hay sesión todavía, pero la cuenta sigue siendo la guardada', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    const { client, store } = setup({ [KEY]: JSON.stringify(saved(yesterday())) })
    expect(await sessionOf(client)).toBeNull()
    expect(storedAccount(store)).toEqual({ id: 'u1', email: 'cocina@bar.test' })
  })

  it('si le cambiaron la contraseña, la guardada se borra: hay que entrar de nuevo', async () => {
    const refused = { error_code: 'refresh_token_not_found', msg: 'Refresh Token Not Found' }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => Response.json(refused, { status: 400 })),
    )
    const { client, store } = setup({ [KEY]: JSON.stringify(saved(yesterday())) })
    expect(await sessionOf(client)).toBeNull()
    expect(storedAccount(store)).toBeNull()
  })
})

describe('de quién es la sesión guardada', () => {
  it('sin nada guardado, de nadie', () => {
    expect(storedAccount({})).toBeNull()
  })

  it('un archivo a medias o de otra cosa no inventa una cuenta', () => {
    expect(storedAccount({ [KEY]: '{"refresh_tok' })).toBeNull()
    expect(storedAccount({ [KEY]: 'null' })).toBeNull()
    expect(storedAccount({ [KEY]: JSON.stringify({ user: { id: 'u1' } }) })).toBeNull()
    expect(storedAccount({ [KEY]: JSON.stringify({ refresh_token: 'r', user: null }) })).toBeNull()
    expect(storedAccount({ 'otra-cosa': JSON.stringify(saved(1)) })).toBeNull()
  })

  it('una cuenta sin mail igual es una cuenta', () => {
    const value = JSON.stringify({ refresh_token: 'r', user: { id: 'u2' } })
    expect(storedAccount({ [KEY]: value })).toEqual({ id: 'u2', email: null })
  })
})
