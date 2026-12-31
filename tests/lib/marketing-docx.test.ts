import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { docxBlocks, parseXml, readDocx, zipEntries } from '@/lib/marketing/docx'

/** Un zip de verdad, como los que arma Word: cada archivo comprimido y el índice al final. */
function zip(files: Record<string, string | Uint8Array>, method: 0 | 8 = 8): ArrayBuffer {
  const parts: Buffer[] = []
  const index: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content as string)
    const packed = method === 8 ? deflateRawSync(data) : data
    const path = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(path.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(path.length, 28)
    entry.writeUInt32LE(offset, 42)
    parts.push(local, path, packed)
    index.push(entry, path)
    offset += local.length + path.length + packed.length
  }
  const directory = Buffer.concat(index)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  const bytes = Buffer.concat([...parts, directory, end])
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer
}

const doc = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document><w:body>${body}<w:sectPr/></w:body></w:document>`
const p = (text: string, style = '') =>
  `<w:p><w:pPr>${style}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`

const STYLES = `<w:styles>
  <w:style w:styleId="Ttulo"><w:name w:val="Title"/></w:style>
  <w:style w:styleId="Ttulo2"><w:name w:val="heading 2"/></w:style>
</w:styles>`
const NUMBERING = `<w:numbering>
  <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`
const RELS = `<Relationships>
  <Relationship Id="rId1" Target="https://hubbar.com.ar/carta"/>
  <Relationship Id="rId2" Target="media/image1.png"/>
  <Relationship Id="rId3" Target="javascript:alert(1)"/>
</Relationships>`

describe('parseXml', () => {
  it('etiquetas, atributos con las dos comillas, texto con entidades y las que se cierran solas', () => {
    const root = parseXml(
      `<?xml version="1.0"?><!-- nada --><a x="1 &amp; 2" y='z'>Caf&#233; <b/>&lt;ok&gt;</a>`,
    )
    expect(root.children).toEqual([
      {
        name: 'a',
        attributes: { x: '1 & 2', y: 'z' },
        children: ['Café ', { name: 'b', attributes: {}, children: [] }, '<ok>'],
      },
    ])
  })
})

describe('docxBlocks', () => {
  it('títulos, párrafos y formato', () => {
    const blocks = docxBlocks({
      document: doc(
        p('Manual', '<w:pStyle w:val="Ttulo"/>') +
          p('Barra', '<w:pStyle w:val="Ttulo2"/>') +
          '<w:p><w:r><w:rPr><w:b/><w:i w:val="0"/><w:u w:val="single"/></w:rPr><w:t>Ojo</w:t></w:r><w:r><w:t xml:space="preserve"> acá</w:t><w:br/></w:r></w:p>' +
          '<w:p/>',
      ),
      styles: STYLES,
    })
    expect(blocks).toEqual([
      { kind: 'paragraph', heading: 1, runs: [{ text: 'Manual' }] },
      { kind: 'paragraph', heading: 2, runs: [{ text: 'Barra' }] },
      {
        kind: 'paragraph',
        heading: 0,
        runs: [{ text: 'Ojo', bold: true, underline: true }, { text: ' acá' }, { text: '\n' }],
      },
      { kind: 'paragraph', heading: 0, runs: [] },
    ])
  })

  it('las listas: con viñeta o con número, renglones seguidos en la misma', () => {
    const item = (list: number, level = 0) =>
      `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`
    const blocks = docxBlocks({
      document: doc(p('uno', item(1)) + p('dos', item(1)) + p('primero', item(2)) + p('afuera')),
      numbering: NUMBERING,
    })
    expect(blocks.map((block) => block.kind)).toEqual(['list', 'list', 'paragraph'])
    expect(blocks[0]).toMatchObject({ ordered: false, items: [{ depth: 0 }, { depth: 0 }] })
    expect(blocks[1]).toMatchObject({ ordered: true })
  })

  it('las tablas, con lo que tenga cada celda', () => {
    const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`
    const [table] = docxBlocks({
      document: doc(
        `<w:tbl><w:tr>${cell('a')}${cell('b')}</w:tr><w:tr>${cell('c')}</w:tr></w:tbl>`,
      ),
    })
    expect(table).toMatchObject({ kind: 'table' })
    expect(table?.kind === 'table' ? table.rows.map((row) => row.length) : null).toEqual([2, 1])
  })

  it('los links solo a páginas; lo borrado con control de cambios no se ve; las fotos por su ruta', () => {
    const [block] = docxBlocks({
      document: doc(
        '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>carta</w:t></w:r></w:hyperlink>' +
          '<w:hyperlink r:id="rId3"><w:r><w:t>trampa</w:t></w:r></w:hyperlink>' +
          '<w:del><w:r><w:delText>viejo</w:delText></w:r></w:del>' +
          '<w:ins><w:r><w:t>nuevo</w:t></w:r></w:ins>' +
          '<w:r><w:drawing><wp:inline><a:graphic><a:blip r:embed="rId2"/></a:graphic></wp:inline></w:drawing></w:r></w:p>',
      ),
      relationships: RELS,
    })
    expect(block?.kind === 'paragraph' ? block.runs : null).toEqual([
      { text: 'carta', href: 'https://hubbar.com.ar/carta' },
      { text: 'trampa' },
      { text: 'nuevo' },
      { image: 'word/media/image1.png' },
    ])
  })
})

describe('readDocx', () => {
  const files = {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': doc(p('Capacitación de mozos')),
    'word/_rels/document.xml.rels': RELS,
    'word/media/image1.png': new Uint8Array([1, 2, 3]),
  }

  it.each([0, 8] as const)('abre el archivo (compresión %s)', async (method) => {
    const { blocks, images } = await readDocx(zip(files, method))
    expect(blocks).toEqual([
      { kind: 'paragraph', heading: 0, runs: [{ text: 'Capacitación de mozos' }] },
    ])
    const image = images.get('word/media/image1.png')
    expect(image?.type).toBe('image/png')
    expect(new Uint8Array((await image?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array([1, 2, 3]),
    )
  })

  it('lo que no es un Word se rechaza', async () => {
    expect(zipEntries(new Uint8Array([1, 2, 3]))).toBeNull()
    await expect(readDocx(new TextEncoder().encode('hola, no soy un zip').buffer)).rejects.toThrow()
    await expect(readDocx(zip({ 'xl/workbook.xml': '<x/>' }))).rejects.toThrow()
  })
})
