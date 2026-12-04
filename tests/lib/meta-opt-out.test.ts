import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answersPromo, normalizeReply, optOutReply } from '@/lib/meta/opt-out'
import { createTemplateSchema } from '@/lib/meta/template-schemas'
import { MessagingDb } from './messaging-fake-db'

/**
 * «Respondé BAJA»: los mensajes de promoción lo ofrecen y hasta el 04/12/2026 nadie lo leía. Darse de baja tiene que andar
 * siempre; dar de baja a quien no lo pidió, nunca.
 */

const state = vi.hoisted(() => ({ db: null as unknown as { client: () => unknown } }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db.client() }))

const { ingestInboundMessage } = await import('@/lib/meta/inbound')

describe('optOutReply', () => {
  it.each([
    // Las que ofrecen los mensajes y los botones de Meta.
    'No recibir promociones',
    'Detener promociones',
    'Dejar de recibir',
    'Stop promotions',
    'STOP',
    // Nombran lo que no quieren.
    'BAJA PROMOS',
    'Baja de las promos',
    'Quiero darme de baja de las promociones',
    'quiero la baja de la lista de difusión por favor',
    'No quiero recibir más promociones',
    'no quiero recibir más',
    'no deseo seguir recibiendo mensajes',
    'No quiero que me manden más mensajes',
    'No me manden más mensajes, gracias',
    'No manden más mensajes',
    'Hola, por favor no me envíen más publicidad',
    'No me manden más whatsapp',
    'no gracias, no me manden más promo',
    'no quiero que me lleguen más promos',
    'dejen de mandar spam',
    'No me escriban más',
    'no me molesten más!!',
    'No más publicidad',
    'no quiero más promos',
    'basta de mensajes',
    'Cancelar suscripción',
    'quiero desuscribirme',
    // Piden la propia.
    'quiero darme de baja',
    'Me quiero dar de baja por favor',
    'Darme de baja',
  ])('«%s» es clara: vale siempre', (text) => {
    expect(optOutReply(text)).toBe('clear')
  })

  it.each([
    'BAJA',
    ' Baja. ',
    'BAJA 🙏',
    'baja porfa',
    'la baja',
    'Hola, quiero la baja',
    'Dar de baja',
    'de baja',
    'me dan de baja por favor',
    'No quiero promo',
    'no promos',
    'No me manden más',
    'Sáquenme de la lista',
    'me pueden sacar de la lista',
    'borren mi número',
    'Ok, baja',
    'No gracias, baja',
    'BAJA BAJA',
    'sacame de esto',
    'borrame',
  ])('«%s» puede querer decir otra cosa: vale si contesta a una promo', (text) => {
    expect(optOutReply(text)).toBe('word')
  })

  it.each([
    '¿El jueves está dado de baja el menú?',
    'No quiero la promo, quiero reservar para 20',
    '¿Baja el precio si somos 30?',
    'Planta baja',
    'En la planta baja por favor',
    'Hola! Me interesa, somos 18',
    'la torta es más baja que la del año pasado?',
    'No, gracias',
    'No puedo ese día',
    'no me mandes nada, paso yo',
    'Cancelar la reserva',
    'cancelar',
    'quiero cancelar la promo del viernes',
    'promos',
    'quiero recibir promociones',
    '¿Baja la promo?',
    'Quiero dar de baja la promo',
    'Baja la mesa',
    'No me interesa',
    'sacame una foto',
    'borrame la reserva',
    'no quiero recibir la torta antes de las 21',
    '',
    null,
    'Les escribo porque el otro día fuimos a comer y la verdad que todo muy rico pero quiero la baja',
  ])('«%s» no es un pedido de baja', (text) => {
    expect(optOutReply(text)).toBeNull()
  })

  it('no le importan las tildes, los signos ni los emojis', () => {
    expect(normalizeReply('¡No, Más PROMOCIÓNES! 😅')).toBe('no mas promociones')
  })

  it('un mensaje larguísimo no traba la lectura', () => {
    const start = performance.now()
    expect(optOutReply('no quiero que me manden mas de la '.repeat(2000))).toBeNull()
    expect(
      optOutReply('me me me me me me me me me me me me me me me me me me me me baj'),
    ).toBeNull()
    expect(
      optOutReply('no mas de la de la de la de la de la de la de la de la de la promox'),
    ).toBeNull()
    expect(performance.now() - start).toBeLessThan(200)
  })
})

