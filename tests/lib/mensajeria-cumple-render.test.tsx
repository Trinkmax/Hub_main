// @vitest-environment node
import { createElement } from 'react'
import { renderToReadableStream, renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BirthdayRecipeFacts, BirthdayRecipeFlow } from '@/lib/flows/recipe-queries'

/**
 * Las pantallas de la receta de cumpleaños y del perfil de WhatsApp en el primer dibujo: que no se rompan con datos de verdad y
 * que digan lo que tienen que decir en cada estado.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/lib/flows/recipe-actions', () => ({
  sendBirthdayRecipe: vi.fn(),
  checkBirthdayRecipe: vi.fn(),
  setBirthdayRecipeActive: vi.fn(),
}))
vi.mock('@/lib/meta/profile-actions', () => ({
  saveWhatsAppProfile: vi.fn(),
  saveWhatsAppPhoto: vi.fn(),
}))
vi.mock('@/lib/meta/business-profile', () => ({
  fetchWhatsAppProfile: vi.fn(),
  humanizeProfileError: () => 'WhatsApp no contestó. Probá en un rato.',
}))

const { fetchWhatsAppProfile } = await import('@/lib/meta/business-profile')
const { birthdayMessage } = await import('@/lib/flows/birthday-recipe')
const { BirthdayRecipeForm } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/flows/_components/birthday-recipe-form'
)
const { BirthdayRecipeProgress } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/flows/_components/birthday-recipe-progress'
)
const { BirthdayRecipeCard } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/flows/_components/birthday-recipe-card'
)
const { CustomerChatPreview } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/flows/_components/customer-chat-preview'
)
const { WhatsAppProfileEditor } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/canales/_whatsapp-profile-editor'
)
const { WhatsAppProfileSection } = await import(
  '@/app/(manager)/[tenantSlug]/mensajeria/canales/_whatsapp-profile'
)

const text = (html: string) =>
  html
    .replace(/<!--.*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

/** Espera a lo que llega después (la foto, la ficha): es lo que ve la persona cuando Meta contestó. */
async function settled(element: React.ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element)
  await stream.allReady
  return new Response(stream).text()
}

const BODY = birthdayMessage({
  daysBefore: 30,
  minPeople: 15,
  gift: 'una torta y un champán',
  phone: '+5493515551234',
  barName: 'Bar',
  branchCount: 2,
})

const FLOW: BirthdayRecipeFlow = {
  id: 'f1',
  name: 'Cumpleaños: avisar antes',
  active: false,
  daysBefore: 30,
  sendHour: 11,
  nodeId: 'n1',
  template: {
    id: 't1',
    name: 'cumple_antes',
    status: 'pending',
    metaTemplateId: 'm1',
    message: {
      body: BODY,
      footer: 'Respondé BAJA y no te mandamos más promos.',
      button: { text: 'Ver cómo festejar', url: 'https://bar.test/cumples' },
    },
  },
  sent: 0,
  waiting: null,
}
const FACTS: BirthdayRecipeFacts = {
  branchCount: 2,
  phone: '+5493515551234',
  pages: [{ title: 'Cumples', url: 'https://bar.test/cumples' }],
  suggestedPage: 'https://bar.test/cumples',
  withBirthday: 251,
  nextMonth: 24,
}
const CHANNEL = {
  id: 'c1',
  external_account_id: 'W',
  external_phone_number_id: 'P',
  encrypted_access_token: 'enc',
}
const withStatus = (status: 'approved' | 'pending' | 'rejected', active = false) => ({
  ...FLOW,
  active,
  template: FLOW.template ? { ...FLOW.template, status } : null,
})
const NUMBER = {
  displayPhone: '+54 9 351 555-1234',
  verifiedName: 'Bar',
  nameStatus: 'DECLINED',
  newName: null,
  newNameStatus: null,
}
const PROFILE = {
  about: 'De martes a domingo',
  description: 'Coffee & bar',
  address: 'Av. Siempre Viva 742',
  email: '',
  websites: ['https://bar.test/'],
  photoUrl: null as string | null,
}
const profileIs = (photoUrl: string | null) =>
  vi.mocked(fetchWhatsAppProfile).mockResolvedValue({
    profile: { ...PROFILE, photoUrl },
    number: NUMBER,
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  profileIs(null)
})

