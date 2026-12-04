import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { factoryPermissions } from './_permissions'
import { MessagingDb, type Row } from './messaging-fake-db'

/**
 * Armar la receta de cumpleaños de punta a punta, con Meta de mentira: qué se le manda a revisar, que quede apagada, que no se
 * pueda prender sin todo en regla y que cambiarle el mensaje no la apague ni le mande a Meta un texto repetido.
 */

const state = vi.hoisted(() => ({
  db: null as unknown as { client: () => unknown },
  role: 'owner' as string,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db.client() }))
vi.mock('@/lib/meta/crypto', () => ({ decryptToken: vi.fn(async () => 'TOKEN') }))
vi.mock('@/lib/meta/env', () => ({
  graphUrl: (path: string) => `https://graph.facebook.com/v23.0/${path}`,
}))
vi.mock('@/lib/meta/http', () => ({ metaFetch: vi.fn() }))
vi.mock('@/lib/landings/urls', () => ({ getLandingsBase: async () => 'https://paginas.bar.test' }))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: 'bar-1', name: 'Bar', slug: 'bar', timezone: 'America/Argentina/Cordoba' },
    role: state.role,
    permissions: factoryPermissions(state.role),
    user: { id: 'user-1' },
  })),
}))

import { birthdayMessage } from '@/lib/flows/birthday-recipe'
import {
  checkBirthdayRecipe,
  sendBirthdayRecipe,
  setBirthdayRecipeActive,
} from '@/lib/flows/recipe-actions'
import { getBirthdayRecipeFacts, getBirthdayRecipeFlow } from '@/lib/flows/recipe-queries'
import { flowTriggerConfigSchema } from '@/lib/flows/schemas'
import { MetaApiError } from '@/lib/meta/errors'
import { metaFetch } from '@/lib/meta/http'

const meta = vi.mocked(metaFetch)
const BODY = birthdayMessage({
  daysBefore: 30,
  minPeople: 15,
  gift: 'una torta y un champán',
  phone: '+5493515551234',
  barName: 'Bar',
  branchCount: 2,
})
const INPUT = {
  daysBefore: 30,
  sendHour: 11,
  body: BODY,
  pageUrl: 'https://paginas.bar.test/cumples',
  pageLabel: 'Ver cómo festejar',
}

let db: MessagingDb
const flows = () => db.rows('flows')
const templates = () => db.rows('message_templates')
const node = (kind: string) => db.rows('flow_nodes').find((row) => row.kind === kind)
const creations = () => meta.mock.calls.filter(([, init]) => init?.method === 'POST')
const audit = () => db.written('audit_log').map((row) => row.action)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.role = 'owner'
  db = new MessagingDb({
    channels: [
      {
        id: 'c0000000-0000-4000-8000-000000000001',
        tenant_id: 'bar-1',
        type: 'whatsapp',
        status: 'connected',
        external_account_id: 'WABA',
        external_phone_number_id: 'PHONE',
        encrypted_access_token: 'enc',
      },
    ],
    flows: [],
    flow_nodes: [],
    flow_edges: [],
    flow_executions: [],
    flow_execution_events: [],
    message_templates: [],
    audit_log: [],
  })
  state.db = db
  meta.mockImplementation(async (_url, init) =>
    init?.method === 'POST' ? { id: 'meta-1', status: 'PENDING' } : { status: 'PENDING' },
  )
})

