#!/usr/bin/env node
/**
 * Empaqueta las tarjetas que HUB dibuja adentro de Claude (`lib/mcp/cards/web`) en un solo módulo que se sube al repo:
 * Claude pide el HTML entero, y adentro no puede traer nada de afuera (ni la letra).
 *
 *   npm run claude:cards            escribe lib/mcp/cards/generated.ts
 *   npm run claude:cards -- --check avisa si quedó viejo (lo usa la prueba)
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const web = path.join(root, 'lib/mcp/cards/web')
const target = path.join(root, 'lib/mcp/cards/generated.ts')

const TARGETS = ['chrome120', 'safari17', 'firefox121']

async function bundle(entry, format) {
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: [path.join(web, entry)],
    bundle: true,
    minify: true,
    write: false,
    platform: 'browser',
    format,
    target: TARGETS,
    charset: 'utf8',
    legalComments: 'none',
    loader: { '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  })
  return outputFiles[0].text.trim()
}

export async function generated() {
  const [script, ticket, today] = await Promise.all([
    bundle('main.ts', 'iife'),
    bundle('ticket.css'),
    bundle('today.css'),
  ])
  return [
    '// Lo escribe `npm run claude:cards` a partir de `lib/mcp/cards/web`. No se edita a mano.',
    `export const SCRIPT = ${JSON.stringify(script)}`,
    `export const TICKET_CSS = ${JSON.stringify(ticket)}`,
    `export const TODAY_CSS = ${JSON.stringify(today)}`,
    '',
  ].join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await generated()
  if (process.argv.includes('--check')) {
    const current = await readFile(target, 'utf8').catch(() => '')
    if (current !== text) {
      console.error('lib/mcp/cards/generated.ts quedó viejo: corré `npm run claude:cards`.')
      process.exit(1)
    }
    console.log('Las tarjetas están al día.')
  } else {
    await writeFile(target, text)
    console.log(`lib/mcp/cards/generated.ts · ${Math.round(text.length / 1024)} KB`)
  }
}
