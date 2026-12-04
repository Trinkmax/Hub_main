'use client'

import { useCallback, useEffect, useReducer, useState } from 'react'
import {
  type CounterSale,
  cleanCounterName,
  counterKey,
  newSale,
  restoreSale,
  serializeSale,
} from '@/lib/pos/counter/draft'
import { type CartAction, cartReducer } from '@/lib/pos/order/cart'
import { newId } from '../order/order-storage'
import { usePosViewer } from '../ui/pos-viewer'

type State = CounterSale & {
  /** Con qué clave está guardada en la base tal como se ve. `null` = cambió, o todavía no existe. */
  saved: string | null
}

type Action =
  | { type: 'cart'; action: CartAction }
  | { type: 'name'; name: string }
  | { type: 'saved'; key: string }
  | { type: 'replace'; sale: CounterSale; saved?: string | null }

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'cart':
      return { ...state, draft: cartReducer(state.draft, action.action), saved: null }
    case 'name':
      return { ...state, name: cleanCounterName(action.name), saved: null }
    case 'saved':
      return { ...state, saved: action.key }
    case 'replace':
      return { ...action.sale, saved: action.saved ?? null }
  }
}

/** La venta que se está armando en este dispositivo: se guarda en cada cambio y vuelve al abrir la pantalla. */
export function useCounterSale(slug: string, branchId: string) {
  const by = usePosViewer()?.userId ?? null
  const [sale, send] = useReducer(reducer, null, () => ({ ...newSale(newId()), saved: null }))
  const [restored, setRestored] = useState(false)

  useEffect(() => {
    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(counterKey(branchId))
    } catch {
      // Sin almacenamiento (modo privado): arranca vacía.
    }
    const kept = restoreSale(raw, { by, bar: slug }, Date.now())
    if (kept) send({ type: 'replace', sale: kept })
    setRestored(true)
  }, [slug, branchId, by])

  useEffect(() => {
    if (!restored) return
    const text = serializeSale(sale, { by, bar: slug }, Date.now())
    try {
      if (text === null) window.localStorage.removeItem(counterKey(branchId))
      else window.localStorage.setItem(counterKey(branchId), text)
    } catch {
      // Idem.
    }
  }, [restored, sale, by, slug, branchId])

  const dispatch = useCallback((action: CartAction) => send({ type: 'cart', action }), [])
  const setName = useCallback((name: string) => send({ type: 'name', name }), [])
  const markSaved = useCallback((key: string) => send({ type: 'saved', key }), [])
  const replace = useCallback((next: CounterSale, saved?: string | null) => {
    send({ type: 'replace', sale: next, saved })
  }, [])
  /** La que sigue, de cero. */
  const reset = useCallback(() => send({ type: 'replace', sale: newSale(newId()) }), [])

  return { sale, restored, dispatch, setName, markSaved, replace, reset }
}
