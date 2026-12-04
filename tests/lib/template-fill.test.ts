import { describe, expect, it } from 'vitest'
import { fillTemplate, templateBlocker, templateSlots } from '@/lib/broadcasts/template-fill'

/**
 * Con qué se completa una plantilla que manda el sistema solo. Meta rechaza el envío si la cantidad de datos no es exactamente
 * la de la plantilla, y hasta el 04/12/2026 siempre iba el nombre, también en las que no tienen ninguno.
 */

const body = (text: string) => [{ type: 'BODY', text }]
const customer = {
  first_name: 'Juan',
  last_name: 'Pérez',
  phone: '+5493510000000',
  birthdate: '1990-03-15',
  points_balance: 250,
}
const fill = (
  components: unknown,
  hints: unknown = {},
  written: string[] = [],
  who: typeof customer | (Omit<typeof customer, 'birthdate'> & { birthdate: null }) = customer,
) => fillTemplate({ components, hints, written, customer: who })

describe('fillTemplate', () => {
  it('sin huecos no manda ningún dato', () => {
    expect(fill(body('TEST DIFUSIONES 1'))).toEqual({ ok: true, values: [] })
    // Aunque la automatización tenga algo escrito de una plantilla anterior.
    expect(fill(body('Hola a todos'), {}, ['Juan'])).toEqual({ ok: true, values: [] })
  })

  it('con uno, el que recuerda la plantilla; sin anotar, el nombre', () => {
    expect(fill(body('¡Hola {{1}}!'))).toEqual({ ok: true, values: ['Juan'] })
    expect(fill(body('Tenés {{1}} puntos'), { '1': 'points' })).toEqual({
      ok: true,
      values: ['250'],
    })
  })

  it('con varios, uno por hueco y en orden', () => {
    expect(
      fill(body('{{1}}, el {{2}} es tu cumple y tenés {{3}} puntos'), {
        '1': 'full_name',
        '2': 'birthdate',
        '3': 'points',
      }),
    ).toEqual({ ok: true, values: ['Juan Pérez', '15/03', '250'] })
  })

  it('un hueco repetido es uno solo', () => {
    expect(fill(body('{{1}}, {{1}}, ¡feliz cumple {{1}}!'))).toEqual({ ok: true, values: ['Juan'] })
  })

  it('lo escrito en el editor le gana a lo que recuerda la plantilla', () => {
    expect(
      fill(body('{{1}}, te esperamos {{2}}'), { '2': 'custom' }, ['', 'este viernes']),
    ).toEqual({ ok: true, values: ['Juan', 'este viernes'] })
    // Las automatizaciones viejas guardaban el dato con llaves.
    expect(fill(body('Hola {{1}}'), {}, ['{{first_name}} {{last_name}}'])).toEqual({
      ok: true,
      values: ['Juan Pérez'],
    })
  })

  it('si falta un dato no se manda a medias', () => {
    expect(
      fill(body('El {{1}} cumplís'), { '1': 'birthdate' }, [], { ...customer, birthdate: null }),
    ).toEqual({
      ok: false,
      missing: { position: 1, source: 'birthdate' },
    })
    // «Lo completo al enviar» y nadie lo completó.
    expect(fill(body('Vení {{1}}'), { '1': 'custom' })).toEqual({
      ok: false,
      missing: { position: 1, source: 'custom' },
    })
  })

  it('sin saltos de línea ni espacios de más, que Meta rechaza', () => {
    expect(
      fill(body('Hola {{1}}'), {}, [], { ...customer, first_name: ' Juan\n  Pablo ' }),
    ).toEqual({
      ok: true,
      values: ['Juan Pablo'],
    })
  })

  it('anotaciones que no son un dato conocido se ignoran', () => {
    expect(templateSlots(body('{{1}} y {{2}}'), { '1': 'dni', '2': 'points' })).toEqual([
      { position: 1, source: 'first_name' },
      { position: 2, source: 'points' },
    ])
    expect(templateSlots(null, null)).toEqual([])
  })
})

describe('templateBlocker: lo que una automatización no sabe completar', () => {
  it('una de texto con su pie y sus botones fijos se puede mandar', () => {
    expect(
      templateBlocker([
        { type: 'HEADER', format: 'TEXT', text: 'Tu cumple' },
        { type: 'BODY', text: 'Hola {{1}}' },
        { type: 'FOOTER', text: 'HUB' },
        { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://x.com/a' }] },
      ]),
    ).toBeNull()
    expect(templateBlocker(null)).toBeNull()
  })

  it('con una foto o un dato arriba, un botón que cambia o datos con nombre, no', () => {
    expect(templateBlocker([{ type: 'HEADER', format: 'IMAGE' }])).toBe('header_media')
    expect(templateBlocker([{ type: 'header', format: 'text', text: 'Hola {{1}}' }])).toBe(
      'header_variable',
    )
    expect(
      templateBlocker([
        { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://x.com/{{1}}' }] },
      ]),
    ).toBe('button_variable')
    expect(templateBlocker(body('Hola {{first_name}}'))).toBe('named_variable')
  })
})
