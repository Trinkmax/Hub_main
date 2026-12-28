import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROOM_KEYS, roomKeys } from '@/app/(manager)/[tenantSlug]/administracion/ajustes/_lib/rooms'
import { backLinkFor } from '@/app/(manager)/[tenantSlug]/administracion/comprobantes/_lib/document-view'
import { commandEntries } from '@/components/command-palette/command-config'
import {
  attentionForBar,
  BOOKS_ONLY_WARNINGS,
  keepsBooks,
  quietWarnings,
} from '@/lib/accounting/books'
import {
  forBooks,
  GUIDE_EVERYWHERE,
  GUIDE_GLOSSARY,
  GUIDE_LINKS,
  GUIDE_SECTIONS,
  guideRecipes,
  guideRoutine,
} from '@/lib/accounting/guides'
import { ONBOARDING_GLOSSARY, onboardingItems } from '@/lib/accounting/onboarding'
import { FEATURE_REGISTRY, getEffectiveFeatures } from '@/lib/platform/features'
import { BOOK_WORDS } from './_books-words'

/**
 * Administración sin contabilidad (18/12/2026, pedido de los socios de HUB: «borremos la parte de contabilidad»). Se
 * esconde con un interruptor del bar (`books`), apagado para todos: acá se fija que de verdad no quede nada a la vista
 * y que prenderlo lo devuelva todo.
 */

/** Todos los textos de un dato, con su camino para saber dónde está el que sobra. */
function texts(value: unknown, path = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]]
  if (Array.isArray(value)) return value.flatMap((item, i) => texts(item, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => texts(item, `${path}.${key}`))
  }
  return []
}

/** Lo que no se lee en pantalla: ids, rutas y claves. */
const NOT_COPY = /\.(id|key|path|href|kind|routine|recipe|related|launcher|howTo|scene)\b/

function jargonIn(value: unknown): string[] {
  return texts(value)
    .filter(([path, text]) => !NOT_COPY.test(path) && BOOK_WORDS.test(text))
    .map(([path, text]) => `${path}: ${text}`)
}

describe('el interruptor', () => {
  it('nace apagado para todos, y se prende por bar', () => {
    expect(FEATURE_REGISTRY.books.defaultEnabled).toBe(false)
    expect(keepsBooks({ feature_flags: {} })).toBe(false)
    expect(keepsBooks({ feature_flags: { books: true } })).toBe(true)
    expect(getEffectiveFeatures({ feature_flags: {} }).books).toBe(false)
  })
})

describe('los avisos que ya no frenan una carga', () => {
  const off = { feature_flags: {} }
  const on = { feature_flags: { books: true } }

  it('sin contabilidad, los de la contadora; los que protegen a quien carga se siguen preguntando', () => {
    const quiet = quietWarnings(off)
    expect([...quiet]).toEqual([...BOOKS_ONLY_WARNINGS])
    expect(quiet.has('treasury_negative')).toBe(true)
    for (const key of ['possible_duplicate', 'amount_looks_off'] as const) {
      expect(quiet.has(key), key).toBe(false)
    }
  })

  it('con contabilidad se preguntan todos', () => {
    expect(quietWarnings(on).size).toBe(0)
  })

  it('en el Resumen no se avisa de cerrar el mes ni del IVA a documentar', () => {
    const items = [
      { kind: 'payable_overdue' as const },
      { kind: 'month_ready' as const },
      { kind: 'vat_pending_documentation' as const },
    ]
    expect(attentionForBar(items, false)).toEqual([{ kind: 'payable_overdue' }])
    expect(attentionForBar(items, true)).toHaveLength(3)
  })
})

describe('lo que se lee no habla de los libros', () => {
  it('las recetas, la rutina y «Dónde está cada cosa» de la guía', () => {
    expect(jargonIn(guideRecipes(false))).toEqual([])
    expect(jargonIn(guideRoutine(null, false))).toEqual([])
    expect(jargonIn(forBooks(GUIDE_SECTIONS, false))).toEqual([])
    expect(jargonIn(GUIDE_EVERYWHERE)).toEqual([])
    expect(jargonIn(forBooks(GUIDE_LINKS, false))).toEqual([])
  })

  it('el glosario y la puesta en marcha', () => {
    expect(jargonIn(forBooks(GUIDE_GLOSSARY, false))).toEqual([])
    expect(jargonIn(forBooks(ONBOARDING_GLOSSARY, false))).toEqual([])
    expect(jargonIn(onboardingItems(false))).toEqual([])
  })

  it('con contabilidad, la guía está entera', () => {
    expect(guideRecipes(true).length).toBeGreaterThan(guideRecipes(false).length)
    expect(onboardingItems(true).length).toBeGreaterThan(onboardingItems(false).length)
    expect(jargonIn(guideRecipes(true)).length).toBeGreaterThan(0)
  })
})

describe('ninguna puerta lleva a una pantalla apagada', () => {
  const HIDDEN = /\/(libros|asientos|plan-de-cuentas)\b/

  it('en ⌘K, lo de los libros pide el interruptor', () => {
    const toBooks = commandEntries.filter((entry) => HIDDEN.test(entry.href('bar')))
    expect(toBooks.length).toBeGreaterThan(0)
    expect(toBooks.filter((entry) => entry.feature !== 'books').map((entry) => entry.id)).toEqual(
      [],
    )
  })

  it('en Ajustes no están Ejercicio ni Integridad', () => {
    expect(roomKeys(false)).not.toContain('ejercicio')
    expect(roomKeys(false)).not.toContain('integridad')
    expect(roomKeys(true)).toEqual(ROOM_KEYS)
  })

  it('un asiento viejo vuelve al resumen, no al libro diario', () => {
    expect(backLinkFor('manual', '/bar/administracion', '2026-12-18', false)).toEqual({
      href: '/bar/administracion',
      label: 'Volver al resumen',
    })
    expect(backLinkFor('manual', '/bar/administracion', '2026-12-18').href).toMatch(HIDDEN)
    expect(backLinkFor('purchase', '/bar/administracion', '2026-12-18', false).href).toContain(
      '/compras',
    )
  })
})

describe('las piezas que preguntan por los libros se dibujan en el navegador', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url))
  /** `useBooks` y `useAccounting` leen el contexto de la sección: solo existen en el navegador. */
  const IMPORTS_HOOK =
    /import \{[^}]*\buse(?:Books|Accounting|AccountingOptional)\b[^}]*\} from '[^']*accounting-provider'/

  it('cada una empieza con «use client»: si no, la pantalla que la dibuja desde el servidor se cae', () => {
    // Pasó del 20 al 27/12/2026 con el ticket del cierre: «Ver cierre» en Ventas daba error.
    const callers = ['app', 'components']
      .flatMap((dir) =>
        readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).map((file) =>
          join(dir, file),
        ),
      )
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => ({ file, code: readFileSync(join(ROOT, file), 'utf8') }))
      .filter(({ code }) => IMPORTS_HOOK.test(code))
    expect(callers.length).toBeGreaterThan(20)
    expect(
      callers.filter(({ code }) => !code.startsWith("'use client'")).map((c) => c.file),
    ).toEqual([])
  })
})
