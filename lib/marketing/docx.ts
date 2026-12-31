/**
 * Un Word (.docx) para verlo sin bajarlo. Un .docx es un zip con XML: acá se abre, se leen el
 * texto, los títulos, las listas, las tablas y las fotos, y se devuelve una estructura simple que
 * la pantalla dibuja con sus propias etiquetas. Nada del archivo llega a la página como HTML.
 *
 * Es una vista previa: columnas, encabezados, notas y cuadros de texto quedan afuera.
 */

// ──────────────────────────────────────────────
// El zip
// ──────────────────────────────────────────────

/** Descomprimido, más que esto no es un documento (o es una trampa). */
const MAX_UNZIPPED = 80 * 1024 * 1024

type ZipEntry = { method: number; packed: number; size: number; offset: number }

/** El índice del zip, que está al final. `null` si no es un zip. */
export function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1
  if (end < 0) return null

  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const entries = new Map<string, ZipEntry>()
  const decoder = new TextDecoder()
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null
    const nameLength = view.getUint16(at + 28, true)
    entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    })
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return entries
}

async function unzip(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const start =
    entry.offset +
    30 +
    view.getUint16(entry.offset + 26, true) +
    view.getUint16(entry.offset + 28, true)
  const packed = bytes.slice(start, start + entry.packed)
  if (entry.method === 0) return packed
  if (entry.method !== 8) throw new Error('zip: compresión desconocida')
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// ──────────────────────────────────────────────
// El XML
// ──────────────────────────────────────────────

export type XmlNode = {
  name: string
  attributes: Readonly<Record<string, string>>
  children: Array<XmlNode | string>
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (!code.startsWith('#')) return ENTITIES[code] ?? whole
    const point = /^#x/i.test(code)
      ? Number.parseInt(code.slice(2), 16)
      : Number.parseInt(code.slice(1), 10)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ''
  })
}

/** El XML que escribe Word: bien formado, sin nada raro. Alcanza con etiquetas, atributos y texto. */
export function parseXml(text: string): XmlNode {
  const root: XmlNode = { name: '', attributes: {}, children: [] }
  const open: XmlNode[] = [root]
  const token =
    /<(?:\?[^>]*\?|!--[\s\S]*?--|!\[CDATA\[([\s\S]*?)\]\]|![^>]*|(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?))>|([^<]+)/g
  for (const match of text.matchAll(token)) {
    const [, cdata, closing, name, rawAttributes, selfClosed, plain] = match
    const parent = open[open.length - 1] as XmlNode
    if (plain !== undefined) parent.children.push(decodeEntities(plain))
    else if (cdata !== undefined) parent.children.push(cdata)
    else if (name && closing) {
      if (open.length > 1) open.pop()
    } else if (name) {
      const attributes: Record<string, string> = {}
      for (const [, key, double, single] of (rawAttributes ?? '').matchAll(
        /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      )) {
        if (key) attributes[key] = decodeEntities(double ?? single ?? '')
      }
      const node: XmlNode = { name, attributes, children: [] }
      parent.children.push(node)
      if (!selfClosed) open.push(node)
    }
  }
  return root
}

const elements = (node: XmlNode | undefined, name?: string): XmlNode[] =>
  (node?.children ?? []).filter(
    (child): child is XmlNode => typeof child !== 'string' && (!name || child.name === name),
  )

const child = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  elements(node, name)[0]

/** El primero con ese nombre, a cualquier profundidad. */
function find(node: XmlNode, name: string): XmlNode | undefined {
  for (const item of elements(node)) {
    const found = item.name === name ? item : find(item, name)
    if (found) return found
  }
  return undefined
}

const valOf = (node: XmlNode | undefined) => node?.attributes['w:val']

/** `<w:b/>` prende; `<w:b w:val="0"/>` apaga. */
const isOn = (node: XmlNode | undefined) =>
  node !== undefined && !['0', 'false', 'none'].includes(valOf(node) ?? '')

