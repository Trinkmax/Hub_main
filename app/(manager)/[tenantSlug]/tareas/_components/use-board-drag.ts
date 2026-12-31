'use client'

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { TaskStatus } from '@/lib/marketing/constants'
import { COMPLETED } from '@/lib/marketing/prefs'
import { isPhone } from './board-context'

/** Dónde caería lo que se está arrastrando. */
export type DropTarget =
  /** En un grupo, arriba de esa tarea (`null`: al final). `COMPLETED` también es un grupo. */
  | { kind: 'group'; groupId: string; beforeId: string | null }
  | { kind: 'status'; status: TaskStatus }
  /** El muelle de abajo: completarlas. */
  | { kind: 'dock' }
  /** Ordenando grupos: arriba de ese (`null`: al final). */
  | { kind: 'before'; groupId: string | null }

export type DragView = {
  kind: 'tasks' | 'group'
  /** Las tareas, o el grupo. */
  ids: string[]
  label: string
  /** Se ofrece el muelle: alguna todavía no está en Completados. */
  dock: boolean
  target: DropTarget | null
}

type Grabbed = { kind: 'tasks' | 'group'; id: string }

type Options = {
  /** La pantalla del tablero. */
  root: RefObject<HTMLElement | null>
  /** El cartelito que sigue al puntero. */
  ghost: RefObject<HTMLElement | null>
  kanban: boolean
  canMoveGroups: boolean
  /** Con un menú o una ventana abierta no se arrastra nada. */
  blocked: boolean
  /** Qué se mueve al agarrar esa tarea: ella sola, o todas las elegidas si es una. */
  describe: (grabbed: Grabbed) => Pick<DragView, 'ids' | 'label' | 'dock'> | null
  onStart: () => void
  onDrop: (kind: DragView['kind'], ids: string[], target: DropTarget) => void
}

const MOUSE_SLACK = 6
const TOUCH_SLACK = 8
const TOUCH_HOLD_MS = 420

const same = (a: DropTarget | null, b: DropTarget | null) => JSON.stringify(a) === JSON.stringify(b)

/** La primera de la lista cuyo medio está más abajo que el puntero: lo soltado va arriba de ella. */
function firstBelow(elements: Iterable<HTMLElement>, y: number): HTMLElement | null {
  for (const element of elements) {
    const box = element.getBoundingClientRect()
    if (box.height > 0 && y < box.top + box.height / 2) return element
  }
  return null
}

/**
 * Arrastrar tareas y grupos: con el mouse, desde cualquier parte de la fila; en el celular,
 * manteniendo apretado. Con eventos sueltos y no con dnd-kit porque la fila entera se agarra y, a
 * la vez, cada celda se toca: hay que decidir por la distancia y el tiempo.
 *
 * El cartelito se mueve por afuera de React (un cuadro por movimiento); la pantalla solo se
 * redibuja cuando cambia dónde caería.
 */
