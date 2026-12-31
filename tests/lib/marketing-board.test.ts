import { describe, expect, it } from 'vitest'
import {
  addDays,
  asTeamSees,
  type BoardField,
  type BoardGroup,
  type BoardTask,
  buildBoard,
  buildKanban,
  type ColumnDef,
  columnsOf,
  completedColumns,
  dueShortcuts,
  dueState,
  firstName,
  formatDayWithWeekday,
  formatDue,
  initials,
  isSearching,
  listNames,
  losingSight,
  matchesPerson,
  matchesSearch,
  memberName,
  newTaskPosition,
  normalizeText,
  openCountOf,
  opensToTeam,
  optionOf,
  optionsFromText,
  personPaints,
  placeBefore,
  splitTaskList,
  statusBreakdown,
  type TeamMember,
  teamOf,
} from '@/lib/marketing/board'
import { KANBAN_ORDER, PERSON_PAINTS } from '@/lib/marketing/constants'

// Domingo 15/11/2026, en el reloj del bar.
const TODAY = '2026-11-15'

const EVENTOS: BoardGroup = {
  id: 'g-eventos',
  name: 'Eventos',
  color: 'forest',
  position: 1,
  columns: {},
  visibility: 'team',
}
const PROMOS: BoardGroup = {
  id: 'g-promos',
  name: 'Promociones',
  color: 'coral',
  position: 2,
  columns: {},
  visibility: 'owners',
}
const SUCURSAL: BoardField = {
  id: 'f-sucursal',
  name: 'Sucursal',
  position: 1,
  options: [
    { id: 'o-cerro', label: 'Cerro', color: 'forest' },
    { id: 'o-ambas', label: 'Ambas sucursales', color: 'violet' },
  ],
}

function task(id: string, patch: Partial<BoardTask> = {}): BoardTask {
  return {
    id,
    groupId: EVENTOS.id,
    title: `Tarea ${id}`,
    status: 'todo',
    dueDate: null,
    notes: null,
    position: 1,
    responsibleIds: [],
    involvedIds: [],
    fields: {},
    updatesCount: 0,
    filesCount: 0,
    createdBy: null,
    createdAt: '2026-11-01T12:00:00.000+00:00',
    completedAt: null,
    archivedAt: null,
    updatedAt: '2026-11-01T12:00:00.000+00:00',
    ...patch,
  }
}

const ids = (tasks: readonly BoardTask[]) => tasks.map((item) => item.id)

