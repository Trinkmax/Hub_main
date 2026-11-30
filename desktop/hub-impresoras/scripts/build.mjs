/**
 * Arma HUB Impresoras en `out/` (lo que después empaqueta electron-builder):
 *
 *   node scripts/build.mjs               para probar (`npm run dev`)
 *   node scripts/build.mjs --production  para el instalador (`npm run dist:win`)
 *
 * Tres partes: el proceso principal (`out/main.js`, Node), el puente (`out/preload.js`) y la ventana
 * (`out/renderer/`). El código del tique es el mismo de la app (`lib/pos/print/*`, por `@/`): si cambia el
 * tique, hay que volver a armar y publicar una versión nueva (se actualiza sola en las compus del bar).
 *
 * Toma de `.env` (en la raíz del repo) la dirección del servidor y la clave pública del proyecto (las
 * mismas que viajan en cada página de la app: no son secretas) y HUB_APP_URL (por defecto, producción).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(here, '..')
const root = path.resolve(appDir, '..', '..')
const out = path.join(appDir, 'out')
const production = process.argv.includes('--production')

function env() {
  const values = {}
  for (const file of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
        const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
        if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
      }
    } catch {
      // archivo opcional
    }
  }
  return { ...values, ...process.env }
}

const values = env()
const supabaseUrl = values.NEXT_PUBLIC_SUPABASE_URL
const anonKey = values.NEXT_PUBLIC_SUPABASE_ANON_KEY
const appUrl = values.HUB_APP_URL || 'https://www.hubbar.com.ar'
if (!supabaseUrl || !anonKey) {
  console.error(
    'Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY (en .env de la raíz).',
  )
  process.exit(1)
}
const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(path.join(out, 'renderer', 'fonts'), { recursive: true })

const tsconfig = path.join(appDir, 'tsconfig.json')
const define = {
  __HUB_SUPABASE_URL__: JSON.stringify(supabaseUrl),
  __HUB_SUPABASE_ANON_KEY__: JSON.stringify(anonKey),
  __HUB_APP_URL__: JSON.stringify(appUrl),
  __HUB_VERSION__: JSON.stringify(version),
}

await Promise.all([
  // El proceso principal: Node 24 (el de Electron 45), con todo adentro menos Electron.
  build({
    entryPoints: [path.join(appDir, 'src/main/index.ts')],
    outfile: path.join(out, 'main.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    tsconfig,
    define,
    sourcemap: production ? false : 'linked',
    legalComments: 'none',
    logLevel: 'warning',
  }),
  build({
    entryPoints: [path.join(appDir, 'src/preload/index.ts')],
    outfile: path.join(out, 'preload.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    tsconfig,
    logLevel: 'warning',
  }),
  // La ventana: Chrome 156, sin Node.
  build({
    entryPoints: [path.join(appDir, 'src/renderer/main.tsx')],
    outfile: path.join(out, 'renderer', 'app.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome140',
    jsx: 'automatic',
    tsconfig,
    minify: production,
    sourcemap: production ? false : 'linked',
    legalComments: 'none',
    loader: { '.png': 'file', '.svg': 'file' },
    assetNames: 'img/[name]-[hash]',
    external: ['*.woff2'],
    define: {
      'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
      __HUB_VERSION__: JSON.stringify(version),
    },
    logLevel: 'warning',
  }),
])

fs.copyFileSync(
  path.join(appDir, 'src/renderer/index.html'),
  path.join(out, 'renderer', 'index.html'),
)
const fonts = {
  'inter-latin.woff2': '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  'inter-latin-ext.woff2': '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2',
  'fraunces-600.woff2': '@fontsource/fraunces/files/fraunces-latin-600-normal.woff2',
}
for (const [name, from] of Object.entries(fonts)) {
  fs.copyFileSync(
    path.join(appDir, 'node_modules', from),
    path.join(out, 'renderer', 'fonts', name),
  )
}
fs.cpSync(path.join(appDir, 'assets'), path.join(out, 'assets'), { recursive: true })

console.log(`Listo: out/ (${version}${production ? ', producción' : ''}, app ${appUrl})`)
