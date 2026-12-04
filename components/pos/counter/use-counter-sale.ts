'use client'

import { useCallback, useEffect, useReducer, useState } from 'react'
import {
  type CounterSale,
  cleanCounterName,
  counterKey,
  type DeviceSale,
  newSale,
  restoreSale,
  type SavedSale,
  serializeSale,
  storedSaleId,
} from '@/lib/pos/counter/draft'
import { type CartAction, cartReducer } from '@/lib/pos/order/cart'
import { newId } from '../order/order-storage'
import { usePosViewer } from '../ui/pos-viewer'

type Action =
  | { type: 'cart'; action: CartAction; at: number }
  | { type: 'name'; name: string; at: number }
  | { type: 'load'; sale: CounterSale; saved: SavedSale | null; at: number }

function reducer(state: DeviceSale, action: Action): DeviceSale {
  switch (action.type) {
    case 'cart':
      return { ...state, draft: cartReducer(state.draft, action.action), at: action.at }
    case 'name':
      return { ...state, name: cleanCounterName(action.name), at: action.at }
    case 'load':
      return { ...action.sale, saved: action.saved, at: action.at }
  }
}

/** La venta que se está armando en este dispositivo: se guarda en cada cambio y vuelve al abrir la pantalla. */
export function useCounterSale(slug: string, branchId: string) {
  const by = usePosViewer()?.userId ?? null
  const key = counterKey(branchId, by)
  const [sale, send] = useReducer(reducer, null, () => ({
    ...newSale(newId()),
    saved: null,
    at: 0,
  }))
  const [restored, setRestored] = useState(false)

  useEffect(() => {
    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(key)
    } catch {
      // Sin almacenamiento (modo privado): arranca vacía.
    }
    const kept = restoreSale(raw, { by, bar: slug }, Date.now())
    if (kept) send({ type: 'load', sale: kept, saved: kept.saved, at: kept.at })
    setRestored(true)
  }, [slug, key, by])

  useEffect(() => {
    if (!restored) return
    const text = serializeSale(sale, { by, bar: slug })
    try {
      if (text === null) window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, text)
    } catch {
      // Idem.
    }
  }, [restored, sale, by, slug, key])

  const dispatch = useCallback(
    (action: CartAction) => send({ type: 'cart', action, at: Date.now() }),
    [],
  )
  const setName = useCallback((name: string) => send({ type: 'name', name, at: Date.now() }), [])
  /** Otra venta en lugar de esta, o esta como quedó guardada. */
  const load = useCallback(
    ({ id, name, draft }: CounterSale, saved: SavedSale | null = null, at = Date.now()) =>
      send({ type: 'load', sale: { id, name, draft }, saved, at }),
    [],
  )
  /** La que sigue, de cero. */
  const reset = useCallback(() => load(newSale(newId())), [load])
  /** Ya salió a preparar: que no vuelva, aunque la pantalla se haya cerrado mientras viajaba. */
  const forget = useCallback(
    (id: string) => {
      try {
        if (storedSaleId(window.localStorage.getItem(key)) === id) {
          window.localStorage.removeItem(key)
        }
      } catch {
        // Idem.
      }
    },
    [key],
  )

  return { sale, restored, dispatch, setName, load, reset, forget }
}
