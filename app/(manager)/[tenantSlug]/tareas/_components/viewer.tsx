'use client'

import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { getTaskFileDownloadUrl } from '@/lib/marketing/actions'
import { type DocxBlock, type DocxRun, readDocx } from '@/lib/marketing/docx'
import { taskFileKind } from '@/lib/marketing/files'
import type { TaskFileRow } from '@/lib/marketing/queries'
import { Modal } from './board-dialogs'
import type { Say } from './commands'
import { CONNECTION_ERROR } from './guard'

const PDF_PAGES = 60

/** Baja el archivo con su nombre de verdad (en el bucket se llama con un código). */
export async function downloadFile(slug: string, file: TaskFileRow, say: Say): Promise<void> {
  try {
    const result = await getTaskFileDownloadUrl(slug, file.id)
    if (!result.ok) {
      say(result.message)
      return
    }
    const link = document.createElement('a')
    link.href = result.data.url
    link.download = file.name
    link.click()
  } catch {
    say(CONNECTION_ERROR)
  }
}

/** Ver un adjunto sin salir del tablero: foto, video, PDF, Word o HTML. */
export function Viewer({
  file,
  slug,
  say,
  onClose,
}: {
  file: TaskFileRow
  slug: string
  say: Say
  onClose: () => void
}) {
  const kind = taskFileKind(file.kind, file.mimeType)
  const [note, setNote] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const url = file.url
  const props = { url: url ?? '', name: file.name, onNote: setNote, onFail: () => setFailed(true) }

  return (
    <Modal className="view" label={file.name} onClose={onClose}>
      {(close) => (
        <>
          <div className="vh">
            <h2>{file.name}</h2>
            {url && (kind === 'image' || kind === 'video' || kind === 'pdf') ? (
              <a className="btn" href={url} target="_blank" rel="noopener noreferrer">
                Abrir aparte
              </a>
            ) : null}
            <button
              type="button"
              className="btn"
              onClick={() => void downloadFile(slug, file, say)}
            >
              Descargar
            </button>
            <button type="button" className="btn" onClick={close}>
              Cerrar
            </button>
          </div>
          <div className="vb">
            {failed || !url ? (
              <p className="mut">No se pudo mostrar este archivo. Probá descargarlo.</p>
            ) : kind === 'image' ? (
              // biome-ignore lint/performance/noImgElement: el original, con su dirección firmada
              <img src={url} alt={file.name} onError={() => setFailed(true)} />
            ) : kind === 'video' ? (
              // biome-ignore lint/a11y/useMediaCaption: son crudos que se pasan entre ellos
              <video src={url} controls playsInline onError={() => setFailed(true)} />
            ) : kind === 'pdf' ? (
              <PdfPages {...props} />
            ) : kind === 'word' ? (
              <WordPage {...props} />
            ) : (
              <HtmlPage {...props} />
            )}
          </div>
          {note && !failed ? <p className="vn">{note}</p> : null}
        </>
      )}
    </Modal>
  )
}

type PageProps = {
  url: string
  name: string
  onNote: (note: string) => void
  onFail: () => void
}

const LOADING = <p className="mut">Abriendo…</p>

async function download(url: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`http ${response.status}`)
  return response
}

/** Lo que hay que bajar y armar antes de mostrarlo. Si se cierra en el medio, se corta. */
function useLoaded(load: (signal: AbortSignal) => Promise<void>, onFail: () => void) {
  const latest = useRef({ load, onFail })
  useEffect(() => {
    const stop = new AbortController()
    latest.current.load(stop.signal).catch((error: unknown) => {
      if (stop.signal.aborted) return
      console.error('[tareas.visor]', error instanceof Error ? error.message : 'error')
      latest.current.onFail()
    })
    return () => stop.abort()
  }, [])
}

/**
 * Las páginas de un PDF, una abajo de la otra. En el hilo principal, como en los comprobantes de
 * Administración: importar el worker deja `globalThis.pdfjsWorker` y pdf.js lo usa solo.
 */
