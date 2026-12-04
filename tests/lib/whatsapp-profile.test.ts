import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/meta/crypto', () => ({ decryptToken: vi.fn(async () => 'TOKEN') }))
vi.mock('@/lib/meta/env', () => ({
  graphUrl: (path: string) => `https://graph.facebook.com/v23.0/${path.replace(/^\//, '')}`,
}))
vi.mock('@/lib/meta/platform-config', () => ({ loadMetaCredentials: vi.fn() }))

import {
  fetchWhatsAppProfile,
  humanizeProfileError,
  parseBusinessProfile,
  parsePhoneNumber,
  updateBusinessProfile,
  updateProfilePhoto,
} from '@/lib/meta/business-profile'
import { MetaApiError } from '@/lib/meta/errors'
import { loadMetaCredentials } from '@/lib/meta/platform-config'
import {
  chatTitle,
  nameStatusInfo,
  profilePatch,
  profileToForm,
  tidyWebsite,
  type WhatsAppNumber,
  whatsappProfileSchema,
} from '@/lib/meta/profile-form'

/**
 * El perfil del WhatsApp del bar contra Meta de mentira: leerlo, cambiarlo y ponerle la foto (dos pedidos para subirla y uno para
 * ponerla). Las formas de los pedidos son las de la doc oficial.
 */

const CHANNEL = {
  id: 'canal-1',
  external_account_id: 'WABA',
  external_phone_number_id: 'PHONE',
  encrypted_access_token: 'enc',
}

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

/** Un Meta que contesta en orden y anota qué le pidieron. */
function fakeMeta(...answers: Array<{ status?: number; body: unknown } | Error>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      })
      const answer = answers.shift() ?? { body: {} }
      if (answer instanceof Error) throw answer
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
    }),
  )
  return calls
}

const PROFILE = {
  data: [
    {
      about: 'De martes a domingo',
      address: 'Av. Siempre Viva 742',
      description: 'Coffee & bar',
      email: 'hola@bar.test',
      websites: ['https://bar.test/', 'https://www.instagram.com/bar/'],
      profile_picture_url: 'https://pps.whatsapp.net/foto.jpg',
      messaging_product: 'whatsapp',
    },
  ],
}
const NUMBER = {
  display_phone_number: '+54 9 351 555-1234',
  verified_name: 'Bar',
  name_status: 'APPROVED',
}