export function useBoardDrag(options: Options): DragView | null {
  const [drag, setDrag] = useState<DragView | null>(null)
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    let press: { grabbed: Grabbed; x: number; y: number; timer?: number } | null = null
    let active: (DragView & { x: number; y: number; scrollY: number }) | null = null
    let frame = 0
    let swallowClick = false

    function grab(target: EventTarget | null): Grabbed | null {
      const { root, blocked, canMoveGroups } = latest.current
      if (blocked || !(target instanceof Element) || !root.current?.contains(target)) return null
      const header = target.closest('.hd')
      if (header) {
        const id = header.closest<HTMLElement>('.g')?.dataset.g
        const onButton = target.closest('.dots, .gck')
        return canMoveGroups && id && id !== COMPLETED && !onButton ? { kind: 'group', id } : null
      }
      const id = target.closest<HTMLElement>('.row[data-t], .kc')?.dataset.t
      return id && !target.closest('input, .mv') ? { kind: 'tasks', id } : null
    }

    function show(target: DropTarget | null) {
      if (!active || same(active.target, target)) return
      active.target = target
      const { kind, ids, label, dock } = active
      setDrag({ kind, ids, label, dock, target })
    }

    function targetAt(x: number, y: number): DropTarget | null {
      const { root, kanban } = latest.current
      const board = root.current
      if (!active || !board) return null
      const moving = new Set(active.ids)

      if (active.kind === 'group') {
        const others = [...board.querySelectorAll<HTMLElement>('.g')].filter(
          (section) => !moving.has(section.dataset.g ?? ''),
        )
        const next = firstBelow(others, y)?.dataset.g ?? null
        return { kind: 'before', groupId: next === COMPLETED ? null : next }
      }

      const under = document.elementFromPoint(x, y)
      if (under?.closest('.muelle')) return { kind: 'dock' }
      if (kanban) {
        const status = under?.closest<HTMLElement>('.kcol')?.dataset.s
        return status ? { kind: 'status', status: status as TaskStatus } : null
      }
      const section = under?.closest<HTMLElement>('.g')
      const groupId = section?.dataset.g
      if (!section || !groupId) return null
      if (groupId === COMPLETED) return { kind: 'group', groupId, beforeId: null }
      const rows = [...section.querySelectorAll<HTMLElement>('.rs > [data-t]')].filter(
        (row) => !moving.has(row.dataset.t ?? ''),
      )
      return { kind: 'group', groupId, beforeId: firstBelow(rows, y)?.dataset.t ?? null }
    }

    function move(x: number, y: number) {
      if (!active) return
      active.x = x
      active.y = y
      const ghost = latest.current.ghost.current
      if (ghost) {
        // En el celular va arriba del dedo, que si no lo tapa.
        const phone = isPhone()
        const width = ghost.offsetWidth
        const left = Math.min(phone ? x - width / 2 : x + 12, window.innerWidth - width - 10)
        const top = phone ? y - 70 : y + 10
        ghost.style.transform = `translate(${Math.max(10, left)}px, ${top}px)`
      }
      show(targetAt(x, y))
    }

    /** Cerca del borde, la página corre sola. */
    function tick() {
      if (!active) return
      const { x, y, kind, target, dock } = active
      const board = latest.current.kanban
        ? latest.current.root.current?.querySelector<HTMLElement>('.kanban')
        : null
      if (board && kind === 'tasks') {
        const box = board.getBoundingClientRect()
        const zone = Math.min(60, window.innerWidth * 0.14)
        const left = Math.max(box.left, 0) + zone
        const right = Math.min(box.right, window.innerWidth) - zone
        const step = x < left ? -9 : x > right ? 9 : 0
        if (step !== 0) {
          board.scrollLeft += step
          move(x, y)
        }
      } else {
        const bottom = window.innerHeight - (dock ? 140 : 70)
        // Solo la frena el muelle: en el hueco entre dos grupos tiene que seguir de largo.
        const step = y < 110 ? -12 : y > bottom && target?.kind !== 'dock' ? 12 : 0
        if (step !== 0) {
          window.scrollBy(0, step)
          move(x, y)
        }
      }
      frame = window.requestAnimationFrame(tick)
    }

    function start(grabbed: Grabbed, x: number, y: number) {
      const found = latest.current.describe(grabbed)
      if (!found) return
      latest.current.onStart()
      document.documentElement.classList.add('arrastrando')
      active = { kind: grabbed.kind, ...found, target: null, x, y, scrollY: window.scrollY }
      const { kind, ids, label, dock } = active
      // Ya mismo: los grupos se pliegan y hay que medirlos plegados.
      flushSync(() => setDrag({ kind, ids, label, dock, target: null }))
      if (kind === 'group') {
        const lifted = latest.current.root.current?.querySelector(`[data-g="${grabbed.id}"]`)
        if (lifted) window.scrollBy(0, lifted.getBoundingClientRect().top + 24 - y)
      }
      move(x, y)
      frame = window.requestAnimationFrame(tick)
    }

    function finish(drop: boolean) {
      const ended = active
      release()
      if (!ended) return
      active = null
      window.cancelAnimationFrame(frame)
      document.documentElement.classList.remove('arrastrando')
      // El clic que viene pegado al soltar no abre nada.
      swallowClick = true
      window.setTimeout(() => {
        swallowClick = false
      }, 60)
      flushSync(() => setDrag(null))
      if (ended.kind === 'group' && !drop) window.scrollTo(0, ended.scrollY)
      if (drop && ended.target) latest.current.onDrop(ended.kind, ended.ids, ended.target)
      if (ended.kind === 'group' && drop) {
        const { root } = latest.current
        window.setTimeout(() => {
          root.current
            ?.querySelector(`[data-g="${ended.ids[0]}"]`)
            ?.scrollIntoView({ block: 'nearest' })
        }, 60)
      }
    }

    function release() {
      window.clearTimeout(press?.timer)
      press = null
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return
      const grabbed = grab(event.target)
      press = grabbed && { grabbed, x: event.clientX, y: event.clientY }
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      if (event.buttons === 0) {
        press = null
        if (active) finish(false)
        return
      }
      if (active) move(event.clientX, event.clientY)
      else if (
        press &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > MOUSE_SLACK
      ) {
        start(press.grabbed, event.clientX, event.clientY)
      }
    }
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') finish(true)
    }

    const onTouchStart = (event: TouchEvent) => {
      release()
      const [touch] = event.touches
      if (event.touches.length > 1 || !touch) return finish(false)
      const grabbed = grab(event.target)
      if (!grabbed) return
      const { clientX: x, clientY: y } = touch
      const timer = window.setTimeout(() => {
        navigator.vibrate?.(15)
        start(grabbed, x, y)
      }, TOUCH_HOLD_MS)
      press = { grabbed, x, y, timer }
    }
    const onTouchMove = (event: TouchEvent) => {
      const [touch] = event.touches
      if (!touch) return
      if (active) {
        event.preventDefault()
        move(touch.clientX, touch.clientY)
      } else if (
        press &&
        Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > TOUCH_SLACK
      ) {
        // Se está deslizando la página.
        release()
      }
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (active) {
        event.preventDefault()
        finish(true)
      } else release()
    }
    const onTouchCancel = () => {
      release()
      finish(false)
    }

    const onContextMenu = (event: Event) => {
      if (active || press?.timer) event.preventDefault()
    }
    const onDragStart = (event: Event) => {
      if (press || active) event.preventDefault()
    }
    const onClick = (event: Event) => {
      if (!swallowClick) return
      event.stopPropagation()
      event.preventDefault()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !active) return
      event.stopPropagation()
      finish(false)
    }

    const stop = new AbortController()
    const { signal } = stop
    document.addEventListener('pointerdown', onPointerDown, { signal })
    document.addEventListener('pointermove', onPointerMove, { signal })
    document.addEventListener('pointerup', onPointerUp, { signal })
    document.addEventListener('touchstart', onTouchStart, { signal, passive: true })
    // Sin `passive`: es lo único que frena el deslizamiento mientras se arrastra (iOS).
    document.addEventListener('touchmove', onTouchMove, { signal, passive: false })
    document.addEventListener('touchend', onTouchEnd, { signal, passive: false })
    document.addEventListener('touchcancel', onTouchCancel, { signal })
    document.addEventListener('contextmenu', onContextMenu, { signal })
    document.addEventListener('dragstart', onDragStart, { signal })
    // En `window`: React escucha en `document`, y estos dos tienen que llegar antes.
    window.addEventListener('click', onClick, { signal, capture: true })
    window.addEventListener('keydown', onKeyDown, { signal, capture: true })

    return () => {
      stop.abort()
      release()
      window.cancelAnimationFrame(frame)
      document.documentElement.classList.remove('arrastrando')
    }
  }, [])

  return drag
}