describe('buildBoard', () => {
  const tasks = [
    task('a', { position: 2 }),
    task('b', { position: 1, status: 'in_progress' }),
    task('c', { groupId: PROMOS.id, status: 'blocked', dueDate: '2026-11-10' }),
    task('lista', { position: 3, status: 'done', completedAt: '2026-11-10T10:00:00.000+00:00' }),
    task('d', { status: 'done', archivedAt: '2026-11-10T10:00:00.000+00:00' }),
    task('e', {
      groupId: PROMOS.id,
      status: 'done',
      archivedAt: '2026-11-14T10:00:00.000+00:00',
    }),
  ]

  it('cada grupo con sus tareas, en el orden de los grupos y de las tareas', () => {
    // Los grupos llegan desordenados: manda `position`.
    const board = buildBoard([PROMOS, EVENTOS], tasks, {}, TODAY)
    expect(board.sections.map((section) => section.group.id)).toEqual([EVENTOS.id, PROMOS.id])
    // Lo que está listo se queda en su grupo hasta que alguien lo manda a Completados.
    expect(ids(board.sections[0]?.all ?? [])).toEqual(['b', 'a', 'lista'])
    expect(ids(board.sections[1]?.all ?? [])).toEqual(['c'])
  })

  it('Completados junta las de todos los grupos, lo más reciente arriba', () => {
    const board = buildBoard([EVENTOS, PROMOS], tasks, {}, TODAY)
    expect(ids(board.completed.all)).toEqual(['e', 'd'])
    // «Pendientes / total»: lo listo no está pendiente, esté o no en Completados.
    expect(board.counts).toEqual({ open: 3, total: 6, overdue: 1 })
  })

  it('a igual posición, primero la más vieja', () => {
    const twins = [
      task('nueva', { createdAt: '2026-11-03T12:00:00.000+00:00' }),
      task('vieja', { createdAt: '2026-11-02T12:00:00.000+00:00' }),
    ]
    expect(ids(buildBoard([EVENTOS], twins, {}, TODAY).sections[0]?.all ?? [])).toEqual([
      'vieja',
      'nueva',
    ])
  })

  it('una tarea de un grupo que no llegó cae en el primero', () => {
    const board = buildBoard([PROMOS, EVENTOS], [task('x', { groupId: 'g-borrado' })], {}, TODAY)
    expect(ids(board.sections[0]?.all ?? [])).toEqual(['x'])
    expect(board.sections[1]?.all).toEqual([])
  })

  it('sin grupos no hay dónde mostrar nada', () => {
    expect(buildBoard([], tasks, {}, TODAY)).toEqual({
      sections: [],
      completed: { all: [], visible: [] },
      counts: { open: 0, total: 0, overdue: 0 },
    })
  })

  it('el filtro achica lo que se ve, pero no el total del grupo ni los números de arriba', () => {
    const more = [
      ...tasks,
      task('g', { responsibleIds: ['ana'] }),
      task('h', { involvedIds: ['ana'], status: 'done', archivedAt: '2026-11-12T10:00:00Z' }),
    ]
    const all = buildBoard([EVENTOS, PROMOS], more, {}, TODAY)
    const filtered = buildBoard([EVENTOS, PROMOS], more, { personId: 'ana' }, TODAY)
    expect(ids(filtered.sections[0]?.visible ?? [])).toEqual(['g'])
    expect(filtered.sections[1]?.visible).toEqual([])
    expect(ids(filtered.completed.visible)).toEqual(['h'])
    expect(filtered.sections.map((section) => section.all)).toEqual(
      all.sections.map((section) => section.all),
    )
    expect(filtered.counts).toEqual(all.counts)
  })

  it('«Mis tareas» y una persona a la vez: las que comparten', () => {
    const shared = [
      task('mía', { responsibleIds: ['yo'] }),
      task('las dos', { responsibleIds: ['yo'], involvedIds: ['ana'] }),
      task('de ana', { responsibleIds: ['ana'] }),
    ]
    const see = (filter: Parameters<typeof buildBoard>[2]) =>
      ids(buildBoard([EVENTOS], shared, filter, TODAY).sections[0]?.visible ?? [])
    expect(see({ mine: 'yo' })).toEqual(['mía', 'las dos'])
    expect(see({ mine: 'yo', personId: 'ana' })).toEqual(['las dos'])
  })

  it('«Ocultar listas» esconde también las de Completados; por texto y por vencidas', () => {
    const mixed = [
      task('peña', { title: 'Flyer de la PEÑA' }),
      task('notas', { notes: 'Pedir el logo de la peña' }),
      task('vencida', { dueDate: '2026-11-14' }),
      task('cerrada', { dueDate: '2026-11-01', status: 'done' }),
      task('guardada', { status: 'done', archivedAt: '2026-11-12T10:00:00Z' }),
    ]
    const see = (filter: Parameters<typeof buildBoard>[2]) => {
      const board = buildBoard([EVENTOS], mixed, filter, TODAY)
      return [ids(board.sections[0]?.visible ?? []), ids(board.completed.visible)]
    }
    expect(see({ hideDone: true })).toEqual([['peña', 'notas', 'vencida'], []])
    expect(see({ query: 'pena' })).toEqual([['peña', 'notas'], []])
    // Lo que está listo nunca está vencido.
    expect(see({ onlyOverdue: true })).toEqual([['vencida'], []])
  })

  it('isSearching: ocultar las listas no cuenta como buscar algo', () => {
    expect(isSearching({ hideDone: true, query: '  ' })).toBe(false)
    expect(isSearching({ mine: 'yo' })).toBe(true)
    expect(isSearching({ personId: 'ana' })).toBe(true)
    expect(isSearching({ query: 'flyer' })).toBe(true)
    expect(isSearching({ onlyOverdue: true })).toBe(true)
  })
})

