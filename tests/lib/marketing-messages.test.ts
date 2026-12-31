import { describe, expect, it } from 'vitest'
import {
  groupNotices,
  type NoticeContext,
  type NoticeRow,
  noticePlain,
  noticeText,
  timeAgo,
} from '@/lib/marketing/notices'
import { parseBoardPrefs, parseWho, serializeBoardPrefs, serializeWho } from '@/lib/marketing/prefs'
import {
  linkify,
  mentionOptions,
  mentionQuery,
  messageBlocks,
  parseRich,
  richOf,
  richToText,
  tidyRich,
} from '@/lib/marketing/rich'

const NAMES: Record<string, string> = { porte: 'Porte', piojo: 'Piojo', yo: 'Maxi' }
const nameOf = (id: string) => NAMES[id] ?? 'Alguien'

describe('un mensaje', () => {
  it('tidyRich junta el texto y saca los blancos de las puntas', () => {
    expect(
      tidyRich([{ x: '\u200B  Hola' }, { x: '\u00A0' }, { m: 'porte' }, { x: ' listo \n' }]),
    ).toEqual([{ x: 'Hola ' }, { m: 'porte' }, { x: ' listo' }])
    expect(tidyRich([{ x: ' \u200B ' }])).toEqual([])
  })

  it('en texto plano: las etiquetas con su nombre y sin las imágenes', () => {
    expect(
      richToText(
        [{ x: 'Mirá ' }, { m: 'piojo' }, { x: ' y ' }, { m: '*all' }, { i: 'foto' }],
        nameOf,
      ),
    ).toBe('Mirá @Piojo y @Todo el equipo')
  })

  it('los de antes (y los de Tex) son solo texto; lo que no se entiende se saltea', () => {
    expect(richOf({ body: 'Hola', rich: null })).toEqual([{ x: 'Hola' }])
    expect(richOf({ body: '', rich: null })).toEqual([])
    expect(parseRich([{ x: 'a' }, { z: 1 }, null, 'b', { m: 'porte' }])).toEqual([
      { x: 'a' },
      { m: 'porte' },
    ])
    expect(parseRich('hola')).toBeNull()
  })

  it('messageBlocks: párrafos e imágenes en su orden', () => {
    expect(
      messageBlocks([{ x: 'Antes\n' }, { i: '1' }, { x: ' \n ' }, { i: '2' }, { x: 'Después' }]),
    ).toEqual([
      { kind: 'text', segments: [{ x: 'Antes' }] },
      { kind: 'image', id: '1' },
      { kind: 'image', id: '2' },
      { kind: 'text', segments: [{ x: 'Después' }] },
    ])
  })

  it('linkify: el punto o el paréntesis del final no es del link', () => {
    expect(linkify('Está en https://drive.google.com/x?a=1. Mirá (https://a.com)')).toEqual([
      { text: 'Está en ' },
      { text: 'https://drive.google.com/x?a=1', href: 'https://drive.google.com/x?a=1' },
      { text: '.' },
      { text: ' Mirá (' },
      { text: 'https://a.com', href: 'https://a.com' },
      { text: ')' },
    ])
    expect(linkify('javascript:alert(1)')).toEqual([{ text: 'javascript:alert(1)' }])
  })
})

describe('etiquetar', () => {
  it('mentionQuery: lo que se escribe después de la @', () => {
    expect(mentionQuery('Che @Por')).toBe('Por')
    expect(mentionQuery('@')).toBe('')
    expect(mentionQuery('(@ñan')).toBe('ñan')
    // Un correo no es una etiqueta, y con un espacio ya terminó.
    expect(mentionQuery('hola@hub')).toBeNull()
    expect(mentionQuery('@Porte ')).toBeNull()
  })

  it('mentionOptions: por cualquiera de sus nombres, sin tildes y sin uno mismo', () => {
    const team = [
      { id: 'yo', name: 'Máximo Delucchi' },
      { id: 'porte', name: 'Franco Delucchi' },
      { id: 'tomi', name: 'Tomás Burgos' },
    ]
    const labels = (query: string) => mentionOptions(team, 'yo', query).map((item) => item.label)
    expect(labels('')).toEqual([
      'Franco Delucchi',
      'Tomás Burgos',
      'Todos en la tarea',
      'Todo el equipo',
    ])
    expect(labels('del')).toEqual(['Franco Delucchi'])
    expect(labels('tomas')).toEqual(['Tomás Burgos'])
    expect(labels('todo')).toEqual(['Todos en la tarea', 'Todo el equipo'])
    expect(labels('zzz')).toEqual([])
  })
})