function PdfPages({ url, onNote, onFail }: PageProps) {
  const box = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)

  useLoaded(async (signal) => {
    const [pdfjs, , response] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs'),
      download(url, signal),
    ])
    const task = pdfjs.getDocument({
      data: new Uint8Array(await response.arrayBuffer()),
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    })
    try {
      const doc = await task.promise
      const count = Math.min(doc.numPages, PDF_PAGES)
      if (doc.numPages > count) {
        onNote(`Se muestran las primeras ${count} páginas de ${doc.numPages}.`)
      }
      for (let number = 1; number <= count && !signal.aborted; number += 1) {
        const page = await doc.getPage(number)
        const natural = page.getViewport({ scale: 1 })
        const width = Math.min(Math.max((box.current?.clientWidth ?? 800) - 24, 280), 900)
        const scale = width / natural.width
        const viewport = page.getViewport({
          scale: scale * Math.min(window.devicePixelRatio || 1, 2),
        })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        canvas.style.width = `${width}px`
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', `Página ${number} de ${doc.numPages}`)
        if (signal.aborted) return
        box.current?.append(canvas)
        setReady(true)
        await page.render({ canvas, viewport }).promise
      }
    } finally {
      await task.destroy().catch(() => {})
    }
  }, onFail)

  return (
    <>
      {ready ? null : LOADING}
      <div ref={box} className="pdf" />
    </>
  )
}

/** Un HTML: aislado, así lo que trae adentro no corre ni toca el panel. */
function HtmlPage({ url, name, onNote, onFail }: PageProps) {
  const [html, setHtml] = useState<string | null>(null)
  useLoaded(async (signal) => {
    setHtml(await (await download(url, signal)).text())
    onNote(
      'Vista previa: no ejecuta código ni carga imágenes de otros sitios. Para verlo completo, descargalo y abrilo.',
    )
  }, onFail)
  return html === null ? LOADING : <iframe title={name} sandbox="" srcDoc={html} />
}

function WordPage({ url, onNote, onFail }: PageProps) {
  const [page, setPage] = useState<{ blocks: DocxBlock[]; images: Map<string, string> } | null>(
    null,
  )
  const shown = useRef<string[]>([])
  useLoaded(async (signal) => {
    const { blocks, images } = await readDocx(await (await download(url, signal)).arrayBuffer())
    if (signal.aborted) return
    const urls = new Map([...images].map(([path, blob]) => [path, URL.createObjectURL(blob)]))
    shown.current = [...urls.values()]
    setPage({ blocks, images: urls })
    onNote(
      'Vista previa: puede cambiar un poco el diseño. Para verlo igual que en Word, descargalo.',
    )
  }, onFail)
  useEffect(
    () => () => {
      for (const source of shown.current) URL.revokeObjectURL(source)
    },
    [],
  )
  return page ? (
    <article className="word">
      <Blocks blocks={page.blocks} images={page.images} />
    </article>
  ) : (
    LOADING
  )
}

const HEADINGS = ['p', 'h1', 'h2', 'h3', 'h4'] as const

function Blocks({ blocks, images }: { blocks: DocxBlock[]; images: Map<string, string> }) {
  return blocks.map((block, index) => {
    // El documento no cambia mientras se mira: el lugar es la clave.
    const key = `${block.kind}-${index}`
    if (block.kind === 'table') {
      return (
        <table key={key}>
          <tbody>
            {block.rows.map((row, y) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: ídem
              <tr key={y}>
                {row.map((cell, x) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: ídem
                  <td key={x}>
                    <Blocks blocks={cell} images={images} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    if (block.kind === 'list') {
      const List = block.ordered ? 'ol' : 'ul'
      return (
        <List key={key}>
          {block.items.map((item, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: ídem
            <li key={position} style={{ marginLeft: `${item.depth * 1.5}em` }}>
              <Runs runs={item.runs} images={images} />
            </li>
          ))}
        </List>
      )
    }
    const Text = HEADINGS[block.heading] ?? 'p'
    return (
      <Text key={key}>
        {block.runs.length > 0 ? <Runs runs={block.runs} images={images} /> : <br />}
      </Text>
    )
  })
}

function Runs({ runs, images }: { runs: DocxRun[]; images: Map<string, string> }) {
  return runs.map((run, index) => {
    if ('image' in run) {
      const source = images.get(run.image)
      return source ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: ídem
        // biome-ignore lint/performance/noImgElement: sale de adentro del archivo
        <img key={index} src={source} alt="" />
      ) : null
    }
    let content: ReactNode = run.text
    if (run.bold) content = <strong>{content}</strong>
    if (run.italic) content = <em>{content}</em>
    if (run.underline) content = <u>{content}</u>
    if (run.strike) content = <s>{content}</s>
    if (run.href) {
      content = (
        <a href={run.href} target="_blank" rel="noopener noreferrer">
          {content}
        </a>
      )
    }
    // biome-ignore lint/suspicious/noArrayIndexKey: ídem
    return <Fragment key={index}>{content}</Fragment>
  })
}
