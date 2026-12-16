import { describe, expect, it } from 'vitest'
import {
  addOne,
  countsFromPicks,
  courseNoun,
  describeMenuReading,
  type EventMenu,
  eventMenuSchema,
  kitchenTotals,
  type MenuPick,
  menuChoicesField,
  menuHasChoices,
  menuProgress,
  parseEventMenu,
  parseMenuChoices,
  picksForSave,
  progressSentence,
  readReservationMenu,
  removedInUse,
  removeOne,
  resolveMenuChoices,
  setAll,
  starterMenu,
  usageByMenuId,
} from '@/lib/salon/event-menu'
import { createSalonReservationSchema, updateSalonReservationSchema } from '@/lib/salon/schemas'

/** La Cena de Navidad de HUB (la página de Marketing del 03/12/2026): dos entradas, tres principales, dos para todos. */
const NAVIDAD: EventMenu = {
  courses: [
    {
      id: 'entrada',
      name: 'Entrada',
      options: [
        { id: 'vitel', name: 'Vitel toné', detail: 'Peceto con salsa vitel toné' },
        { id: 'tofu', name: 'Pincho de tofu y vegetales', detail: null },
      ],
    },
    {
      id: 'principal',
      name: 'Principal',
      options: [
        { id: 'arrollado', name: 'Arrollado de pollo', detail: null },
        { id: 'bife', name: 'Bife de chorizo', detail: null },
        { id: 'zucchini', name: 'Zucchini relleno', detail: null },
      ],
    },
  ],
  included: [
    { id: 'postre', name: 'Postre', detail: 'Tiramisú' },
    { id: 'mesa', name: 'Mesa dulce', detail: 'Pan dulce, budín y una copa de espumante' },
  ],
}

describe('el menú del formato', () => {
  it('lee el de la base y dice si hay algo para elegir', () => {
    expect(parseEventMenu(NAVIDAD)).toEqual(NAVIDAD)
    expect(menuHasChoices(parseEventMenu(NAVIDAD))).toBe(true)
    expect(parseEventMenu(null)).toBeNull()
    expect(parseEventMenu({ courses: 'roto' })).toBeNull()
    expect(menuHasChoices(null)).toBe(false)
  })

  it('limpia los nombres y deja el detalle vacío como null', () => {
    const parsed = eventMenuSchema.parse({
      courses: [
        {
          id: 'c1',
          name: '  Plato   principal ',
          options: [{ id: 'o1', name: ' Bife ', detail: '   ' }],
        },
      ],
    })
    expect(parsed.courses[0]?.name).toBe('Plato principal')
    expect(parsed.courses[0]?.options[0]).toEqual({ id: 'o1', name: 'Bife', detail: null })
    expect(parsed.included).toEqual([])
  })

  it('no deja un plato sin nombre, un paso sin platos, ni dos platos iguales en el mismo paso', () => {
    const blank = eventMenuSchema.safeParse({
      courses: [{ id: 'c1', name: 'Entrada', options: [{ id: 'o1', name: '  ' }] }],
    })
    expect(blank.success).toBe(false)
    const empty = eventMenuSchema.safeParse({
      courses: [{ id: 'c1', name: 'Entrada', options: [] }],
    })
    expect(empty.success).toBe(false)
    const twice = eventMenuSchema.safeParse({
      courses: [
        {
          id: 'c1',
          name: 'Entrada',
          options: [
            { id: 'o1', name: 'Vitel toné' },
            { id: 'o2', name: 'vitel tone' },
          ],
        },
      ],
    })
    expect(twice.success).toBe(false)
    if (!twice.success) expect(twice.error.issues[0]?.message).toContain('dos veces')
  })

  it('no deja dos cosas con el mismo id (sumarían juntas en la cocina)', () => {
    const dup = eventMenuSchema.safeParse({
      courses: [
        { id: 'c1', name: 'Entrada', options: [{ id: 'x', name: 'Vitel' }] },
        { id: 'c2', name: 'Principal', options: [{ id: 'x', name: 'Bife' }] },
      ],
    })
    expect(dup.success).toBe(false)
  })

  it('el menú con el que arranca el editor: entrada y principal para elegir, postre y mesa dulce para todos', () => {
    let n = 0
    const menu = starterMenu(() => `id${++n}`)
    expect(menu.courses.map((c) => c.name)).toEqual(['Entrada', 'Principal'])
    expect(menu.included.map((i) => i.name)).toEqual(['Postre', 'Mesa dulce'])
  })
})