// ──────────────────────────────────────────────
// El documento
// ──────────────────────────────────────────────

export type DocxRun =
  | {
      text: string
      bold?: boolean
      italic?: boolean
      underline?: boolean
      strike?: boolean
      href?: string
    }
  /** La ruta de la foto adentro del archivo. */
  | { image: string }

export type DocxBlock =
  /** `heading` 1–4; 0 es un párrafo común. */
  | { kind: 'paragraph'; heading: number; runs: DocxRun[] }
  | { kind: 'list'; ordered: boolean; items: Array<{ depth: number; runs: DocxRun[] }> }
  | { kind: 'table'; rows: DocxBlock[][][] }

export type DocxParts = {
  document: string
  relationships?: string
  styles?: string
  numbering?: string
}

type Context = {
  targets: Map<string, string>
  headings: Map<string, number>
  isOrdered: (listId: string, depth: number) => boolean
}

function contextOf(parts: DocxParts): Context {
  const targets = new Map<string, string>()
  if (parts.relationships) {
    for (const item of elements(child(parseXml(parts.relationships), 'Relationships'))) {
      const { Id, Target } = item.attributes
      if (Id && Target) targets.set(Id, Target)
    }
  }

  const headings = new Map<string, number>()
  if (parts.styles) {
    for (const style of elements(child(parseXml(parts.styles), 'w:styles'), 'w:style')) {
      const id = style.attributes['w:styleId']
      const name = valOf(child(style, 'w:name'))?.toLowerCase() ?? ''
      const level = name === 'title' ? 1 : Number(name.match(/^heading ([1-9])$/)?.[1] ?? 0)
      if (id && level > 0) headings.set(id, Math.min(level, 4))
    }
  }

  // De cada lista, qué niveles van con viñeta; los demás llevan número.
  const bullets = new Map<string, Set<number>>()
  if (parts.numbering) {
    const root = child(parseXml(parts.numbering), 'w:numbering')
    const abstract = new Map<string, Set<number>>()
    for (const item of elements(root, 'w:abstractNum')) {
      const levels = elements(item, 'w:lvl')
        .filter((level) => valOf(child(level, 'w:numFmt')) === 'bullet')
        .map((level) => Number(level.attributes['w:ilvl'] ?? 0))
      abstract.set(item.attributes['w:abstractNumId'] ?? '', new Set(levels))
    }
    for (const item of elements(root, 'w:num')) {
      const levels = abstract.get(valOf(child(item, 'w:abstractNumId')) ?? '')
      if (levels) bullets.set(item.attributes['w:numId'] ?? '', levels)
    }
  }

  return {
    targets,
    headings,
    isOrdered: (listId, depth) => !(bullets.get(listId)?.has(depth) ?? true),
  }
}

/** Solo páginas y correos: nada de `javascript:`. */
const safeHref = (target: string | undefined) =>
  target && /^(https?:|mailto:)/i.test(target) ? target : undefined

function runsOf(node: XmlNode, context: Context, href?: string): DocxRun[] {
  return elements(node).flatMap((item): DocxRun[] => {
    switch (item.name) {
      case 'w:r':
        return runOf(item, context, href)
      case 'w:hyperlink':
        return runsOf(item, context, safeHref(context.targets.get(item.attributes['r:id'] ?? '')))
      // Lo borrado con «control de cambios» no se muestra.
      case 'w:del':
      case 'w:pPr':
        return []
      default:
        return runsOf(item, context, href)
    }
  })
}

