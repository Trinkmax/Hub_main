'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Bill } from '@/lib/pos/cash/types'

/**
 * Cobrar sin cambiar de pantalla. La dirección dice cuál se está cobrando (`?cobrar=`): «atrás» vuelve a lo que se estaba
 * armando y recargar no la pierde.
 *
 * `onLeft`: se salió de la cuenta de una venta, como sea (la flecha, «Otra venta», el botón del navegador), con lo último
 * que se supo de ella y a cuál se pasó (`null`: al mostrador).
 */
export function useCharging(
  branchQuery: string,
  initialBill: Bill | null,
  onLeft: (id: string, last: Bill | null, next: string | null) => void,
) {
  const pathname = usePathname()
  const id = useSearchParams().get('cobrar')
  const [entered, setEntered] = useState(initialBill)
  const last = useRef(initialBill)
  const pushed = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const left = useRef(onLeft)
  useEffect(() => {
    left.current = onLeft
  })
  const was = useRef<string | null>(null)
  useEffect(() => {
    const before = was.current
    was.current = id
    if (id === null) pushed.current = false
    if (before !== null && before !== id) {
      left.current(before, last.current?.session.id === before ? last.current : null, id)
    }
  }, [id])

  /** La pantalla de la cuenta avisa cada cambio: al salir se sabe cómo quedó. */
  const track = useCallback((bill: Bill) => {
    last.current = bill
  }, [])

  const open = useCallback(
    (bill: Bill) => {
      // Contestó con la pantalla ya cerrada: la dirección es de otra.
      if (!mounted.current) return
      setEntered(bill)
      last.current = bill
      if (new URLSearchParams(window.location.search).get('cobrar') === bill.session.id) return
      pushed.current = true
      window.history.pushState(null, '', `${pathname}${branchQuery}&cobrar=${bill.session.id}`)
    },
    [pathname, branchQuery],
  )

  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      window.history.back()
    } else {
      window.history.replaceState(null, '', `${pathname}${branchQuery}`)
    }
  }, [pathname, branchQuery])

  return {
    /** La venta que se está cobrando. */
    id,
    /** La cuenta con la que se abre. `null`: hay que leerla. */
    bill: entered?.session.id === id ? entered : null,
    open,
    close,
    track,
    last: useCallback(() => last.current, []),
    /** ¿La pantalla sigue a la vista? Para lo que vuelve tarde. */
    isMounted: useCallback(() => mounted.current, []),
  }
}
