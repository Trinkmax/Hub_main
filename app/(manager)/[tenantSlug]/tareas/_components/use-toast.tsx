'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Say } from './commands'

type Message = { key: number; text: string; action?: { label: string; run: () => void } }

const WITH_ACTION_MS = 8000
const PLAIN_MS = 5000

/** El aviso de abajo: uno solo, el último. Con «Deshacer» dura más y espera mientras se lo mira. */
export function useToast(): { say: Say; hush: () => void; toast: Message | null } {
  const [toast, setToast] = useState<Message | null>(null)
  const say = useCallback<Say>((text, action) => {
    setToast((previous) => (text === null ? null : { key: (previous?.key ?? 0) + 1, text, action }))
  }, [])
  const hush = useCallback(() => say(null), [say])
  return { say, hush, toast }
}

export function Toast({ toast, onDone }: { toast: Message | null; onDone: () => void }) {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (!toast || held) return
    const timer = window.setTimeout(onDone, toast.action ? WITH_ACTION_MS : PLAIN_MS)
    return () => window.clearTimeout(timer)
  }, [toast, held, onDone])

  // El `output` queda siempre puesto: así un lector de pantalla anuncia lo que aparece adentro.
  return (
    <output
      className="toast"
      hidden={!toast}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      <span>{toast?.text}</span>
      {toast?.action ? (
        <button
          type="button"
          onClick={() => {
            const { action } = toast
            setHeld(false)
            onDone()
            action?.run()
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
    </output>
  )
}
