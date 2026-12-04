'use client'

import { type Dispatch, useState } from 'react'
import { toast } from 'sonner'
import {
  type CartAction,
  cartReducer,
  type Draft,
  type DraftLine,
  MAX_LINES,
} from '@/lib/pos/order/cart'
import { type MenuIndex, needsChoice } from '@/lib/pos/order/menu-index'
import type { MenuItem, PosMenu } from '@/lib/pos/types'
import type { ComboPick } from '@/lib/promos/combo'
import { openPairs, type PairGap } from '@/lib/promos/pairs'
import type { ComboOffer, RunningPromos } from '@/lib/promos/running'
import { type FreePour, pourFor } from '@/lib/promos/session'
import { buzz } from './haptics'
import { type OptionsChoice, OptionsSheet, type OptionsTarget } from './options-sheet'
import { newId } from './order-storage'
import { PairSheet } from './pair-sheet'
import { PourAskSheet, PromoSheet } from './promo-sheet'

/**
 * Armar un pedido: qué pasa al tocar un producto, una promo, un 2x1 al que le falta algo o una vuelta de lo libre.
 * Es lo mismo en la comanda de una mesa y en el mostrador, así que vive acá y no en cada pantalla.
 *
 * `How` es cómo se iba a mandar cuando hubo que preguntar algo («a cocina», «cobrar»): al contestar, sigue por ahí.
 */

export const NO_MARKS: ReadonlySet<string> = new Set()

type Input<How extends string> = {
  draft: Draft
  dispatch: Dispatch<CartAction>
  menu: PosMenu
  index: MenuIndex
  running: RunningPromos
  /** Lo que la mesa tiene libre. En el mostrador, nada. */
  pours: ReadonlyArray<FreePour>
  /** Ya no se puede cargar. */
  closed: boolean
  /** Contestaron lo que faltaba al mandar: se sigue, con lo que se dijo que va solo. */
  onResume: (how: How, alone: ReadonlySet<string>) => void
}

