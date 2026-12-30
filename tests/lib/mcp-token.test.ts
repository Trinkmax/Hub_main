/**
 * El token que trae Claude, con la librería de Supabase de verdad: lo único simulado es la red. El de Claude vence cada
 * hora, y la puerta tiene que contestar «renovalo» (401), nunca caerse ni quedarse esperando.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openGate } from '@/lib/mcp/gate'
import { bearerClient } from '@/lib/supabase/acting'
import { CONNECTION, ORIGIN, TENANT, USER } from './mcp-kit'

const CLIENT = '00000000-0000-4000-8000-00000000eeee'
const KID = 'la-de-supabase'
const now = () => Math.floor(Date.now() / 1000)
const part = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
const HEADER = { alg: 'ES256', typ: 'JWT', kid: KID }
const PAYLOAD = { sub: USER, client_id: CLIENT, session_id: CLIENT, email: 'ana@bar.test' }
const NO_SIGNATURE = part('x'.repeat(64))

let keys: CryptoKeyPair
let jwk: JsonWebKey
beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  jwk = await crypto.subtle.exportKey('jwk', keys.publicKey)
})

async function signed(payload: object, header: object = HEADER): Promise<string> {
  const text = `${part(header)}.${part(payload)}`
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey,
    new TextEncoder().encode(text),
  )
  return `${text}.${Buffer.from(signature).toString('base64url')}`
}

/** Supabase, como contesta: las claves públicas, quién es (con un token que no reconoce, 403) y la sesión. */
const network = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input)
  if (pathname.endsWith('/jwks.json')) return Response.json({ keys: [{ ...jwk, kid: KID }] })
  if (pathname.endsWith('/user')) {
    return Response.json({ code: 403, error_code: 'bad_jwt', msg: 'invalid JWT' }, { status: 403 })
  }
  return Response.json({ ok: true, connection_id: CONNECTION, tenant_id: TENANT })
})
const visited = () => network.mock.calls.map(([url]) => new URL(String(url)).pathname)

const knock = async (token: string) => {
  const gate = await openGate(new Headers({ authorization: `Bearer ${token}` }), ORIGIN, 'hub')
  if (gate.kind !== 'response') return { kind: gate.kind }
  const { status, headers } = gate.response
  return { kind: gate.kind, status, challenge: headers.get('www-authenticate') ?? '' }
}
const RENEW = {
  kind: 'response',
  status: 401,
  challenge: expect.stringContaining('error="invalid_token"'),
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://base.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'publica')
  vi.stubGlobal('fetch', network)
  network.mockClear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('el token de Claude', () => {
  it('sano, entra', async () => {
    expect(await knock(await signed({ ...PAYLOAD, exp: now() + 600 }))).toEqual({ kind: 'open' })
    expect(visited()).toContain('/rest/v1/rpc/claude_session')
  })

  it('vencido, se le pide que lo renueve, sin preguntarle nada a la base', async () => {
    expect(await knock(await signed({ ...PAYLOAD, exp: now() - 1 }))).toEqual(RENEW)
    expect(network).not.toHaveBeenCalled()
  })

  it('con la firma de otro, no entra', async () => {
    const [header, payload] = (await signed({ ...PAYLOAD, exp: now() + 600 })).split('.')
    expect(await knock(`${header}.${payload}.${NO_SIGNATURE}`)).toEqual(RENEW)
    expect(visited()).not.toContain('/rest/v1/rpc/claude_session')
  })

  it.each([
    ['sin vencimiento', () => `${part(HEADER)}.${part(PAYLOAD)}.${NO_SIGNATURE}`],
    ['que no es un JSON', () => 'cualquiera.cosa.mala'],
    ['vacío por dentro', () => `${part('null')}.${part('null')}.${NO_SIGNATURE}`],
    ['con letras rotas', () => `_w.gA.${NO_SIGNATURE}`],
    ['cortado', () => 'abc'],
  ])('%s, se le pide entrar de nuevo', async (_, token) => {
    expect(await knock(token())).toEqual(RENEW)
    expect(network).not.toHaveBeenCalled()
  })

  it.each([
    ['una clave que no conocemos', { ...HEADER, kid: 'otra' }],
    ['una firma compartida', { alg: 'HS256', typ: 'JWT' }],
    ['ninguna firma', { alg: 'none' }],
  ])('con %s, lo decide Auth de una sola vez', async (_, header) => {
    const token = `${part(header)}.${part({ ...PAYLOAD, exp: now() + 600 })}.${NO_SIGNATURE}`
    expect(await knock(token)).toEqual(RENEW)
    expect(visited().filter((path) => path.endsWith('/user'))).toHaveLength(1)
    expect(network.mock.calls.length).toBeLessThanOrEqual(2)
  })
})

it('si vence en el medio de un pedido, «quién es» contesta que nadie: no tira un error', async () => {
  const { data, error } = await bearerClient(
    await signed({ ...PAYLOAD, exp: now() - 1 }),
  ).auth.getUser()
  expect(data.user).toBeNull()
  expect(error?.name).toBe('AuthInvalidJwtError')
})