describe('armar la receta', () => {
  const form = (extra: Partial<Parameters<typeof BirthdayRecipeForm>[0]> = {}) =>
    renderToString(
      createElement(BirthdayRecipeForm, {
        tenantSlug: 'bar',
        barName: 'Bar',
        branchCount: 2,
        phone: '+5493515551234',
        pages: FACTS.pages,
        suggestedPage: FACTS.suggestedPage,
        initial: null,
        connected: true,
        ...extra,
      }),
    )

  it('llega con el mensaje ya escrito y los datos del bar puestos', () => {
    const html = text(form())
    expect(html).toContain('¡Hola Juan! Sabemos que en un mes cumplís años 🎂')
    expect(html).toContain('una torta y un champán')
    expect(html).toContain('+54 9 351 555 1234')
    expect(html).toContain('Ver cómo festejar')
    expect(html).toContain('Respondé BAJA y no te mandamos más promos.')
    expect(html).toContain('Es el que tenés cargado en Entradas')
    expect(html).toContain('No le llega a nadie hasta que la prendas')
    // La negrita se ve como negrita, no con asteriscos.
    expect(form()).toContain('<strong>una torta y un champán</strong>')
    expect(html).not.toContain('{{1}}')
  })

  it('sin número cargado lo pide y lo dice en el mensaje', () => {
    const html = text(form({ phone: null }))
    expect(html).toContain('(falta el número)')
    expect(html).not.toContain('cargado en Entradas')
  })

  it('sin WhatsApp conectado no se puede mandar', () => {
    const html = form({ connected: false })
    expect(text(html)).toContain('primero hay que conectar WhatsApp')
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  })

  it('para cambiarla arranca con el texto que tiene, a mano', () => {
    const html = form({
      initial: {
        daysBefore: 15,
        sendHour: 18,
        body: BODY,
        pageUrl: null,
        pageLabel: null,
        active: true,
      },
    })
    expect(html).toContain('id="recipe-body"')
    expect(text(html)).toContain('Dice «en un mes», pero elegiste que llegue en 15 días.')
    expect(text(html)).toContain('Cancelar')
    expect(text(html)).toContain('Sigue prendida, y a quien le toque mientras tanto le llega')
  })
})

describe('en qué anda', () => {
  const progress = (
    flow: BirthdayRecipeFlow,
    channel: typeof CHANNEL | null = CHANNEL,
    isOwner = true,
  ) =>
    settled(
      createElement(BirthdayRecipeProgress, {
        tenantSlug: 'bar',
        barName: 'Bar',
        flow,
        facts: FACTS,
        channel,
        isOwner,
      }),
    ).then(text)

  it('en revisión: falta la foto, falta Meta y no se puede prender', async () => {
    const html = await progress(FLOW)
    expect(html).toContain('Ponele foto a tu WhatsApp')
    expect(html).toContain('Meta lo está revisando')
    expect(html).toContain('¿Ya lo aprobaron?')
    expect(html).toContain('Se puede cuando Meta apruebe el mensaje.')
    expect(html).toContain('251')
  })

  it('aprobada y con foto: queda prenderla, y dice a cuántos les llegaría', async () => {
    profileIs('https://pps.whatsapp.net/foto.jpg')
    const html = await progress(withStatus('approved'))
    expect(html).toContain('Tu WhatsApp tiene foto')
    expect(html).toContain('Meta aprobó el mensaje')
    expect(html).toContain(
      'Todos los días a las 11 h, a quien cumple años en un mes. En los próximos 30 días les llegaría a 24 personas.',
    )
    expect(html).toContain('Prenderla')
  })

  it('prendida: se puede pausar', async () => {
    const html = await progress(withStatus('approved', true))
    expect(html).toContain('Está prendida')
    expect(html).toContain('Pausar')
    expect(html).not.toContain('Prenderla')
  })

  it('prendida pero con el mensaje pausado: no dice que está todo bien', async () => {
    const html = await progress(withStatus('rejected', true))
    expect(html).toContain('Está prendida, pero no sale')
    expect(html).toContain('Sin un mensaje aprobado no le llega a nadie.')
  })

  it('prendida con el texto nuevo en revisión: espera a Meta', async () => {
    const html = await progress(withStatus('pending', true))
    expect(html).toContain('Está prendida, esperando a Meta')
    expect(html).toContain('Pausar')
  })

  it('con mensajes frenados dice cuántos, por qué y hasta cuándo esperan', async () => {
    const waiting = {
      count: 3,
      reason: 'Falta el medio de pago en Meta, o lo rechazaron (131042).',
    }
    const html = await progress({ ...withStatus('approved', true), waiting })
    expect(html).toContain('Está prendida, pero no sale')
    expect(html).toContain('Hay 3 mensajes esperando. Falta el medio de pago')
    expect(html).toContain('Cuando se arregle salen solos. Si pasa más de 4 días, ya no.')
    const paused = await progress({
      ...withStatus('approved'),
      waiting: { count: 1, reason: 'La automatización está en pausa.' },
    })
    expect(paused).toContain('Hay 1 mensaje esperando.')
    expect(paused).toContain('Si la prendés antes de 4 días, salen.')
  })

  it('rechazada: escribirlo de nuevo', async () => {
    const html = await progress(withStatus('rejected'))
    expect(html).toContain('Meta no aprobó el mensaje')
    expect(html).toContain('Escribirlo de nuevo')
  })

  it('sin WhatsApp, o si Meta no contesta, la pantalla sigue andando', async () => {
    expect(await progress(withStatus('approved', true), null)).toContain('no sale ningún mensaje')
    vi.mocked(fetchWhatsAppProfile).mockRejectedValue(new Error('timeout'))
    const html = await progress(FLOW)
    expect(html).toContain('Meta no contestó si tiene foto')
    expect(html).toContain('Meta lo está revisando')
  })

  it('a quien no es dueño no lo manda a una pantalla que no puede abrir', async () => {
    const html = await progress(FLOW, CHANNEL, false)
    expect(html).toContain('Se la pone el dueño')
    expect(html).not.toContain('Ver cómo te ven')
  })
})