describe('buildKanban', () => {
  const tasks = [
    task('sin fecha', { position: 1 }),
    task('después', { dueDate: '2026-12-01', position: 2 }),
    task('antes', { dueDate: '2026-11-20', position: 3, groupId: PROMOS.id }),
    task('lista', { status: 'done' }),
    task('completada', { status: 'done', archivedAt: '2026-11-12T10:00:00Z' }),
    task('trabada', { status: 'blocked' }),
  ]

  it('una columna por estado, primero lo que vence antes; sin las de Completados', () => {
    const columns = buildKanban(tasks, {}, TODAY)
    expect(columns.map((column) => column.status)).toEqual(KANBAN_ORDER)
    const at = (status: string) =>
      ids(columns.find((column) => column.status === status)?.tasks ?? [])
    expect(at('todo')).toEqual(['antes', 'después', 'sin fecha'])
    expect(at('done')).toEqual(['lista'])
    expect(at('blocked')).toEqual(['trabada'])
  })

  it('al ocultar las listas se va la columna entera', () => {
    expect(buildKanban(tasks, { hideDone: true }, TODAY).map((column) => column.status)).toEqual(
      KANBAN_ORDER.filter((status) => status !== 'done'),
    )
  })
})

describe('las columnas de un grupo', () => {
  const keys = (columns: ColumnDef[]) => columns.map((column) => column.key)

  it('las fijas se ven salvo que se apaguen; el estado siempre', () => {
    expect(keys(columnsOf({ columns: {} }, [SUCURSAL]))).toEqual([
      'owner',
      'people',
      'status',
      'due',
      'notes',
      'files',
    ])
    expect(
      keys(columnsOf({ columns: { people: false, files: false, status: false } }, [])),
    ).toEqual(['owner', 'status', 'due', 'notes'])
  })

  it('una propia se ve donde se prende, pegada al estado', () => {
    expect(keys(columnsOf({ columns: { [SUCURSAL.id]: true } }, [SUCURSAL]))).toEqual([
      'owner',
      'people',
      'status',
      SUCURSAL.id,
      'due',
      'notes',
      'files',
    ])
  })

  it('Completados muestra las propias que use algún grupo', () => {
    const using = { columns: { [SUCURSAL.id]: true, people: false } }
    expect(keys(completedColumns([{ columns: {} }, using], [SUCURSAL]))).toContain(SUCURSAL.id)
    expect(keys(completedColumns([{ columns: {} }, using], [SUCURSAL]))).toContain('people')
    expect(keys(completedColumns([{ columns: {} }], [SUCURSAL]))).not.toContain(SUCURSAL.id)
  })

  it('optionOf: la opción elegida; si la borraron, ninguna', () => {
    expect(optionOf(SUCURSAL, { fields: { [SUCURSAL.id]: 'o-cerro' } })?.label).toBe('Cerro')
    expect(optionOf(SUCURSAL, { fields: { [SUCURSAL.id]: 'o-vieja' } })).toBeNull()
    expect(optionOf(SUCURSAL, { fields: {} })).toBeNull()
  })
})

