/**
 * El programa de antes (la ventana negra: `node hub-impresoras.js`): encontrarlo, cerrarlo y traer su
 * configuración.
 *
 * Con los dos andando, cada tique saldría dos veces. Por eso la app toma el mismo candado que tomaba él
 * (el puerto local 47913): si está tomado, el de antes está abierto y la app no imprime hasta cerrarlo.
 * Y si la app ya lo tiene, el de antes no arranca.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  LEGACY_CONFIG_FILE,
  LEGACY_LOCK_PORT,
  LEGACY_PRINTED_FILE,
  type LegacyImport,
  legacyImport,
  scriptHome,
  startupHome,
} from '../engine/legacy'

/** Toma el candado del programa de antes. `null` si ya lo tiene otro (el de antes está abierto). */
export function takeLegacyLock(): Promise<net.Server | null> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.destroy())
    server.once('error', () => resolve(null))
    server.listen(LEGACY_LOCK_PORT, '127.0.0.1', () => resolve(server))
  })
}

/** Intenta tomar el candado varias veces (el de antes puede tardar un poco en soltarlo). */
export async function waitForLegacyLock(timeoutMs: number): Promise<net.Server | null> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const server = await takeLegacyLock()
    if (server || Date.now() > until) return server
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

/** El acceso que dejaba `node hub-impresoras.js instalar` en «Inicio» (solo Windows). */
export function startupCmdPath(): string | null {
  if (process.platform !== 'win32' || !process.env.APPDATA) return null
  return path.join(
    process.env.APPDATA,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    'HUB Impresoras.cmd',
  )
}

export function hasStartupCmd(): boolean {
  const file = startupCmdPath()
  return file !== null && fs.existsSync(file)
}

/** Saca el acceso de «Inicio» (lo guarda en la carpeta de la app, por si hay que volver atrás). */
export function removeStartupCmd(backupDir: string): boolean {
  const file = startupCmdPath()
  if (!file || !fs.existsSync(file)) return false
  fs.mkdirSync(backupDir, { recursive: true })
  const backup = path.join(backupDir, `HUB Impresoras ${Date.now()}.cmd`)
  try {
    fs.renameSync(file, backup)
  } catch {
    fs.copyFileSync(file, backup)
    fs.rmSync(file, { force: true })
  }
  return true
}

type Found = { pid: number; name: string; cmd: string }

function run(file: string, args: string[], timeoutMs = 25_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    )
  })
}

function powershell(script: string): Promise<string> {
  return run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ])
}

/**
 * Cierra el programa de antes: primero la ventana que lo vuelve a abrir cada 5 segundos (el acceso de
 * «Inicio»), después el programa. Devuelve las carpetas donde estaba (para traer su configuración).
 */
export async function stopLegacy(): Promise<{ stopped: number; homes: string[] }> {
  let found: Found[] = []
  if (process.platform === 'win32') {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      // Las carpetas pueden tener tildes: la respuesta en UTF-8.
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$all = Get-CimInstance Win32_Process',
      "$loops = @($all | Where-Object { $_.Name -ieq 'cmd.exe' -and $_.CommandLine -like '*HUB Impresoras.cmd*' })",
      "$nodes = @($all | Where-Object { $_.Name -ieq 'node.exe' -and $_.CommandLine -like '*hub-impresoras*.js*' })",
      'foreach ($p in $loops) { Stop-Process -Id $p.ProcessId -Force }',
      'foreach ($p in $nodes) { Stop-Process -Id $p.ProcessId -Force }',
      '$out = @(@($loops) + @($nodes) | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; name = [string]$_.Name; cmd = [string]$_.CommandLine } })',
      'ConvertTo-Json -InputObject $out -Compress',
    ].join('\n')
    const output = (await powershell(script)).trim()
    try {
      const parsed = JSON.parse(output || '[]') as unknown
      found = (Array.isArray(parsed) ? parsed : [parsed]).filter(
        (item): item is Found =>
          typeof item === 'object' && item !== null && typeof (item as Found).pid === 'number',
      )
    } catch {
      found = []
    }
  } else {
    // En Mac o Linux (el de antes también corría ahí): `ps` y la señal de terminar. Solo un proceso de
    // Node cuyo programa es `hub-impresoras….js` (no cualquiera que lo nombre, como una terminal).
    const output = await run('ps', ['-axo', 'pid=,command='])
    for (const line of output.split('\n')) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line)
      if (!match) continue
      const pid = Number(match[1])
      const cmd = match[2] ?? ''
      if (pid === process.pid || !isLegacyUnixCommand(cmd)) continue
      try {
        process.kill(pid, 'SIGTERM')
        found.push({ pid, name: 'node', cmd })
      } catch {
        // ya no estaba
      }
    }
  }
  const homes = new Set<string>()
  for (const item of found) {
    const home = process.platform === 'win32' ? scriptHome(item.cmd) : unixScriptHome(item.cmd)
    if (home) homes.add(home)
  }
  return { stopped: found.length, homes: [...homes] }
}