describe('repartir la mesa', () => {
  it('«ponés 5 y tenés que elegir 5 entradas»: los toques suman hasta la gente de la reserva', () => {
    let counts = countsFromPicks(NAVIDAD, [])
    counts = addOne(counts, 'entrada', 'vitel', 5)
    counts = addOne(counts, 'entrada', 'vitel', 5)
    counts = addOne(counts, 'entrada', 'tofu', 5)
    expect(counts.entrada).toEqual({ vitel: 2, tofu: 1 })
    expect(menuProgress(NAVIDAD, counts, 5).courses[0]).toMatchObject({ chosen: 3, missing: 2 })
  })

  it('con el paso lleno, el toque le saca el lugar al grueso (el que hace más que nadie tocaron)', () => {
    let counts = setAll(countsFromPicks(NAVIDAD, []), 'entrada', 'vitel', 5)
    counts = addOne(counts, 'entrada', 'tofu', 5, ['vitel'])
    counts = addOne(counts, 'entrada', 'tofu', 5, ['vitel', 'tofu'])
    expect(counts.entrada).toEqual({ vitel: 3, tofu: 2 })
    // «Todos Arrollado», dos Bife y un Zucchini: el Zucchini sale del Arrollado, no del Bife.
    let principal = setAll(counts, 'principal', 'arrollado', 4)
    principal = addOne(principal, 'principal', 'bife', 4, ['arrollado'])
    principal = addOne(principal, 'principal', 'bife', 4, ['arrollado', 'bife'])
    expect(principal.principal).toEqual({ arrollado: 2, bife: 2 })
    principal = addOne(principal, 'principal', 'zucchini', 4, ['arrollado', 'bife', 'bife'])
    expect(principal.principal).toEqual({ arrollado: 1, bife: 2, zucchini: 1 })
  })

  it('lo que vino guardado y nadie tocó presta primero, empezando por el que más tiene', () => {
    const saved = countsFromPicks(NAVIDAD, [
      { course_id: 'principal', option_id: 'arrollado', qty: 1, course: 'Principal', dish: 'A' },
      { course_id: 'principal', option_id: 'bife', qty: 2, course: 'Principal', dish: 'B' },
    ])
    expect(addOne(saved, 'principal', 'zucchini', 3, []).principal).toEqual({
      arrollado: 1,
      bife: 1,
      zucchini: 1,
    })
  })

  it('un plato que ya tiene a todos no crece', () => {
    const counts = setAll(countsFromPicks(NAVIDAD, []), 'entrada', 'vitel', 3)
    expect(addOne(counts, 'entrada', 'vitel', 3)).toBe(counts)
  })

  it('bajar deja el lugar sin elegir', () => {
    let counts = setAll(countsFromPicks(NAVIDAD, []), 'entrada', 'vitel', 2)
    counts = removeOne(counts, 'entrada', 'vitel')
    counts = removeOne(counts, 'entrada', 'vitel')
    expect(counts.entrada).toEqual({})
    expect(removeOne(counts, 'entrada', 'vitel')).toBe(counts)
  })

  it('lo que manda el formulario: en el orden del menú y sin ceros; nada elegido es null', () => {
    let counts = countsFromPicks(NAVIDAD, [])
    expect(picksForSave(NAVIDAD, counts)).toBeNull()
    counts = setAll(counts, 'principal', 'zucchini', 2)
    counts = addOne(counts, 'entrada', 'tofu', 2)
    counts = addOne(counts, 'entrada', 'vitel', 2)
    expect(picksForSave(NAVIDAD, counts)).toEqual([
      { course_id: 'entrada', option_id: 'vitel', qty: 1 },
      { course_id: 'entrada', option_id: 'tofu', qty: 1 },
      { course_id: 'principal', option_id: 'zucchini', qty: 2 },
    ])
  })

  it('el reparto guardado vuelve al formulario sin lo que ya no está en el menú', () => {
    const picks: MenuPick[] = [
      { course_id: 'entrada', option_id: 'vitel', qty: 2, course: 'Entrada', dish: 'Vitel toné' },
      { course_id: 'entrada', option_id: 'viejo', qty: 1, course: 'Entrada', dish: 'Sacado' },
    ]
    expect(countsFromPicks(NAVIDAD, picks)).toEqual({ entrada: { vitel: 2 }, principal: {} })
  })
})