describe('optionsFromText', () => {
  const newIds = () => {
    const ids = ['n1', 'n2', 'n3', 'n4']
    return () => ids.shift() ?? ''
  }

  it('una por coma, sin vacías ni repetidas, cada una con su color', () => {
    const options = optionsFromText(' Uno, Dos ,, Uno,Tres', [], newIds())
    expect(options.map((option) => option.label)).toEqual(['Uno', 'Dos', 'Tres'])
    expect(new Set(options.map((option) => option.color)).size).toBe(3)
  })

  it('las prioridades salen con los colores de siempre', () => {
    expect(
      optionsFromText('Alta, Media, Baja', [], newIds()).map((option) => option.color),
    ).toEqual(['coral', 'amber', 'forest'])
  })

  it('al editar, la que sigue conserva su id; la que cambió de nombre en su lugar, también', () => {
    const next = optionsFromText('Alta Córdoba, cerro, Ambas las dos', SUCURSAL.options, newIds())
    expect(next.map(({ id, label }) => [id, label])).toEqual([
      ['n1', 'Alta Córdoba'],
      ['o-cerro', 'cerro'],
      ['n2', 'Ambas las dos'],
    ])
    expect(
      optionsFromText('Cerro, Las dos', SUCURSAL.options, newIds()).map(({ id }) => id),
    ).toEqual(['o-cerro', 'o-ambas'])
  })
})

describe('statusBreakdown', () => {
  it('en el orden del menú, solo los estados que tienen alguna', () => {
    expect(
      statusBreakdown([
        { status: 'done' },
        { status: 'waiting_feedback' },
        { status: 'todo' },
        { status: 'done' },
      ]),
    ).toEqual(
      expect.arrayContaining([
        { status: 'todo', count: 1 },
        { status: 'done', count: 2 },
        { status: 'waiting_feedback', count: 1 },
      ]),
    )
    expect(statusBreakdown([])).toEqual([])
  })
})

describe('dueState', () => {
  it('vencida, hoy, pronto (dos días) y más adelante', () => {
    expect(dueState('2026-11-14', TODAY, 'todo')).toBe('overdue')
    expect(dueState('2026-01-01', TODAY, 'blocked')).toBe('overdue')
    expect(dueState(TODAY, TODAY, 'in_progress')).toBe('today')
    expect(dueState('2026-11-16', TODAY, 'todo')).toBe('soon')
    expect(dueState('2026-11-17', TODAY, 'todo')).toBe('soon')
    expect(dueState('2026-11-18', TODAY, 'todo')).toBe('later')
  })

  it('lo terminado nunca está vencido, y sin fecha no hay nada que mostrar', () => {
    expect(dueState('2026-11-01', TODAY, 'done')).toBe('done')
    expect(dueState(TODAY, TODAY, 'done')).toBe('done')
    expect(dueState(null, TODAY, 'todo')).toBe('none')
    expect(dueState(null, TODAY, 'done')).toBe('none')
  })
})

describe('formatDue', () => {
  it('Hoy, Mañana y Ayer', () => {
    expect(formatDue(TODAY, TODAY)).toBe('Hoy')
    expect(formatDue('2026-11-16', TODAY)).toBe('Mañana')
    expect(formatDue('2026-11-14', TODAY)).toBe('Ayer')
    // Cruzando el año también.
    expect(formatDue('2027-01-01', '2026-12-31')).toBe('Mañana')
  })

  it('el resto con día y mes; con el año solo si está lejos', () => {
    expect(formatDue('2026-11-15', '2026-11-01')).toBe('15 nov')
    expect(formatDue('2026-12-01', TODAY)).toBe('1 dic')
    // El 31 de diciembre nadie duda de qué enero es.
    expect(formatDue('2027-01-05', TODAY)).toBe('5 ene')
    expect(formatDue('2027-11-20', TODAY)).toBe('20 nov 2027')
    expect(formatDue('2025-11-20', TODAY)).toBe('20 nov 2025')
  })

  it('una fecha rota se muestra tal cual', () => {
    expect(formatDue('2026-13-01', TODAY)).toBe('2026-13-01')
  })

  it('formatDayWithWeekday: al lado de cada atajo', () => {
    expect(formatDayWithWeekday('2026-11-20')).toBe('vie 20 nov')
    expect(formatDayWithWeekday('2027-01-04')).toBe('lun 4 ene')
  })
})

