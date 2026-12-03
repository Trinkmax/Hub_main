'use client'

import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react'
import {
  AnimatePresence,
  motion,
  type PanInfo,
  useReducedMotion,
  type Variants,
} from 'motion/react'
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { hapticTick } from '@/components/shell/dock/haptics'
import { describe } from '@/lib/menu/carta'
import type { ArtKey } from '@/lib/menu/carta-art'
import type { MenuItem } from '@/lib/menu/queries'
import { type CartaSponsor, sponsorsForItem } from '@/lib/menu/sponsors'
import { cn } from '@/lib/utils'
import { formatARS } from '../../_components/format'
import { SponsorSeal } from '../../_components/sponsors'
import { useDismissOnBack } from '../../_components/use-dismiss-on-back'
import { Art } from './art'
import { DishTags } from './dish'

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

/** Lo que pide quien abre un producto. */
export type StageRequest = {
  item: MenuItem
  /** La lista en la que estaba (su sección, o los resultados de la búsqueda): para pasar al siguiente. */
  list: MenuItem[]
  /** El renglón que se tocó: la ficha crece desde ahí. */
  from: HTMLElement
}

type Session = {
  /** Cambia en cada apertura: una ficha nueva, una entrada nueva. */
  key: number
  list: MenuItem[]
  index: number
  from: HTMLElement
}

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'
const OPEN_MS = 520
const CLOSE_MS = 400
/** Cuánto hay que correr (o con qué envión) para pasar al de al lado. */
const SWIPE_PX = 64
const SWIPE_VELOCITY = 520

let sessions = 0

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** ¿Algo de este renglón está a la vista? */
function onScreen(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
}

/** El renglón de un producto en la lista de la que salió la ficha. */
function rowOf(itemId: string, near: HTMLElement): HTMLElement | null {
  const scope: ParentNode = near.closest('[data-dish-scope]') ?? document
  return scope.querySelector<HTMLElement>(`[data-dish="${CSS.escape(itemId)}"]`)
}

/** La pantalla entera, y la misma pantalla recortada al lugar de un renglón: los extremos del vuelo. */
const WHOLE = 'inset(0px 0px 0px 0px round 0px)'
function clipTo(rect: DOMRect): string {
  const right = window.innerWidth - rect.right
  const bottom = window.innerHeight - rect.bottom
  return `inset(${rect.top}px ${right}px ${bottom}px ${rect.left}px round 20px)`
}

/** Pasar de un producto al de al lado: el que se va sigue de largo y el que llega entra por el otro lado. */
const slide: Variants = {
  enter: (direction: number) => ({ x: direction * 72, opacity: 0 }),
  center: { x: 0, opacity: 1, transition: { duration: 0.36, ease: [0.16, 1, 0.3, 1] } },
  exit: (direction: number) => ({
    x: direction * -160,
    opacity: 0,
    transition: { duration: 0.2, ease: [0.4, 0, 1, 1] },
  }),
}

/** Con «reducir movimiento»: se funden en su lugar, sin correrse. */
const slideReduced: Variants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.16 } },
  exit: { opacity: 0, transition: { duration: 0.1 } },
}

/**
 * La ficha de un producto: la barra de noche. Al tocar un plato, su renglón crece hasta ocupar la pantalla
 * mientras todo se vuelve verde, como cuando se apagan las luces, y su dibujo se arma pieza por pieza. Al
 * cerrar, vuelve a su renglón. Con el nombre y el precio en grande, sirve también para mostrárselo al mozo.
 *
 * Adentro se pasa de un producto al siguiente de su sección deslizando hacia los costados (o con las
 * flechas del teclado, o con los botones de abajo). El dibujo se queda quieto mientras es el mismo y se
 * rearma cuando cambia.
 *
 * Es de solo lectura, como toda la carta: no hay cantidades ni «agregar».
 */
