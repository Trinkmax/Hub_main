import { describe, expect, it } from 'vitest'
import { NO_SIGNAL, reach } from '@/lib/actions/reach'

describe('reach: una Server Action sin señal', () => {
  it('lo que contesta pasa igual', async () => {
    const saved = { ok: true as const, id: 'x' }
    expect(await reach(Promise.resolve(saved))).toBe(saved)
    const refused = { ok: false as const, message: 'Falta el precio.', field: 'price' }
    expect(await reach(Promise.resolve(refused))).toBe(refused)
  })

  it('si no llega, contesta como un error cualquiera en vez de voltear la pantalla', async () => {
    const lost = Promise.reject(new TypeError('Failed to fetch'))
    expect(await reach(lost)).toEqual({ ok: false, message: NO_SIGNAL })
    expect(await reach(Promise.reject(new Error('x')), 'No se ordenó.')).toEqual({
      ok: false,
      message: 'No se ordenó.',
    })
  })

  it('un redirect de la action sigue su camino', async () => {
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/login;307;',
    })
    await expect(reach(Promise.reject(redirect))).rejects.toBe(redirect)
  })
})