describe('mandarla a revisar', () => {
  it('le manda a Meta el mensaje como promoción y deja la automatización armada y apagada', async () => {
    const result = await sendBirthdayRecipe('bar', INPUT)
    expect(result).toMatchObject({
      ok: true,
      message: expect.stringContaining('Cuando lo aprueben, prendela'),
    })

    expect(creations()).toHaveLength(1)
    const [url, init] = creations()[0] ?? []
    expect(url).toBe('https://graph.facebook.com/v23.0/WABA/message_templates')
    expect(init?.body).toMatchObject({
      name: 'cumple_antes',
      language: 'es_AR',
      category: 'MARKETING',
      parameter_format: 'positional',
      components: [
        { type: 'BODY', text: BODY, example: { body_text: [['Juan']] } },
        { type: 'FOOTER', text: 'Respondé BAJA y no te mandamos más promos.' },
        {
          type: 'BUTTONS',
          buttons: [{ type: 'URL', text: 'Ver cómo festejar', url: INPUT.pageUrl }],
        },
      ],
    })

    expect(flows()).toHaveLength(1)
    expect(flows()[0]).toMatchObject({
      tenant_id: 'bar-1',
      trigger_type: 'birthday',
      active: false,
      trigger_config: { type: 'birthday', offset_days: -30, send_hour: 11, recipe: 'cumple_antes' },
    })
    expect(node('send_template')?.config).toEqual({
      channel_id: 'c0000000-0000-4000-8000-000000000001',
      template_id: templates()[0]?.id,
      variables: [],
    })
    expect(db.rows('flow_edges')).toEqual([
      expect.objectContaining({
        source_node_id: node('trigger')?.id,
        target_node_id: node('send_template')?.id,
      }),
    ])
    expect(audit()).toEqual(['template_created', 'flow_recipe.created'])
  })

  it('lo que queda guardado es lo que después lee su pantalla', async () => {
    await sendBirthdayRecipe('bar', { ...INPUT, daysBefore: 15, sendHour: 18 })
    const flow = await getBirthdayRecipeFlow('bar-1')
    expect(flow).toMatchObject({ active: false, daysBefore: 15, sendHour: 18, sent: 0 })
    expect(flow?.template).toMatchObject({
      status: 'pending',
      metaTemplateId: 'meta-1',
      message: { body: BODY, button: { url: INPUT.pageUrl } },
    })
    // Y el editor la puede guardar sin perder de dónde salió.
    expect(flowTriggerConfigSchema.parse(flows()[0]?.trigger_config)).toMatchObject({
      recipe: 'cumple_antes',
      send_hour: 18,
    })
  })

  it('con la página y los datos mal no llega a Meta', async () => {
    expect(await sendBirthdayRecipe('bar', { ...INPUT, sendHour: 23 })).toMatchObject({
      ok: false,
      field: 'sendHour',
    })
    expect(
      await sendBirthdayRecipe('bar', { ...INPUT, pageUrl: 'https://wa.me/5493515551234' }),
    ).toMatchObject({ ok: false, field: 'pageUrl' })
    expect(await sendBirthdayRecipe('bar', null)).toMatchObject({ ok: false })
    expect(meta).not.toHaveBeenCalled()
    expect(flows()).toEqual([])
  })

  it('sin WhatsApp conectado no hace nada', async () => {
    const [channel] = db.rows('channels')
    if (channel) channel.status = 'disconnected'
    expect(await sendBirthdayRecipe('bar', INPUT)).toMatchObject({
      ok: false,
      message: expect.stringContaining('conectar WhatsApp'),
    })
    expect(meta).not.toHaveBeenCalled()
  })

  it('si el nombre está tomado en Meta prueba con el que sigue', async () => {
    meta.mockRejectedValueOnce(
      new MetaApiError(400, {
        code: 100,
        error_subcode: 2388023,
        message: 'Invalid parameter',
        error_user_msg: 'The message template language is being deleted.',
      }),
    )
    expect((await sendBirthdayRecipe('bar', INPUT)).ok).toBe(true)
    expect(creations().map(([, init]) => (init?.body as Row).name)).toEqual([
      'cumple_antes',
      'cumple_antes_2',
    ])
    expect(templates().map((row) => row.name)).toEqual(['cumple_antes_2'])
  })

  it('un rechazo de Meta se explica y no deja nada a medias', async () => {
    meta.mockRejectedValue(new MetaApiError(400, { code: 190, message: 'Session expired' }))
    const result = await sendBirthdayRecipe('bar', INPUT)
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('Reconectá') })
    expect(flows()).toEqual([])
    expect(audit()).toEqual([])
  })

  it('tocar dos veces no arma dos: usa el mismo mensaje y la misma automatización', async () => {
    await sendBirthdayRecipe('bar', INPUT)
    await sendBirthdayRecipe('bar', INPUT)
    expect(creations()).toHaveLength(1)
    expect(flows()).toHaveLength(1)
    expect(db.rows('flow_nodes')).toHaveLength(2)
  })

  it('quien no tiene Mensajería no puede', async () => {
    state.role = 'kitchen'
    expect(await sendBirthdayRecipe('bar', INPUT)).toMatchObject({ ok: false })
    expect(await setBirthdayRecipeActive('bar', true)).toMatchObject({ ok: false })
    expect(await checkBirthdayRecipe('bar')).toMatchObject({ ok: false })
    expect(meta).not.toHaveBeenCalled()
    expect(db.writes).toEqual([])
  })
})

