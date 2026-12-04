import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mockeamos crypto.decryptToken antes de importar los senders.
vi.mock('@/lib/meta/crypto', () => ({
  encryptToken: vi.fn(async (s: string) => `enc(${s})`),
  decryptToken: vi.fn(async (_s: string) => 'TEST_ACCESS_TOKEN'),
}))

vi.mock('@/lib/meta/env', async () => {
  return {
    getMetaConfig: async () => ({
      appId: 'APP',
      appSecret: 'SECRET',
      webhookVerifyToken: 'VERIFY',
      graphVersion: 'v23.0',
      tokenKey: 'KEY',
      appUrl: 'https://app.test',
    }),
    graphUrl: (path: string) => `https://graph.facebook.com/v23.0/${path.replace(/^\//, '')}`,
    instagramGraphUrl: (path: string) =>
      `https://graph.instagram.com/v23.0/${path.replace(/^\//, '')}`,
  }
})

import { isRetryableMetaError, MetaApiError, mapMetaErrorToStatus } from '@/lib/meta/errors'
import { sendDM } from '@/lib/meta/instagram'
import { sendOtpTemplate, sendTemplate, sendText } from '@/lib/meta/whatsapp'

type FetchArgs = { url: string; init: RequestInit }

function mockFetchOnce(handler: (args: FetchArgs) => { status: number; body: unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const res = handler({ url, init })
      return new Response(JSON.stringify(res.body), {
        status: res.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

const WA_CHANNEL = {
  id: 'ch1',
  external_phone_number_id: 'PHONE_ID',
  external_account_id: 'WABA_ID',
  encrypted_access_token: 'enc_token',
}

const IG_CHANNEL = {
  id: 'ch2',
  external_account_id: 'IG_USER_ID',
  encrypted_access_token: 'enc_token',
}

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('whatsapp.sendText', () => {
  it('manda payload de texto al endpoint correcto y devuelve message id', async () => {
    let captured: FetchArgs | null = null
    mockFetchOnce((args) => {
      captured = args
      return { status: 200, body: { messages: [{ id: 'wamid.OUT1' }] } }
    })

    const res = await sendText(WA_CHANNEL, '5491145551234', 'Hola!')
    expect(res.meta_message_id).toBe('wamid.OUT1')
    if (!captured) throw new Error('fetch was not called')
    const args = captured as FetchArgs
    expect(args.url).toBe('https://graph.facebook.com/v23.0/PHONE_ID/messages')
    expect(args.init.method).toBe('POST')
    const body = JSON.parse(String(args.init.body))
    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '5491145551234',
      type: 'text',
      text: { body: 'Hola!' },
    })
    const headers = args.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer TEST_ACCESS_TOKEN')
  })

  it('un error de Meta llega con un motivo que se entiende', async () => {
    mockFetchOnce(() => ({
      status: 400,
      body: {
        error: {
          message: 'Re-engagement message',
          type: 'OAuthException',
          code: 131047,
        },
      },
    }))

    await expect(sendText(WA_CHANNEL, '54900', 'Hola')).rejects.toBeInstanceOf(MetaApiError)
    try {
      await sendText(WA_CHANNEL, '54900', 'Hola')
    } catch (e) {
      const mapped = mapMetaErrorToStatus(e as MetaApiError)
      expect(mapped.status).toBe('failed')
      expect(mapped.reason).toMatch(/24 h/)
    }
  })

  // 131026 es «no se puede entregar» (casi siempre, un número sin WhatsApp) y no la ventana de 24 h, que es 131047.
  it('un número sin WhatsApp no se confunde con la ventana de 24 h', () => {
    const { reason } = mapMetaErrorToStatus(
      new MetaApiError(400, { code: 131026, message: 'Message undeliverable' }),
    )
    expect(reason).toMatch(/puede no tener WhatsApp/)
    expect(reason).not.toMatch(/24 h/)
  })

  it('solo se reintenta lo que se puede arreglar solo', () => {
    const retry = (status: number, code?: number) =>
      isRetryableMetaError(new MetaApiError(status, { code, message: 'x' }))
    expect(retry(503)).toBe(true)
    for (const code of [4, 80007, 130429, 131016, 131056]) expect(retry(400, code)).toBe(true)
    for (const code of [100, 190, 131026, 131049, 131050, 132000, 132001, 132015]) {
      expect(retry(400, code)).toBe(false)
    }
  })
})

describe('whatsapp.sendTemplate', () => {
  it('arma componente body con variables', async () => {
    let captured: FetchArgs | null = null
    mockFetchOnce((args) => {
      captured = args
      return { status: 200, body: { messages: [{ id: 'wamid.T1' }] } }
    })

    await sendTemplate(WA_CHANNEL, '5491100', 'welcome', 'es_AR', ['Juan', '500'])
    if (!captured) throw new Error('fetch not called')
    const body = JSON.parse(String((captured as FetchArgs).init.body))
    expect(body.template).toMatchObject({
      name: 'welcome',
      language: { code: 'es_AR' },
    })
    expect(body.template.components[0]).toMatchObject({
      type: 'body',
      parameters: [
        { type: 'text', text: 'Juan' },
        { type: 'text', text: '500' },
      ],
    })
  })

  it('omite componentes cuando no hay variables', async () => {
    let captured: FetchArgs | null = null
    mockFetchOnce((args) => {
      captured = args
      return { status: 200, body: { messages: [{ id: 'wamid.T2' }] } }
    })

    await sendTemplate(WA_CHANNEL, '5491100', 'noop', 'es_AR', [])
    if (!captured) throw new Error('fetch not called')
    const body = JSON.parse(String((captured as FetchArgs).init.body))
    expect(body.template.components).toBeUndefined()
  })
})

describe('whatsapp.sendOtpTemplate', () => {
  it('manda el código dos veces: en el cuerpo y en el botón "Copiar código"', async () => {
    let captured: FetchArgs | null = null
    mockFetchOnce((args) => {
      captured = args
      return { status: 200, body: { messages: [{ id: 'wamid.OTP' }] } }
    })

    const res = await sendOtpTemplate(
      WA_CHANNEL,
      '5491100',
      'hub_codigo_recuperacion',
      'es_AR',
      '482913',
    )
    expect(res.meta_message_id).toBe('wamid.OTP')
    if (!captured) throw new Error('fetch not called')
    const body = JSON.parse(String((captured as FetchArgs).init.body))
    expect(body.type).toBe('template')
    expect(body.template.name).toBe('hub_codigo_recuperacion')
    expect(body.template.language).toEqual({ code: 'es_AR' })
    expect(body.template.components).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: '482913' }],
      },
    ])
  })
})

describe('instagram.sendDM', () => {
  it('manda DM contra graph.instagram.com con la forma correcta', async () => {
    let captured: FetchArgs | null = null
    mockFetchOnce((args) => {
      captured = args
      return { status: 200, body: { recipient_id: 'X', message_id: 'mid.OUT1' } }
    })

    const res = await sendDM(IG_CHANNEL, 'IGSID_123', 'hola')
    expect(res.meta_message_id).toBe('mid.OUT1')
    if (!captured) throw new Error('fetch not called')
    const args = captured as FetchArgs
    expect(args.url).toBe('https://graph.instagram.com/v23.0/IG_USER_ID/messages')
    const body = JSON.parse(String(args.init.body))
    expect(body).toEqual({
      recipient: { id: 'IGSID_123' },
      message: { text: 'hola' },
    })
  })
})