describe('dueShortcuts', () => {
  const dates = (today: string) => dueShortcuts(today).map(({ label, date }) => [label, date])

  it('hoy, mañana, el viernes y en dos semanas', () => {
    // 2026-11-18 es miércoles.
    expect(dates('2026-11-18')).toEqual([
      ['Hoy', '2026-11-18'],
      ['Mañana', '2026-11-19'],
      ['El viernes', '2026-11-20'],
      ['En dos semanas', '2026-12-02'],
    ])
  })

  it('un viernes, «El viernes» es el de la semana que viene', () => {
    expect(dates('2026-11-20')[2]).toEqual(['El viernes', '2026-11-27'])
  })

  it('un jueves «Mañana» ya es el viernes: entra el lunes', () => {
    expect(dates('2026-11-19')[2]).toEqual(['El lunes', '2026-11-23'])
  })

  it('ningún día de la semana repite una fecha', () => {
    for (let day = 0; day < 7; day += 1) {
      const all = dueShortcuts(addDays('2026-11-16', day)).map((shortcut) => shortcut.date)
      expect(new Set(all).size, addDays('2026-11-16', day)).toBe(4)
    }
  })
})

describe('addDays', () => {
  it('cruza meses, años y el 29 de febrero', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays(TODAY, 0)).toBe(TODAY)
  })
})

describe('buscar', () => {
  it('sin tildes ni mayúsculas, en el título y en las notas', () => {
    expect(normalizeText('Grabación ÑANDÚ')).toBe('grabacion nandu')
    expect(matchesSearch({ title: 'Grabación del reel', notes: null }, 'GRABACION')).toBe(true)
    expect(matchesSearch({ title: 'Reel', notes: 'Con la canción nueva' }, 'cancion')).toBe(true)
    expect(matchesSearch({ title: 'Reel', notes: null }, 'flyer')).toBe(false)
    expect(matchesSearch({ title: 'Reel', notes: null }, '   ')).toBe(true)
  })

  it('una persona es responsable o involucrada', () => {
    expect(matchesPerson({ responsibleIds: ['a'], involvedIds: [] }, 'a')).toBe(true)
    expect(matchesPerson({ responsibleIds: [], involvedIds: ['a'] }, 'a')).toBe(true)
    expect(matchesPerson({ responsibleIds: ['b'], involvedIds: ['c'] }, 'a')).toBe(false)
  })
})