describe('cómo viene el reparto', () => {
  it('completo, a medias, vacío y con platos de más', () => {
    const empty = countsFromPicks(NAVIDAD, [])
    expect(menuProgress(NAVIDAD, empty, 5).state).toBe('empty')
    let counts = setAll(empty, 'entrada', 'vitel', 5)
    expect(menuProgress(NAVIDAD, counts, 5).state).toBe('partial')
    counts = setAll(counts, 'principal', 'bife', 5)
    expect(menuProgress(NAVIDAD, counts, 5).state).toBe('complete')
    // La reserva bajó a 4 personas con los platos de 5.
    expect(menuProgress(NAVIDAD, counts, 4)).toMatchObject({ state: 'over', extra: 2 })
  })

  it('lo dice en una oración', () => {
    let counts = countsFromPicks(NAVIDAD, [])
    counts = addOne(counts, 'entrada', 'vitel', 3)
    counts = setAll(counts, 'principal', 'bife', 2)
    expect(progressSentence(menuProgress(NAVIDAD, counts, 3))).toBe(
      'Faltan 2 entradas y 1 principal.',
    )
    expect(progressSentence(menuProgress(NAVIDAD, setAll(counts, 'entrada', 'vitel', 3), 2))).toBe(
      'Sobra 1 entrada.',
    )
    const full = setAll(setAll(counts, 'entrada', 'vitel', 3), 'principal', 'bife', 3)
    expect(progressSentence(menuProgress(NAVIDAD, full, 3))).toBeNull()
  })

  it('los nombres de los pasos en plural', () => {
    expect(courseNoun('Entrada', 2)).toBe('entradas')
    expect(courseNoun('Principal', 3)).toBe('principales')
    expect(courseNoun('Plato principal', 2)).toBe('platos principales')
    expect(courseNoun('Plato de fondo', 2)).toBe('platos de fondo')
    expect(courseNoun('Camarón', 2)).toBe('camarones')
    expect(courseNoun('Entrada', 1)).toBe('entrada')
  })
})

describe('lo que valida el servidor', () => {
  const five = { menu: NAVIDAD, guests: 5 }

  it('pone los nombres del menú y junta lo repetido', () => {
    const r = resolveMenuChoices({
      ...five,
      mode: 'create',
      requested: [
        { course_id: 'principal', option_id: 'bife', qty: 2 },
        { course_id: 'entrada', option_id: 'vitel', qty: 3 },
        { course_id: 'entrada', option_id: 'vitel', qty: 1 },
        { course_id: 'entrada', option_id: 'tofu', qty: 0 },
      ],
    })
    expect(r).toEqual({
      ok: true,
      value: [
        { course_id: 'entrada', option_id: 'vitel', qty: 4, course: 'Entrada', dish: 'Vitel toné' },
        {
          course_id: 'principal',
          option_id: 'bife',
          qty: 2,
          course: 'Principal',
          dish: 'Bife de chorizo',
        },
      ],
    })
  })

  it('un plato de otro menú (o que ya no está) no entra', () => {
    const r = resolveMenuChoices({
      ...five,
      mode: 'create',
      requested: [{ course_id: 'entrada', option_id: 'langostinos', qty: 1 }],
    })
    expect(r.ok).toBe(false)
  })

  it('más platos que personas en un paso no entra; que falten, sí («lo eligen más adelante»)', () => {
    const over = resolveMenuChoices({
      ...five,
      mode: 'create',
      requested: [{ course_id: 'entrada', option_id: 'vitel', qty: 6 }],
    })
    expect(over).toEqual({ ok: false, message: 'Hay 6 entradas para 5 personas: sobra 1.' })
    const partial = resolveMenuChoices({
      ...five,
      mode: 'create',
      requested: [{ course_id: 'entrada', option_id: 'vitel', qty: 2 }],
    })
    expect(partial.ok).toBe(true)
  })

  it('sin pedir nada: en el alta, vacío; en la edición no se toca mientras siga en el mismo menú', () => {
    expect(resolveMenuChoices({ ...five, mode: 'create', requested: undefined })).toEqual({
      ok: true,
      value: null,
    })
    expect(
      resolveMenuChoices({
        ...five,
        mode: 'update',
        requested: undefined,
        sameMenu: true,
        hadChoices: true,
      }),
    ).toEqual({ ok: true, value: undefined })
  })

  it('si la reserva se va a un evento con otro menú (o a ninguno), lo elegido se vacía', () => {
    expect(
      resolveMenuChoices({
        menu: null,
        guests: 5,
        mode: 'update',
        requested: undefined,
        sameMenu: false,
        hadChoices: true,
      }),
    ).toEqual({ ok: true, value: null })
  })

  it('sin menú en el evento, lo que mande el formulario no se guarda', () => {
    expect(
      resolveMenuChoices({
        menu: null,
        guests: 2,
        mode: 'create',
        requested: [{ course_id: 'entrada', option_id: 'vitel', qty: 1 }],
      }),
    ).toEqual({ ok: true, value: null })
  })
})

