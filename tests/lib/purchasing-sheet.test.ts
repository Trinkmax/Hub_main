/**
 * La planilla de insumos (`lib/purchasing/sheet.ts` y `sheet-actions.ts`). Lo que se fija:
 * - bajar la planilla y subirla sin tocarla no cambia nada (la ida y la vuelta pasan por el `.xlsx` de verdad);
 * - cada fila va a su insumo por la clave oculta, el código o el nombre, y nunca dos filas al mismo;
 * - una columna que no viene no se toca; una celda vacía borra el dato; borrar una fila no borra el insumo;
 * - el proveedor tiene que existir (se sugiere el parecido, nunca se elige solo); una zona que HUB no tiene la
 *   decide quien sube: nueva, una que ya está o una con el nombre cambiado (pedido de Tomás, 18/11/2026);
 * - guardar escribe todo junto, no pisa quién creó cada insumo, y si algo cambió desde la vista previa no
 *   guarda; solo el dueño, con Compras prendido.
 */

import { inflateRawSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', async () => {
  const { fake, fakeClient } = await import('./tex-mensajeria-kit')
  return {
    createClient: async () => fakeClient(fake.db, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  }
})
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => {
    throw new Error('service_role en la planilla')
  }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/branches/scope', () => ({
  getBranchScope: vi.fn(async () => ({
    branches: [
      { id: '22222222-2222-4222-8222-000000000001', name: 'Alta Córdoba', isDefault: true },
      { id: '22222222-2222-4222-8222-000000000002', name: 'Cerro', isDefault: false },
    ],
  })),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))

const access = vi.hoisted(() => ({ role: 'owner' as string, purchasing: true }))

vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'HUB',
      slug: 'hub',
      feature_flags: { purchasing: access.purchasing },
    },
    role: access.role,
    permissions: factoryPermissions(access.role),
    isPlatformAdmin: false,
    user: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
  })),
}))