describe('las personas', () => {
  it('initials', () => {
    expect(initials('Nacho Badra')).toBe('NB')
    expect(initials('luz')).toBe('LU')
    expect(initials('María José Pérez')).toBe('MJ')
    expect(initials('nacho.badra')).toBe('NB')
    expect(initials('  ')).toBe('?')
  })

  it('firstName', () => {
    expect(firstName('Nacho Badra')).toBe('Nacho')
    expect(firstName('  Luz  ')).toBe('Luz')
  })

  it('openCountOf no cuenta lo que está listo ni duplica a quien está dos veces', () => {
    const tasks = [
      task('1', { responsibleIds: ['ana'], involvedIds: ['ana', 'beto'] }),
      task('2', { responsibleIds: ['ana'], status: 'done' }),
      task('3', { involvedIds: ['beto'], status: 'waiting_feedback' }),
    ]
    expect(openCountOf(tasks, 'ana')).toBe(1)
    expect(openCountOf(tasks, 'beto')).toBe(2)
  })

  it('cada persona con su color, sin repetir mientras alcancen, y siempre el mismo', () => {
    const team = PERSON_PAINTS.map((_, index) => ({ id: `persona-${index}` }))
    const paints = personPaints(team)
    expect(new Set(paints.values()).size).toBe(PERSON_PAINTS.length)
    expect([...personPaints([...team].reverse())].sort()).toEqual([...paints].sort())
    // Con más gente que colores se repiten de a uno, no todos en el mismo.
    const many = personPaints([...team, { id: 'una-más' }])
    expect(many.size).toBe(PERSON_PAINTS.length + 1)
  })

  it('teamOf: en un grupo de los socios solo se elige a un socio', () => {
    const team = [
      { id: 'a', name: 'Ana', role: 'owner' as const },
      { id: 'z', name: 'Zoe', role: 'editor' as const },
    ]
    expect(teamOf(PROMOS, team).map((member) => member.id)).toEqual(['a'])
    expect(teamOf(EVENTOS, team).map((member) => member.id)).toEqual(['a', 'z'])
  })

  it('al pasar una tarea a un grupo de los socios, quién deja de verla', () => {
    const team: TeamMember[] = [
      { id: 'a', name: 'Ana Ruiz', role: 'owner' },
      { id: 'z', name: 'Luz Pérez', role: 'host' },
      { id: 'y', name: 'Juana Gómez', role: 'host' },
    ]
    const groups = [EVENTOS, PROMOS]
    const from = (groupId: string, responsibleIds: string[], involvedIds: string[] = []) => ({
      groupId,
      responsibleIds,
      involvedIds,
    })
    const names = (...args: Parameters<typeof losingSight>) => listNames(losingSight(...args))

    expect(names([from(EVENTOS.id, ['z'])], PROMOS, groups, team)).toBe('Luz')
    expect(names([from(EVENTOS.id, ['a'], ['y', 'z'])], PROMOS, groups, team)).toBe('Luz y Juana')
    // Los socios la siguen viendo; y a un grupo de todo el equipo, no la pierde nadie.
    expect(names([from(EVENTOS.id, ['a'])], PROMOS, groups, team)).toBe('')
    expect(names([from(PROMOS.id, ['z'])], EVENTOS, groups, team)).toBe('')
    // Ya estaba en uno de los socios: no la veía de antes.
    expect(names([from(PROMOS.id, ['z'])], PROMOS, groups, team)).toBe('')
  })

  it('opensToTeam: cuando algo de los socios pasa a verlo todo el equipo', () => {
    const socio: TeamMember = { id: 'a', name: 'Porte', role: 'owner' }
    const luz: TeamMember = { id: 'z', name: 'Luz', role: 'host' }
    const groups = [EVENTOS, PROMOS]
    const secret = task('s', { groupId: PROMOS.id })
    const open = task('o', { groupId: EVENTOS.id })

    expect(opensToTeam([open, secret], EVENTOS, groups, [socio, luz])).toBe(true)
    expect(opensToTeam([open], EVENTOS, groups, [socio, luz])).toBe(false)
    expect(opensToTeam([secret], PROMOS, groups, [socio, luz])).toBe(false)
    // Si en el tablero son todos socios, no hay a quién abrírsela.
    expect(opensToTeam([secret], EVENTOS, groups, [socio])).toBe(false)
  })

  it('asTeamSees («Ver como»): sin los grupos de los socios, sus tareas ni sus columnas', () => {
    const sueldos: BoardField = { ...SUCURSAL, id: 'f-sueldos', name: 'Sueldos' }
    const board = asTeamSees({
      groups: [
        { ...EVENTOS, columns: { [SUCURSAL.id]: true, [sueldos.id]: false } },
        { ...PROMOS, columns: { [SUCURSAL.id]: true, [sueldos.id]: true } },
      ],
      fields: [SUCURSAL, sueldos],
      tasks: [
        task('a'),
        task('b', { status: 'done', archivedAt: '2026-11-14T12:00:00Z' }),
        task('c', { groupId: PROMOS.id }),
        task('d', { groupId: PROMOS.id, status: 'done', archivedAt: '2026-11-14T12:00:00Z' }),
      ],
      doneTotal: 2,
      archivedTotal: 2,
    })

    expect(board.groups.map((group) => group.id)).toEqual([EVENTOS.id])
    expect(board.tasks.map((item) => item.id)).toEqual(['a', 'b'])
    expect(board.fields).toEqual([SUCURSAL])
    expect(board).toMatchObject({ doneTotal: 1, archivedTotal: 1 })
  })

  it('listNames: los nombres como se dicen', () => {
    expect(listNames([])).toBe('')
    expect(listNames([{ name: 'Luz Pérez' }, { name: 'Carla' }, { name: 'Juana Gómez' }])).toBe(
      'Luz, Carla y Juana',
    )
  })
})