beforeEach(() => {
  vi.mocked(loadMetaCredentials).mockResolvedValue({
    appId: 'APP',
    appSecret: 'x',
    webhookVerifyToken: 'x',
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('leerlo', () => {
  it('la ficha y el nombre, con el token del canal', async () => {
    const calls = fakeMeta({ body: PROFILE }, { body: NUMBER })
    const result = await fetchWhatsAppProfile(CHANNEL)
    expect(result.profile).toEqual({
      about: 'De martes a domingo',
      address: 'Av. Siempre Viva 742',
      description: 'Coffee & bar',
      email: 'hola@bar.test',
      websites: ['https://bar.test/', 'https://www.instagram.com/bar/'],
      photoUrl: 'https://pps.whatsapp.net/foto.jpg',
    })
    expect(result.number).toMatchObject({
      verifiedName: 'Bar',
      nameStatus: 'APPROVED',
      newName: null,
    })
    expect(calls.map((call) => call.url)).toEqual([
      'https://graph.facebook.com/v23.0/PHONE/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites',
      'https://graph.facebook.com/v23.0/PHONE?fields=display_phone_number,verified_name,name_status,new_display_name,new_name_status',
    ])
    // El token va en el encabezado, nunca en la dirección.
    for (const call of calls) {
      expect(call.headers.Authorization).toBe('Bearer TOKEN')
      expect(call.url).not.toContain('TOKEN')
    }
  })

  it('una cuenta que no conoce el nombre nuevo igual muestra el resto', async () => {
    const calls = fakeMeta(
      { body: PROFILE },
      {
        status: 400,
        body: { error: { code: 100, message: 'nonexisting field (new_display_name)' } },
      },
      { body: NUMBER },
    )
    expect((await fetchWhatsAppProfile(CHANNEL)).number.verifiedName).toBe('Bar')
    expect(calls[2]?.url).toMatch(/fields=display_phone_number,verified_name,name_status$/)
  })

  it('un número recién conectado, sin nada cargado', () => {
    const empty = {
      about: '',
      address: '',
      description: '',
      email: '',
      websites: [],
      photoUrl: null,
    }
    expect(parseBusinessProfile({ data: [{ messaging_product: 'whatsapp' }] })).toEqual(empty)
    for (const odd of [null, {}, { data: [] }, { data: 'x' }, 'x']) {
      expect(parseBusinessProfile(odd)).toEqual(empty)
    }
    expect(parsePhoneNumber(null)).toEqual({
      displayPhone: null,
      verifiedName: null,
      nameStatus: null,
      newName: null,
      newNameStatus: null,
    })
  })

  it('sin conexión no le pide nada a Meta', async () => {
    const calls = fakeMeta()
    await expect(
      fetchWhatsAppProfile({ ...CHANNEL, encrypted_access_token: null }),
    ).rejects.toThrow('no está conectado')
    expect(calls).toEqual([])
  })
})

describe('cambiarlo', () => {
  const profile = parseBusinessProfile(PROFILE)

  it('viaja solo lo que cambió', async () => {
    const form = { ...profileToForm(profile), address: 'Otra 123', website2: '' }
    const patch = profilePatch(profile, whatsappProfileSchema.parse(form))
    expect(patch).toEqual({ address: 'Otra 123', websites: ['https://bar.test/'] })

    const calls = fakeMeta({ body: { success: true } })
    await updateBusinessProfile(CHANNEL, patch)
    expect(calls[0]).toMatchObject({
      url: 'https://graph.facebook.com/v23.0/PHONE/whatsapp_business_profile',
      method: 'POST',
      body: { messaging_product: 'whatsapp', ...patch },
    })
  })

  it('sin tocar nada no hay nada para mandar', () => {
    expect(profilePatch(profile, whatsappProfileSchema.parse(profileToForm(profile)))).toEqual({})
  })

  it('si Meta no confirma, es un error', async () => {
    fakeMeta({ body: {} })
    await expect(updateBusinessProfile(CHANNEL, { address: 'x' })).rejects.toThrow('no confirmó')
  })
})

describe('el formulario', () => {
  const base = { about: 'Bar', description: '', address: '', email: '', website1: '', website2: '' }

  it('la web se acepta como la escribe la gente', () => {
    expect(tidyWebsite(' instagram.com/hub ')).toBe('https://instagram.com/hub')
    expect(tidyWebsite('http://hub.com')).toBe('http://hub.com')
    expect(tidyWebsite('')).toBe('')
    expect(whatsappProfileSchema.parse({ ...base, website1: 'hub.com' }).website1).toBe(
      'https://hub.com',
    )
    for (const website1 of ['hola que tal', 'instagram', 'https://']) {
      expect(whatsappProfileSchema.safeParse({ ...base, website1 }).success, website1).toBe(false)
    }
  })

  it('los límites de WhatsApp', () => {
    expect(whatsappProfileSchema.safeParse({ ...base, about: 'a'.repeat(140) }).success).toBe(false)
    expect(whatsappProfileSchema.safeParse({ ...base, description: 'a'.repeat(513) }).success).toBe(
      false,
    )
    expect(whatsappProfileSchema.safeParse({ ...base, email: 'no es un mail' }).success).toBe(false)
    expect(whatsappProfileSchema.safeParse({ ...base, email: 'hola@bar.test' }).success).toBe(true)
    // Lo que falta es vacío, no un error.
    expect(whatsappProfileSchema.parse({ about: ' Bar ' })).toEqual(base)
  })
})

describe('la foto: subirla y ponerla', () => {
  const photo = { bytes: new Uint8Array([0xff, 0xd8, 1, 2, 3]), type: 'image/jpeg' as const }

  it('abre la subida, manda los bytes y pone la foto con el código que devuelve Meta', async () => {
    const calls = fakeMeta(
      { body: { id: 'upload:ABC?sig=XYZ' } },
      { body: { h: '4::codigo' } },
      { body: { success: true } },
    )
    await updateProfilePhoto(CHANNEL, photo)
    expect(calls).toHaveLength(3)
    expect(calls[0]).toMatchObject({
      url: 'https://graph.facebook.com/v23.0/APP/uploads?file_name=perfil.jpg&file_length=5&file_type=image%2Fjpeg',
      method: 'POST',
    })
    // Los bytes van crudos, con el encabezado OAuth y desde el principio: así lo pide la guía.
    expect(calls[1]).toMatchObject({
      url: 'https://graph.facebook.com/v23.0/upload:ABC?sig=XYZ',
      method: 'POST',
      headers: { Authorization: 'OAuth TOKEN', file_offset: '0' },
    })
    expect(calls[1]?.body).toBe(photo.bytes)
    expect(calls[2]).toMatchObject({
      url: 'https://graph.facebook.com/v23.0/PHONE/whatsapp_business_profile',
      body: { messaging_product: 'whatsapp', profile_picture_handle: '4::codigo' },
    })
  })

  it('si el canal se conectó con otra app, prueba con la dueña del token', async () => {
    const calls = fakeMeta(
      { status: 400, body: { error: { code: 100, message: 'Unsupported post request' } } },
      { body: { id: 'upload:ABC' } },
      { body: { h: '4::codigo' } },
      { body: { success: true } },
    )
    await updateProfilePhoto(CHANNEL, photo)
    expect(calls[1]?.url).toContain('/v23.0/app/uploads?')
  })

  it('sin la app configurada va directo con esa', async () => {
    vi.mocked(loadMetaCredentials).mockRejectedValue(new Error('Meta config incompleta'))
    const calls = fakeMeta(
      { body: { id: 'upload:A' } },
      { body: { h: 'h' } },
      { body: { success: true } },
    )
    await updateProfilePhoto(CHANNEL, photo)
    expect(calls[0]?.url).toContain('/v23.0/app/uploads?')
  })

  it('con el token vencido no insiste con otra app', async () => {
    const calls = fakeMeta({ status: 401, body: { error: { code: 190, message: 'expired' } } })
    await expect(updateProfilePhoto(CHANNEL, photo)).rejects.toMatchObject({ code: 190 })
    expect(calls).toHaveLength(1)
  })

  it('si falla a mitad de camino no toca la foto que había', async () => {
    const calls = fakeMeta(
      { body: { id: 'upload:ABC' } },
      { status: 500, body: { error: { code: 2, message: 'down' } } },
    )
    await expect(updateProfilePhoto(CHANNEL, photo)).rejects.toBeInstanceOf(MetaApiError)
    expect(calls).toHaveLength(2)

    fakeMeta({ body: { id: 'upload:ABC' } }, { body: {} })
    await expect(updateProfilePhoto(CHANNEL, photo)).rejects.toThrow('no devolvió su código')
  })
})

describe('el nombre, en una línea', () => {
  const number = (extra: Partial<WhatsAppNumber>): WhatsAppNumber => ({
    displayPhone: '+54 9 351 555-1234',
    verifiedName: 'Bar',
    nameStatus: null,
    newName: null,
    newNameStatus: null,
    ...extra,
  })

  it.each([
    ['APPROVED', 'ok', /aprobó/, false],
    ['PENDING_REVIEW', 'wait', /está revisando/, false],
    ['AVAILABLE_WITHOUT_REVIEW', 'wait', /todavía no revisó/, false],
    ['NONE', 'wait', /todavía no revisó/, false],
    ['DECLINED', 'action', /no aceptó/, true],
    ['EXPIRED', 'action', /venció/, true],
  ])('%s', (nameStatus, tone, text, managerLink) => {
    const info = nameStatusInfo(number({ nameStatus }))
    expect(info).toMatchObject({ tone, managerLink })
    expect(info?.text).toMatch(text)
  })

  it('un estado que no conocemos no inventa nada', () => {
    expect(nameStatusInfo(number({ nameStatus: 'ALGO_NUEVO' }))).toBeNull()
    expect(nameStatusInfo(number({}))).toBeNull()
  })

  it('con un nombre nuevo pedido, habla de ese', () => {
    const pending = nameStatusInfo(
      number({ nameStatus: 'APPROVED', newName: 'Bar Cerro', newNameStatus: 'PENDING_REVIEW' }),
    )
    expect(pending?.text).toContain('«Bar Cerro»')
    // El nuevo ya es el de siempre: manda el estado normal.
    expect(
      nameStatusInfo(number({ nameStatus: 'APPROVED', newName: 'Bar', newNameStatus: 'APPROVED' }))
        ?.tone,
    ).toBe('ok')
  })

  it('en la lista de chats sale el nombre solo si está aprobado', () => {
    expect(chatTitle(number({ nameStatus: 'APPROVED' }))).toBe('Bar')
    expect(chatTitle(number({ nameStatus: 'DECLINED' }))).toBe('+54 9 351 555-1234')
    expect(chatTitle(number({ displayPhone: null }))).toBe('Bar')
    expect(chatTitle(number({ displayPhone: null, verifiedName: null }))).toBe('Tu WhatsApp')
  })
})

describe('los errores, en palabras', () => {
  const say = (status: number, code?: number, extra = {}) =>
    humanizeProfileError(new MetaApiError(status, { code, message: 'raw', ...extra }))

  it('dice qué hacer', () => {
    expect(say(401, 190)).toContain('Reconectar')
    expect(say(403, 200)).toContain('aceptá todos')
    expect(say(400, 4)).toContain('Esperá unos minutos')
    expect(say(503)).toContain('Probá en un rato')
    expect(say(400, 100, { error_user_msg: 'La web no es válida.' })).toContain(
      'La web no es válida.',
    )
    expect(say(400, 100)).toContain('Revisá los datos')
    expect(humanizeProfileError(new Error('fetch failed'))).toBe(
      'WhatsApp no contestó. Probá en un rato.',
    )
  })
})
