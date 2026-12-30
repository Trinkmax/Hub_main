/** Lo que lee Claude de HUB, lo que lee la persona cuando algo no anda y qué abre cada credencial. */
import { describe, expect, it } from 'vitest'
import { exampleQuestions, WITH_PHOTO } from '@/lib/mcp/examples'
import { opensInClaude } from '@/lib/mcp/opens'
import { CONNECTOR_PROMPTS } from '@/lib/mcp/prompts'
import {
  agoWords,
  closedText,
  confirmQuestion,
  fitsInQuestion,
  instructionsFor,
  nameFromEmail,
  outcomeText,
  preparedText,
  ticketLines,
} from '@/lib/mcp/words'
import type { TexTicket } from '@/lib/tex/protocol'
import { ORIGIN, person, TICKET, WHATSAPP } from './mcp-kit'

const URL_ = `${ORIGIN}/bar/claude?tique=x`

describe('lo que lee Claude al conectarse', () => {
  const base = {
    barName: 'El Bar',
    roleLabel: 'Dueño',
    branches: ['Alta Córdoba', 'Cerro'],
    wholeBar: true,
    areas: [{ label: 'Reservas', summary: 'Las reservas.' }],
    tools: new Set(['preparar_compra', 'preparar_disponibilidad', 'ver_flujo']),
  }

  it('dice de quién es el usuario, qué áreas hay y que nada se guarda solo', () => {
    const text = instructionsFor(base)
    expect(text).toContain('HUB es el sistema de gestión de El Bar')
    expect(text).toContain('(Dueño)')
    expect(text).toContain('- Reservas. Las reservas.')
    expect(text).toContain('no guardan nada hasta que la persona lo confirma')
    expect(text).toContain('Tiene 2 sucursales: Alta Córdoba y Cerro.')
  })

  it('quien ve una sola sucursal sabe que ese número puede no ser el del bar', () => {
    const one = { ...base, branches: ['Cerro'], wholeBar: false }
    expect(instructionsFor(one)).toContain('Ve una sucursal, Cerro')
    expect(instructionsFor(one)).toContain('puede no ser el total del bar')
    // Un bar con una sola no necesita la aclaración.
    expect(instructionsFor({ ...one, wholeBar: true })).not.toContain('Ve una sucursal')
    expect(instructionsFor({ ...one, branches: [], wholeBar: true })).not.toContain('Ve una')
  })

  it('con qué se hace lo que más se pide, solo con lo que esa persona tiene', () => {
    const text = instructionsFor(base)
    expect(text).toContain(
      '- La foto o el PDF de una factura, con los datos que se leen en ella: preparar_compra.',
    )
    expect(text).toContain('en una sucursal: preparar_disponibilidad.')
    expect(text).not.toContain('ver_tablero')
    const none = instructionsFor({ ...base, tools: new Set() })
    expect(none).not.toContain('Con qué se hace')
    expect(none).not.toContain('preparar_compra')
  })

  it('cuenta cómo funciona, no le da órdenes a Claude', () => {
    expect(instructionsFor(base)).not.toMatch(/\b(debés|tenés que|nunca digas|siempre respondé)\b/i)
  })
})

describe('cuando no le toca', () => {
  it('cada motivo dice quién lo resuelve y dónde', () => {
    expect(closedText('off')).toContain('Lo prende quien administra el sistema')
    expect(closedText('forbidden')).toContain('Configuración › Equipo › Roles')
    expect(closedText('forbidden')).toContain('No hace falta volver a conectar')
    expect(closedText('empty')).toContain('Con tu rol no hay nada para ver')
  })
})