describe('el orden', () => {
  it('newTaskPosition: arriba de todo, al fondo, o la primera', () => {
    const group = [{ position: 3 }, { position: 1 }, { position: 2 }]
    expect(newTaskPosition(group, 'top')).toBe(0)
    expect(newTaskPosition(group, 'bottom')).toBe(4)
    expect(newTaskPosition([{ position: -2 }], 'top')).toBe(-3)
    expect(newTaskPosition([], 'top')).toBe(1)
    expect(newTaskPosition([], 'bottom')).toBe(1)
  })

  const list = [
    { id: 'a', position: 1 },
    { id: 'b', position: 2 },
    { id: 'c', position: 3 },
  ]
  /** Cómo queda la lista después de moverlas. */
  const moved = (moves: Map<string, number>, extra: string[] = []) =>
    [...list, ...extra.map((id) => ({ id, position: 0 }))]
      .map((item) => ({ ...item, position: moves.get(item.id) ?? item.position }))
      .sort((x, y) => x.position - y.position)
      .map((item) => item.id)

  it('placeBefore mueve solo lo que se arrastra', () => {
    const moves = placeBefore(list, ['c'], 'a')
    expect([...moves.keys()]).toEqual(['c'])
    expect(moved(moves)).toEqual(['c', 'a', 'b'])
    expect(moved(placeBefore(list, ['a'], 'c'))).toEqual(['b', 'a', 'c'])
    expect(moved(placeBefore(list, ['a'], null))).toEqual(['b', 'c', 'a'])
  })

  it('varias juntas, en su orden y desde otro grupo', () => {
    expect(moved(placeBefore(list, ['x', 'y'], 'b'), ['x', 'y'])).toEqual(['a', 'x', 'y', 'b', 'c'])
    expect([...placeBefore([], ['x', 'y'], null)]).toEqual([
      ['x', 1],
      ['y', 2],
    ])
  })

  it('cuando entre dos ya no entra un número, renumera la lista', () => {
    const tight = [
      { id: 'a', position: 1 },
      { id: 'b', position: 1 },
    ]
    expect([...placeBefore(tight, ['c'], 'b')]).toEqual([
      ['a', 1],
      ['c', 2],
      ['b', 3],
    ])
  })
})

describe('splitTaskList: pegar una lista', () => {
  it('una por renglón, sin viñetas, números ni renglones vacíos', () => {
    expect(splitTaskList('- Flyer\r\n\n• Reel\n 3) Historia \n4. Post\n2027: el año')).toEqual([
      'Flyer',
      'Reel',
      'Historia',
      'Post',
      '2027: el año',
    ])
  })

  it('hasta 30, y cada una con lo que entra en un título', () => {
    expect(splitTaskList(Array.from({ length: 50 }, (_, i) => `t${i}`).join('\n'))).toHaveLength(30)
    expect(splitTaskList('x'.repeat(400))[0]).toHaveLength(160)
  })
})

describe('memberName: quien nunca cargó su nombre', () => {
  it('el usuario del mail se lee como un nombre; lo demás queda como está', () => {
    expect(memberName('ana.paz')).toBe('Ana Paz')
    expect(memberName('juan_de-la.cruz')).toBe('Juan De La Cruz')
    for (const name of ['Ana Paz', 'La-Barra', 'anapaz4', 'María']) {
      expect(memberName(name)).toBe(name)
    }
    expect(memberName('  ')).toBe('Sin nombre')
  })
})

describe('initials: solo letras y números', () => {
  it('no toma paréntesis ni signos', () => {
    expect(initials('Socios (demo)')).toBe('SD')
    expect(initials('qa.host+demoadm')).toBe('QH')
    expect(initials('(—)')).toBe('?')
  })
})