export function useOrderBuilder<How extends string>({
  draft,
  dispatch,
  menu,
  index,
  running,
  pours,
  closed,
  onResume,
}: Input<How>) {
  const [options, setOptions] = useState<OptionsTarget | null>(null)
  const [combo, setCombo] = useState<ComboOffer | null>(null)
  const [pourAsk, setPourAsk] = useState<{ pour: FreePour; item: MenuItem } | null>(null)
  // Un 2x1 al que le falta algo: con qué se completa. `sending` = se preguntó al mandar (docs/features/promos.md).
  const [pairAsk, setPairAsk] = useState<{ gap: PairGap; sending: How | null } | null>(null)
  const [pairsAlone, setPairsAlone] = useState<{ key: string | null; marks: ReadonlySet<string> }>({
    key: null,
    marks: NO_MARKS,
  })

  const addItem = (item: MenuItem) => {
    if (closed || item.sold_out) return
    // La mesa tiene esto libre y lo tocaron en la carta: se pregunta si es de la promo o aparte.
    const pour = pourFor(pours, item.id)
    if (pour) {
      setPourAsk({ pour, item })
      return
    }
    chargeItem(item)
  }
  const chargeItem = (item: MenuItem) => {
    if (needsChoice(index, item.id)) {
      setOptions({ mode: 'add', item })
      return
    }
    const hasPlainLine = draft.lines.some(
      (l) => l.menu_item_id === item.id && l.option_ids.length === 0 && !l.notes,
    )
    if (draft.lines.length >= MAX_LINES && !hasPlainLine) {
      toast.error('El pedido es demasiado largo: mandalo en dos partes.')
      return
    }
    addAndPair(item, {})
  }
  const addChosen = (item: MenuItem, choice: OptionsChoice) => addAndPair(item, choice)
  /** Carga el producto y, si es de un 2x1 al que le falta algo, pregunta con qué se completa. */
  const addAndPair = (item: MenuItem, choice: Partial<OptionsChoice>) => {
    const action = {
      type: 'add' as const,
      menu_item_id: item.id,
      ...choice,
      lineKey: newId(),
      draftKey: newId(),
    }
    dispatch(action)
    buzz(10)
    const next = cartReducer(draft, action)
    // Solo por la promo de lo que se tocó: la de otra cosa ya se contestó.
    const gap = openPairs(next.lines, running.autos, menu, item.id).find(
      (each) => each.item.id === item.id,
    )
    setPairAsk(gap ? { gap, sending: null } : null)
  }
  /** Otra vez lo mismo, con las mismas opciones: dos iguales. */
  const pairSame = (gap: PairGap) => {
    const twin = [...draft.lines]
      .reverse()
      .find((line) => line.menu_item_id === gap.item.id && !line.promo && !line.refill)
    dispatch({
      type: 'add',
      menu_item_id: gap.item.id,
      quantity: gap.missing,
      option_ids: twin?.option_ids ?? [],
      notes: null,
      lineKey: newId(),
      draftKey: newId(),
    })
    buzz([10, 30, 10])
    setPairAsk(null)
  }
  const pairOther = (_gap: PairGap, item: MenuItem) => {
    setPairAsk(null)
    chargeItem(item)
  }
  /** «Solo una»: vale mientras no cambie cuántas hay de esa promo en el pedido. */
  const pairMark = (gap: PairGap) => `${gap.key}:${gap.units}`
  const pairAlone = (gap: PairGap) => {
    const sending = pairAsk?.sending ?? null
    const marks = new Set(pairsAlone.key === draft.key ? pairsAlone.marks : []).add(pairMark(gap))
    setPairsAlone({ key: draft.key, marks })
    setPairAsk(null)
    if (sending) onResume(sending, marks)
  }
  /**
   * ¿Se puede mandar? Si a un 2x1 le falta algo y nadie dijo que es así, pregunta (cocina haría una sola) y devuelve
   * `false`: al contestar se sigue solo por `onResume`.
   */
  const settled = (
    how: How,
    alone: ReadonlySet<string> = pairsAlone.key === draft.key ? pairsAlone.marks : NO_MARKS,
  ): boolean => {
    const gap = openPairs(draft.lines, running.autos, menu).find(
      (each) => !alone.has(pairMark(each)),
    )
    if (!gap) return true
    setPairAsk({ gap, sending: how })
    return false
  }

  /** Una promo con precio propio, con lo que se eligió para cada una. */
  const addCombo = (offer: ComboOffer, lines: { quantity: number; picks: ComboPick[] }[]) => {
    dispatch({
      type: 'add_many',
      draftKey: newId(),
      lines: lines.map((line) => ({
        menu_item_id: offer.promo.id,
        quantity: line.quantity,
        promo: { id: offer.promo.id, picks: line.picks },
        lineKey: newId(),
      })),
    })
    buzz([10, 30, 10])
  }
  /** Otra vuelta de lo libre: sin cargo, a nombre de la promo que menos lleva. */
  const addPour = (pour: FreePour, itemId: string = pour.lastItemId) => {
    if (closed) return
    const item = index.items.get(itemId)
    if (!item || item.sold_out) {
      toast.error(`${item?.name ?? pour.label}: hoy no hay.`)
      return
    }
    dispatch({
      type: 'add',
      menu_item_id: itemId,
      refill: { use: pour.nextUse, promo_id: pour.promoId, name: pour.promoName },
      lineKey: newId(),
      draftKey: newId(),
    })
    buzz(10)
  }
  const savePick = (line: DraftLine, pick: number, choice: OptionsChoice) => {
    if (!line.promo) return
    const picks = line.promo.picks.map((each, at) =>
      at === pick ? { ...each, option_ids: choice.option_ids, notes: choice.notes } : each,
    )
    dispatch({ type: 'edit', lineKey: line.key, promo: { ...line.promo, picks } })
  }
  const decItem = (item: MenuItem) => {
    dispatch({ type: 'dec_item', menu_item_id: item.id })
    buzz(6)
  }
  const editLine = (lineKey: string) => {
    const line = draft.lines.find((l) => l.key === lineKey)
    if (!line) return
    const item = index.items.get(line.menu_item_id)
    setOptions({ mode: 'edit', line, name: item?.name ?? 'Producto que ya no está en la carta' })
  }
  /** Aclarar una de las cosas que trae una promo. */
  const editPart = (lineKey: string, pick: number, name: string) => {
    const line = draft.lines.find((each) => each.key === lineKey)
    if (line) setOptions({ mode: 'pick', line, pick, name })
  }

  return {
    addItem,
    decItem,
    addPour,
    editLine,
    editPart,
    settled,
    // Siempre un objeto nuevo: abrir el mismo vale otra vez arranca de cero, sin lo que se marcó antes.
    openCombo: (offer: ComboOffer) => setCombo({ ...offer }),
    /** Lo que se pregunta al armar: sus hojas, para poner una vez en la pantalla. */
    sheets: (people: number | null) => (
      <>
        <OptionsSheet
          target={options}
          index={index}
          onClose={() => setOptions(null)}
          onAdd={addChosen}
          onSave={(lineKey, choice) => dispatch({ type: 'edit', lineKey, ...choice })}
          onSavePick={savePick}
        />
        <PromoSheet offer={combo} people={people} onClose={() => setCombo(null)} onAdd={addCombo} />
        <PairSheet
          gap={pairAsk?.gap ?? null}
          sending={pairAsk?.sending != null}
          onClose={() => setPairAsk(null)}
          onSame={pairSame}
          onOther={pairOther}
          onAlone={pairAlone}
        />
        <PourAskSheet
          ask={pourAsk}
          onClose={() => setPourAsk(null)}
          onFree={addPour}
          onCharge={(itemId) => {
            const item = index.items.get(itemId)
            if (item) chargeItem(item)
          }}
        />
      </>
    ),
  }
}