describe('answersPromo: ¿la palabra sola contesta a una promo?', () => {
  const now = new Date('2026-12-04T15:00:00Z')
  const promo = (sentAt = '2026-12-04T12:00:00Z') => ({
    content: 'Este viernes hay 2x1',
    automatic: true,
    sentAt,
  })
  const typed = (content: string) => ({
    content,
    automatic: false,
    sentAt: '2026-12-04T13:00:00Z',
  })
  const contestsPromo = (reply: string, ...said: string[]) =>
    answersPromo(reply, [promo(), ...said.map(typed)], now)

  it('si lo último fue la promo, sí', () => {
    for (const reply of ['BAJA', 'dar de baja', 'no quiero promo', 'sacame de esto']) {
      expect(contestsPromo(reply), reply).toBe(true)
    }
  })

  it.each([
    '¡De nada! 😊',
    '¡Hola Ana! ¿Te reservo una mesa para el cumple?',
    'Te paso la carta',
    'Tenemos lugar el viernes',
  ])('«BAJA» después de «%s» sigue siendo la baja', (said) => {
    expect(contestsPromo('BAJA', said)).toBe(true)
  })

  it.each([
    ['baja', '¿Planta alta o planta baja?'],
    ['baja', '¿Dónde preferís?'],
    ['baja porfa', '¿Arriba o abajo?'],
    ['Dar de baja', '¿Querés que cancele la reserva?'],
    ['dar de baja', '¿Qué hacemos con la seña?'],
    ['me dan de baja', 'Te anoto para el cumpleaños del sábado'],
    ['no quiero promo', '¿Vienen por la promo o a la carta?'],
    ['borrame', 'Te anoté en la lista de espera'],
  ])('«%s» contestando «%s» es la respuesta a eso', (reply, question) => {
    expect(contestsPromo(reply, question)).toBe(false)
  })

  it('una promo de hace más de un mes ya no cuenta, y sin promo tampoco', () => {
    expect(answersPromo('baja', [promo('2026-10-20T12:00:00Z')], now)).toBe(false)
    expect(answersPromo('baja', [typed('¡Hola!')], now)).toBe(false)
    expect(answersPromo('baja', [], now)).toBe(false)
    expect(answersPromo('hola', [promo()], now)).toBe(false)
  })
})

describe('el botón de baja de una plantilla tiene que decir que es la baja', () => {
  const template = (optOutLabel?: string) =>
    createTemplateSchema.safeParse({
      name: 'promo',
      language: 'es_AR',
      category: 'MARKETING',
      bodyText: 'Este viernes hay música en vivo.',
      optOut: true,
      ...(optOutLabel ? { optOutLabel } : {}),
    })

  it('el de fábrica y los que se entienden entran', () => {
    for (const label of [undefined, 'Darme de baja', 'No quiero más promos', 'BAJA']) {
      expect(template(label).success, label).toBe(true)
    }
  })

  it('uno que después no se entendería, no', () => {
    const result = template('No, gracias')
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toContain('que es la baja')
  })
})