function runOf(run: XmlNode, context: Context, href?: string): DocxRun[] {
  const style = child(run, 'w:rPr')
  const format = {
    ...(isOn(child(style, 'w:b')) ? { bold: true } : {}),
    ...(isOn(child(style, 'w:i')) ? { italic: true } : {}),
    ...(isOn(child(style, 'w:u')) ? { underline: true } : {}),
    ...(isOn(child(style, 'w:strike')) ? { strike: true } : {}),
    ...(href ? { href } : {}),
  }
  return elements(run).flatMap((item): DocxRun[] => {
    switch (item.name) {
      case 'w:t':
        return [
          { text: item.children.filter((part) => typeof part === 'string').join(''), ...format },
        ]
      case 'w:tab':
        return [{ text: '\t', ...format }]
      case 'w:br':
      case 'w:cr':
        return [{ text: '\n', ...format }]
      case 'w:drawing':
      case 'w:pict': {
        const id =
          find(item, 'a:blip')?.attributes['r:embed'] ??
          find(item, 'v:imagedata')?.attributes['r:id']
        const target = id ? context.targets.get(id) : undefined
        return target ? [{ image: `word/${target.replace(/^\/?(word\/)?/, '')}` }] : []
      }
      default:
        return []
    }
  })
}

function blocksOf(node: XmlNode | undefined, context: Context): DocxBlock[] {
  const blocks: DocxBlock[] = []
  for (const item of elements(node)) {
    if (item.name === 'w:tbl') {
      blocks.push({
        kind: 'table',
        rows: elements(item, 'w:tr').map((row) =>
          elements(row, 'w:tc').map((cell) => blocksOf(cell, context)),
        ),
      })
    } else if (item.name === 'w:sdt') {
      blocks.push(...blocksOf(child(item, 'w:sdtContent'), context))
    } else if (item.name === 'w:p') {
      const style = child(item, 'w:pPr')
      const runs = runsOf(item, context)
      const list = child(style, 'w:numPr')
      const listId = valOf(child(list, 'w:numId'))
      const heading = context.headings.get(valOf(child(style, 'w:pStyle')) ?? '') ?? 0
      if (listId && listId !== '0' && heading === 0) {
        const depth = Number(valOf(child(list, 'w:ilvl')) ?? 0)
        const ordered = context.isOrdered(listId, depth)
        const last = blocks[blocks.length - 1]
        if (last?.kind === 'list' && last.ordered === ordered) last.items.push({ depth, runs })
        else blocks.push({ kind: 'list', ordered, items: [{ depth, runs }] })
      } else {
        blocks.push({ kind: 'paragraph', heading, runs })
      }
    }
  }
  return blocks
}

export function docxBlocks(parts: DocxParts): DocxBlock[] {
  const body = child(child(parseXml(parts.document), 'w:document'), 'w:body')
  return blocksOf(body, contextOf(parts))
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

/** Abre el archivo: lo que dice y las fotos que lleva adentro, por su ruta. */
export async function readDocx(
  buffer: ArrayBuffer,
): Promise<{ blocks: DocxBlock[]; images: Map<string, Blob> }> {
  const bytes = new Uint8Array(buffer)
  const entries = zipEntries(bytes)
  const total = [...(entries?.values() ?? [])].reduce((sum, entry) => sum + entry.size, 0)
  const main = entries?.get('word/document.xml')
  if (!entries || !main || total > MAX_UNZIPPED) throw new Error('docx: no se pudo abrir')

  const decoder = new TextDecoder()
  const text = async (path: string) => {
    const entry = entries.get(path)
    return entry ? decoder.decode(await unzip(bytes, entry)) : undefined
  }
  const [document, relationships, styles, numbering] = await Promise.all([
    unzip(bytes, main).then((data) => decoder.decode(data)),
    text('word/_rels/document.xml.rels'),
    text('word/styles.xml'),
    text('word/numbering.xml'),
  ])

  const images = new Map<string, Blob>()
  for (const [path, entry] of entries) {
    const type = IMAGE_TYPES[path.split('.').pop()?.toLowerCase() ?? '']
    if (type && path.startsWith('word/media/')) {
      images.set(path, new Blob([await unzip(bytes, entry)], { type }))
    }
  }
  return { blocks: docxBlocks({ document, relationships, styles, numbering }), images }
}
