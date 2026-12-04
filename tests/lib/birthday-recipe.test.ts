import { describe, expect, it } from 'vitest'
import {
  BIRTHDAY_FOOTER,
  birthdayMessage,
  birthdayRecipeSchema,
  birthdayTemplate,
  bodyProblem,
  countUpcoming,
  DAYS_BEFORE,
  firstMessageNode,
  hasWhatsAppLink,
  nextTemplateName,
  RECIPE_DEFAULTS,
  reservationsPhone,
  sameMessage,
  stalePhrase,
  templateMessage,
  tidyBody,
  timeAheadPhrase,
} from '@/lib/flows/birthday-recipe'
import { isOptOutReply } from '@/lib/meta/opt-out'
import { buildTemplateComponents } from '@/lib/meta/template-components'
import { createTemplateSchema } from '@/lib/meta/template-schemas'

/**
 * La receta «Cumpleaños: avisar antes» (pedido de Nacho Badra, 02/12/2026). Lo que se fija: que el mensaje diga lo que se pidió
 * con los datos de cada bar, y que lo que se manda a Meta cumpla sus reglas antes de mandarlo.
 */

const OFFER = {
  daysBefore: 30,
  minPeople: 15,
  gift: 'una torta y un champán',
  phone: '+5493515551234',
  barName: 'HUB',
  branchCount: 2,
}

const INPUT = {
  daysBefore: 30,
  sendHour: 11,
  body: birthdayMessage(OFFER),
  pageUrl: 'https://paginas.hubbar.com.ar/cumples',
  pageLabel: 'Ver cómo festejar',
}

describe('el mensaje', () => {
  it('dice lo que se pidió, con los datos del bar', () => {
    expect(birthdayMessage(OFFER)).toBe(
      [
        '¡Hola {{1}}! Sabemos que en un mes cumplís años 🎂',
        '',
        'Si lo festejás con nosotros y son más de 15 personas, en cualquiera de nuestras sucursales vas a tener *una torta y un champán*.',
        '',
        'Si te interesa, escribinos a nuestro número de reservas: +54 9 351 555 1234. ¡Te esperamos!',
      ].join('\n'),
    )
  })

  it('un bar con una sola sucursal no habla de sucursales', () => {
    const text = birthdayMessage({ ...OFFER, barName: 'Gusti', branchCount: 1 })
    expect(text).toContain('en Gusti vas a tener')
    expect(text).not.toContain('sucursales')
  })

  it('el plazo se dice como lo diría una persona', () => {
    expect(timeAheadPhrase(30)).toBe('en un mes')
    expect(timeAheadPhrase(15)).toBe('en 15 días')
    expect(timeAheadPhrase(33)).toBe('en 33 días')
    for (const { days } of DAYS_BEFORE) {
      expect(bodyProblem(birthdayMessage({ ...OFFER, daysBefore: days })), String(days)).toBeNull()
    }
  })

  it('el regalo queda prolijo aunque venga con punto o vacío', () => {
    expect(birthdayMessage({ ...OFFER, gift: ' un balde de cerveza. ' })).toContain(
      'vas a tener *un balde de cerveza*.',
    )
    expect(birthdayMessage({ ...OFFER, gift: '  ' })).toContain(`*${RECIPE_DEFAULTS.gift}*`)
  })

  it('sin número de reservas no se puede mandar', () => {
    const text = birthdayMessage({ ...OFFER, phone: null })
    expect(bodyProblem(text)).toBe('Falta el número de reservas.')
    expect(birthdayRecipeSchema.safeParse({ ...INPUT, body: text }).success).toBe(false)
  })
})

describe('el número sale de lo que el bar ya tiene', () => {
  it('normalizado, y el primero que sirva', () => {
    expect(reservationsPhone('0351 15 555 1234')).toBe('+5493515551234')
    expect(reservationsPhone(null, 'sin número', '+54 9 351 555-1234')).toBe('+5493515551234')
    expect(reservationsPhone(null, undefined, '')).toBeNull()
  })
})