describe('la tarjeta de la lista', () => {
  const card = (flow: BirthdayRecipeFlow | null) =>
    renderToString(createElement(BirthdayRecipeCard, { tenantSlug: 'bar', flow }))

  it('ofrece la receta, dice qué falta y desaparece cuando ya trabaja sola', () => {
    expect(text(card(null))).toContain('Lista para usar')
    expect(text(card(FLOW))).toContain('En revisión')
    expect(text(card(withStatus('approved')))).toContain('Falta prenderla')
    expect(text(card(withStatus('rejected')))).toContain('Hay que corregirla')
    expect(card(withStatus('approved', true))).toBe('')
    // Prendida con el mensaje pausado por WhatsApp: no le llega a nadie y hay que decirlo.
    expect(text(card(withStatus('rejected', true)))).toContain('No está saliendo')
    // Y si lo que la frena es otra cosa, también.
    const held = {
      ...withStatus('approved', true),
      waiting: { count: 2, reason: 'WhatsApp no está conectado.' },
    }
    expect(text(card(held))).toContain('Hay 2 mensajes esperando. WhatsApp no está conectado.')
    expect(text(card(withStatus('pending', true)))).toContain('En revisión')
    expect(card(null)).toContain('href="/bar/mensajeria/flows/cumpleanos"')
  })
})

describe('la vista previa', () => {
  it('pone el nombre, la hora y marca los teléfonos como los marca WhatsApp', () => {
    const html = renderToString(
      createElement(CustomerChatPreview, {
        barName: 'Bar',
        body: 'Hola {{1}}, llamá al +54 9 351 555 1234.',
        footer: null,
        button: null,
        hour: 9,
        personName: 'Ana',
      }),
    )
    expect(text(html)).toContain('Hola Ana, llamá al')
    expect(html).toMatch(/underline[^>]*>\+54 9 351 555 1234</)
    expect(text(html)).toContain('09:04')
  })
})

describe('cómo te ven en WhatsApp', () => {
  it('la ficha con lo que hay, y qué falta del nombre', () => {
    const html = renderToString(
      createElement(WhatsAppProfileEditor, {
        tenantSlug: 'bar',
        profile: PROFILE,
        number: NUMBER,
        logoUrl: 'https://x.supabase.co/logo.png',
        accent: '#c0573e',
      }),
    )
    const t = text(html)
    // Sin el nombre aprobado, en la lista de chats sale el número.
    expect(t).toContain('En su lista de chats +54 9 351 555-1234')
    expect(t).toContain('Meta no aceptó el nombre')
    expect(html).toContain('href="https://business.facebook.com/latest/whatsapp_manager/"')
    expect(t).toContain('Ponerle una foto')
    expect(html).toContain('value="Av. Siempre Viva 742"')
    expect(html).toContain('value="https://bar.test/"')
    // Nada que guardar todavía.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  })

  it('si Meta no contesta lo dice y ofrece probar de nuevo', async () => {
    vi.mocked(fetchWhatsAppProfile).mockRejectedValue(new Error('timeout'))
    const html = text(
      await settled(
        createElement(WhatsAppProfileSection, {
          tenantSlug: 'bar',
          channel: CHANNEL,
          logoUrl: null,
          accent: null,
        }),
      ),
    )
    expect(html).toContain('No pudimos traer tu ficha. WhatsApp no contestó.')
    expect(html).toContain('Los mensajes siguen entrando y saliendo igual.')
    expect(html).toContain('Probar de nuevo')
  })
})
