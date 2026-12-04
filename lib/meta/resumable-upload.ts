import 'server-only'
import { graphUrl } from './env'
import { isRetryableMetaError, MetaApiError } from './errors'
import { metaFetch, readMetaResponse } from './http'
import { loadMetaCredentials } from './platform-config'

/**
 * Subirle un archivo a Meta y recibir el «handle» con el que después se lo nombra (la foto del perfil de WhatsApp).
 *
 * Son dos pedidos: abrir la subida (nombre, peso y tipo) y mandar los bytes. El segundo es el único de la app que no manda
 * JSON y que usa `Authorization: OAuth`, no `Bearer`: es como lo pide la guía, y con otra cosa falla.
 * https://developers.facebook.com/docs/graph-api/guides/upload
 */

const TIMEOUT_MS = 20_000

/** El camino de la guía es con el número de la app; `app` es la app dueña del token, para un canal que se conectó con otra. */
async function uploadNodes(): Promise<string[]> {
  try {
    const { appId } = await loadMetaCredentials()
    return [appId, 'app']
  } catch {
    return ['app']
  }
}

/** ¿El pedido falló porque esa app no es la del token? Un token vencido o Meta caída no se arreglan con otra app. */
function isWrongApp(error: unknown): boolean {
  return (
    error instanceof MetaApiError &&
    !isRetryableMetaError(error) &&
    error.code !== 190 &&
    error.code !== 102 &&
    error.code !== 463
  )
}

async function openUpload(
  accessToken: string,
  file: { name: string; type: string; length: number },
): Promise<string> {
  const params = new URLSearchParams({
    file_name: file.name,
    file_length: String(file.length),
    file_type: file.type,
  })
  const nodes = await uploadNodes()
  for (const [index, node] of nodes.entries()) {
    try {
      const res = await metaFetch<{ id?: string }>(graphUrl(`${node}/uploads?${params}`), {
        method: 'POST',
        accessToken,
        timeoutMs: TIMEOUT_MS,
      })
      if (res.id) return res.id
      throw new Error('Meta no abrió la subida.')
    } catch (error) {
      if (index === nodes.length - 1 || !isWrongApp(error)) throw error
    }
  }
  throw new Error('Meta no abrió la subida.')
}

export async function uploadToMeta(opts: {
  accessToken: string
  bytes: Uint8Array<ArrayBuffer>
  type: 'image/jpeg' | 'image/png'
  name: string
}): Promise<string> {
  const session = await openUpload(opts.accessToken, {
    name: opts.name,
    type: opts.type,
    length: opts.bytes.length,
  })
  const res = await fetch(graphUrl(session), {
    method: 'POST',
    headers: { Authorization: `OAuth ${opts.accessToken}`, file_offset: '0' },
    body: opts.bytes,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const { h } = (await readMetaResponse<{ h?: string } | null>(res)) ?? {}
  if (!h) throw new Error('Meta recibió el archivo pero no devolvió su código.')
  return h
}
