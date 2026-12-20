/**
 * Tex en un bar sin contabilidad (interruptor `books`, 18/12/2026): no ofrece lo que no está, no manda a pantallas
 * apagadas y sus tiques no muestran el asiento. Prender el interruptor devuelve todo.
 */
import { describe, expect, it, vi } from 'vitest'

// El registro trae todas las áreas: acá no se lee ni se escribe nada, solo se mira qué se ofrece.
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

import { getTenantFeatures } from '@/lib/platform/features'
import { administracionManual } from '@/lib/tex/areas/administracion-manual'
import { ticketForBar } from '@/lib/tex/bar-ticket'
import { texAreasFor, texScreensForContext, texToolsFor } from '@/lib/tex/registry'
import type { TexToolContext } from '@/lib/tex/tools/types'
import { BOOK_WORDS } from './_books-words'
import { factoryPermissions } from './_permissions'
import { NO_BRANCHES } from './tex-branch-kit'

function ctx(books: boolean): TexToolContext {
  return {
    slug: 'bar',
    tenantId: 't',
    tenantName: 'Bar',
    userId: 'u',
    role: 'owner',
    roleLabel: 'Dueño',
    permissions: factoryPermissions('owner'),
    features: getTenantFeatures({ feature_flags: { accounting: true, books } }),
    isAccountant: false,
    access: { read: true, write: true, admin: true },
    today: '2026-12-18',
    branch: NO_BRANCHES,
  }
}

const tools = (books: boolean) => texToolsFor(ctx(books)).map((tool) => tool.name)

const OF_THE_BOOKS = [
  'ver_sumas_y_saldos',
  'ver_mayor',
  'ver_diario',
  'ver_posicion_iva',
  'ver_libro_iva',
  'ver_cuentas_dudosas',
  'ver_estado_de_meses',
  'preparar_asiento',
  'preparar_cierre_de_mes',
  'preparar_reapertura_de_mes',
]

describe('lo que Tex puede hacer', () => {
  it('sin contabilidad no tiene ninguna herramienta de los libros', () => {
    expect(tools(false).filter((name) => OF_THE_BOOKS.includes(name))).toEqual([])
    expect(tools(true).filter((name) => OF_THE_BOOKS.includes(name))).toHaveLength(
      OF_THE_BOOKS.length,
    )
  })

  it('lo de cargar sigue entero: comprar, pagar, anular y cambiar la categoría', () => {
    expect(tools(false)).toEqual(
      expect.arrayContaining([
        'preparar_compra',
        'preparar_gasto',
        'preparar_pago',
        'preparar_anulacion',
        'preparar_reimputacion',
        'buscar_cuenta',
        'ver_deudas',
      ]),
    )
  })

  it('no conoce ninguna pantalla de los libros', () => {
    const ids = texScreensForContext(ctx(false)).map((screen) => screen.id)
    expect(ids).toContain('compras.proveedores')
    expect(ids.filter((id) => /^libros|^asiento|^plan_de_cuentas|guia\.factura/.test(id))).toEqual(
      [],
    )
    expect(texScreensForContext(ctx(true)).map((screen) => screen.id)).toContain('libros.mayor')
  })
})

describe('lo que Tex sabe', () => {
  const area = (books: boolean) => {
    const found = texAreasFor(ctx(books)).find((item) => item.id === 'administracion')
    if (!found) throw new Error('falta Administración')
    return found
  }

  it('el resumen del área y el manual son los de este bar', () => {
    expect(area(false).summary).not.toContain('contabilidad')
    expect(area(true).summary).toContain('contabilidad')
    expect(area(false).manual).toBe(administracionManual(false))
    expect(area(true).manual).toBe(administracionManual(true))
  })

  it('sin contabilidad, el manual nombra los libros una sola vez: para decir que no están', () => {
    const lines = administracionManual(false)
      .split('\n')
      .filter((line) => BOOK_WORDS.test(line))
    expect(lines.filter((line) => !line.startsWith('- Este bar no usa la contabilidad'))).toEqual([
      expect.stringContaining('no «cuenta» ni «imputación»'),
    ])
  })

  it('y le dice que no pida lo que no hace falta', () => {
    expect(administracionManual(false)).toContain('no los pidas si no los dijeron')
    expect(administracionManual(false).length).toBeLessThan(administracionManual(true).length)
  })
})

describe('el tique', () => {
  const ticket = {
    title: 'Pago',
    entry: [{ account: 'Caja', debit: null, credit: '$ 100' }],
    warnings: [
      { key: 'treasury_negative', title: 'La caja queda en negativo', body: null },
      { key: 'possible_duplicate', title: 'Puede estar repetido', body: null },
    ],
  }

  it('sin contabilidad no lleva el asiento ni el aviso de la caja en negativo', () => {
    const plain = ticketForBar(ticket, false)
    expect(plain.entry).toEqual([])
    expect(plain.warnings.map((warning) => warning.key)).toEqual(['possible_duplicate'])
    expect(plain.title).toBe('Pago')
  })

  it('con contabilidad va tal cual', () => {
    expect(ticketForBar(ticket, true)).toBe(ticket)
  })
})