describe('prenderla', () => {
  const approve = () => {
    for (const row of templates()) row.status = 'approved'
  }

  beforeEach(async () => {
    await sendBirthdayRecipe('bar', INPUT)
    db.writes.length = 0
  })

  it('sin la aprobación de Meta no se puede: antes de decir que no, pregunta', async () => {
    expect(await setBirthdayRecipeActive('bar', true)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Meta tiene que aprobar'),
    })
    expect(meta).toHaveBeenLastCalledWith(
      'https://graph.facebook.com/v23.0/meta-1?fields=status,rejected_reason',
      expect.objectContaining({ accessToken: 'TOKEN' }),
    )
    expect(flows()[0]?.active).toBe(false)
  })

  it('aprobada, se prende, queda anotado y se puede pausar', async () => {
    approve()
    expect(await setBirthdayRecipeActive('bar', true)).toMatchObject({ ok: true })
    expect(flows()[0]?.active).toBe(true)
    expect(await setBirthdayRecipeActive('bar', false)).toMatchObject({
      ok: true,
      message: expect.stringContaining('pausa'),
    })
    expect(flows()[0]?.active).toBe(false)
    expect(audit()).toEqual(['flow.activated', 'flow.paused'])
  })

  it('si Meta la aprobó recién, alcanza con tocar «Prenderla»', async () => {
    meta.mockResolvedValue({ status: 'APPROVED', rejected_reason: 'NONE' })
    expect(await setBirthdayRecipeActive('bar', true)).toMatchObject({ ok: true })
    expect(templates()[0]?.status).toBe('approved')
  })

  it('con WhatsApp desconectado, no; pausarla se puede siempre', async () => {
    approve()
    const [channel] = db.rows('channels')
    if (channel) channel.status = 'disconnected'
    expect(await setBirthdayRecipeActive('bar', true)).toMatchObject({ ok: false })
    expect(await setBirthdayRecipeActive('bar', false)).toMatchObject({ ok: true })
  })

  it('cambiarle el texto manda uno nuevo y sigue prendida: espera a que lo aprueben', async () => {
    approve()
    await setBirthdayRecipeActive('bar', true)
    const result = await sendBirthdayRecipe('bar', {
      ...INPUT,
      body: '¡Hola {{1}}! Se viene tu cumple: festejalo en Bar y brindamos con vos.',
    })
    expect(result).toMatchObject({
      ok: true,
      message: expect.stringContaining('le llega cuando lo aprueben'),
    })
    expect(flows()).toHaveLength(1)
    expect(flows()[0]?.active).toBe(true)
    expect(templates().map((row) => row.name)).toEqual(['cumple_antes', 'cumple_antes_2'])
    expect((node('send_template')?.config as Row).template_id).toBe(templates()[1]?.id)
  })

  it('cambiar solo el botón se frena antes de mandarlo: Meta rechaza un texto repetido', async () => {
    approve()
    await setBirthdayRecipeActive('bar', true)
    const result = await sendBirthdayRecipe('bar', {
      ...INPUT,
      pageUrl: 'https://paginas.bar.test/otra',
    })
    expect(result).toMatchObject({
      ok: false,
      field: 'body',
      message: expect.stringContaining('Meta no acepta dos iguales'),
    })
    expect(creations()).toHaveLength(1)
    // La que estaba andando sigue igual.
    expect(flows()[0]?.active).toBe(true)
    expect((node('send_template')?.config as Row).template_id).toBe(templates()[0]?.id)
  })

  it('el mismo texto que Meta ya rechazó no se manda de nuevo', async () => {
    for (const row of templates()) row.status = 'rejected'
    const result = await sendBirthdayRecipe('bar', INPUT)
    expect(result).toMatchObject({
      ok: false,
      field: 'body',
      message: expect.stringContaining('ya rechazó este texto'),
    })
    expect(creations()).toHaveLength(1)
  })

  it('si Meta dice que no en el momento, lo que andaba no se toca', async () => {
    approve()
    await setBirthdayRecipeActive('bar', true)
    meta.mockResolvedValueOnce({ id: 'meta-2', status: 'REJECTED' })
    const result = await sendBirthdayRecipe('bar', {
      ...INPUT,
      body: '¡Hola {{1}}! COMPRÁ YA, última oportunidad de tu vida entera.',
    })
    expect(result).toMatchObject({ ok: false, field: 'body' })
    expect((node('send_template')?.config as Row).template_id).toBe(templates()[0]?.id)
    expect(flows()[0]?.active).toBe(true)
  })

  it('si habían sacado el paso del mensaje, lo rearma y sigue como estaba', async () => {
    approve()
    await setBirthdayRecipeActive('bar', true)
    db.tables.flow_nodes = db.rows('flow_nodes').filter((row) => row.kind === 'trigger')
    db.tables.flow_edges = []
    const result = await sendBirthdayRecipe('bar', INPUT)
    expect(result).toMatchObject({ ok: true, message: 'Guardado. Sigue prendida.' })
    expect(flows()[0]?.active).toBe(true)
    expect((node('send_template')?.config as Row).template_id).toBe(templates()[0]?.id)
  })

  it('si la base no deja leer los pasos, no la rearma: se perderían los que le sumaron', async () => {
    approve()
    db.rows('flow_nodes').push({
      id: 'n-etiqueta',
      flow_id: flows()[0]?.id,
      kind: 'add_tag',
      config: { tag_id: 'd0000000-0000-4000-8000-000000000001' },
    })
    db.failingReads.set('flow_nodes', 1)
    expect(await sendBirthdayRecipe('bar', { ...INPUT, sendHour: 19 })).toMatchObject({ ok: false })
    expect(db.rows('flow_nodes')).toHaveLength(3)
  })

  it('con un paso sumado a medio armar no se prende', async () => {
    approve()
    db.rows('flow_nodes').push({
      id: 'n-etiqueta',
      flow_id: flows()[0]?.id,
      kind: 'add_tag',
      config: { tag_id: '' },
    })
    db.rows('flow_edges').push({
      id: 'e-etiqueta',
      flow_id: flows()[0]?.id,
      source_node_id: node('send_template')?.id,
      target_node_id: 'n-etiqueta',
      source_handle: null,
    })
    expect(await setBirthdayRecipeActive('bar', true)).toEqual({
      ok: false,
      message: 'Todavía no se puede. Al paso «Poner etiqueta» le falta completar algo.',
    })
    expect(flows()[0]?.active).toBe(false)
  })

  it('cuántos mensajes están esperando y por qué', async () => {
    expect((await getBirthdayRecipeFlow('bar-1'))?.waiting).toBeNull()
    const execution = (extra: Row) => ({
      tenant_id: 'bar-1',
      flow_id: flows()[0]?.id,
      status: 'running',
      error: null,
      next_run_at: '2026-12-04T15:00:00Z',
      ...extra,
    })
    db.tables.flow_executions = [
      execution({ id: '1' }),
      execution({ id: '2', error: 'WhatsApp no está conectado.' }),
      execution({
        id: '3',
        error: 'Falta el medio de pago.',
        next_run_at: '2026-12-04T16:00:00Z',
      }),
      execution({ id: '4', error: 'No salió a tiempo.', status: 'failed' }),
    ]
    ;(flows()[0] as Row).active = true
    expect((await getBirthdayRecipeFlow('bar-1'))?.waiting).toEqual({
      count: 2,
      reason: 'Falta el medio de pago.',
    })
  })

  it('en pausa, los que todavía pueden salir si la prenden', async () => {
    vi.setSystemTime(new Date('2026-12-04T15:00:00Z'))
    onTestFinished(() => void vi.useRealTimers())
    const execution = (id: string, next_run_at: string) => ({
      id,
      tenant_id: 'bar-1',
      flow_id: flows()[0]?.id,
      status: 'running',
      error: null,
      next_run_at,
    })
    db.tables.flow_executions = [
      execution('ayer', '2026-12-03T14:00:00.000Z'),
      execution('hace un mes: ya no sale', '2026-11-04T14:00:00.000Z'),
      execution('todavía no le toca', '2026-12-10T14:00:00.000Z'),
    ]
    expect((await getBirthdayRecipeFlow('bar-1'))?.waiting).toEqual({
      count: 1,
      reason: 'La automatización está en pausa.',
    })
  })

  it('cambiar solo la hora no la apaga ni manda nada a revisar', async () => {
    approve()
    await setBirthdayRecipeActive('bar', true)
    const result = await sendBirthdayRecipe('bar', { ...INPUT, sendHour: 19 })
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining('Sigue prendida') })
    expect(creations()).toHaveLength(1)
    expect(flows()[0]).toMatchObject({ active: true, trigger_config: { send_hour: 19 } })
  })
})

