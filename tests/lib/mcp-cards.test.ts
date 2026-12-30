/** Las tarjetas que HUB dibuja adentro de Claude: que lo que se sube sea lo que dice el código, y que no pidan nada de afuera. */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cardHtml } from '@/lib/mcp/cards/html'
import { CONNECTOR_ICON } from '@/lib/mcp/icon'
import { generated } from '../../scripts/build-claude-cards.mjs'

const CARDS = ['tique', 'hoy'] as const

describe('las tarjetas', () => {
  it('están al día con su código: si falla, `npm run claude:cards`', async () => {
    const saved = await readFile(path.join(process.cwd(), 'lib/mcp/cards/generated.ts'), 'utf8')
    expect(saved === (await generated())).toBe(true)
  })

  it.each(CARDS)('«%s» se dibuja antes de que llegue el resultado', (card) => {
    const html = cardHtml(card)
    expect(html).toContain(`data-card="${card}"`)
    expect(html).toContain('class="ghost')
    expect(html).toContain('lang="es-AR"')
  })

  it.each(CARDS)('«%s» no carga nada de afuera', (card) => {
    const html = cardHtml(card)
    expect(html).not.toMatch(/<(script|link|img|iframe)[^>]+(src|href)=/i)
    // La única excepción es la letra de Claude, que la sirve él.
    const outside = [...html.matchAll(/url\(["']?(https?:[^"')]+)/g)].map(([, url]) => url)
    expect(outside.filter((url) => !url?.startsWith('https://assets.claude.ai/'))).toEqual([])
    // Adentro del programa nada puede cerrar la etiqueta antes de tiempo.
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    expect(html.match(/<\/style>/g)).toHaveLength(1)
  })
})

describe('el ícono', () => {
  it('es un PNG chico, adentro de la respuesta', () => {
    expect(CONNECTOR_ICON).toMatch(/^data:image\/png;base64,/)
    expect(CONNECTOR_ICON.length).toBeLessThan(14_000)
  })
})