describe('leer el menú de una reserva', () => {
  const picks: MenuPick[] = [
    { course_id: 'entrada', option_id: 'vitel', qty: 3, course: 'Entrada', dish: 'Vitel toné' },
    { course_id: 'entrada', option_id: 'tofu', qty: 2, course: 'Entrada', dish: 'Pincho de tofu' },
    { course_id: 'principal', option_id: 'bife', qty: 2, course: 'Principal', dish: 'Bife' },
  ]

  it('con el menú: nombres al día y lo que falta en cada paso', () => {
    const r = readReservationMenu({ menu: NAVIDAD, picks, guests: 5 })
    expect(r.state).toBe('partial')
    expect(r.courses[0]?.dishes).toEqual([
      { id: 'vitel', name: 'Vitel toné', qty: 3, index: 0 },
      { id: 'tofu', name: 'Pincho de tofu y vegetales', qty: 2, index: 1 },
    ])
    expect(r.courses[1]).toMatchObject({ chosen: 2, missing: 3 })
    expect(describeMenuReading(r)).toBe(
      'Entrada: 3 Vitel toné, 2 Pincho de tofu y vegetales · Principal: 2 Bife de chorizo (faltan 3)',
    )
  })

  it('sin el menú (llegó por Realtime): con los nombres guardados', () => {
    const r = readReservationMenu({ menu: undefined, picks, guests: 5 })
    expect(r.has).toBe(true)
    expect(r.courses.map((c) => c.name)).toEqual(['Entrada', 'Principal'])
    expect(r.courses[1]?.dishes[0]?.name).toBe('Bife')
  })

  it('un evento con menú y nada elegido: falta todo', () => {
    const r = readReservationMenu({ menu: NAVIDAD, picks: [], guests: 4 })
    expect(r).toMatchObject({ has: true, state: 'empty', missing: 8 })
    expect(describeMenuReading(r)).toBe('Entrada: falta elegir · Principal: falta elegir')
  })

  it('sin menú y sin nada elegido no hay nada que mostrar', () => {
    expect(readReservationMenu({ menu: null, picks: [], guests: 4 }).has).toBe(false)
  })

  it('lo guardado se lee aunque venga con basura adentro', () => {
    expect(parseMenuChoices('roto')).toEqual([])
    expect(parseMenuChoices([{ course_id: 'entrada' }, picks[0]])).toEqual([picks[0]])
  })
})

