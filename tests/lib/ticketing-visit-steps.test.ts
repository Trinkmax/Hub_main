import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Lo que recibe /api/entradas/paso. Lo que se fija: guarda el paso con su origen ya clasificado y sin nada de la persona
 * (ni IP ni navegador); contesta siempre 204; y no guarda lo que viene de otro sitio, de un robot, del equipo, ni a montones.
 */

const TENANT = '23cf2e05-ea4d-4004-adcf-6b2346b7d676'
const VISIT = '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const EXPERIENCE = '6fc40159-85fe-4b0d-a7ee-8c7ccac1ae5f'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0'

const inserts: Array<Record<string, unknown>> = []
let landingLookups = 0
let team = false
let insertError: { code: string } | null = null

vi.mock('@/lib/ip', () => ({ getRequestIp: async () => '200.1.2.3' }))
vi.mock('@/lib/ticketing/viewer', () => ({ viewerIsTeam: async () => team }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'landing_pages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            landingLookups += 1
            return { data: { id: 'landing-1' }, error: null }
          },
        }
        return chain
      }
      return {
        insert: async (row: Record<string, unknown>) => {
          inserts.push(row)
          return { error: insertError }
        },
      }
    },
  }),
}))

async function load() {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_LANDINGS_HOST', 'paginas.hubbar.com.ar')
  const mod = await import('@/lib/ticketing/visit-steps')
  const { _resetRateLimit } = await import('@/lib/rate-limit')
  _resetRateLimit()
  mod._resetVisitSteps()
  return mod
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://www.hubbar.com.ar/api/entradas/paso', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'user-agent': IPHONE, 'sec-fetch-site': 'same-origin', ...headers },
  })
}

const STEP = {
  tenant: TENANT,
  visit: VISIT,
  step: 'content',
  experience: EXPERIENCE,
  touch: {
    source: 'ig',
    medium: 'paid',
    campaign: 'Navidad',
    content: 'Grinch 1',
    fbclid: true,
    ref: 'l.instagram.com',
  },
}

beforeEach(() => {
  inserts.length = 0
  landingLookups = 0
  team = false
  insertError = null
})

describe('handleVisitStep', () => {
  it('guarda el paso con su origen y nada de la persona', async () => {
    const { handleVisitStep } = await load()
    const res = await handleVisitStep(post(STEP))
    expect(res.status).toBe(204)
    expect(inserts).toEqual([
      {
        tenant_id: TENANT,
        visit_id: VISIT,
        step: 'content',
        experience_id: EXPERIENCE,
        channel: 'meta_ads',
        campaign: 'Navidad',
        ad: 'Grinch 1',
        landing_page_id: null,
        mobile: true,
      },
    ])
  })

  it('de una página del bar: busca la página una vez y la recuerda', async () => {
    const { handleVisitStep } = await load()
    const body = { ...STEP, step: 'view', experience: null, touch: { desde: 'noche-coreana' } }
    await handleVisitStep(post(body))
    await handleVisitStep(post({ ...body, step: 'checkout' }))
    expect(inserts.map((row) => [row.channel, row.landing_page_id])).toEqual([
      ['pages', 'landing-1'],
      ['pages', 'landing-1'],
    ])
    expect(landingLookups).toBe(1)
  })

  it('no guarda lo de otro sitio, de un robot, del equipo, ni algo que no es un paso', async () => {
    const { handleVisitStep } = await load()
    await handleVisitStep(post(STEP, { 'sec-fetch-site': 'cross-site' }))
    await handleVisitStep(post(STEP, { 'user-agent': 'facebookexternalhit/1.1' }))
    await handleVisitStep(post(STEP, { 'user-agent': 'WhatsApp/2.24.1 A' }))
    await handleVisitStep(post(STEP, { 'user-agent': 'Mozilla/5.0 HeadlessChrome/140.0' }))
    await handleVisitStep(post(STEP, { 'user-agent': '' }))
    await handleVisitStep(post({ ...STEP, step: 'purchase' }))
    await handleVisitStep(post({ ...STEP, tenant: 'hub' }))
    await handleVisitStep(post('no es json'))
    await handleVisitStep(post('x'.repeat(5000)))
    team = true
    const res = await handleVisitStep(post(STEP))
    expect(res.status).toBe(204)
    expect(inserts).toEqual([])
  })

  it('un celular Cubot no es un robot', async () => {
    const { handleVisitStep, isBotAgent } = await load()
    const cubot = 'Mozilla/5.0 (Linux; Android 12; CUBOT X50) AppleWebKit/537.36 Chrome/120 Mobile'
    expect(isBotAgent(cubot)).toBe(false)
    await handleVisitStep(post(STEP, { 'user-agent': cubot }))
    expect(inserts).toHaveLength(1)
  })

  it('una IPv6 cuenta por su red: cambiar de dirección no saltea el tope', async () => {
    const { rateKeyForIp } = await load()
    expect(rateKeyForIp('200.1.2.3')).toBe('200.1.2.3')
    expect(rateKeyForIp('2800:810:4c0:1234:aaaa:bbbb:cccc:dddd')).toBe('2800:810:4c0:1234::/64')
    expect(rateKeyForIp('2800:810:4c0:1234::1')).toBe('2800:810:4c0:1234::/64')
    expect(rateKeyForIp('2800:0810:04c0:1234:0:0:0:9')).toBe('2800:810:4c0:1234::/64')
    expect(rateKeyForIp('[2001:db8::7]')).toBe('2001:db8:0:0::/64')
  })

  it('un cuerpo enorme por partes, sin decir cuánto mide, no se lee entero', async () => {
    const { handleVisitStep, readLimited } = await load()
    const chunks = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(1000)))
        controller.close()
      },
    })
    const big = new Request('https://www.hubbar.com.ar/api/entradas/paso', {
      method: 'POST',
      body: chunks,
      // @ts-expect-error: Node pide `duplex` para mandar un cuerpo por partes.
      duplex: 'half',
      headers: { 'user-agent': IPHONE, 'sec-fetch-site': 'same-origin' },
    })
    expect(await readLimited(big, 2_000)).toBeNull()
    expect(await readLimited(post(STEP), 2_000)).toBe(JSON.stringify(STEP))
    await handleVisitStep(post(STEP))
    expect(inserts).toHaveLength(1)
  })

  it('a montones desde la misma conexión, deja de guardar', async () => {
    const { handleVisitStep } = await load()
    for (let i = 0; i < 245; i++) await handleVisitStep(post(STEP))
    expect(inserts).toHaveLength(240)
  })

  it('si la base no lo acepta (un bar que no existe), contesta igual', async () => {
    const { handleVisitStep } = await load()
    insertError = { code: '23503' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await handleVisitStep(post(STEP))
    expect(res.status).toBe(204)
    expect(warn).toHaveBeenCalledWith('[ticketing.visitStep] no se guardó', {
      code: '23503',
      step: 'content',
    })
    warn.mockRestore()
  })

  it('un navegador viejo sin Sec-Fetch-Site pasa, y la compu no es celular', async () => {
    const { handleVisitStep } = await load()
    const req = new Request('https://www.hubbar.com.ar/api/entradas/paso', {
      method: 'POST',
      body: JSON.stringify(STEP),
      headers: {
        'user-agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      },
    })
    await handleVisitStep(req)
    expect(inserts[0]?.mobile).toBe(false)
  })
})
