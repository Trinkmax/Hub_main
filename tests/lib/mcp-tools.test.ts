/**
 * Qué herramientas ve Claude según quién pregunta, con el registro de Tex de verdad: que ninguna salga sin nombre, que
 * las que mueven la pantalla no salgan, y que la credencial no prometa una sección que después no tiene nada.
 */
import { describe, expect, it, vi } from 'vitest'

// Acá no se lee ni se escribe nada: solo se mira qué se ofrece.
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

import { TICKET_CARD, TODAY_CARD } from '@/lib/mcp/cards/uris'
import { offeredTools } from '@/lib/mcp/offers'
import { opensInClaude } from '@/lib/mcp/opens'
import { salesTool } from '@/lib/mcp/sales-tool'
import { ticketTools } from '@/lib/mcp/ticket-tools'
import { TOOL_TITLES } from '@/lib/mcp/titles'
import { TODAY_TOOL, todayTool } from '@/lib/mcp/today-tool'
import { connectorSchema } from '@/lib/mcp/tool-schema'
import { type ConnectorTool, isPreparing, texConnectorTools } from '@/lib/mcp/tools'
import { instructionsFor, WHICH_TOOL } from '@/lib/mcp/words'
import { PERMISSION_NEEDS, PERMISSIONS, type Permission } from '@/lib/tenant/permissions'
import type { TenantRole } from '@/lib/tenant/types'
import { TEX_AREAS, texAreasFor } from '@/lib/tex/registry'
import type { TexToolContext } from '@/lib/tex/tools/types'
import { connectorCall, only, person } from './mcp-kit'
import { CERRO, viewing } from './tex-branch-kit'

function toolsOf(ctx: TexToolContext, cards = true): ConnectorTool[] {
  const call = connectorCall(ctx)
  return [
    ...todayTool(ctx, call, cards),
    ...salesTool(ctx, call),
    ...ticketTools(ctx, call, cards),
    ...texConnectorTools(ctx, call),
  ]
}

const names = (tools: readonly ConnectorTool[]) => tools.map((tool) => tool.name)
const named = (tools: readonly ConnectorTool[], name: string): ConnectorTool => {
  const found = tools.find((tool) => tool.name === name)
  if (!found) throw new Error(`falta ${name}`)
  return found
}
const fields = (tool: ConnectorTool) => Object.keys(tool.schema.properties ?? {})

const OWNER = person('owner', { flags: { books: true } })
const ALL = toolsOf(OWNER)

describe('todas las herramientas', () => {
  it('el dueño tiene todo lo de Tex, salvo lo que mueve la pantalla', () => {
    const tex = TEX_AREAS.flatMap((area) => area.tools).map((tool) => tool.name)
    expect(names(ALL)).toEqual(expect.arrayContaining(tex))
    expect(names(ALL)).toContain('ir_a')
    expect(names(ALL)).not.toContain('senalar')
    expect(names(ALL)).not.toContain('mostrar_pasos')
    expect(new Set(names(ALL)).size).toBe(ALL.length)
  })

  it('cada una tiene su nombre en castellano, y no sobra ninguno', () => {
    expect(names(ALL).filter((name) => !TOOL_TITLES[name])).toEqual([])
    const used = new Set([...names(ALL), 'leer_manual'])
    expect(Object.keys(TOOL_TITLES).filter((name) => !used.has(name))).toEqual([])
  })

  it.each(
    ALL.map((tool) => [tool.name, tool] as const),
  )('%s cumple lo que pide Claude', (_, tool) => {
    expect(tool.name).toMatch(/^[a-z][a-z0-9_]{1,63}$/)
    expect(tool.name).not.toContain('__')
    expect(tool.title).not.toMatch(/claude|anthropic/i)
    expect(tool.description.length).toBeGreaterThan(20)
    expect(tool.schema.type).toBe('object')
    // Se declara si solo lee o si puede cambiar algo.
    const { readOnlyHint, destructiveHint } = tool.annotations
    expect(readOnlyHint === true || typeof destructiveHint === 'boolean').toBe(true)
  })

  it('las que leen son de lectura; las que preparan no guardan y muestran la tarjeta del tique', () => {
    for (const tool of ALL) {
      if (/^(ver|buscar|leer|ir)_/.test(tool.name)) {
        expect(tool.annotations.readOnlyHint, tool.name).toBe(true)
      }
      if (isPreparing(tool.name)) {
        expect(tool.annotations, tool.name).toMatchObject({
          readOnlyHint: false,
          destructiveHint: false,
        })
        expect(tool.card, tool.name).toBe(TICKET_CARD)
        expect(fields(tool), tool.name).toContain('reemplaza_tique')
      } else {
        expect(fields(tool), tool.name).not.toContain('reemplaza_tique')
      }
    }
  })

  it('lo que guarda de verdad se avisa como tal', () => {
    for (const name of ['confirmar_tique', 'tique_confirmar', 'tique_deshacer']) {
      expect(named(ALL, name).annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      })
    }
  })

  it('los botones de la tarjeta son de la tarjeta: sin tarjetas ni se nombran', () => {
    const buttons = names(ALL.filter((tool) => tool.cardOnly))
    expect(buttons).toEqual([
      'tique_confirmar',
      'tique_descartar',
      'tique_deshacer',
      'tique_estado',
    ])
    const plain = names(toolsOf(OWNER, false))
    expect(plain.filter((name) => name.startsWith('tique_'))).toEqual([])
    expect(plain).toEqual(expect.arrayContaining(['ver_tiques', 'confirmar_tique']))
  })

  it('«Hoy en el bar» es la única que se abre sola', () => {
    expect(names(ALL.filter((tool) => tool.entryPoint))).toEqual([TODAY_TOOL])
    expect(named(ALL, TODAY_TOOL).card).toBe(TODAY_CARD)
  })
})

