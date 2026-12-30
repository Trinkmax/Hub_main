/** Volver a pedir la contraseña antes de algo que deja una puerta abierta (lib/auth/reauth.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { signInWithPassword, signOut, createClient } = vi.hoisted(() => {
  const signInWithPassword = vi.fn()
  const signOut = vi.fn()
  return {
    signInWithPassword,
    signOut,
    createClient: vi.fn(() => ({ auth: { signInWithPassword, signOut } })),
  }
})
vi.mock('@supabase/supabase-js', () => ({ createClient }))
vi.mock('@/lib/env', () => ({
  getSupabaseClientEnv: () => ({ url: 'https://base.test', anonKey: 'publica' }),
}))

import { typedPasswordRecently, withPassword } from '@/lib/auth/reauth'
import { _resetRateLimit } from '@/lib/rate-limit'

const PERSON = { userId: 'ana', email: 'ana@bar.test', password: 'la suya' }

beforeEach(() => {
  _resetRateLimit()
  signInWithPassword.mockReset().mockResolvedValue({ data: {}, error: null })
  signOut.mockReset().mockResolvedValue({ error: null })
  createClient.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('¿la puso recién?', () => {
  const NOW = Date.UTC(2026, 11, 30, 20)
  const claims = (method: string, minutes: number) => ({
    amr: [{ method, timestamp: NOW / 1000 - minutes * 60 }],
  })

  it('vale diez minutos', () => {
    expect(typedPasswordRecently(claims('password', 0), NOW)).toBe(true)
    expect(typedPasswordRecently(claims('password', 9.9), NOW)).toBe(true)
    expect(typedPasswordRecently(claims('password', 10), NOW)).toBe(false)
  })

  it('un PIN o un enlace no son la contraseña, y sin saber cómo entró es que no', () => {
    expect(typedPasswordRecently(claims('otp', 0), NOW)).toBe(false)
    for (const nothing of [null, {}, { amr: 'password' }, { amr: [] }]) {
      expect(typedPasswordRecently(nothing, NOW)).toBe(false)
    }
  })
})

describe('con la contraseña', () => {
  it('trabaja con un ingreso aparte, que no toca la sesión del navegador, y lo cierra', async () => {
    const run = vi.fn(async () => {
      expect(signOut).not.toHaveBeenCalled()
      return 7
    })
    expect(await withPassword(PERSON, run)).toEqual({ ok: true, value: 7 })
    expect(createClient).toHaveBeenCalledWith('https://base.test', 'publica', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: PERSON.email,
      password: PERSON.password,
    })
    // Solo ese: «global» le cerraría la sesión a la persona en todos lados.
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('lo cierra también si algo falla adentro', async () => {
    await expect(
      withPassword(PERSON, async () => {
        throw new Error('se cortó')
      }),
    ).rejects.toThrow('se cortó')
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('con otra no corre nada', async () => {
    const run = vi.fn()
    const answer = async (error: unknown) => {
      signInWithPassword.mockResolvedValueOnce({ data: {}, error })
      const checked = await withPassword(PERSON, run)
      return checked.ok ? '' : checked.message
    }
    expect(await answer({ code: 'invalid_credentials', status: 400 })).toMatch(
      /no es tu contraseña/,
    )
    expect(await answer({ status: 429 })).toMatch(/Demasiados intentos/)
    expect(await answer({ status: 503 })).toMatch(/No pudimos comprobar/)
    expect(run).not.toHaveBeenCalled()
  })

  it('a los ocho intentos se frena, y a otra persona no la frena', async () => {
    signInWithPassword.mockResolvedValue({ data: {}, error: { code: 'invalid_credentials' } })
    for (let i = 0; i < 8; i++) await withPassword(PERSON, vi.fn())
    expect(signInWithPassword).toHaveBeenCalledTimes(8)
    expect(await withPassword(PERSON, vi.fn())).toMatchObject({ ok: false })
    expect(signInWithPassword).toHaveBeenCalledTimes(8)
    await withPassword({ ...PERSON, userId: 'beto' }, vi.fn())
    expect(signInWithPassword).toHaveBeenCalledTimes(9)
  })
})