/** `node /…/hub-impresoras.js [comando]`: el primer pedazo es Node y el segundo, el programa de antes. */
export function isLegacyUnixCommand(commandLine: string): boolean {
  const [program, script] = commandLine.trim().split(/\s+/)
  if (!program || !script) return false
  return path.basename(program) === 'node' && /^(.*\/)?hub-impresoras[^/\s]*\.js$/.test(script)
}

function unixScriptHome(commandLine: string): string | null {
  const match = /(\/[^\s]*hub-impresoras[^/\s]*\.js)/.exec(commandLine)
  return match?.[1] ? path.dirname(match[1]) : null
}

/** Las carpetas donde suele quedar el programa de antes (se bajaba a Descargas o a Documentos › HUB). */
function candidateDirs(extra: readonly string[]): string[] {
  const home = os.homedir()
  const dirs = new Set<string>(extra)
  const cmd = startupCmdPath()
  if (cmd && fs.existsSync(cmd)) {
    try {
      const where = startupHome(fs.readFileSync(cmd, 'utf8'))
      if (where) dirs.add(where)
    } catch {
      // sigue con las demás
    }
  }
  const roots = [home, process.env.OneDrive, process.env.OneDriveConsumer].filter(
    (value): value is string => Boolean(value),
  )
  for (const root of roots) {
    for (const name of [
      'Desktop',
      'Escritorio',
      'Downloads',
      'Descargas',
      'Documents',
      'Documentos',
      'HUB',
    ]) {
      dirs.add(path.join(root, name))
      dirs.add(path.join(root, name, 'HUB'))
    }
    dirs.add(root)
  }
  return [...dirs]
}

/** Busca más abajo, sin pasarse: tres niveles y unas miles de carpetas. */
function shallowSearch(starts: readonly string[]): string[] {
  const out: string[] = []
  let visited = 0
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || visited > 4000) return
    visited++
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name === LEGACY_CONFIG_FILE) out.push(dir)
      else if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        !/^(node_modules|AppData|Library|\$Recycle\.Bin)$/i.test(entry.name)
      ) {
        walk(path.join(dir, entry.name), depth + 1)
      }
    }
  }
  for (const start of starts) walk(start, 0)
  return out
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function mtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

export type LegacyFound = { dir: string; data: LegacyImport; modifiedAt: number }

/** La configuración del programa de antes en una carpeta. */
export function readLegacyDir(dir: string): LegacyFound | null {
  const configFile = path.join(dir, LEGACY_CONFIG_FILE)
  const printedFile = path.join(dir, LEGACY_PRINTED_FILE)
  const data = legacyImport(readJson(configFile), readJson(printedFile))
  if (!data) return null
  return { dir, data, modifiedAt: Math.max(mtime(configFile), mtime(printedFile)) }
}

/** Busca la configuración del programa de antes. Si hay varias copias, la que se usó por última vez. */
export function findLegacyConfig(extraHomes: readonly string[] = []): LegacyFound | null {
  const direct = candidateDirs(extraHomes)
  const home = os.homedir()
  const deep = shallowSearch(
    ['Desktop', 'Escritorio', 'Downloads', 'Descargas', 'Documents', 'Documentos']
      .map((name) => path.join(home, name))
      .concat(process.env.OneDrive ? [process.env.OneDrive] : []),
  )
  let best: LegacyFound | null = null
  for (const dir of new Set([...direct, ...deep])) {
    const found = readLegacyDir(dir)
    if (found && (!best || found.modifiedAt > best.modifiedAt)) best = found
  }
  return best
}