describe('al llegar el mensaje', () => {
  let db: MessagingDb
  const channel = { id: 'canal-1', tenant_id: 'bar-1', type: 'whatsapp' } as never

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-04T14:00:00Z') })
    db = new MessagingDb({
      customers: [
        // La misma persona con dos fichas: con el 9 y sin él.
        {
          id: 'ana',
          tenant_id: 'bar-1',
          phone: '+5493510000000',
          opt_in_marketing: true,
          deleted_at: null,
        },
        {
          id: 'ana-vieja',
          tenant_id: 'bar-1',
          phone: '+543510000000',
          opt_in_marketing: true,
          deleted_at: null,
        },
        {
          id: 'beto',
          tenant_id: 'bar-1',
          phone: '+5493511111111',
          opt_in_marketing: true,
          deleted_at: null,
        },
        // En otro bar, con su propio permiso.
        {
          id: 'ana-otro-bar',
          tenant_id: 'bar-2',
          phone: '+5493510000000',
          opt_in_marketing: true,
          deleted_at: null,
        },
      ],
      audit_log: [],
      messages: [
        {
          conversation_id: 'c1',
          direction: 'outbound',
          content: 'Este viernes hay 2x1',
          broadcast_id: 'difusion-1',
          flow_execution_id: null,
          created_at: '2026-12-04T12:00:00Z',
        },
      ],
    })
    db.rpcResult = () => [{ message_id: 'm1', conversation_id: 'c1', was_new: true }]
    state.db = db
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const receive = (content: string, matchPhone: string | null = '543510000000') =>
    ingestInboundMessage({
      channel,
      externalUserId: '543510000000',
      metaMessageId: 'wamid.1',
      content,
      media: null,
      sentAt: '2026-12-04T14:00:00.000Z',
      matchPhone,
    })
  const optedIn = () =>
    db
      .rows('customers')
      .filter((row) => row.opt_in_marketing)
      .map((row) => row.id)

  it('le saca el permiso en este bar, en todas sus fichas, y queda anotado', async () => {
    const result = await receive('BAJA')
    expect(result).toEqual({ message_id: 'm1', conversation_id: 'c1', was_new: true })
    expect(optedIn()).toEqual(['beto', 'ana-otro-bar'])
    expect(db.written('audit_log')).toEqual([
      expect.objectContaining({
        tenant_id: 'bar-1',
        action: 'customer.marketing_opt_out',
        entity_id: 'ana',
        payload: { via: 'whatsapp' },
      }),
      expect.objectContaining({ entity_id: 'ana-vieja' }),
    ])
  })

  it('«baja» contestando «¿planta alta o planta baja?» es la mesa, no las promos', async () => {
    db.rows('messages').push({
      conversation_id: 'c1',
      direction: 'outbound',
      content: '¿Planta alta o planta baja?',
      broadcast_id: null,
      flow_execution_id: null,
      created_at: '2026-12-04T13:50:00Z',
    })
    await receive('baja')
    expect(optedIn()).toHaveLength(4)
    // Pero si lo pide con todas las letras, se le da igual.
    await receive('quiero darme de baja')
    expect(optedIn()).toEqual(['beto', 'ana-otro-bar'])
  })

  it('«BAJA» vale aunque después de la promo el bar haya contestado algo a mano', async () => {
    db.rows('messages').push({
      conversation_id: 'c1',
      direction: 'outbound',
      content: '¡De nada!',
      broadcast_id: null,
      flow_execution_id: null,
      created_at: '2026-12-04T13:50:00Z',
    })
    await receive('BAJA')
    expect(optedIn()).toEqual(['beto', 'ana-otro-bar'])
  })

  it('«baja» sin que le hayan mandado nada tampoco', async () => {
    db.tables.messages = []
    await receive('baja')
    expect(optedIn()).toHaveLength(4)
  })

  it('contestando un mensaje de una automatización, sí', async () => {
    db.tables.messages = [
      {
        conversation_id: 'c1',
        direction: 'outbound',
        content: '[template:cumple_antes] Ana',
        broadcast_id: null,
        flow_execution_id: null,
        created_at: '2026-12-04T12:00:00Z',
      },
    ]
    await receive('Baja')
    expect(optedIn()).toEqual(['beto', 'ana-otro-bar'])
  })

  it('contestando un aviso que sale solo, «dar de baja» es la reserva; «BAJA» sigue siendo por la promo', async () => {
    db.rows('messages').push({
      conversation_id: 'c1',
      direction: 'outbound',
      content: '[template:recordatorio] Ana | viernes',
      broadcast_id: null,
      flow_execution_id: 'ejecucion-1',
      created_at: '2026-12-04T13:50:00Z',
    })
    db.tables.message_templates = [
      {
        name: 'recordatorio',
        tenant_id: 'bar-1',
        category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Hola {{1}}, te recordamos tu reserva del {{2}}.' }],
      },
    ]
    await receive('Dar de baja')
    expect(optedIn()).toHaveLength(4)
    await receive('BAJA')
    expect(optedIn()).toEqual(['beto', 'ana-otro-bar'])
  })

  it('si no se puede saber qué era, no se toca: el mensaje está en la bandeja', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.failingReads.set('messages', 1)
    await receive('BAJA')
    expect(optedIn()).toHaveLength(4)
  })

  it('un mensaje cualquiera no toca nada', async () => {
    await receive('Hola! Somos 18, me interesa')
    expect(optedIn()).toHaveLength(4)
    expect(db.written('customers')).toEqual([])
  })

  it('un aviso repetido de Meta no la da de baja de nuevo (pudo haber vuelto a aceptar)', async () => {
    db.rpcResult = () => [{ message_id: 'm1', conversation_id: 'c1', was_new: false }]
    await receive('BAJA')
    expect(optedIn()).toHaveLength(4)
  })

  it('por Instagram no hay teléfono con qué buscarla', async () => {
    await receive('BAJA', null)
    expect(optedIn()).toHaveLength(4)
  })

  it('si la base falla, el mensaje igual queda guardado', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.failingWrites.add('customers')
    await expect(receive('BAJA')).resolves.toMatchObject({ conversation_id: 'c1' })
  })
})