describe('lo que Meta rechazaría se dice antes', () => {
  it('los links de WhatsApp, en el texto y en el botón', () => {
    for (const link of [
      'https://wa.me/5493515551234',
      'wa.me/5493515551234',
      'https://api.whatsapp.com/send?phone=549',
      'web.whatsapp.com',
    ]) {
      expect(hasWhatsAppLink(link), link).toBe(true)
    }
    expect(hasWhatsAppLink('https://paginas.hubbar.com.ar/cumples')).toBe(false)
    expect(hasWhatsAppLink('Escribinos por WhatsApp al +54 9 351')).toBe(false)
    expect(
      bodyProblem('¡Hola {{1}}! En un mes cumplís años. Escribinos: https://wa.me/5493515551234'),
    ).toMatch(/no acepta links de WhatsApp/)
    const result = birthdayRecipeSchema.safeParse({
      ...INPUT,
      pageUrl: 'https://wa.me/5493515551234',
    })
    expect(result.error?.issues[0]?.path).toEqual(['pageUrl'])
  })

  it('el nombre: una sola vez, y ni al principio ni al final', () => {
    const ok = '¡Hola {{1}}! En un mes cumplís años y te esperamos.'
    expect(bodyProblem(ok)).toBeNull()
    // Sin nombre también vale: el motor manda los datos que la plantilla tenga.
    expect(bodyProblem('¡Hola! En un mes cumplís años y te esperamos.')).toBeNull()
    expect(bodyProblem('{{1}}, en un mes cumplís años y te esperamos.')).toMatch(
      /empezar ni terminar/,
    )
    expect(bodyProblem('En un mes cumplís años y te esperamos, {{1}}!')).toMatch(
      /empezar ni terminar/,
    )
    expect(bodyProblem(`${ok} {{1}}, vení.`)).toMatch(/una sola vez/)
    expect(bodyProblem('¡Hola {{2}}! En un mes cumplís años y te esperamos.')).toMatch(/\{\{1\}\}/)
    expect(bodyProblem('¡Hola {{nombre}}! En un mes cumplís años y te esperamos.')).toMatch(
      /\{\{1\}\}/,
    )
  })

  it('el largo', () => {
    expect(bodyProblem('Hola {{1}}, vení')).toMatch(/muy corto/)
    expect(bodyProblem(`Hola {{1}}, ${'a'.repeat(1100)}`)).toMatch(/Te pasaste por \d+ letras/)
  })

  it('un texto escrito a mano queda prolijo', () => {
    expect(tidyBody('  Hola  \r\n\r\n\r\n\r\nVení \n')).toBe('Hola\n\nVení')
  })
})

describe('los datos de la pantalla', () => {
  it('la hora, de 9 a 20; los días, de la lista', () => {
    expect(birthdayRecipeSchema.safeParse(INPUT).success).toBe(true)
    for (const sendHour of [8, 21, 23, 11.5]) {
      expect(birthdayRecipeSchema.safeParse({ ...INPUT, sendHour }).success, String(sendHour)).toBe(
        false,
      )
    }
    expect(birthdayRecipeSchema.safeParse({ ...INPUT, daysBefore: 31 }).success).toBe(false)
  })

  it('la página es opcional, y sin página no hay botón', () => {
    const data = birthdayRecipeSchema.parse({ ...INPUT, pageUrl: ' ', pageLabel: 'Ver' })
    expect(data).toMatchObject({ pageUrl: null, pageLabel: null })
    expect(birthdayRecipeSchema.parse({ ...INPUT, pageLabel: '' }).pageLabel).toBe(
      'Ver cómo festejar',
    )
    expect(birthdayRecipeSchema.safeParse({ ...INPUT, pageUrl: 'hubbar.com.ar' }).success).toBe(
      false,
    )
    expect(
      birthdayRecipeSchema.safeParse({ ...INPUT, pageUrl: 'http://hubbar.com.ar' }).success,
    ).toBe(false)
  })
})