describe('la campanita', () => {
  const row = (patch: Partial<NoticeRow>): NoticeRow => ({
    id: 'n1',
    actorId: 'porte',
    taskId: 't1',
    taskTitle: 'Cierre de cajas',
    updateId: null,
    kind: 'status',
    fieldId: null,
    oldValue: { s: 'todo', a: false },
    newValue: { s: 'in_progress', a: false },
    excerpt: null,
    read: false,
    createdAt: '2026-12-31T18:00:00.000Z',
    ...patch,
  })
  const context: NoticeContext = {
    me: 'yo',
    today: '2026-12-31',
    nameOf,
    taskTitle: (id) => (id === 't1' ? 'Cierre de cajas (nuevo nombre)' : null),
    groupName: (id) => (id === 'g1' ? 'Cocina' : null),
    fieldName: () => 'Sucursal',
    optionLabel: (_, option) => (option === 'cerro' ? 'Cerro' : null),
  }
  const read = (...rows: NoticeRow[]) =>
    groupNotices(rows).map((notice) => noticePlain(noticeText(notice, context)))

  it('lo que se cambió de una vez es un solo aviso', () => {
    const same = [row({ id: 'n1' }), row({ id: 'n2', taskId: 't2', read: true })]
    const [notice] = groupNotices(same)
    expect(notice).toMatchObject({ ids: ['n1', 'n2'], count: 2, unread: true })
    expect(read(...same)).toEqual(['Porte pasó 2 tareas a En curso'])
    // Otro cambio, otra persona u otro momento van aparte; y cada mensaje es uno.
    expect(read(row({}), row({ id: 'n2', actorId: 'piojo' }))).toHaveLength(2)
    expect(read(row({ kind: 'comment' }), row({ id: 'n2', kind: 'comment' }))).toHaveLength(2)
  })

  it('cada cosa con su frase', () => {
    const say = (patch: Partial<NoticeRow>) => read(row(patch))[0]
    const name = 'Cierre de cajas (nuevo nombre)'
    expect(say({ kind: 'mention' })).toBe(`Porte te etiquetó en ${name}`)
    expect(say({ kind: 'reply' })).toBe(`Porte respondió en ${name}`)
    expect(say({ kind: 'new' })).toBe(`Porte te sumó a una tarea nueva: ${name}`)
    // Si la tarea ya no está, queda el nombre que tenía.
    expect(say({ kind: 'deleted', taskId: 't9' })).toBe('Porte borró la tarea Cierre de cajas')
    expect(say({ newValue: { s: 'done', a: true } })).toBe(`Porte completó ${name}`)
    expect(say({ oldValue: { s: 'done', a: true }, newValue: { s: 'done', a: false } })).toBe(
      `Porte sacó ${name} de Completados`,
    )
    expect(say({ kind: 'group', newValue: 'g1' })).toBe(`Porte movió ${name} a Cocina`)
    expect(say({ kind: 'group', newValue: 'g9' })).toBe(`Porte movió ${name} a otro grupo`)
    expect(say({ kind: 'due', newValue: '2027-01-01' })).toBe(
      `Porte cambió la fecha de ${name} a mañana`,
    )
    expect(say({ kind: 'due', newValue: '2027-01-04' })).toBe(
      `Porte cambió la fecha de ${name} al 4 ene`,
    )
    expect(say({ kind: 'due', newValue: null })).toBe(`Porte sacó la fecha de ${name}`)
    expect(say({ kind: 'owner', oldValue: [], newValue: ['yo'] })).toBe(
      `Porte te puso como responsable de ${name}`,
    )
    expect(say({ kind: 'owner', oldValue: ['yo'], newValue: ['piojo'] })).toBe(
      `Porte puso a Piojo como responsable de ${name}`,
    )
    expect(say({ kind: 'owner', oldValue: ['yo'], newValue: [] })).toBe(
      `Porte dejó sin responsable ${name}`,
    )
    expect(say({ kind: 'people', oldValue: ['yo'], newValue: [] })).toBe(`Porte te sacó de ${name}`)
    expect(say({ kind: 'field', fieldId: 'f', newValue: 'cerro' })).toBe(
      `Porte cambió Sucursal de ${name} a Cerro`,
    )
  })

  it('hace cuánto', () => {
    const now = new Date('2026-12-31T20:00:00.000Z').getTime()
    const ago = (iso: string) => timeAgo(iso, now, () => 'el día')
    expect(ago('2026-12-31T19:59:50.000Z')).toBe('Recién')
    expect(ago('2026-12-31T19:55:00.000Z')).toBe('Hace 5 min')
    expect(ago('2026-12-31T17:00:00.000Z')).toBe('Hace 3 h')
    expect(ago('2026-12-29T17:00:00.000Z')).toBe('el día')
  })
})

describe('cómo dejó el tablero cada uno', () => {
  it('va y vuelve por la cookie', () => {
    const prefs = {
      kanban: true,
      hideDone: true,
      shut: ['completados', '11111111-2222-4333-8444-555555555555'],
    }
    const value = serializeBoardPrefs(prefs)
    expect(parseBoardPrefs(value)).toEqual(prefs)
    expect(encodeURIComponent(value)).toBe(value)
  })

  it('una cookie vacía o rota es el tablero de siempre', () => {
    const fresh = { kanban: false, hideDone: false, shut: [] }
    expect(parseBoardPrefs(undefined)).toEqual(fresh)
    expect(parseBoardPrefs('')).toEqual(fresh)
    expect(parseBoardPrefs('x.y.<script>_;drop')).toEqual(fresh)
    expect(parseBoardPrefs(serializeBoardPrefs(fresh))).toEqual(fresh)
  })
})

describe('de quién se miran las tareas, en la dirección', () => {
  const PIOJO = '3f0b6c1e-6f8f-4a53-9a55-0c5b9d1f2a10'

  it('ida y vuelta: las mías, las de alguien, las dos cosas o todas', () => {
    for (const who of [
      { mine: true, personId: null },
      { mine: false, personId: PIOJO },
      { mine: true, personId: PIOJO },
      { mine: false, personId: null },
    ]) {
      expect(parseWho(serializeWho(who))).toEqual(who)
    }
    expect(serializeWho({ mine: true, personId: null })).toBe('yo')
    expect(serializeWho({ mine: false, personId: null })).toBeNull()
  })

  it('lo que no se entiende es «todas»', () => {
    for (const value of [undefined, null, '', 'piojo', '"]<script>', ',,']) {
      expect(parseWho(value)).toEqual({ mine: false, personId: null })
    }
  })
})
