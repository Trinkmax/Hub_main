'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { getTaskDetail } from '@/lib/marketing/actions'
import type { TaskDetail, TaskFileRow } from '@/lib/marketing/queries'
import type { Outcome, Say } from './commands'
import { CONNECTION_ERROR } from './guard'

/** Los links firmados duran una hora: hasta acá se reusan. */
const SIGNED_REUSE_MS = 45 * 60 * 1000

type Signed = { url: string | null; thumbUrl: string | null; at: number }

export type DetailState = {
  detail: TaskDetail | null
  /** Por qué no se pudo leer. */
  problem: string | null
  reload: () => void
  /** Pinta el cambio, lo guarda y vuelve a leer. */
  mutate: (
    change: (detail: TaskDetail) => TaskDetail,
    call: () => Promise<Outcome>,
  ) => Promise<boolean>
}

/**
 * Los mensajes y adjuntos de la tarea abierta. Se piden al abrirla y cada vez que `version` sube
 * (alguien comentó). Mientras hay algo sin confirmar no se pisa lo pintado con una lectura vieja.
 */
export function useTaskDetail(
  slug: string,
  taskId: string,
  version: number,
  say: Say,
): DetailState {
  const [detail, setDetail] = useState<TaskDetail | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const signed = useRef(new Map<string, Signed>())
  const reading = useRef(0)
  const saving = useRef(0)
  const failed = useRef(false)

  /** El mismo archivo conserva su dirección: si cambiara, las fotos parpadearían al recargar. */
  const keepUrls = useCallback((next: TaskDetail): TaskDetail => {
    const now = Date.now()
    const reuse = (file: TaskFileRow): TaskFileRow => {
      const known = signed.current.get(file.id)
      if (known && now - known.at < SIGNED_REUSE_MS) {
        return { ...file, url: known.url, thumbUrl: known.thumbUrl }
      }
      signed.current.set(file.id, { url: file.url, thumbUrl: file.thumbUrl, at: now })
      return file
    }
    return {
      ...next,
      files: next.files.map(reuse),
      updates: next.updates.map((update) => ({ ...update, files: update.files.map(reuse) })),
    }
  }, [])

  const reload = useCallback(async () => {
    reading.current += 1
    const turn = reading.current
    try {
      const result = await getTaskDetail(slug, taskId)
      // Hay una lectura más nueva, o algo guardándose que va a volver a leer.
      if (turn !== reading.current || saving.current > 0) return
      if (result.ok) {
        setProblem(null)
        setDetail(keepUrls(result.data))
      } else setProblem(result.message)
    } catch {
      if (turn === reading.current) setProblem(CONNECTION_ERROR)
    }
  }, [slug, taskId, keepUrls])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` es justamente el disparador
  useEffect(() => {
    void reload()
    return () => {
      reading.current += 1
    }
  }, [reload, version])

  const mutate = useCallback<DetailState['mutate']>(
    async (change, call) => {
      // El intento nuevo se lleva el aviso de que el anterior no salió.
      if (failed.current) say(null)
      saving.current += 1
      setDetail((current) => current && change(current))
      let outcome: Outcome
      try {
        outcome = await call()
      } catch {
        outcome = { ok: false, message: CONNECTION_ERROR }
      }
      saving.current -= 1
      failed.current = !outcome.ok
      if (!outcome.ok) say(outcome.message)
      if (saving.current === 0) await reload()
      return outcome.ok
    },
    [reload, say],
  )

  return { detail, problem, reload, mutate }
}