describe('«¿Ya lo aprobaron?»', () => {
  beforeEach(async () => {
    await sendBirthdayRecipe('bar', INPUT)
  })

  it.each([
    [{ status: 'PENDING' }, true, /Todavía/],
    [{ status: 'APPROVED', rejected_reason: 'NONE' }, true, /Aprobado/],
    [{ status: 'REJECTED', rejected_reason: 'PROMOTIONAL' }, false, /demasiado promocional/],
    [{ status: 'REJECTED', rejected_reason: 'OTRO' }, false, /no dijo el motivo/],
    [{ status: 'PAUSED' }, false, /pausó/],
  ])('%o', async (answer, ok, text) => {
    meta.mockResolvedValue(answer)
    const result = await checkBirthdayRecipe('bar')
    expect(result.ok).toBe(ok)
    expect(result.message).toMatch(text)
  })

  it('si Meta no contesta lo dice y no cambia nada', async () => {
    meta.mockRejectedValue(new Error('timeout'))
    expect(await checkBirthdayRecipe('bar')).toEqual({
      ok: false,
      message: 'Meta no contestó. Probá en un rato.',
    })
    expect(templates()[0]?.status).toBe('pending')
  })
})

describe('lo propio del bar', () => {
  it('sucursales, número de reservas, páginas y a cuántos les llega; nunca de otro bar', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-04T11:00:00-03:00'))
    const person = (birthdate: string | null, extra: Row = {}) => ({
      id: crypto.randomUUID(),
      tenant_id: 'bar-1',
      birthdate,
      opt_in_marketing: true,
      is_blocked: false,
      deleted_at: null,
      ...extra,
    })
    db.tables.branches = [
      { id: 'a', tenant_id: 'bar-1', active: true },
      { id: 'b', tenant_id: 'bar-1', active: true },
      { id: 'c', tenant_id: 'bar-1', active: false },
      { id: 'd', tenant_id: 'bar-2', active: true },
    ]
    db.tables.ticketing_settings = [{ tenant_id: 'bar-1', contact_whatsapp: '+54 9 351 555-1234' }]
    db.tables.landing_pages = [
      {
        tenant_id: 'bar-1',
        slug: 'noche',
        title: 'Noche',
        published: true,
        updated_at: '2026-12-02',
      },
      {
        tenant_id: 'bar-1',
        slug: 'cumples',
        title: 'Festejá',
        published: true,
        updated_at: '2026-01-01',
      },
      {
        tenant_id: 'bar-1',
        slug: 'borrador',
        title: 'Cumple',
        published: false,
        updated_at: '2026-12-03',
      },
      {
        tenant_id: 'bar-2',
        slug: 'cumple-ajeno',
        title: 'Cumple',
        published: true,
        updated_at: '2026-12-03',
      },
    ]
    db.tables.customers = [
      person('1990-01-10'),
      person('1990-06-10'),
      person(null),
      person('1990-01-10', { opt_in_marketing: false }),
      person('1990-01-10', { is_blocked: true }),
      person('1990-01-10', { deleted_at: '2026-01-01' }),
      person('1990-01-10', { tenant_id: 'bar-2' }),
    ]
    expect(
      await getBirthdayRecipeFacts({ id: 'bar-1', timezone: 'America/Argentina/Cordoba' }),
    ).toEqual({
      branchCount: 2,
      phone: '+5493515551234',
      // La de cumpleaños primero y elegida; las que no están publicadas no se ofrecen.
      pages: [
        { title: 'Festejá', url: 'https://paginas.bar.test/cumples' },
        { title: 'Noche', url: 'https://paginas.bar.test/noche' },
      ],
      suggestedPage: 'https://paginas.bar.test/cumples',
      withBirthday: 2,
      nextMonth: 1,
    })
    vi.useRealTimers()
  })
})
