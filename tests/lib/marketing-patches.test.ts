import { describe, expect, it } from 'vitest'
import type { BoardField, BoardGroup, BoardTask } from '@/lib/marketing/board'
import {
  applyChange,
  applyEdits,
  duplicateEdits,
  effectiveEdit,
  reduceBoard,
  type TaskChange,
  toRpcItems,
  undoOf,
} from '@/lib/marketing/patches'

const CONTEXT = { userId: 'yo', now: '2026-12-31T20:00:00.000Z' }

function task(id: string, patch: Partial<BoardTask> = {}): BoardTask {
  return {
    id,
    groupId: 'g1',
    title: `Tarea ${id}`,
    status: 'todo',
    dueDate: '2027-01-04',
    notes: 'nota',
    position: 1,
    responsibleIds: ['ana'],
    involvedIds: ['beto'],
    fields: { sucursal: 'cerro' },
    updatesCount: 2,
    filesCount: 1,
    createdBy: 'ana',
    createdAt: '2026-12-28T12:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    updatedAt: '2026-12-28T12:00:00.000Z',
    ...patch,
  }
}

describe('applyChange', () => {
  it('cambia solo lo que se dice', () => {
    const next = applyChange(task('a'), { title: 'Otra', dueDate: null }, CONTEXT)
    expect(next).toEqual({
      ...task('a'),
      title: 'Otra',
      dueDate: null,
      updatedAt: CONTEXT.now,
    })
  })

  it('las columnas propias se mezclan; null la deja sin definir', () => {
    const start = task('a', { fields: { sucursal: 'cerro', prioridad: 'alta' } })
    expect(applyChange(start, { fields: { prioridad: 'baja' } }, CONTEXT).fields).toEqual({
      sucursal: 'cerro',
      prioridad: 'baja',
    })
    expect(applyChange(start, { fields: { sucursal: null } }, CONTEXT).fields).toEqual({
      prioridad: 'alta',
    })
  })

  it('lista, completada y reabierta: lo mismo que hace la base', () => {
    const done = applyChange(task('a'), { status: 'done' }, CONTEXT)
    expect([done.completedAt, done.archivedAt]).toEqual([CONTEXT.now, null])
    const archived = applyChange(done, { archived: true }, CONTEXT)
    expect(archived.archivedAt).toBe(CONTEXT.now)
    const reopened = applyChange(archived, { status: 'in_progress' }, CONTEXT)
    expect([reopened.completedAt, reopened.archivedAt]).toEqual([null, null])
    // Sin estar lista no puede estar en Completados.
    expect(applyChange(task('b'), { archived: true }, CONTEXT).archivedAt).toBeNull()
  })
})

describe('applyEdits', () => {
  it('crea, cambia y borra de una', () => {
    const next = applyEdits(
      [task('a'), task('b')],
      [
        { id: 'a', status: 'blocked' },
        { id: 'b', deleted: true },
        { id: 'c', create: true, title: 'Nueva', groupId: 'g2', position: 5 },
      ],
      CONTEXT,
    )
    expect(next.map((item) => [item.id, item.status])).toEqual([
      ['a', 'blocked'],
      ['c', 'todo'],
    ])
    expect(next[1]).toMatchObject({ groupId: 'g2', createdBy: 'yo', updatesCount: 0 })
  })

  it('aplicarlas dos veces es lo mismo que una (la base puede contestar en el medio)', () => {
    const edits = [
      { id: 'a', status: 'done' as const, archived: true },
      { id: 'n', create: true as const, title: 'Nueva', groupId: 'g1' },
    ]
    const once = applyEdits([task('a')], edits, CONTEXT)
    expect(applyEdits(once, edits, CONTEXT)).toEqual(once)
  })

  it('recuperar una borrada: vuelve la que se guardó', () => {
    const gone = task('a', { title: 'La borrada' })
    expect(applyEdits([], [{ id: 'a', deleted: false }], CONTEXT, [gone])[0]?.title).toBe(
      'La borrada',
    )
    // Si ya había vuelto, no se duplica.
    expect(applyEdits([gone], [{ id: 'a', deleted: false }], CONTEXT, [gone])).toHaveLength(1)
  })
})

describe('effectiveEdit', () => {
  it('saca lo que ya estaba así', () => {
    expect(
      effectiveEdit(task('a'), {
        title: 'Tarea a',
        status: 'done',
        fields: { sucursal: 'cerro', prioridad: null },
        responsibleIds: ['ana'],
      }),
    ).toEqual({ id: 'a', status: 'done' })
  })

  it('si no cambia nada, no hay nada que guardar', () => {
    expect(effectiveEdit(task('a'), { dueDate: '2027-01-04', archived: false })).toBeNull()
    expect(
      effectiveEdit(task('a', { involvedIds: ['a', 'b'] }), { involvedIds: ['b', 'a'] }),
    ).toBeNull()
  })
})