describe('el tique en palabras', () => {
  const warned: TexTicket = {
    ...TICKET,
    warnings: [
      { key: 'a', title: 'El sábado está casi lleno.', body: 'Quedan 4.' },
      { key: 'b', title: 'Sin teléfono.', body: null },
    ],
  }

  it('trae todo lo que se va a guardar', () => {
    expect(ticketLines(warned)).toBe(
      [
        'Reserva: Sofi Aguirre',
        'Cuándo: sábado 02/01 21:30',
        'Sector: Vereda',
        'Personas: 6',
        'Aviso: El sábado está casi lleno. Quedan 4.',
        'Aviso: Sin teléfono.',
      ].join('\n'),
    )
  })

  it('no dice el teléfono del proveedor ni el link que abre el botón', () => {
    for (const way of ['card', 'form', 'link'] as const) {
      const text = preparedText(WHATSAPP, way, URL_)
      expect(text).not.toContain('5493515550101')
      expect(text).not.toContain('wa.me')
    }
  })

  it('dice cómo se guarda según lo que puede mostrar el programa', () => {
    const say = (way: 'card' | 'form' | 'link', ticket = TICKET) => preparedText(ticket, way, URL_)
    for (const way of ['card', 'form', 'link'] as const) {
      expect(say(way)).toContain('Todavía no se guardó nada')
      expect(say(way)).toContain(URL_)
    }
    expect(say('card')).toContain('toca «Guardar la reserva» en la tarjeta')
    expect(say('form')).toContain('confirmar_tique')
    expect(say('link')).not.toContain('confirmar_tique')
    // El que abre WhatsApp necesita el toque: no se ofrece la pregunta.
    expect(say('form', WHATSAPP)).not.toContain('confirmar_tique')
  })

  it('cómo quedó, con el link entero para ir a verlo', () => {
    const done: TexTicket = {
      ...TICKET,
      status: 'done',
      result: {
        message: 'Quedó anotada',
        href: '/bar/reservas/1',
        point: null,
        documentId: null,
        undoUntil: null,
      },
    }
    expect(outcomeText(done, ORIGIN)).toBe(
      `Hecho. Reserva (Sofi Aguirre): Quedó anotada. Se ve acá: ${ORIGIN}/bar/reservas/1`,
    )
    expect(outcomeText({ ...TICKET, status: 'failed', error: 'Ya existe.' }, ORIGIN)).toBe(
      'No se pudo. Reserva (Sofi Aguirre): Ya existe.',
    )
    expect(outcomeText({ ...TICKET, status: 'declined' }, ORIGIN)).toContain('No se guardó')
    expect(outcomeText({ ...TICKET, status: 'undone' }, ORIGIN)).toContain('Se deshizo')
    expect(outcomeText({ ...TICKET, status: 'superseded' }, ORIGIN)).toContain('sin efecto')
    expect(outcomeText(TICKET, ORIGIN)).toContain('Todavía no se guardó')
  })

  it('la pregunta del formulario va en un párrafo y entera: si no entra, se avisa', () => {
    expect(confirmQuestion(TICKET)).not.toContain('\n')
    expect(confirmQuestion(TICKET).endsWith('¿Lo guardo?')).toBe(true)
    expect(fitsInQuestion(TICKET)).toBe(true)
    const rows = Array.from({ length: 200 }, (_, n) => ({ label: `Renglón ${n}`, value: 'algo' }))
    expect(confirmQuestion({ ...TICKET, rows })).toContain('Renglón 199: algo')
    expect(fitsInQuestion({ ...TICKET, rows })).toBe(false)
  })
})

describe('las palabras sueltas', () => {
  it('un nombre a partir del mail, cuando no se sabe otro', () => {
    expect(nameFromEmail('ana.perez+bar@mail.com')).toBe('Ana Perez')
    expect(nameFromEmail('luz@mail.com')).toBe('Luz')
    expect(nameFromEmail('@')).toBe('Vos')
  })

  it('cuándo fue, como se dice', () => {
    const now = Date.parse('2026-12-30T12:00:00Z')
    const ago = (minutes: number) => agoWords(new Date(now - minutes * 60_000).toISOString(), now)
    expect(ago(0)).toBe('recién')
    expect(ago(-5)).toBe('recién')
    expect(ago(5)).toBe('hace 5 minutos')
    expect(ago(60)).toBe('hace 1 hora')
    expect(ago(24 * 60)).toBe('ayer')
    expect(ago(3 * 24 * 60)).toBe('hace 3 días')
    expect(ago(21 * 24 * 60)).toBe('hace 3 semanas')
    expect(ago(90 * 24 * 60)).toBe('hace 3 meses')
  })
})

describe('qué abre la credencial', () => {
  const lines = (ctx: ReturnType<typeof person>) =>
    opensInClaude({ ...ctx, accounting: ctx.access })

  it('las secciones del panel, no lo del salón', () => {
    const owner = lines(person('owner')).map((line) => line.label)
    expect(owner).toEqual(expect.arrayContaining(['Reservas', 'Clientes', 'Carta']))
    expect(owner).toContain('Administración')
    for (const line of lines(person('owner'))) {
      expect(['salon', 'costos', 'claude']).not.toContain(line.key)
    }
    expect(lines(person('kitchen'))).toEqual([])
  })

  it('Administración, a quien se la dieron: para mirar o para cargar', () => {
    const access = { read: true, write: false, admin: false }
    const looks = lines(person('owner', { access })).find((line) => line.key === 'administracion')
    expect(looks?.detail).toContain('para mirar')
    const none = { read: false, write: false, admin: false, purchasesOnly: true }
    expect(lines(person('cashier', { access: none })).map((line) => line.key)).not.toContain(
      'administracion',
    )
  })
})

describe('qué se le puede preguntar', () => {
  it('solo lo que después le van a contestar', () => {
    expect(exampleQuestions(new Set())).toEqual([])
    expect(exampleQuestions(new Set(['ver_carta', 'buscar_producto']))).toEqual([
      '¿Cuánto sale la pinta de rubia?',
    ])
    expect(exampleQuestions(new Set(['preparar_compra']))).toEqual([WITH_PHOTO])
  })

  it('hasta cinco', () => {
    const many = new Set([
      'hoy_en_el_bar',
      'ver_flujo',
      'preparar_compra',
      'preparar_reserva',
      'ver_plan_semana',
      'ver_reservas',
    ])
    expect(exampleQuestions(many)).toHaveLength(5)
  })

  it('los atajos tienen nombre propio y dicen qué hacen', () => {
    const names = CONNECTOR_PROMPTS.map((prompt) => prompt.name)
    expect(new Set(names).size).toBe(names.length)
    for (const { name, title, description, text } of CONNECTOR_PROMPTS) {
      expect(name).toMatch(/^[a-z_]{1,64}$/)
      expect(title && description && text).toBeTruthy()
    }
  })
})
