import { describe, expect, it } from 'vitest'
import {
  appliedWords,
  type OpenTable,
  openTablesQuestion,
  parseOpenTables,
  tableNames,
  willChange,
} from '@/lib/promos/open-tables'

/**
 * La noche de Año Nuevo: la promo corregida con el salón lleno (docs/features/promos.md). Acá, cómo se pregunta; la
 * cuenta la hace la base y se prueba en `tests/rls/pos-promos.test.ts`.
 */
const table = (label: string, more: Partial<OpenTable> = {}): OpenTable => ({
  label,
  quick: false,
  cents: -2_000_000,
  asked: false,
  hand: false,
  paid: false,
  ...more,
})
/** El espacio entre el peso y el número no se corta. */
const plain = (text: string | null | undefined) => text?.replace(/\u00a0/g, ' ')
const CASH = { methods: ['cash' as const] }

describe('parseOpenTables', () => {
  it('ordena como el plano: 2 antes que 12, y el mostrador al final', () => {
    const raw = { tables: [table('12'), table('Mostrador 4', { quick: true }), table('2')] }
    expect(parseOpenTables(raw)?.map((each) => each.label)).toEqual(['2', '12', 'Mostrador 4'])
  })
  it('lo que no se entiende no es «ninguna mesa»', () => {
    expect(parseOpenTables({ tables: [] })).toEqual([])
    expect(parseOpenTables(null)).toBeNull()
    expect(parseOpenTables({ tables: [{ label: '1' }] })).toBeNull()
  })
})

describe('tableNames', () => {
  it('mesas y mostrador, sin una lista interminable', () => {
    expect(tableNames([table('12')])).toBe('Mesa 12')
    expect(tableNames([table('12'), table('30')])).toBe('Mesas 12 y 30')
    expect(tableNames([table('12'), table('Mostrador 4', { quick: true })])).toBe(
      'Mesa 12 y Mostrador 4',
    )
    const many = Array.from({ length: 20 }, (_, index) => table(String(index + 1)))
    expect(tableNames(many)).toBe('Mesas 1, 2, 3, 4, 5, 6, 7 y 13 más')
  })
})

describe('openTablesQuestion', () => {
  it('cuántas son, cuánto baja y pagando con qué', () => {
    const tables = Array.from({ length: 42 }, (_, index) => table(String(index + 1)))
    const question = openTablesQuestion(CASH, tables)
    expect(question?.title).toBe('¿También en las 42 mesas que ya pidieron?')
    expect(plain(question?.amount)).toBe('$ 840.000')
    expect(question?.words).toBe('menos entre las 42, pagando en efectivo.')
    expect(question?.yes).toBe('Sí, en las 42')
    expect(question?.notes).toEqual([])
  })

  it('una sola se nombra', () => {
    const question = openTablesQuestion(CASH, [table('12')])
    expect(question?.title).toBe('¿También en la mesa 12, que ya pidió?')
    expect(question?.words).toBe('menos, pagando en efectivo.')
    expect(openTablesQuestion(CASH, [table('Mostrador 4', { quick: true })])?.title).toBe(
      '¿También en Mostrador 4, que ya pidió?',
    )
  })

  it('dice en qué mesas hay que mirar algo', () => {
    const question = openTablesQuestion(CASH, [
      table('3', { asked: true }),
      table('8', { asked: true, hand: true }),
      table('20', { paid: true }),
    ])
    expect(question?.title).toContain('las 2 mesas')
    expect(question?.notes.map((note) => note.who)).toEqual(['Mesas 3 y 8', 'Mesa 8', 'Mesa 20'])
    expect(question?.notes[2]?.what).toContain('ya tiene un cobro')
  })

  it('si solo quedan mesas con un cobro, no hay nada que preguntar', () => {
    expect(openTablesQuestion(CASH, [table('20', { paid: true })])).toBeNull()
    expect(willChange([table('20', { paid: true })])).toEqual([])
    expect(openTablesQuestion(CASH, [])).toBeNull()
  })

  it('cuando pagan más no lo esconde', () => {
    const more = openTablesQuestion(CASH, [
      table('1', { cents: 500_000 }),
      table('2', { cents: 500_000 }),
    ])
    expect(plain(more?.amount)).toBe('$ 10.000')
    expect(more?.words).toContain('más entre las 2')
    const mixed = openTablesQuestion(CASH, [table('1'), table('2', { cents: 300_000 })])
    expect(plain(mixed?.amount)).toBe('$ 20.000')
    expect(plain(mixed?.words)).toBe('menos en una, pagando en efectivo. Otra paga $ 3.000 más.')
  })

  it('si solo cambió con qué se paga, no inventa un ahorro', () => {
    const question = openTablesQuestion({ methods: ['cash', 'qr'] }, [table('1', { cents: 0 })])
    expect(question?.amount).toBeNull()
    expect(question?.words).toContain('Paga lo mismo')
  })
})

describe('appliedWords', () => {
  it('cuenta las que de verdad cambiaron y qué cuentas hay que volver a imprimir', () => {
    expect(appliedWords([]).title).toBe('Las mesas abiertas ya están al día.')
    expect(appliedWords([table('12')])).toEqual({ title: 'Mesa 12: al día.', description: null })
    expect(
      appliedWords([table('3', { asked: true }), table('8', { asked: true }), table('9')]),
    ).toEqual({
      title: '3 mesas al día.',
      description: 'Volvé a imprimir las cuentas: Mesas 3 y 8.',
    })
  })
})