describe('la sucursal', () => {
  it('se puede elegir donde el panel la sigue, y solo si la persona ve más de una', () => {
    const reservas = named(ALL, 'ver_reservas')
    expect(fields(reservas)).toContain('sucursal')
    expect(reservas.schema.properties?.sucursal).toMatchObject({
      description: 'Una sola sucursal: Alta Córdoba o Cerro. Sin esto, todas.',
    })
    const one = toolsOf(person('owner', { branch: viewing(CERRO, [CERRO]) }))
    for (const tool of one.filter((t) => !isPreparing(t.name) && t.name !== 'ir_a')) {
      expect(fields(tool), tool.name).not.toContain('sucursal')
    }
  })

  it('no le pisa a ninguna un dato suyo que ya se llamaba así', () => {
    const byBranch = TEX_AREAS.flatMap((area) => area.tools).filter((tool) => tool.byBranch)
    expect(byBranch.length).toBeGreaterThan(10)
    const clash = byBranch.filter((tool) =>
      Object.hasOwn(connectorSchema(tool.input).properties ?? {}, 'sucursal'),
    )
    expect(clash.map((tool) => tool.name)).toEqual([])
  })
})

describe('cada uno ve lo suyo', () => {
  const MONEY = [
    'ver_cajas',
    'ver_resumen',
    'ver_sueldos',
    'preparar_pago',
    'ver_inicio',
    'ver_ventas_y_ganancia',
  ]

  it.each([
    'cashier',
    'waiter',
    'host',
    'editor',
    'kitchen',
  ] as TenantRole[])('%s no llega a la plata del bar', (role) => {
    const mine = names(toolsOf(person(role)))
    for (const name of MONEY) expect(mine, name).not.toContain(name)
  })

  it('la reservista trabaja las reservas, las ventas online y las tareas', () => {
    const mine = names(toolsOf(person('host')))
    expect(mine).toEqual(
      expect.arrayContaining([
        'ver_reservas',
        'preparar_reserva',
        'ver_ventas_entradas',
        'ver_tareas',
      ]),
    )
    expect(mine).not.toContain('ver_bandeja')
  })

  it('lo apagado en el bar no aparece', () => {
    const off = names(toolsOf(person('owner', { flags: { purchasing: false, reviews: false } })))
    expect(off).not.toContain('ver_pedidos')
    expect(off).not.toContain('ver_resenas')
  })
})

/**
 * La credencial (qué secciones abre) y las herramientas salen de dos lados: acá se controla que digan lo mismo, permiso
 * por permiso, con todo prendido y con todo apagado.
 */
describe('la credencial no promete de más ni de menos', () => {
  /** Las de cualquiera que entra: con solo esto no hay nada del bar para ver. */
  const BASE = new Set([
    'ver_tiques',
    'confirmar_tique',
    'tique_confirmar',
    'tique_descartar',
    'tique_deshacer',
    'tique_estado',
    'ir_a',
    'leer_manual',
  ])
  const EVERYTHING_OFF = { pos: false, accounting: false, purchasing: false, reviews: false }

  /** El permiso y lo que necesita para andar: los demás no se pueden prender solos. */
  function withNeeds(permission: Permission): Permission[] {
    const needs = PERMISSION_NEEDS[permission]
    return needs ? [...withNeeds(needs), permission] : [permission]
  }

  it.each(PERMISSIONS)('solo «%s»', (permission) => {
    for (const flags of [{}, EVERYTHING_OFF]) {
      const ctx = {
        ...only(...withNeeds(permission)),
        features: person('editor', { flags }).features,
      }
      const opens = opensInClaude({ ...ctx, accounting: ctx.access })
      const own = names(toolsOf(ctx)).filter((name) => !BASE.has(name))
      expect(own.length > 0, `${JSON.stringify(flags)}: ${own.join(', ')}`).toBe(opens.length > 0)
    }
  })
})

describe('lo que lee Claude para elegir una herramienta', () => {
  const instructions = (ctx: TexToolContext) =>
    instructionsFor({
      barName: 'HUB! Coffee & Bar',
      roleLabel: ctx.roleLabel,
      branches: ['Alta Córdoba', 'Cerro de las Rosas'],
      wholeBar: true,
      areas: texAreasFor(ctx),
      tools: offeredTools(ctx),
    })

  it('las nombradas existen: si una cambia de nombre, esto avisa', () => {
    const owner = new Set(names(ALL))
    expect(WHICH_TOOL.filter(({ tool }) => !owner.has(tool))).toEqual([])
    for (const { tool } of WHICH_TOOL) expect(instructions(OWNER)).toContain(`: ${tool}.`)
  })

  it('entra entero: Claude Code corta a los 4.096 caracteres', () => {
    expect(instructions(OWNER).length).toBeLessThan(4096)
  })

  it('nadie lee el nombre de una que no tiene', () => {
    for (const ctx of [person('waiter'), person('host'), person('cashier'), only('menu')]) {
      const own = new Set(names(toolsOf(ctx)))
      const read = instructions(ctx)
      for (const { tool } of WHICH_TOOL) {
        if (!own.has(tool)) expect(read).not.toContain(tool)
      }
    }
  })
})
