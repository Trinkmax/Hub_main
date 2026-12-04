import { describe, expect, it, vi } from 'vitest'

const signOut = vi.fn(async () => ({ error: null }))
const forget = vi.fn()
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { signOut } }) }))
vi.mock('next/headers', () => ({ cookies: async () => ({ delete: forget }) }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))

describe('cerrar sesión', () => {
  it('cierra solo este equipo: la misma cuenta en otro (las comanderas, la caja) sigue adentro', async () => {
    const { signOutAction } = await import('@/components/shell/sign-out-action')
    await expect(signOutAction()).rejects.toThrow('redirect:/login')
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(forget).toHaveBeenCalled()
  })
})