describe('undoOf', () => {
  const cases: Array<[string, BoardTask, TaskChange]> = [
    ['el nombre', task('a'), { title: 'Otro' }],
    ['el estado', task('a'), { status: 'done' }],
    [
      'mandarla a Completados',
      task('a', { status: 'in_progress' }),
      { status: 'done', archived: true },
    ],
    [
      'reabrir una completada',
      task('a', { status: 'done', completedAt: CONTEXT.now, archivedAt: CONTEXT.now }),
      { status: 'todo' },
    ],
    ['moverla', task('a'), { groupId: 'g2', position: 9 }],
    ['la fecha y las notas', task('a'), { dueDate: null, notes: null }],
    ['las columnas propias', task('a'), { fields: { sucursal: 'ambas', prioridad: 'alta' } }],
    ['las personas', task('a'), { responsibleIds: [], involvedIds: ['ana', 'beto'] }],
  ]
  it.each(cases)('deshace %s', (_, before, change) => {
    const changed = applyChange(before, change, CONTEXT)
    expect(applyChange(changed, undoOf(before, change), CONTEXT)).toEqual({
      ...before,
      updatedAt: CONTEXT.now,
    })
  })

  it('borrar se deshace recuperándola', () => {
    expect(undoOf(task('a'), { deleted: true })).toEqual({ id: 'a', deleted: false })
  })
})

describe('duplicateEdits', () => {
  it('con todo menos la charla y los adjuntos, justo abajo', () => {
    const all = [task('a', { position: 1 }), task('b', { position: 2 })]
    const ids = ['copia1', 'copia2']
    const [first, second] = duplicateEdits(
      all,
      all,
      () => ids.shift() ?? '',
      () => true,
    )
    expect(first).toMatchObject({
      id: 'copia1',
      create: true,
      title: 'Tarea a (copia)',
      fields: { sucursal: 'cerro' },
      responsibleIds: ['ana'],
    })
    expect(first?.position).toBeGreaterThan(1)
    expect(first?.position).toBeLessThan(2)
    expect(second?.position).toBe(3)
  })

  it('deja afuera a quien no ve el grupo, y el nombre no se pasa de largo', () => {
    const [copy] = duplicateEdits(
      [task('a', { title: 'x'.repeat(160) })],
      [],
      () => 'c',
      (_, person) => person !== 'beto',
    )
    expect(copy?.involvedIds).toEqual([])
    expect(copy?.title).toHaveLength(160)
    expect(copy?.title?.endsWith(' (copia)')).toBe(true)
  })
})

describe('reduceBoard: grupos y columnas', () => {
  const group = (id: string, position: number): BoardGroup => ({
    id,
    name: id,
    color: 'sky',
    position,
    columns: {},
    visibility: 'team',
  })
  const field: BoardField = { id: 'f', name: 'Sucursal', options: [], position: 1 }
  const state = {
    groups: [group('g1', 1), group('g2', 2)],
    fields: [field],
    tasks: [task('a'), task('b', { groupId: 'g2' })],
  }

  it('borrar un grupo se lleva sus tareas; recuperarlo las trae', () => {
    const without = reduceBoard(state, { kind: 'groupRemoved', id: 'g1' })
    expect(without.groups.map((item) => item.id)).toEqual(['g2'])
    expect(without.tasks.map((item) => item.id)).toEqual(['b'])
    const back = reduceBoard(without, {
      kind: 'groupRestored',
      group: group('g1', 1),
      tasks: [task('a')],
    })
    expect(back.groups).toHaveLength(2)
    expect(back.tasks).toHaveLength(2)
    expect(
      reduceBoard(back, { kind: 'groupRestored', group: group('g1', 1), tasks: [task('a')] }),
    ).toEqual(back)
  })

  it('cambiar uno, ordenarlos y las columnas propias', () => {
    const renamed = reduceBoard(state, {
      kind: 'group',
      group: { ...group('g2', 2), name: 'Otro' },
    })
    expect(renamed.groups[1]?.name).toBe('Otro')
    const moved = reduceBoard(state, { kind: 'groupsOrder', positions: new Map([['g2', 0]]) })
    expect(moved.groups.map((item) => item.position)).toEqual([1, 0])
    expect(reduceBoard(state, { kind: 'field', field: { ...field, id: 'g' } }).fields).toHaveLength(
      2,
    )
    expect(reduceBoard(state, { kind: 'fieldRemoved', id: 'f' }).fields).toEqual([])
  })
})

describe('toRpcItems', () => {
  it('manda solo las claves de lo que cambia, con los nombres de la base', () => {
    expect(
      toRpcItems([
        { id: 'a', dueDate: null },
        { id: 'b', create: true, title: 'Nueva', groupId: 'g1', involvedIds: ['ana'] },
        { id: 'c', archived: true, responsibleIds: [], fields: { f: null } },
      ]),
    ).toEqual([
      { id: 'a', due: null },
      { id: 'b', new: true, title: 'Nueva', group: 'g1', involved: ['ana'] },
      { id: 'c', archived: true, owners: [], fields: { f: null } },
    ])
  })
})