import { logAudit } from '@/lib/audit'
import type { Cell } from '@/lib/imports/types'
import { readWorkbookSheet } from '@/lib/imports/xlsx'
import { catalogAt } from '@/lib/purchasing/branch-catalog'
import { toItem, toSupplier, toZone } from '@/lib/purchasing/rows'
import {
  canonicalUnit,
  ITEM_SHEET_COLUMNS,
  itemsSheetFileName,
  itemsWorkbook,
  parseSheetActive,
  parseSheetAmount,
  parseSheetFrequency,
  readItemsSheet,
  type SheetCatalog,
  sheetFingerprint,
  zoneWrites,
} from '@/lib/purchasing/sheet'
import { applyItemsSheet, previewItemsSheet } from '@/lib/purchasing/sheet-actions'
import { buildXlsx } from '@/lib/xlsx/write'
import { factoryPermissions } from './_permissions'
import { FakeDb, type FakeRow, fake } from './tex-mensajeria-kit'

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CREATOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`

const Z = { freezer: id(1), camara: id(2) }
const S = { vafood: id(11), selecta: id(12), waggon: id(13), fractal: id(14) }
const I = { bondiola: id(21), molida: id(22), tomate: id(23), alcaparras: id(24), viejo: id(25) }

const zoneRow = (zid: string, name: string, sort: number): FakeRow => ({
  id: zid,
  tenant_id: TENANT,
  name,
  area: null,
  sort_order: sort,
  active: true,
})
const supplierRow = (sid: string, name: string): FakeRow => ({
  id: sid,
  tenant_id: TENANT,
  name,
  contact_name: null,
  whatsapp: null,
  delivery_weekdays: [],
  lead_days: 1,
  notes: null,
  acc_party_id: null,
  active: true,
})
const itemRow = (iid: string, name: string, extra: FakeRow = {}): FakeRow => ({
  id: iid,
  tenant_id: TENANT,
  code: null,
  name,
  brand: null,
  zone_id: null,
  unit: 'kg',
  frequency: 'frequent',
  target_qty: null,
  pack_label: null,
  pack_size: null,
  supplier_id: null,
  notes: null,
  active: true,
  created_by: CREATOR,
  updated_by: null,
  ...extra,
})

function seed(): Record<string, FakeRow[]> {
  return {
    pur_zones: [
      zoneRow(Z.freezer, 'Freezer carnes y panes', 10),
      zoneRow(Z.camara, 'Cámara de frío', 20),
    ],
    pur_suppliers: [
      supplierRow(S.vafood, 'Va Food'),
      supplierRow(S.selecta, 'La Selecta'),
      supplierRow(S.waggon, 'Waggon'),
      supplierRow(S.fractal, 'Fractal Agricultura'),
    ],
    pur_items: [
      itemRow(I.bondiola, 'Bondiola de cerdo', {
        code: 'INS-006',
        zone_id: Z.freezer,
        target_qty: '10.000',
        pack_label: 'Pieza x 2 kg aprox.',
        pack_size: '2.000',
        supplier_id: S.vafood,
      }),
      itemRow(I.molida, 'Carne Molida Burger', {
        code: 'INS-057',
        zone_id: Z.freezer,
        target_qty: '15.000',
        pack_label: 'Por kg',
        pack_size: '1.000',
        supplier_id: S.selecta,
        notes: 'Objetivo sugerido por el historial: falta revisarlo.',
      }),
      itemRow(I.tomate, 'Tomate perita', {
        code: 'INS-111',
        zone_id: Z.camara,
        target_qty: '7.000',
        pack_label: 'Por kg',
        pack_size: '1.000',
        supplier_id: S.fractal,
      }),
      itemRow(I.alcaparras, 'Alcaparras', {
        code: 'EV-002',
        frequency: 'occasional',
        supplier_id: S.waggon,
      }),
      itemRow(I.viejo, 'Romero seco', { code: 'INS-200', unit: 'unidad', active: false }),
    ],
  }
}

function catalogOf(tables: Record<string, FakeRow[]>): SheetCatalog {
  const t = tables as never as Record<string, never[]>
  return {
    items: (t.pur_items ?? []).map(toItem),
    zones: (t.pur_zones ?? []).map(toZone),
    suppliers: (t.pur_suppliers ?? []).map(toSupplier),
  }
}

const inflate = (data: Uint8Array) => new Uint8Array(inflateRawSync(data))

/** La planilla como la baja el bar: el `.xlsx` de verdad, leído con el lector de los importadores. */
async function downloadedRows(catalog: SheetCatalog): Promise<Cell[][]> {
  const bytes = buildXlsx(
    itemsWorkbook({ ...catalog, barName: 'HUB', downloadedAt: '09/11/2026 18:54' }),
  )
  return (await readWorkbookSheet(bytes, inflate)).rows
}

const col = (title: string) => ITEM_SHEET_COLUMNS.findIndex((c) => c.title === title)

/** Cambia una celda de la fila de ese insumo (por nombre). */
function edit(rows: Cell[][], name: string, title: string, value: Cell): void {
  const row = rows.find((r) => r[col('Insumo')] === name)
  if (!row) throw new Error(`no está ${name}`)
  while (row.length <= col(title)) row.push(null)
  row[col(title)] = value
}

function blankRow(): Cell[] {
  return ITEM_SHEET_COLUMNS.map(() => null)
}

describe('ida y vuelta', () => {
  it('bajarla y subirla sin tocar nada no cambia nada', async () => {
    const catalog = catalogOf(seed())
    const plan = readItemsSheet(await downloadedRows(catalog), catalog)
    expect(plan).toMatchObject({
      noColumns: false,
      missing: [],
      rows: 5,
      updates: [],
      creates: [],
      problems: [],
      same: 5,
      notInSheet: 0,
    })
  })

  it('el libro: por zona en el orden del recorrido, los sin zona al final; las listas en otra hoja', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    expect(rows[0]).toEqual(ITEM_SHEET_COLUMNS.map((c) => c.title))
    expect(rows.slice(1).map((r) => r[col('Insumo')])).toEqual([
      'Bondiola de cerdo',
      'Carne Molida Burger',
      'Tomate perita',
      'Alcaparras',
      'Romero seco',
    ])
    expect(rows[1]).toEqual([
      'INS-006',
      'Bondiola de cerdo',
      null,
      'Freezer carnes y panes',
      'kg',
      10,
      'Pieza x 2 kg aprox.',
      2,
      'Va Food',
      'Frecuente',
      'Sí',
      null,
      I.bondiola,
    ])
    const sheets = itemsWorkbook({ ...catalog, barName: 'HUB', downloadedAt: 'x' })
    expect(sheets.map((s) => [s.name, s.hidden ?? false])).toEqual([
      ['Insumos', false],
      ['Cómo usarla', false],
      ['Listas', true],
    ])
    expect(sheets[0]?.validations?.map((v) => [v.range, v.source.range, v.strict])).toEqual([
      ['D2:D1000', 'A2:A3', true],
      ['E2:E1000', 'E2:E14', false],
      ['I2:I1000', 'B2:B5', true],
      ['J2:J1000', 'C2:C4', true],
      ['K2:K1000', 'D2:D3', true],
    ])
  })

  it('el nombre del archivo', () => {
    expect(itemsSheetFileName('hub', '2026-11-09')).toBe('insumos-hub-2026-11-09.xlsx')
    expect(itemsSheetFileName('Demo Bar/1', '2026-11-09')).toBe(
      'insumos-demo-bar-1-2026-11-09.xlsx',
    )
  })
})

describe('los cambios', () => {
  it('objetivo, proveedor, presentación, desactivar y uno nuevo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Objetivo', 12)
    edit(rows, 'Bondiola de cerdo', 'Proveedor', 'La Selecta')
    edit(rows, 'Tomate perita', 'Presentación', 'Cajón x 18 kg')
    edit(rows, 'Tomate perita', 'Cada una trae', 18)
    edit(rows, 'Alcaparras', 'Activo', 'No')
    const fresh = blankRow()
    fresh[col('Insumo')] = 'Queso azul'
    fresh[col('Unidad')] = 'Kg'
    fresh[col('Objetivo')] = '2,5'
    fresh[col('Proveedor')] = 'waggon'
    fresh[col('Zona')] = 'camara de frio'
    rows.push(fresh)

    const plan = readItemsSheet(rows, catalog)
    expect(plan.problems).toEqual([])
    expect(plan.same).toBe(2)
    expect(plan.updates.map((u) => [u.label, u.changes.map((c) => c.text)])).toEqual([
      [
        'Bondiola de cerdo (INS-006)',
        ['Objetivo: 10 kg → 12 kg', 'Proveedor: Va Food → La Selecta'],
      ],
      [
        'Tomate perita (INS-111)',
        ['Presentación: Por kg → Cajón x 18 kg', 'Cada una trae: 1 kg → 18 kg'],
      ],
      ['Alcaparras (EV-002)', ['Se desactiva: deja de aparecer en los conteos']],
    ])
    expect(plan.creates).toHaveLength(1)
    expect(plan.creates[0]).toMatchObject({
      line: 7,
      label: 'Queso azul',
      detail: 'kg · objetivo 2,5 kg · sin presentación · Waggon · Cámara de frío · Frecuente',
      next: {
        name: 'Queso azul',
        unit: 'kg',
        targetQty: 2.5,
        supplierId: S.waggon,
        zoneId: Z.camara,
        frequency: 'frequent',
        active: true,
        code: null,
      },
    })
  })

  it('una celda vacía borra el dato; Frecuencia y Activo vacíos quedan como estaban', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Objetivo', null)
    edit(rows, 'Bondiola de cerdo', 'Proveedor', '')
    edit(rows, 'Bondiola de cerdo', 'Frecuencia', null)
    edit(rows, 'Bondiola de cerdo', 'Activo', null)
    const [update] = readItemsSheet(rows, catalog).updates
    expect(update?.changes.map((c) => c.text)).toEqual([
      'Objetivo: 10 kg → sin objetivo',
      'Proveedor: Va Food → sin proveedor',
    ])
    expect(update?.next).toMatchObject({ frequency: 'frequent', active: true })
  })

  it('una columna que no viene no se toca', async () => {
    const catalog = catalogOf(seed())
    const rows = (await downloadedRows(catalog)).map((r) =>
      r.filter((_, j) => j !== col('Notas') && j !== col('Activo')),
    )
    const plan = readItemsSheet(rows, catalog)
    expect(plan.missing).toEqual(['Activo', 'Notas'])
    expect(plan.updates).toEqual([])
    expect(plan.same).toBe(5)
  })

  it('borrar filas no borra insumos: quedan como están', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    const plan = readItemsSheet(rows.slice(0, 3), catalog)
    expect(plan).toMatchObject({ rows: 2, same: 2, notInSheet: 3, updates: [], creates: [] })
  })

  it('la misma unidad o el mismo código escritos distinto no son un cambio', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Unidad', 'KG')
    edit(rows, 'Bondiola de cerdo', 'Código', 'ins-006')
    edit(rows, 'Romero seco', 'Unidad', 'u')
    expect(readItemsSheet(rows, catalog).updates).toEqual([])
  })

  it('volver a activar uno', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Romero seco', 'Activo', 'si')
    const [update] = readItemsSheet(rows, catalog).updates
    expect(update?.changes.map((c) => c.text)).toEqual(['Se vuelve a activar'])
  })
})

describe('a qué insumo va cada fila', () => {
  it('la clave manda: cambiar el código y el nombre es cambiar ese insumo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Código', 'INS-106')
    edit(rows, 'Bondiola de cerdo', 'Insumo', 'Bondiola')
    const [update] = readItemsSheet(rows, catalog).updates
    expect(update?.itemId).toBe(I.bondiola)
    expect(update?.changes.map((c) => c.text)).toEqual([
      'Código: INS-006 → INS-106',
      'Nombre: Bondiola de cerdo → Bondiola',
    ])
  })

  it('sin la clave, por el código; sin código, por el nombre', async () => {
    const catalog = catalogOf(seed())
    const rows = (await downloadedRows(catalog)).map((r) => r.slice(0, col('Clave HUB')))
    edit(rows, 'Bondiola de cerdo', 'Insumo', 'Bondiola entera')
    edit(rows, 'Tomate perita', 'Código', null)
    edit(rows, 'Tomate perita', 'Objetivo', 9)
    const plan = readItemsSheet(rows, catalog)
    expect(plan.creates).toEqual([])
    expect(plan.updates.map((u) => [u.itemId, u.changes.map((c) => c.text)])).toEqual([
      [I.bondiola, ['Nombre: Bondiola de cerdo → Bondiola entera']],
      [I.tomate, ['Código: INS-111 → —', 'Objetivo: 7 kg → 9 kg']],
    ])
  })

  it('la planilla vieja de Google también sirve (id, nombre, sector, contenido…)', () => {
    const catalog = catalogOf(seed())
    const rows: Cell[][] = [
      [
        'id',
        'nombre',
        'marca',
        'sector',
        'unidad',
        'objetivo',
        'sugerido',
        'presentacion',
        'contenido',
        'proveedor',
      ],
      [
        'INS-006',
        'Bondiola de cerdo',
        '',
        'Freezer carnes y panes',
        'kg',
        '14',
        'false',
        'Pieza x 2 kg aprox.',
        '2',
        'Va Food',
      ],
      [
        'INS-111',
        'Tomate perita',
        '',
        'Cámara de frío',
        'kg',
        '7',
        'false',
        'Por kg',
        '1',
        'Fractal',
      ],
    ]
    const plan = readItemsSheet(rows, catalog)
    expect(plan.missing).toEqual(['Frecuencia', 'Activo', 'Notas'])
    expect(plan.updates.map((u) => u.changes.map((c) => c.text))).toEqual([
      ['Objetivo: 10 kg → 14 kg'],
    ])
    expect(plan.problems).toEqual([
      {
        line: 3,
        label: 'Tomate perita (INS-111)',
        reasons: ['El proveedor «Fractal» no está en HUB. ¿Es «Fractal Agricultura»?'],
      },
    ])
    expect(plan.notInSheet).toBe(3)
  })

  it('nunca dos filas al mismo insumo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    const copy = [...(rows[1] ?? [])]
    copy[col('Objetivo')] = 99
    rows.push(copy)
    const plan = readItemsSheet(rows, catalog)
    expect(plan.updates).toEqual([])
    expect(plan.problems).toEqual([
      {
        line: 7,
        label: 'Bondiola de cerdo (INS-006)',
        reasons: ['Este insumo ya está en la fila 2: dejá una sola.'],
      },
    ])
  })

  it('dos insumos con el mismo nombre y sin código: pide el código', () => {
    const tables = seed()
    tables.pur_items?.push(itemRow(id(30), 'Tomate perita', { code: 'INS-300' }))
    const catalog = catalogOf(tables)
    const plan = readItemsSheet(
      [
        ['Insumo', 'Objetivo'],
        ['Tomate perita', 3],
      ],
      catalog,
    )
    expect(plan.problems[0]?.reasons).toEqual([
      'Hay 2 insumos que se llaman así en HUB: poné el código para saber cuál es.',
    ])
  })
})

describe('los problemas', () => {
  it('un proveedor que no está: se sugiere el parecido, nunca se elige solo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Proveedor', 'Va Foods')
    edit(rows, 'Carne Molida Burger', 'Objetivo', 'mucho')
    const plan = readItemsSheet(rows, catalog)
    expect(plan.updates).toEqual([])
    expect(plan.problems.map((p) => [p.line, p.reasons])).toEqual([
      [2, ['El proveedor «Va Foods» no está en HUB. ¿Es «Va Food»?']],
      [3, ['Objetivo: «mucho» no es un número.']],
    ])
  })

  it('dos proveedores que solo cambian en una tilde: no elige', () => {
    const tables = seed()
    tables.pur_suppliers?.push(supplierRow(id(15), 'San Jose'), supplierRow(id(16), 'San José'))
    const catalog = catalogOf(tables)
    const plan = readItemsSheet(
      [
        ['Código', 'Proveedor'],
        ['INS-006', 'san jose'],
        ['INS-057', 'SAN JOSÉ'],
        ['INS-111', 'San Josè'],
      ],
      catalog,
    )
    expect(plan.updates.map((u) => u.next.supplierId)).toEqual([id(15), id(16)])
    expect(plan.problems[0]?.reasons).toEqual([
      'El proveedor «San Josè» puede ser «San Jose» o «San José»: elegilo de la lista.',
    ])
  })

  it('uno nuevo necesita nombre y unidad, y no puede repetirse', () => {
    const catalog = catalogOf(seed())
    const plan = readItemsSheet(
      [
        ['Insumo', 'Unidad', 'Objetivo'],
        ['Queso azul', '', 2],
        ['', 'kg', 3],
        ['Rúcula', 'atado', 1],
        ['rucula', 'atado', 2],
      ],
      catalog,
    )
    expect(plan.creates.map((c) => c.label)).toEqual(['Rúcula'])
    expect(plan.problems.map((p) => [p.line, p.reasons])).toEqual([
      [2, ['Falta la unidad (kg, L, unidad…).']],
      [3, ['Falta el nombre del insumo.']],
      [5, ['Está repetido: también va en la fila 4.']],
    ])
  })

  it('un código que ya tiene otro insumo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Código', 'INS-057')
    const plan = readItemsSheet(
      rows.filter((r) => r[col('Insumo')] !== 'Carne Molida Burger'),
      catalog,
    )
    expect(plan.updates).toEqual([])
    expect(plan.problems).toEqual([
      {
        line: 2,
        label: 'Bondiola de cerdo (INS-057)',
        reasons: ['El código INS-057 ya lo tiene «Carne Molida Burger».'],
      },
    ])
  })

  it('una fila que quedó sin nombre no borra el insumo', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Insumo', '')
    const plan = readItemsSheet(rows, catalog)
    expect(plan.updates).toEqual([])
    expect(plan.problems[0]?.reasons).toEqual(['Falta el nombre del insumo.'])
  })

  it('sin fila de títulos', () => {
    const catalog = catalogOf(seed())
    expect(
      readItemsSheet(
        [
          ['hola', 'chau'],
          ['1', '2'],
        ],
        catalog,
      ).noColumns,
    ).toBe(true)
    expect(readItemsSheet([], catalog).noColumns).toBe(true)
  })
})

describe('las celdas', () => {
  it('números como se escriben en un CSV argentino', () => {
    const value = (cell: Cell) => {
      const parsed = parseSheetAmount(cell, 'Objetivo')
      return parsed.ok ? parsed.value : parsed.reason
    }
    expect(value(12)).toBe(12)
    expect(value(2.3456)).toBe(2.346)
    expect(value('2,5')).toBe(2.5)
    expect(value('1.5')).toBe(1.5)
    expect(value('1.500')).toBe(1500)
    expect(value('1.500,25')).toBe(1500.25)
    expect(value('10 kg')).toBe(10)
    expect(value(' ')).toBeNull()
    expect(value(null)).toBeNull()
    expect(value('-3')).toBe('Objetivo: no puede ser negativo.')
    expect(value(-3)).toBe('Objetivo: no puede ser negativo.')
    expect(value('dos')).toBe('Objetivo: «dos» no es un número.')
    expect(value(2_000_000)).toBe('Objetivo: es demasiado grande.')
    expect(value(true)).toBe('Objetivo: «Sí» no es un número.')
  })

  it('frecuencia y activo', () => {
    expect(parseSheetFrequency('eventual')).toEqual({ ok: true, value: 'occasional' })
    expect(parseSheetFrequency('Secundario')).toEqual({ ok: true, value: 'secondary' })
    expect(parseSheetFrequency('FRECUENTE')).toEqual({ ok: true, value: 'frequent' })
    expect(parseSheetFrequency('')).toEqual({ ok: true, value: null })
    expect(parseSheetFrequency('a veces').ok).toBe(false)
    expect(parseSheetActive('Sí')).toEqual({ ok: true, value: true })
    expect(parseSheetActive('no')).toEqual({ ok: true, value: false })
    expect(parseSheetActive(false)).toEqual({ ok: true, value: false })
    expect(parseSheetActive('quizás').ok).toBe(false)
  })

  it('las unidades de siempre, escritas de cualquier forma', () => {
    expect(
      ['Kg', 'kilos', 'lt', 'Litros', 'Porcion', 'u', 'gr', 'bolsa'].map(canonicalUnit),
    ).toEqual(['kg', 'kg', 'L', 'L', 'porción', 'unidad', 'g', 'bolsa'])
  })
})

describe('la huella', () => {
  it('es la misma para el mismo plan y cambia si cambia HUB', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Objetivo', 12)
    const first = sheetFingerprint(readItemsSheet(rows, catalog))
    expect(sheetFingerprint(readItemsSheet(rows, catalog))).toBe(first)
    const tables = seed()
    const molida = tables.pur_items?.find((r) => r.id === I.molida)
    if (molida) molida.target_qty = '16.000'
    expect(sheetFingerprint(readItemsSheet(rows, catalogOf(tables)))).not.toBe(first)
  })

  it('también cambia si alguien tocó en HUB un insumo que la planilla deja igual', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Objetivo', 12)
    const first = sheetFingerprint(readItemsSheet(rows, catalog))
    // Otra persona le cambia el proveedor; la planilla todavía dice Va Food: guardar lo pisaría.
    const tables = seed()
    const bondiola = tables.pur_items?.find((r) => r.id === I.bondiola)
    if (bondiola) bondiola.supplier_id = S.waggon
    const again = readItemsSheet(rows, catalogOf(tables))
    expect(again.updates[0]?.changes.map((c) => c.text)).toEqual([
      'Objetivo: 10 kg → 12 kg',
      'Proveedor: Waggon → Va Food',
    ])
    expect(sheetFingerprint(again)).not.toBe(first)
  })
})

describe('zonas que la planilla trae y HUB no tiene (pedido de Tomás, 18/11/2026)', () => {
  // Tomás cambió la lista de zonas del Excel y la subió: «yo los modifiqué desde el Excel nomás». La carne
  // molida sigue en «Freezer carnes y panes» y el tomate en la cámara: esas zonas siguen en la planilla.
  async function tomas() {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Freezer carnes deposito')
    edit(rows, 'Tomate perita', 'Zona', 'Camara de frioo')
    edit(rows, 'Alcaparras', 'Zona', 'Frezzer panes deposito')
    edit(rows, 'Romero seco', 'Zona', 'freezer carnes depósito')
    return { catalog, rows }
  }

  it('ya no es un problema: por defecto es nueva, y si se parece por una o dos letras, es esa', async () => {
    const { catalog, rows } = await tomas()
    const plan = readItemsSheet(rows, catalog)
    expect(plan.problems).toEqual([])
    expect(plan.newZones.map((z) => [z.name, z.lines, z.choice, z.similarId])).toEqual([
      ['Freezer carnes deposito', [2, 6], { kind: 'create' }, Z.freezer],
      ['Camara de frioo', [4], { kind: 'existing', zoneId: Z.camara }, Z.camara],
      ['Frezzer panes deposito', [5], { kind: 'create' }, null],
    ])
    // Dónde están hoy: la bondiola en el freezer y el romero sin zona.
    expect(plan.newZones[0]?.from).toEqual([
      { zoneId: Z.freezer, count: 1 },
      { zoneId: null, count: 1 },
    ])
    expect(plan.updates.map((u) => [u.label, u.changes.map((c) => c.text)])).toEqual([
      [
        'Bondiola de cerdo (INS-006)',
        ['Zona: Freezer carnes y panes → Freezer carnes deposito (nueva)'],
      ],
      ['Alcaparras (EV-002)', ['Zona: sin zona → Frezzer panes deposito (nueva)']],
      ['Romero seco (INS-200)', ['Zona: sin zona → Freezer carnes deposito (nueva)']],
    ])
    // La carne molida no cambió y el tomate ya estaba en la cámara.
    expect(plan.same).toBe(2)
    expect(zoneWrites(plan)).toEqual({
      creates: [
        { key: 'freezer carnes deposito', name: 'Freezer carnes deposito' },
        { key: 'frezzer panes deposito', name: 'Frezzer panes deposito' },
      ],
      renames: [],
    })
  })

  it('si la planilla ya no nombra una zona y sus insumos van a una nueva, le cambiaron el nombre', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Freezer carnes deposito')
    edit(rows, 'Carne Molida Burger', 'Zona', 'Freezer carnes deposito')
    const plan = readItemsSheet(rows, catalog)
    expect(plan.newZones.map((z) => [z.name, z.choice, z.targetName])).toEqual([
      ['Freezer carnes deposito', { kind: 'rename', zoneId: Z.freezer }, 'Freezer carnes y panes'],
    ])
    // Los dos siguen en la misma zona, que cambia de nombre: no se mueve ningún insumo.
    expect(plan.updates).toEqual([])
    expect(zoneWrites(plan)).toEqual({
      creates: [],
      renames: [
        { zoneId: Z.freezer, from: 'Freezer carnes y panes', to: 'Freezer carnes deposito' },
      ],
    })
  })

  it('si la vacían entre dos zonas nuevas, el nombre lo toma la que se lleva más', async () => {
    const tables = seed()
    tables.pur_items?.push(itemRow(id(26), 'Pan de papa', { zone_id: Z.freezer }))
    const catalog = catalogOf(tables)
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Frezzer panes deposito')
    edit(rows, 'Carne Molida Burger', 'Zona', 'Freezer carnes deposito')
    edit(rows, 'Pan de papa', 'Zona', 'Freezer carnes deposito')
    const plan = readItemsSheet(rows, catalog)
    expect(plan.newZones.map((z) => [z.name, z.choice])).toEqual([
      ['Frezzer panes deposito', { kind: 'create' }],
      ['Freezer carnes deposito', { kind: 'rename', zoneId: Z.freezer }],
    ])
  })

  it('lo que elige quien sube: una que ya está, o una con el nombre cambiado', async () => {
    const { catalog, rows } = await tomas()
    const plan = readItemsSheet(rows, catalog, {
      zoneChoices: {
        'freezer carnes deposito': { kind: 'rename', zoneId: Z.freezer },
        'frezzer panes deposito': { kind: 'existing', zoneId: Z.camara },
        'camara de frioo': { kind: 'create' },
      },
    })
    expect(plan.newZones.map((z) => [z.key, z.choice, z.targetName])).toEqual([
      ['freezer carnes deposito', { kind: 'rename', zoneId: Z.freezer }, 'Freezer carnes y panes'],
      ['camara de frioo', { kind: 'create' }, null],
      ['frezzer panes deposito', { kind: 'existing', zoneId: Z.camara }, 'Cámara de frío'],
    ])
    // La bondiola ya está en el freezer que cambia de nombre: no se mueve. El resto, ya con los nombres nuevos.
    expect(plan.updates.map((u) => [u.label, u.changes.map((c) => c.text)])).toEqual([
      ['Tomate perita (INS-111)', ['Zona: Cámara de frío → Camara de frioo (nueva)']],
      ['Alcaparras (EV-002)', ['Zona: sin zona → Cámara de frío']],
      ['Romero seco (INS-200)', ['Zona: sin zona → Freezer carnes deposito']],
    ])
    expect(zoneWrites(plan)).toEqual({
      creates: [{ key: 'camara de frioo', name: 'Camara de frioo' }],
      renames: [
        { zoneId: Z.freezer, from: 'Freezer carnes y panes', to: 'Freezer carnes deposito' },
      ],
    })
  })

  it('a una zona se le cambia el nombre una sola vez; una elección que ya no vale vuelve a lo de siempre', async () => {
    const { catalog, rows } = await tomas()
    const plan = readItemsSheet(rows, catalog, {
      zoneChoices: {
        'freezer carnes deposito': { kind: 'rename', zoneId: Z.freezer },
        'frezzer panes deposito': { kind: 'rename', zoneId: Z.freezer },
        'camara de frioo': { kind: 'existing', zoneId: id(99) },
      },
    })
    expect(plan.newZones.map((z) => z.choice)).toEqual([
      { kind: 'rename', zoneId: Z.freezer },
      { kind: 'existing', zoneId: Z.camara },
      { kind: 'existing', zoneId: Z.freezer },
    ])
  })

  it('una zona que solo nombran filas con problemas no se arma; un nombre imposible es un problema', async () => {
    const catalog = catalogOf(seed())
    const rows = await downloadedRows(catalog)
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Terraza')
    edit(rows, 'Bondiola de cerdo', 'Objetivo', 'mucho')
    edit(rows, 'Carne Molida Burger', 'Zona', 'x'.repeat(61))
    edit(rows, 'Tomate perita', 'Zona', '—')
    const plan = readItemsSheet(rows, catalog)
    expect(plan.newZones).toEqual([])
    expect(plan.problems.map((p) => [p.line, p.reasons])).toEqual([
      [2, ['Objetivo: «mucho» no es un número.']],
      [3, ['Zona: el nombre va hasta 60 letras.']],
      [4, ['Zona: «—» no es un nombre de zona.']],
    ])
  })

  it('la huella cambia con lo elegido', async () => {
    const { catalog, rows } = await tomas()
    const nueva = sheetFingerprint(readItemsSheet(rows, catalog))
    const otra = sheetFingerprint(
      readItemsSheet(rows, catalog, {
        zoneChoices: { 'frezzer panes deposito': { kind: 'existing', zoneId: Z.freezer } },
      }),
    )
    expect(otra).not.toBe(nueva)
  })

  it('en el Excel, una zona fuera de la lista avisa en vez de no dejar', () => {
    const [sheet, help] = itemsWorkbook({
      ...catalogOf(seed()),
      barName: 'HUB',
      downloadedAt: '18/11/2026 14:10',
    })
    const zone = sheet?.validations?.find((v) => v.range.startsWith('D'))
    expect(zone).toMatchObject({ strict: true, warnOnly: true })
    expect(zone?.error?.title).toBe('Esa zona no está en la lista')
    expect(JSON.stringify(help?.rows)).toContain('Una zona nueva')
    // El proveedor sigue sin dejar: uno nuevo se carga primero en Proveedores.
    const supplier = sheet?.validations?.find((v) => v.range.startsWith('I'))
    expect(supplier).toMatchObject({ strict: true })
    expect(supplier?.warnOnly).toBeUndefined()
  })
})

// ─── Las acciones ────────────────────────────────────────────────────────────

async function xlsxFile(rows: Cell[][]): Promise<File> {
  const cells = rows.map((r) => r.map((c) => (typeof c === 'boolean' ? (c ? 'Sí' : 'No') : c)))
  const bytes = buildXlsx([{ name: 'Insumos', header: true, rows: cells }])
  return new File([bytes as Uint8Array<ArrayBuffer>], 'insumos-hub.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

function form(file: File, fingerprint?: string): FormData {
  const data = new FormData()
  data.set('file', file)
  if (fingerprint) data.set('fingerprint', fingerprint)
  return data
}

describe('subir y guardar', () => {
  beforeEach(() => {
    fake.db = new FakeDb(seed())
    access.role = 'owner'
    access.purchasing = true
    vi.mocked(logAudit).mockClear()
  })

  async function editedFile(): Promise<File> {
    const rows = await downloadedRows(catalogOf(fake.db.tables))
    edit(rows, 'Bondiola de cerdo', 'Objetivo', 12)
    edit(rows, 'Alcaparras', 'Activo', 'No')
    edit(rows, 'Tomate perita', 'Proveedor', 'Fractal')
    const fresh = blankRow()
    fresh[col('Insumo')] = 'Queso azul'
    fresh[col('Unidad')] = 'kg'
    rows.push(fresh)
    return xlsxFile(rows)
  }

  it('la vista previa no escribe nada', async () => {
    const result = await previewItemsSheet('hub', form(await editedFile()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview).toMatchObject({
      fileName: 'insumos-hub.xlsx',
      rows: 6,
      same: 2,
      notInSheet: 0,
      missing: [],
      noColumns: false,
    })
    expect(result.preview.updates.map((u) => [u.label, u.deactivates])).toEqual([
      ['Bondiola de cerdo (INS-006)', false],
      ['Alcaparras (EV-002)', true],
    ])
    expect(result.preview.creates.map((c) => c.label)).toEqual(['Queso azul'])
    expect(result.preview.problems.map((p) => p.line)).toEqual([4])
    expect(fake.db.writes).toEqual([])
  })

  it('guardar escribe todo junto y no pisa quién creó cada insumo', async () => {
    const file = await editedFile()
    const preview = await previewItemsSheet('hub', form(file))
    if (!preview.ok) throw new Error(preview.message)
    const result = await applyItemsSheet('hub', form(file, preview.preview.fingerprint))
    expect(result).toEqual({
      ok: true,
      updated: 2,
      created: 1,
      skipped: 1,
      zonesCreated: [],
      zonesRenamed: [],
    })

    expect(fake.db.writes.map((w) => [w.table, w.kind])).toEqual([['pur_items', 'upsert']])
    const items = fake.db.rows('pur_items')
    expect(items).toHaveLength(6)
    const bondiola = items.find((r) => r.id === I.bondiola)
    expect(bondiola).toMatchObject({
      target_qty: 12,
      created_by: CREATOR,
      updated_by: USER,
      tenant_id: TENANT,
    })
    expect(items.find((r) => r.id === I.alcaparras)?.active).toBe(false)
    // El de la fila con problemas queda como estaba.
    expect(items.find((r) => r.id === I.tomate)?.supplier_id).toBe(S.fractal)
    const queso = items.find((r) => r.name === 'Queso azul')
    expect(queso).toMatchObject({
      tenant_id: TENANT,
      unit: 'kg',
      frequency: 'frequent',
      active: true,
      created_by: USER,
    })
    expect(String(queso?.id)).toMatch(/^[0-9a-f-]{36}$/)
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchasing.items_sheet_imported',
        payload: expect.objectContaining({ updated: 2, created: 1, skipped: 1 }),
      }),
    )
  })

  it('si algo cambió desde la vista previa, no guarda y muestra lo nuevo', async () => {
    const file = await editedFile()
    const preview = await previewItemsSheet('hub', form(file))
    if (!preview.ok) throw new Error(preview.message)
    const molida = fake.db.rows('pur_items').find((r) => r.id === I.bondiola)
    if (molida) molida.target_qty = '11.000'
    const result = await applyItemsSheet('hub', form(file, preview.preview.fingerprint))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toMatch(/cambió algún insumo/)
    expect(result.preview?.updates[0]?.changes).toEqual(['Objetivo: 11 kg → 12 kg'])
    expect(fake.db.writes).toEqual([])
  })

  it('sin la huella, no guarda', async () => {
    const result = await applyItemsSheet('hub', form(await editedFile()))
    expect(result).toEqual({ ok: false, message: 'Pedido inválido.' })
    expect(fake.db.writes).toEqual([])
  })

  it('solo el dueño, con Compras prendido', async () => {
    access.role = 'kitchen'
    expect(await previewItemsSheet('hub', form(await editedFile()))).toEqual({
      ok: false,
      message: 'Tu rol no edita los insumos.',
    })
    access.role = 'owner'
    access.purchasing = false
    expect(await previewItemsSheet('hub', form(await editedFile()))).toEqual({
      ok: false,
      message: 'Tu rol no edita los insumos.',
    })
  })

  it('un archivo que no es una planilla', async () => {
    const pdf = new File([new TextEncoder().encode('%PDF-1.4 hola')], 'insumos.pdf')
    expect(await previewItemsSheet('hub', form(pdf))).toEqual({
      ok: false,
      message: 'Es un PDF. Subí la planilla en Excel (.xlsx) o CSV.',
    })
    const empty = new File([], 'vacio.xlsx')
    expect(await previewItemsSheet('hub', form(empty))).toEqual({
      ok: false,
      message: 'Elegí la planilla con los insumos.',
    })
  })

  it('también lee un CSV de Excel en castellano', async () => {
    const csv = '﻿Código;Insumo;Objetivo\r\nINS-006;Bondiola de cerdo;12,5\r\n'
    const file = new File([new TextEncoder().encode(csv)], 'insumos.csv', { type: 'text/csv' })
    const result = await previewItemsSheet('hub', form(file))
    expect(result.ok && result.preview.updates[0]?.changes).toEqual(['Objetivo: 10 kg → 12,5 kg'])
  })
})

describe('subir y guardar con zonas nuevas', () => {
  beforeEach(() => {
    fake.db = new FakeDb(seed())
    access.role = 'owner'
    access.purchasing = true
    vi.mocked(logAudit).mockClear()
  })

  async function tomasFile(): Promise<File> {
    const rows = await downloadedRows(catalogOf(fake.db.tables))
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Freezer carnes deposito')
    edit(rows, 'Alcaparras', 'Zona', 'Frezzer panes deposito')
    edit(rows, 'Romero seco', 'Zona', 'Freezer congelados y papas')
    return xlsxFile(rows)
  }

  function withZones(file: File, fingerprint: string | undefined, zones: unknown): FormData {
    const data = form(file, fingerprint)
    data.set('zones', JSON.stringify(zones))
    return data
  }

  it('la vista previa trae las zonas nuevas y las de HUB para elegir', async () => {
    const result = await previewItemsSheet('hub', form(await tomasFile()))
    if (!result.ok) throw new Error(result.message)
    expect(result.preview.problems).toEqual([])
    expect(
      result.preview.newZones.map((z) => [z.name, z.count, z.fromText, z.choice.kind]),
    ).toEqual([
      ['Freezer carnes deposito', 1, 'Freezer carnes y panes (1)', 'create'],
      ['Frezzer panes deposito', 1, 'sin zona (1)', 'create'],
      ['Freezer congelados y papas', 1, 'sin zona (1)', 'create'],
    ])
    expect(result.preview.zoneOptions).toEqual([
      { id: Z.freezer, name: 'Freezer carnes y panes', items: 2 },
      { id: Z.camara, name: 'Cámara de frío', items: 1 },
    ])
    expect(fake.db.writes).toEqual([])
  })

  it('guardar arma las nuevas al final del recorrido y cambia el nombre de la elegida', async () => {
    const file = await tomasFile()
    const zones = {
      'freezer carnes deposito': { kind: 'rename', zoneId: Z.freezer },
      'frezzer panes deposito': { kind: 'create' },
      'freezer congelados y papas': { kind: 'create' },
    }
    const preview = await previewItemsSheet('hub', withZones(file, undefined, zones))
    if (!preview.ok) throw new Error(preview.message)
    const result = await applyItemsSheet('hub', withZones(file, preview.preview.fingerprint, zones))
    expect(result).toEqual({
      ok: true,
      updated: 2,
      created: 0,
      skipped: 0,
      zonesCreated: ['Frezzer panes deposito', 'Freezer congelados y papas'],
      zonesRenamed: [{ from: 'Freezer carnes y panes', to: 'Freezer carnes deposito' }],
    })
    // Primero las zonas, después los insumos.
    expect(fake.db.writes.map((w) => [w.table, w.kind])).toEqual([
      ['pur_zones', 'insert'],
      ['pur_zones', 'update'],
      ['pur_items', 'upsert'],
    ])
    const zonesNow = fake.db.rows('pur_zones')
    expect(zonesNow.map((z) => [z.name, z.sort_order, z.tenant_id])).toEqual([
      ['Freezer carnes deposito', 10, TENANT],
      ['Cámara de frío', 20, TENANT],
      ['Frezzer panes deposito', 30, TENANT],
      ['Freezer congelados y papas', 40, TENANT],
    ])
    const zoneId = (name: string) => zonesNow.find((z) => z.name === name)?.id
    const items = fake.db.rows('pur_items')
    expect(items.find((r) => r.id === I.bondiola)?.zone_id).toBe(Z.freezer)
    expect(items.find((r) => r.id === I.alcaparras)?.zone_id).toBe(zoneId('Frezzer panes deposito'))
    expect(items.find((r) => r.id === I.viejo)?.zone_id).toBe(zoneId('Freezer congelados y papas'))
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchasing.items_sheet_imported',
        payload: expect.objectContaining({
          zones_created: ['Frezzer panes deposito', 'Freezer congelados y papas'],
          zones_renamed: [{ from: 'Freezer carnes y panes', to: 'Freezer carnes deposito' }],
        }),
      }),
    )
    // Subir la misma de nuevo: las zonas armadas ya están. La carne molida todavía dice el nombre viejo del
    // freezer (Excel no cambia las celdas cuando se cambia la lista): se ofrece como nueva y dice dónde está hoy.
    const again = await previewItemsSheet('hub', form(file))
    if (!again.ok) throw new Error(again.message)
    expect(again.preview.newZones.map((z) => [z.name, z.fromText, z.choice.kind])).toEqual([
      ['Freezer carnes y panes', 'Freezer carnes deposito (1)', 'create'],
    ])
    expect(again.preview.updates.map((u) => u.label)).toEqual(['Carne Molida Burger (INS-057)'])
  })

  it('si se guarda con otra elección que la que se vio, no guarda y muestra la nueva', async () => {
    const file = await tomasFile()
    const preview = await previewItemsSheet('hub', form(file))
    if (!preview.ok) throw new Error(preview.message)
    const result = await applyItemsSheet(
      'hub',
      withZones(file, preview.preview.fingerprint, {
        'frezzer panes deposito': { kind: 'existing', zoneId: Z.freezer },
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.preview?.newZones[1]?.choice).toEqual({ kind: 'existing', zoneId: Z.freezer })
    expect(fake.db.writes).toEqual([])
  })

  it('lo elegido mal armado no rompe nada: vale lo de siempre', async () => {
    const file = await tomasFile()
    const data = form(file)
    data.set('zones', '{"frezzer panes deposito": {"kind": "borrar"}}')
    const result = await previewItemsSheet('hub', data)
    expect(result.ok && result.preview.newZones.map((z) => z.choice.kind)).toEqual([
      'create',
      'create',
      'create',
    ])
  })
})

// ─── Por sucursal (06/12/2026) ───────────────────────────────────────────────
// Tomás: «necesito separar el panel de compras en sucursales. Tengo distintos espacios de guardado y distinta gente
// que hace el stock», con su planilla «Insumos HUB CERRO LUGAR DE GUARDADO».

const ALTA = '22222222-2222-4222-8222-000000000001'
const CERRO = '22222222-2222-4222-8222-000000000002'

/** Como quedó HUB después de la migración: las zonas de antes, en Alta Córdoba; el Cerro sin zonas, con los mismos objetivos. */
function seedBranches(): Record<string, FakeRow[]> {
  const base = seed()
  const zones = base.pur_zones ?? []
  const items = base.pur_items ?? []
  return {
    ...base,
    pur_zones: zones.map((z) => ({ ...z, branch_id: ALTA })),
    pur_item_branches: items.flatMap((i) => [
      {
        item_id: i.id,
        branch_id: ALTA,
        tenant_id: TENANT,
        zone_id: i.zone_id,
        target_qty: i.target_qty,
      },
      {
        item_id: i.id,
        branch_id: CERRO,
        tenant_id: TENANT,
        zone_id: null,
        target_qty: i.target_qty,
      },
    ]),
  }
}

function branchForm(file: File, branch: string, fingerprint?: string): FormData {
  const data = form(file, fingerprint)
  data.set('branch', branch)
  return data
}

describe('la planilla de una sucursal', () => {
  beforeEach(() => {
    fake.db = new FakeDb(seedBranches())
    access.role = 'owner'
    access.purchasing = true
  })

  it('la del Cerro dice de quién es la zona y el objetivo, y al leerla se sabe', async () => {
    const cerro = catalogAt(catalogOf(fake.db.tables), CERRO)
    const [sheet] = itemsWorkbook({
      ...cerro,
      barName: 'HUB',
      downloadedAt: 'x',
      branchName: 'Cerro',
    })
    expect(sheet?.rows[0]).toContain('Zona en Cerro')
    expect(sheet?.rows[0]).toContain('Objetivo en Cerro')
    // El Cerro todavía no tiene zonas: nadie tiene zona en su planilla.
    const zoneCol = sheet?.rows[0]?.indexOf('Zona en Cerro') ?? -1
    expect(sheet?.rows.slice(1).every((row) => row[zoneCol] === null)).toBe(true)
    const plan = readItemsSheet(sheet?.rows as Cell[][], cerro)
    expect(plan.fileBranch).toBe('Cerro')
    expect(plan.updates).toEqual([])
    expect(plan.missing).toEqual([])
  })

  it('la planilla de siempre (sin sucursal en los títulos) no nombra ninguna', async () => {
    const rows = await downloadedRows(catalogOf(fake.db.tables))
    expect(readItemsSheet(rows, catalogOf(fake.db.tables)).fileBranch).toBeNull()
  })

  it('subida en el Cerro: arma sus zonas ahí y no toca las de Alta Córdoba', async () => {
    // Bajó la de siempre y escribió los lugares del Cerro (como la de Tomás).
    const rows = await downloadedRows(catalogOf(fake.db.tables))
    edit(rows, 'Bondiola de cerdo', 'Zona', 'Freezer del patio')
    edit(rows, 'Carne Molida Burger', 'Zona', 'Freezer del patio')
    edit(rows, 'Tomate perita', 'Zona', 'Heladera del patio')
    edit(rows, 'Tomate perita', 'Objetivo', 4)
    const file = await xlsxFile(rows)

    const preview = await previewItemsSheet('hub', branchForm(file, CERRO))
    if (!preview.ok) throw new Error(preview.message)
    // Comparado con el Cerro (sin zonas): las dos son nuevas y no se confunden con las de Alta Córdoba.
    expect(preview.preview.newZones.map((z) => [z.name, z.choice.kind])).toEqual([
      ['Freezer del patio', 'create'],
      ['Heladera del patio', 'create'],
    ])
    expect(preview.preview.zoneOptions).toEqual([])

    const result = await applyItemsSheet(
      'hub',
      branchForm(file, CERRO, preview.preview.fingerprint),
    )
    expect(result).toMatchObject({
      ok: true,
      updated: 3,
      zonesCreated: ['Freezer del patio', 'Heladera del patio'],
    })

    const zones = fake.db.rows('pur_zones')
    const patio = zones.find((z) => z.name === 'Freezer del patio')
    const heladera = zones.find((z) => z.name === 'Heladera del patio')
    expect(patio?.branch_id).toBe(CERRO)
    expect(heladera?.branch_id).toBe(CERRO)
    const place = (item: string, branch: string) =>
      fake.db.rows('pur_item_branches').find((p) => p.item_id === item && p.branch_id === branch)
    expect(place(I.bondiola, CERRO)?.zone_id).toBe(patio?.id)
    expect(place(I.tomate, CERRO)).toMatchObject({ zone_id: heladera?.id, target_qty: 4 })
    // Alta Córdoba, igual que antes.
    expect(place(I.bondiola, ALTA)?.zone_id).toBe(Z.freezer)
    expect(place(I.tomate, ALTA)).toMatchObject({ zone_id: Z.camara, target_qty: '7.000' })
    // El insumo (lo de todo el bar) no recibe la zona ni el objetivo del Cerro.
    const upsert = fake.db.writes.find((w) => w.table === 'pur_items' && w.kind === 'upsert')
    for (const row of upsert?.payload as FakeRow[]) {
      expect(row).not.toHaveProperty('zone_id')
      expect(row).not.toHaveProperty('target_qty')
    }
    expect(fake.db.rows('pur_items').find((r) => r.id === I.tomate)).toMatchObject({
      zone_id: Z.camara,
      target_qty: '7.000',
    })
  })

  it('la del Cerro no se sube en Alta Córdoba: pondría sus zonas acá', async () => {
    const cerro = catalogAt(catalogOf(fake.db.tables), CERRO)
    const bytes = buildXlsx(
      itemsWorkbook({ ...cerro, barName: 'HUB', downloadedAt: 'x', branchName: 'Cerro' }),
    )
    const file = new File([bytes as Uint8Array<ArrayBuffer>], 'insumos-hub-cerro.xlsx')
    const result = await previewItemsSheet('hub', branchForm(file, ALTA))
    expect(result).toEqual({
      ok: false,
      message:
        'Esta planilla es de Cerro (lo dicen los títulos «Zona» y «Objetivo»). Elegí Cerro arriba y subila de nuevo.',
    })
    expect(fake.db.writes).toEqual([])
  })

  it('una sucursal que no es de esta persona no se usa', async () => {
    const file = await xlsxFile(await downloadedRows(catalogOf(fake.db.tables)))
    const result = await previewItemsSheet('hub', branchForm(file, id(999)))
    expect(result).toEqual({ ok: false, message: 'Esa sucursal no es tuya.' })
  })
})