describe('lo que prepara la cocina', () => {
  const reservations = [
    {
      id: 'r1',
      guest_name: 'Mesa de 5',
      estimated_guests: 5,
      table_label: '12',
      status: 'pending',
      menu_choices: [
        { course_id: 'entrada', option_id: 'vitel', qty: 3, course: 'Entrada', dish: 'Vitel toné' },
        { course_id: 'entrada', option_id: 'tofu', qty: 2, course: 'Entrada', dish: 'Tofu' },
        { course_id: 'principal', option_id: 'arrollado', qty: 2, course: 'Principal', dish: 'A' },
        { course_id: 'principal', option_id: 'bife', qty: 1, course: 'Principal', dish: 'B' },
        { course_id: 'principal', option_id: 'zucchini', qty: 2, course: 'Principal', dish: 'Z' },
      ],
    },
    {
      id: 'r2',
      guest_name: 'Sin elegir',
      estimated_guests: 3,
      status: 'pending',
      menu_choices: null,
    },
    {
      id: 'r3',
      guest_name: 'Cancelada',
      estimated_guests: 8,
      status: 'cancelled',
      menu_choices: [
        { course_id: 'entrada', option_id: 'vitel', qty: 8, course: 'Entrada', dish: 'V' },
      ],
    },
  ]

  it('suma los platos de las reservas en pie, cuenta lo que falta y lo que va para todos', () => {
    const t = kitchenTotals(NAVIDAD, reservations)
    expect(t.people).toBe(8)
    expect(t.reservations).toBe(2)
    expect(t.courses[0]).toEqual({
      id: 'entrada',
      name: 'Entrada',
      dishes: [
        { id: 'vitel', name: 'Vitel toné', qty: 3, index: 0 },
        { id: 'tofu', name: 'Pincho de tofu y vegetales', qty: 2, index: 1 },
      ],
      missing: 3,
    })
    expect(t.courses[1]?.dishes.map((d) => d.qty)).toEqual([2, 1, 2])
    expect(t.included.map((i) => i.qty)).toEqual([8, 8])
    expect(t.pending.map((r) => r.id)).toEqual(['r2'])
  })

  it('lo que ya eligieron no se puede sacar del menú; renombrar sí', () => {
    const usage = usageByMenuId(reservations)
    expect(usage.get('vitel')).toBe(3)
    expect(usage.get('entrada')).toBe(5)
    const sinBife: EventMenu = {
      ...NAVIDAD,
      courses: NAVIDAD.courses.map((c) =>
        c.id === 'principal' ? { ...c, options: c.options.filter((o) => o.id !== 'bife') } : c,
      ),
    }
    expect(removedInUse(NAVIDAD, sinBife, usage)).toEqual([{ name: 'Bife de chorizo', qty: 1 }])
    const renamed: EventMenu = {
      ...NAVIDAD,
      courses: NAVIDAD.courses.map((c) => ({
        ...c,
        options: c.options.map((o) => ({ ...o, name: `${o.name}!` })),
      })),
    }
    expect(removedInUse(NAVIDAD, renamed, usage)).toEqual([])
    expect(removedInUse(NAVIDAD, null, usage).map((r) => r.name)).toEqual(['Entrada', 'Principal'])
  })
})

describe('el campo del formulario de la reserva', () => {
  const base = {
    guest_name: 'Prueba',
    meal_type: 'dinner',
    reservation_date: '2026-12-24',
    reservation_time_local: '21:00',
    zone: 'planta_alta',
    estimated_guests: 5,
    primary_manager_id: '11111111-1111-4111-8111-111111111111',
  }

  it('ausente, null o una lista', () => {
    expect(menuChoicesField.parse(undefined)).toBeUndefined()
    expect(menuChoicesField.parse(null)).toBeNull()
    expect(
      createSalonReservationSchema.parse({
        ...base,
        menu_choices: [{ course_id: 'entrada', option_id: 'vitel', qty: 2 }],
      }).menu_choices,
    ).toEqual([{ course_id: 'entrada', option_id: 'vitel', qty: 2 }])
    expect(createSalonReservationSchema.parse(base).menu_choices).toBeUndefined()
    expect(
      updateSalonReservationSchema.parse({
        ...base,
        id: '22222222-2222-4222-8222-222222222222',
        kind: 'normal',
        origin: 'whatsapp',
        menu_choices: null,
      }).menu_choices,
    ).toBeNull()
  })
})
