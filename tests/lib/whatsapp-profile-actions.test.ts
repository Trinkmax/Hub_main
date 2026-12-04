import { beforeEach, describe, expect, it, vi } from 'vitest'
import { factoryPermissions } from './_permissions'
import { MessagingDb } from './messaging-fake-db'

/** Cambiar el perfil del WhatsApp del bar: solo el dueño, solo el de su bar, y queda anotado qué cambió (no qué decía). */

const state = vi.hoisted(() => ({
  db: null as unknown as { client: () => unknown },
  role: 'owner' as string,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db.client() }))
vi.mock('@/lib/meta/business-profile', async (actual) => ({
  ...(await actual<typeof import('@/lib/meta/business-profile')>()),
  fetchWhatsAppProfile: vi.fn(),
  updateBusinessProfile: vi.fn(),
  updateProfilePhoto: vi.fn(),
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: 'bar-1', name: 'Bar', slug: 'bar' },
    role: state.role,
    permissions: factoryPermissions(state.role),
    user: { id: 'user-1' },
  })),
}))

import {
  fetchWhatsAppProfile,
  updateBusinessProfile,
  updateProfilePhoto,
} from '@/lib/meta/business-profile'
import { MetaApiError } from '@/lib/meta/errors'
import { saveWhatsAppPhoto, saveWhatsAppProfile } from '@/lib/meta/profile-actions'

const FORM = {
  about: 'De martes a domingo',
  description: 'Coffee & bar',
  address: 'Av. Siempre Viva 742',
  email: 'hola@bar.test',
  website1: 'bar.test',
  website2: '',
}

let db: MessagingDb

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.role = 'owner'
  db = new MessagingDb({
    channels: [
      {
        id: 'ajeno',
        tenant_id: 'bar-2',
        type: 'whatsapp',
        status: 'connected',
        encrypted_access_token: 'otro',
      },
      {
        id: 'canal-1',
        tenant_id: 'bar-1',
        type: 'whatsapp',
        status: 'connected',
        external_account_id: 'WABA',
        external_phone_number_id: 'PHONE',
        encrypted_access_token: 'enc',
      },
    ],
    audit_log: [],
  })
  state.db = db
  vi.mocked(fetchWhatsAppProfile).mockResolvedValue({
    profile: {
      about: 'Hola',
      description: 'Coffee & bar',
      address: '',
      email: '',
      websites: [],
      photoUrl: null,
    },
    number: {
      displayPhone: null,
      verifiedName: 'Bar',
      nameStatus: null,
      newName: null,
      newNameStatus: null,
    },
  })
})

describe('los datos', () => {
  it('manda lo que cambió al WhatsApp de este bar y anota cuáles', async () => {
    expect(await saveWhatsAppProfile('bar', FORM)).toMatchObject({ ok: true })
    expect(updateBusinessProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'canal-1' }), {
      about: 'De martes a domingo',
      address: 'Av. Siempre Viva 742',
      email: 'hola@bar.test',
      websites: ['https://bar.test'],
    })
    expect(db.written('audit_log')).toEqual([
      expect.objectContaining({
        tenant_id: 'bar-1',
        user_id: 'user-1',
        action: 'whatsapp_profile.updated',
        entity_id: 'canal-1',
        payload: { changed: ['about', 'address', 'email', 'websites'] },
      }),
    ])
  })

  it('el texto corto no puede quedar vacío si ya tenía uno', async () => {
    expect(await saveWhatsAppProfile('bar', { ...FORM, about: ' ' })).toMatchObject({
      ok: false,
      field: 'about',
    })
    expect(updateBusinessProfile).not.toHaveBeenCalled()
  })

  it('un dato mal cargado dice cuál y no llega a Meta', async () => {
    expect(await saveWhatsAppProfile('bar', { ...FORM, email: 'hola' })).toMatchObject({
      ok: false,
      field: 'email',
    })
    expect(fetchWhatsAppProfile).not.toHaveBeenCalled()
  })

  it('sin cambios no molesta a nadie', async () => {
    expect(
      await saveWhatsAppProfile('bar', { about: 'Hola', description: 'Coffee & bar' }),
    ).toMatchObject({ ok: true, message: expect.stringContaining('nada para cambiar') })
    expect(updateBusinessProfile).not.toHaveBeenCalled()
    expect(db.writes).toEqual([])
  })

  it('si Meta no contesta lo dice y no anota un cambio que no hubo', async () => {
    vi.mocked(updateBusinessProfile).mockRejectedValue(new MetaApiError(503, { message: 'down' }))
    expect(await saveWhatsAppProfile('bar', FORM)).toMatchObject({
      ok: false,
      message: expect.stringContaining('no contestó'),
    })
    expect(db.writes).toEqual([])
  })
})

describe('la foto', () => {
  const photo = (size = 640) => {
    const bytes = new Uint8Array(64)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    new DataView(bytes.buffer).setUint32(16, size)
    new DataView(bytes.buffer).setUint32(20, size)
    const form = new FormData()
    // El tipo que dice el navegador no importa: se mira el archivo.
    form.set('photo', new Blob([bytes], { type: 'text/html' }), 'x.html')
    return form
  }

  it('la sube con el tipo que es de verdad y queda anotado', async () => {
    expect(await saveWhatsAppPhoto('bar', photo())).toMatchObject({ ok: true })
    expect(updateProfilePhoto).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'canal-1' }),
      expect.objectContaining({ type: 'image/png' }),
    )
    expect(db.written('audit_log')[0]).toMatchObject({
      action: 'whatsapp_profile.photo_updated',
      payload: { size: 640, bytes: 64 },
    })
  })

  it('lo que no sirve no llega a Meta', async () => {
    const wrong = new FormData()
    wrong.set('photo', new Blob(['<script>alert(1)</script>'.padEnd(100)], { type: 'image/jpeg' }))
    expect(await saveWhatsAppPhoto('bar', wrong)).toMatchObject({
      ok: false,
      message: expect.stringContaining('JPG o PNG'),
    })
    const text = new FormData()
    text.set('photo', 'hola')
    expect(await saveWhatsAppPhoto('bar', text)).toMatchObject({ ok: false })
    expect(await saveWhatsAppPhoto('bar', photo(80))).toMatchObject({
      ok: false,
      message: expect.stringContaining('muy chica'),
    })
    expect(updateProfilePhoto).not.toHaveBeenCalled()
  })
})

describe('quién puede', () => {
  it('solo el dueño, aunque otro rol tenga Mensajería', async () => {
    for (const role of ['cashier', 'host', 'waiter', 'editor']) {
      state.role = role
      expect(await saveWhatsAppProfile('bar', FORM), role).toMatchObject({ ok: false })
      expect(await saveWhatsAppPhoto('bar', new FormData()), role).toMatchObject({ ok: false })
    }
    expect(fetchWhatsAppProfile).not.toHaveBeenCalled()
  })

  it('con WhatsApp desconectado lo dice', async () => {
    const own = db.rows('channels').find((row) => row.id === 'canal-1')
    if (own) own.status = 'disconnected'
    expect(await saveWhatsAppProfile('bar', FORM)).toMatchObject({
      ok: false,
      message: expect.stringContaining('no está conectado'),
    })
  })
})