describe('lo que se le manda a Meta', () => {
  const template = birthdayTemplate(birthdayRecipeSchema.parse(INPUT), 'cumple_antes')

  it('es una promoción en español de acá, con el nombre anotado y la baja en el pie', () => {
    expect(template).toMatchObject({
      name: 'cumple_antes',
      language: 'es_AR',
      category: 'MARKETING',
      bodyExamples: ['Juan'],
      variableHints: { '1': 'first_name' },
      footerText: BIRTHDAY_FOOTER,
      urlButtonText: 'Ver cómo festejar',
      urlButtonUrl: 'https://paginas.hubbar.com.ar/cumples',
    })
    // Pasa por las mismas reglas que una plantilla hecha a mano.
    expect(createTemplateSchema.safeParse(template).success).toBe(true)
  })

  it('la baja no es un botón: al lado del de la página no se vería en la computadora', () => {
    expect(template.optOut).toBe(false)
    expect(BIRTHDAY_FOOTER.length).toBeLessThanOrEqual(60)
    // Lo que el pie le pide a la persona es lo que el sistema entiende.
    expect(BIRTHDAY_FOOTER).toContain('BAJA')
    expect(isOptOutReply('BAJA')).toBe(true)
  })

  it('sin nombre en el texto va sin datos', () => {
    const plain = birthdayTemplate(
      birthdayRecipeSchema.parse({
        ...INPUT,
        body: 'En un mes cumplís años y te esperamos con una torta.',
      }),
      'cumple_antes',
    )
    expect(plain).toMatchObject({ bodyExamples: [], variableHints: {} })
    expect(createTemplateSchema.safeParse(plain).success).toBe(true)
  })

  it('el nombre técnico: el primero libre', () => {
    expect(nextTemplateName([])).toBe('cumple_antes')
    expect(nextTemplateName(['otra', 'cumple_antes'])).toBe('cumple_antes_2')
    expect(nextTemplateName(['cumple_antes', 'cumple_antes_2'])).toBe('cumple_antes_3')
    // Meta dijo que ese está tomado: el que sigue.
    expect(nextTemplateName([], 1)).toBe('cumple_antes_2')
    expect(nextTemplateName(['cumple_antes_2'], 1)).toBe('cumple_antes_3')
  })

  it('reconoce el mismo mensaje, como quedó guardado', () => {
    const input = birthdayRecipeSchema.parse(INPUT)
    const { components } = buildTemplateComponents({
      bodyText: template.bodyText,
      bodyExamples: template.bodyExamples,
      footerText: template.footerText,
      buttons: [{ type: 'url', text: 'Ver cómo festejar', url: INPUT.pageUrl }],
    })
    expect(sameMessage(components, input)).toBe(true)
    expect(templateMessage(components)).toEqual({
      body: input.body,
      footer: BIRTHDAY_FOOTER,
      button: { text: 'Ver cómo festejar', url: INPUT.pageUrl },
    })
    expect(sameMessage(components, { ...input, pageUrl: null, pageLabel: null })).toBe(false)
    expect(sameMessage(components, { ...input, body: `${input.body} ¡Dale!` })).toBe(false)
    expect(sameMessage(null, input)).toBe(false)
  })
})

describe('cuál es el mensaje de la receta si le sumaron pasos', () => {
  const nodes = [
    { id: 'segundo', kind: 'send_template' },
    { id: 'disparador', kind: 'trigger' },
    { id: 'espera', kind: 'wait' },
    { id: 'primero', kind: 'send_template' },
  ]
  const edge = (source_node_id: string, target_node_id: string) => ({
    source_node_id,
    target_node_id,
  })

  it('el primero desde el disparador, esté donde esté en la lista', () => {
    const edges = [
      edge('disparador', 'primero'),
      edge('primero', 'espera'),
      edge('espera', 'segundo'),
    ]
    expect(firstMessageNode(nodes, edges)?.id).toBe('primero')
  })

  it('uno suelto igual es el suyo; sin ninguno, nada; y un círculo no lo cuelga', () => {
    expect(firstMessageNode(nodes.slice(0, 2), [])?.id).toBe('segundo')
    expect(firstMessageNode([{ id: 'd', kind: 'trigger' }], [edge('d', 'x')])).toBeNull()
    const loop = [
      { id: 'd', kind: 'trigger' },
      { id: 'e', kind: 'wait' },
    ]
    expect(firstMessageNode(loop, [edge('d', 'e'), edge('e', 'd')])).toBeNull()
  })
})

describe('escrito a mano y con otro plazo', () => {
  it('avisa si el texto dice otra cosa que la que se eligió', () => {
    const text = 'Sabemos que en un mes cumplís años'
    expect(stalePhrase(text, 30)).toBeNull()
    expect(stalePhrase(text, 15)).toBe('en un mes')
    expect(stalePhrase(text, 45)).toBe('en un mes')
    expect(stalePhrase('Sabemos que en un mes y medio cumplís', 45)).toBeNull()
    expect(stalePhrase('Se viene tu cumple', 15)).toBeNull()
  })
})

describe('a cuántos les toca', () => {
  it('los que cumplen entre 30 y 59 días después de hoy', () => {
    // Desde el 04/12/2026: del 03/01 al 01/02.
    const birthdates = [
      '1990-01-02',
      '1990-01-03',
      '1985-01-20',
      '2000-02-01',
      '2000-02-02',
      '1999-12-25',
    ]
    expect(countUpcoming(birthdates, '2026-12-04', 30)).toBe(3)
    expect(countUpcoming([], '2026-12-04', 30)).toBe(0)
  })

  it('quien nació un 29 de febrero cuenta el 28 si el año no tiene 29', () => {
    // 30 días después del 29/01/2027 es el 28/02: ese año no hay 29.
    expect(countUpcoming(['2000-02-29'], '2027-01-29', 30, 1)).toBe(1)
    // En 2028 sí hay: el 28 no le toca y el 29 sí.
    expect(countUpcoming(['2000-02-29'], '2028-01-29', 30, 1)).toBe(0)
    expect(countUpcoming(['2000-02-29'], '2028-01-30', 30, 1)).toBe(1)
  })
})