export function ItemStage({
  request,
  resolve,
  artOf,
  sponsors,
  onClose,
}: {
  request: StageRequest | null
  /** El producto como está ahora en la carta (si se actualizó con la ficha abierta, muestra el precio nuevo). */
  resolve: (id: string) => MenuItem | null
  /** El dibujo de un producto. */
  artOf: (itemId: string) => ArtKey
  sponsors: CartaSponsor[]
  onClose: () => void
}): React.JSX.Element | null {
  const [session, setSession] = useState<Session | null>(null)
  const [direction, setDirection] = useState(0)
  /** La entrada del texto (por renglones) es de la apertura, no de cada pase al costado. */
  const [fresh, setFresh] = useState(true)

  const rootRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const closing = useRef(false)
  /** Las animaciones que arrancó esta ficha (las de entrada y las de salida), para poder soltarlas. */
  const running = useRef<Animation[]>([])
  /** Lo que se mueve al tirar la ficha hacia abajo para cerrarla. */
  const pullRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const titleId = useId()
  const reduceMotion = useReducedMotion()

  // El paso de «atrás» de la ficha se suma una vuelta después de que llega el pedido, no al nacer: si
  // la ficha se monta ya con un pedido (alguien tocó un plato antes de que llegara su código), React en
  // desarrollo la monta dos veces y ese paso doble la cerraba en el acto.
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    setArmed(request !== null)
  }, [request])
  useDismissOnBack(armed, onClose)

  // Llegó un pedido: ficha nueva.
  useEffect(() => {
    if (!request) return
    closing.current = false
    setDirection(0)
    setFresh(true)
    setSession({
      key: ++sessions,
      list: request.list,
      index: Math.max(
        0,
        request.list.findIndex((each) => each.id === request.item.id),
      ),
      from: request.from,
    })
  }, [request])

  const sessionKey = session?.key ?? 0

  // La entrada: el renglón tocado crece hasta ocupar la pantalla y adentro aparece el producto.
  // Corre una vez por ficha abierta (`sessionKey`), no cada vez que se pasa de producto.
  useIsoLayoutEffect(() => {
    if (!session) return
    const backdrop = backdropRef.current
    const scroller = scrollerRef.current
    const chrome = chromeRef.current
    // Si se abre un producto mientras la ficha anterior todavía se estaba yendo, son los mismos
    // elementos: se les saca lo que les dejó esa salida (quedarían invisibles).
    for (const animation of running.current) animation.cancel()
    running.current = []
    for (const element of [backdrop, chrome, pullRef.current]) {
      if (!element) continue
      element.style.transition = ''
      element.style.opacity = ''
      element.style.transform = ''
    }
    const reduce = reducedMotion()
    const play = (element: Element | null | undefined, frames: Keyframe[], options: object) => {
      if (element) running.current.push(element.animate(frames, { fill: 'backwards', ...options }))
    }

    const rect = session.from.isConnected ? session.from.getBoundingClientRect() : null
    if (!reduce && rect && onScreen(rect)) {
      play(backdrop, [{ clipPath: clipTo(rect) }, { clipPath: WHOLE }], {
        duration: OPEN_MS,
        easing: EASE,
      })
      play(scroller, [{ opacity: 0 }, { opacity: 1 }], {
        duration: 260,
        delay: 110,
        easing: 'ease-out',
      })
    } else {
      const fade = { duration: reduce ? 140 : 320, easing: 'ease-out' }
      play(backdrop, [{ opacity: 0 }, { opacity: 1 }], fade)
      play(scroller, [{ opacity: 0 }, { opacity: 1 }], fade)
    }
    play(chrome, [{ opacity: 0 }, { opacity: 1 }], {
      duration: reduce ? 140 : 320,
      delay: reduce ? 0 : 180,
      easing: 'ease-out',
    })
    const focus = window.setTimeout(() => closeRef.current?.focus({ preventScroll: true }), 60)
    return () => window.clearTimeout(focus)
  }, [sessionKey])

  // Pidieron cerrar (el botón, «atrás», Escape): la ficha vuelve a su renglón y la sala se aclara.
  useEffect(() => {
    if (request || !session || closing.current) return
    closing.current = true
    const current = session.list[session.index]
    const reduce = reducedMotion()
    const duration = reduce ? 120 : CLOSE_MS
    const animations: Animation[] = []
    const out = (
      element: Element | null | undefined,
      ms: number,
      frames: Keyframe[] = [{ opacity: 0 }],
      easing = 'ease-out',
    ) => {
      // Sin punto de partida: sale desde como esté (si la bajaron con el dedo, ya viene a medio apagar).
      if (element)
        animations.push(element.animate(frames, { duration: ms, easing, fill: 'forwards' }))
    }

    // Adónde vuelve: el renglón del producto que quedó a la vista (puede no ser el que se abrió). Si
    // quedó lejos, la lista se corre hasta él antes de aclararse.
    const row = current ? rowOf(current.id, session.from) : null
    if (row && !onScreen(row.getBoundingClientRect())) {
      row.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
    }
    const rect = row?.getBoundingClientRect()

    out(chromeRef.current, reduce ? 120 : 140)
    out(scrollerRef.current, reduce ? 120 : 170)
    if (!reduce && rect && onScreen(rect)) {
      out(
        backdropRef.current,
        duration,
        [{ clipPath: WHOLE }, { opacity: 1, offset: 0.55 }, { clipPath: clipTo(rect), opacity: 0 }],
        EASE,
      )
    } else {
      out(backdropRef.current, duration)
    }
    running.current.push(...animations)

    let cancelled = false
    Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (cancelled) return
      setSession(null)
      ;(row ?? session.from).focus({ preventScroll: true })
    })
    return () => {
      cancelled = true
    }
  }, [request, session])

  // Bajar la ficha con el dedo para cerrarla, como una foto en el teléfono. Solo desde arriba de todo
  // (si la ficha está corrida, el dedo la corre) y solo si el gesto es hacia abajo: los costados son de
  // pasar al producto de al lado. Va con eventos de toque no pasivos para frenar el rebote de iOS.
  // biome-ignore lint/correctness/useExhaustiveDependencies: se engancha una vez por ficha abierta (`sessionKey`)
  useEffect(() => {
    const scroller = scrollerRef.current
    const pull = pullRef.current
    if (!scroller || !pull) return
    const dims = () => [backdropRef.current, chromeRef.current]
    let startX = 0
    let startY = 0
    let lastY = 0
    let lastT = 0
    let velocity = 0
    let active = false
    let pulling = false

    const settle = () => {
      pull.style.transition = `transform 340ms ${EASE}`
      pull.style.transform = ''
      for (const element of dims()) {
        if (!element) continue
        element.style.transition = 'opacity 340ms ease-out'
        element.style.opacity = ''
      }
    }
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (event.touches.length !== 1 || !touch || closing.current) return
      startX = touch.clientX
      startY = lastY = touch.clientY
      lastT = event.timeStamp
      velocity = 0
      active = true
      pulling = false
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!active || !touch) return
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (!pulling) {
        if (dy > 10 && dy > Math.abs(dx) * 1.4 && scroller.scrollTop <= 0) {
          pulling = true
          pull.style.transition = 'none'
          for (const element of dims()) if (element) element.style.transition = 'none'
        } else if (Math.abs(dx) > 12 || dy < -4 || scroller.scrollTop > 0) {
          active = false
          return
        } else {
          return
        }
      }
      event.preventDefault()
      const progress = Math.min(1, Math.max(0, dy) / (window.innerHeight * 0.55))
      pull.style.transform = `translateY(${Math.max(0, dy) * 0.9}px)`
      const [backdrop, chrome] = dims()
      if (backdrop) backdrop.style.opacity = String(1 - progress * 0.7)
      if (chrome) chrome.style.opacity = String(1 - Math.min(1, progress * 3))
      velocity = (touch.clientY - lastY) / Math.max(1, event.timeStamp - lastT)
      lastY = touch.clientY
      lastT = event.timeStamp
    }
    const onEnd = () => {
      if (!active) return
      active = false
      if (!pulling) return
      pulling = false
      if (lastY - startY > 110 || velocity > 0.55) onCloseRef.current()
      else settle()
    }
    scroller.addEventListener('touchstart', onStart, { passive: true })
    scroller.addEventListener('touchmove', onMove, { passive: false })
    scroller.addEventListener('touchend', onEnd, { passive: true })
    scroller.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      scroller.removeEventListener('touchstart', onStart)
      scroller.removeEventListener('touchmove', onMove)
      scroller.removeEventListener('touchend', onEnd)
      scroller.removeEventListener('touchcancel', onEnd)
    }
  }, [sessionKey])

  const count = session?.list.length ?? 0
  const index = session?.index ?? 0

  const sessionRef = useRef(session)
  sessionRef.current = session

  const go = useCallback((step: 1 | -1) => {
    const current = sessionRef.current
    // Mientras se cierra no se cambia de plato: el cambio cancelaría el cierre a mitad de camino y la
    // ficha quedaría colgada, invisible y tapando la carta.
    if (!current || closing.current) return
    const next = current.index + step
    if (next < 0 || next >= current.list.length) return
    hapticTick()
    setDirection(step)
    setFresh(false)
    setSession({ ...current, index: next })
    scrollerRef.current?.scrollTo({ top: 0 })
  }, [])

  const onDragEnd = useCallback(
    (_event: unknown, info: PanInfo) => {
      const { offset, velocity } = info
      if (Math.abs(offset.x) < Math.abs(offset.y)) return
      if (offset.x < -SWIPE_PX || velocity.x < -SWIPE_VELOCITY) go(1)
      else if (offset.x > SWIPE_PX || velocity.x > SWIPE_VELOCITY) go(-1)
    },
    [go],
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key === 'ArrowRight') go(1)
      else if (event.key === 'ArrowLeft') go(-1)
      if (event.key !== 'Tab') return
      // El foco no sale de la ficha.
      const nodes = rootRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href]',
      )
      const focusable = Array.from(nodes ?? []).filter((node) => node.offsetParent !== null)
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    },
    [go, onClose],
  )

  if (!session) return null
  const listed = session.list[index]
  if (!listed) return null
  const item = resolve(listed.id) ?? listed
  const art = artOf(listed.id)
  const previous = index > 0 ? session.list[index - 1] : null
  const next = index < count - 1 ? session.list[index + 1] : null

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      // `data-tone` da las tintas del dibujo; el fondo lo pone la sala de abajo (es la que crece).
      data-tone="night"
      className="fixed inset-0 z-50 bg-transparent text-(--carta-on-night)"
    >
      {/* La sala a oscuras, con la luz cayendo desde arriba sobre el dibujo. */}
      <div
        ref={backdropRef}
        aria-hidden
        className="absolute inset-0 bg-(--carta-night) bg-[radial-gradient(110%_62%_at_72%_18%,var(--carta-green),transparent_72%)]"
      />

      {/* El alto de más (1 px) hace que siempre haya algo que correr: así el dedo nunca mueve la carta de atrás. */}
      <div ref={scrollerRef} className="absolute inset-0 overflow-y-auto overscroll-contain">
        <div
          ref={pullRef}
          className="relative mx-auto flex min-h-[calc(100%+1px)] w-full max-w-[34rem] flex-col overflow-x-clip lg:max-w-5xl lg:flex-row-reverse lg:items-center lg:gap-14 lg:px-12 lg:py-20"
        >
          {/* El dibujo no se va con el texto: si el de al lado es de lo mismo, se queda; si no, se arma el suyo. */}
          <Art
            key={`${sessionKey}-${art}`}
            art={art}
            className="ml-auto mr-2 mt-[calc(max(env(safe-area-inset-top),0.75rem)+1.75rem)] size-[min(70vw,17.5rem,38svh)] shrink-0 [--art-delay:160ms] lg:m-0 lg:size-[26rem]"
          />
          <AnimatePresence initial={false} custom={direction} mode="popLayout">
            <motion.div
              key={item.id}
              custom={direction}
              variants={reduceMotion ? slideReduced : slide}
              initial="enter"
              animate="center"
              exit="exit"
              drag={count > 1 ? 'x' : false}
              dragDirectionLock
              dragSnapToOrigin
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.55}
              onDragEnd={onDragEnd}
              className="relative flex w-full flex-1 flex-col"
            >
              <StageText item={item} titleId={titleId} sponsors={sponsors} rises={fresh} />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      <div ref={chromeRef} className="pointer-events-none absolute inset-0">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-3 pt-[max(env(safe-area-inset-top),0.75rem)] lg:px-12">
          {count > 1 ? (
            <p
              aria-live="polite"
              className="flex h-10 items-center rounded-full bg-black/35 px-3.5 text-[0.8125rem] font-semibold text-white backdrop-blur-md"
            >
              <span className="sr-only">Producto </span>
              {index + 1}
              <span className="px-1 text-white/55">de</span>
              {count}
            </p>
          ) : (
            <span />
          )}
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="carta-press pointer-events-auto flex size-11 items-center justify-center rounded-full bg-black/35 text-white backdrop-blur-md outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        {count > 1 ? (
          <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-(--carta-night) from-55% to-transparent pt-10">
            <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-3 pb-[max(env(safe-area-inset-bottom),0.875rem)] lg:px-12">
              <NeighborButton item={previous} side="previous" onGo={() => go(-1)} />
              <NeighborButton item={next} side="next" onGo={() => go(1)} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function NeighborButton({
  item,
  side,
  onGo,
}: {
  item: MenuItem | null | undefined
  side: 'previous' | 'next'
  onGo: () => void
}): React.JSX.Element {
  if (!item) return <span className="min-w-0 flex-1" />
  const isNext = side === 'next'
  return (
    <button
      type="button"
      onClick={onGo}
      aria-label={`${isNext ? 'Siguiente' : 'Anterior'}: ${item.name}`}
      className={cn(
        'carta-press pointer-events-auto flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-2xl px-3 py-1.5 text-[0.8125rem] font-semibold leading-[1.25] text-(--carta-on-night-soft) outline-none focus-visible:ring-2 focus-visible:ring-white/80',
        isNext ? 'justify-end text-right' : 'justify-start text-left',
      )}
    >
      {isNext ? null : <ArrowLeft className="size-[1.125rem] shrink-0" aria-hidden />}
      {/* Dos renglones: lo que distingue a un plato del de al lado suele estar al final («… DOBLE»). */}
      <span className="line-clamp-2 text-balance">{item.name}</span>
      {isNext ? <ArrowRight className="size-[1.125rem] shrink-0" aria-hidden /> : null}
    </button>
  )
}

