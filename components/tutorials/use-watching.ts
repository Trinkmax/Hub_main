'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useHoldReload } from '@/components/shell/hold-reload'
import { markTutorialSeen } from '@/lib/tutorials/actions'
import { isFinished, isOwn } from '@/lib/tutorials/audience'
import type { Tutorial, TutorialsData } from '@/lib/tutorials/types'

/** El parámetro del video abierto: `?v=<id>`. Es lo que se manda por WhatsApp. */
export const VIDEO_PARAM = 'v'

// En el servidor no hay pantalla que correr.
const useScrollEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Qué video se está viendo y cuáles ya se vieron. El abierto vive en la URL: «atrás» vuelve a la lista (al mismo lugar
 * donde estaba) y el link abre derecho ese video. Se cambia sin volver a pedir la pantalla: Next sincroniza `pushState` con
 * `useSearchParams` si el estado no es el suyo, por eso va `null`.
 */
export function useWatching(
  slug: string,
  data: Pick<TutorialsData, 'tutorials' | 'seen' | 'owner'>,
) {
  const pathname = usePathname()
  const asked = useSearchParams().get(VIDEO_PARAM)
  const open = asked ? (data.tutorials.find((tutorial) => tutorial.id === asked) ?? null) : null

  // Lo que se terminó recién: se marca en el momento y la base lo confirma después.
  const [justFinished, setJustFinished] = useState<ReadonlySet<string>>(new Set())
  const finished = useCallback(
    (id: string) => isFinished(id, data.seen, justFinished),
    [data.seen, justFinished],
  )
  const own = useMemo(
    () => data.tutorials.filter((tutorial) => isOwn(tutorial, data.owner)),
    [data.tutorials, data.owner],
  )
  const pending = useMemo(() => own.filter((tutorial) => !finished(tutorial.id)), [own, finished])

  // ── Abrir, cambiar y volver ────────────────────────────────────────────────
  const fromList = useRef<string | null>(null)
  const listScroll = useRef(0)
  const isOpen = open !== null

  const watch = (id: string) => {
    const url = `${pathname}?${VIDEO_PARAM}=${encodeURIComponent(id)}`
    if (isOpen) {
      // De un video a otro no suma pasos: «atrás» sigue siendo la lista.
      window.history.replaceState(null, '', url)
    } else {
      listScroll.current = window.scrollY
      fromList.current = id
      window.history.pushState(null, '', url)
    }
    window.scrollTo({ top: 0 })
  }
  const backToList = () => {
    if (fromList.current) window.history.back()
    else window.history.replaceState(null, '', pathname)
  }
  // De vuelta en la lista: el mismo lugar, con el foco en el que se había abierto.
  useScrollEffect(() => {
    const opened = fromList.current
    if (isOpen || !opened) return
    fromList.current = null
    window.scrollTo({ top: listScroll.current })
    document
      .querySelector<HTMLElement>(`[data-tutorial="${opened}"]`)
      ?.focus({ preventScroll: true })
  }, [isOpen])

  // Mirando un video la app no se recarga sola por una versión nueva.
  useHoldReload(isOpen)

  // ── «Lo abrió» y «lo terminó» ──────────────────────────────────────────────
  const openId = open?.id ?? null
  useEffect(() => {
    // Sin avisar si falla: es para que el dueño sepa quién lo empezó, no le cambia nada a quien mira.
    if (openId) markTutorialSeen(slug, openId, false).catch(() => {})
  }, [slug, openId])

  const finish = (tutorial: Tutorial) => {
    if (finished(tutorial.id)) return
    setJustFinished((current) => new Set(current).add(tutorial.id))
    const undo = (message: string) => {
      setJustFinished((current) => {
        const next = new Set(current)
        next.delete(tutorial.id)
        return next
      })
      toast.error(message)
    }
    markTutorialSeen(slug, tutorial.id, true).then(
      (result) => {
        if (!result.ok) undo(result.message)
      },
      () => undo('No quedó marcado: parece que no hay conexión.'),
    )
  }

  return {
    open,
    /** El link pide uno que no está entre los suyos. */
    notFound: asked !== null && open === null,
    watch,
    backToList,
    finished,
    finish,
    own,
    pending,
    hrefOf: (id: string) => `${pathname}?${VIDEO_PARAM}=${encodeURIComponent(id)}`,
  }
}

export type Watching = ReturnType<typeof useWatching>