function StageText({
  item,
  titleId,
  sponsors,
  rises,
}: {
  item: MenuItem
  titleId: string
  sponsors: CartaSponsor[]
  rises: boolean
}): React.JSX.Element {
  const credits = sponsorsForItem(item, sponsors)
  const { lead, body } = describe(item.description)
  let order = 0
  const step = () => ({ '--i': order++ }) as CSSProperties

  return (
    <div
      data-stage-text
      className={cn(
        'min-w-0 flex-1 px-5 pb-32 pt-6 lg:flex-none lg:px-0 lg:pb-0 lg:pt-0',
        rises && 'carta-stage-text',
      )}
    >
      <h2
        id={titleId}
        style={step()}
        className={cn(
          'font-serif font-medium tracking-[-0.034em] text-balance',
          // Los nombres largos («Pancakes de mousse de chocolate, Nutella y oreo») bajan un cuerpo.
          item.name.length > 34 ? 'text-[2.125rem]' : 'text-[2.75rem]',
          // Después del tamaño: `cn` descarta un interlineado que venga antes.
          'leading-[1.04] lg:text-[3.75rem] lg:leading-[1.02]',
        )}
      >
        {item.name}
      </h2>
      <p
        style={step()}
        className="mt-4 text-[1.625rem] font-semibold leading-none tracking-[-0.022em] text-(--ink-gold)"
      >
        {formatARS(item.price_cents)}
      </p>
      {item.tags.length > 0 ? (
        <div style={step()} className="mt-5">
          <DishTags tags={item.tags} className="gap-x-4 [&_li]:text-[0.8125rem]" />
        </div>
      ) : null}
      {lead ? (
        <p style={step()} className="mt-5 text-[1.0625rem] font-medium leading-[1.4]">
          {lead}
        </p>
      ) : null}
      {body ? (
        <p
          style={step()}
          className={cn(
            'max-w-[34rem] whitespace-pre-line text-[1.0625rem] leading-[1.58] text-(--carta-on-night-soft) text-pretty',
            lead ? 'mt-2' : 'mt-5',
          )}
        >
          {body}
        </p>
      ) : null}
      {item.points_override != null ? (
        <p
          style={step()}
          className="mt-6 flex items-center gap-2 text-[0.9375rem] font-medium text-(--carta-on-night)"
        >
          <Sparkles className="size-4 text-warning" aria-hidden />
          Sumás {item.points_override} puntos con este producto.
        </p>
      ) : null}
      {credits.length > 0 ? (
        <div
          style={step()}
          className="mt-8 flex items-center gap-5 border-t border-(--carta-on-night-line) pt-6"
        >
          <span className="text-[0.8125rem] text-(--carta-on-night-soft)">Con</span>
          {credits.map((sponsor) => (
            <SponsorSeal key={sponsor.name} sponsor={sponsor} size={34} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
