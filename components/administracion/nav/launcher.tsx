'use client'

import { ArrowRight, LoaderCircle, Plus } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  type MouseEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ACTION_PARAM } from '@/components/administracion/acciones/types'
import { useAccounting } from '@/components/administracion/accounting-provider'
import { cn } from '@/lib/utils'
import { openTex, texAvailable } from '../tex/open-tex'
import {
  LAUNCHER_DESCRIPTION,
  LAUNCHER_DROP_HINT,
  LAUNCHER_ITEMS,
  LAUNCHER_TITLE,
  type LauncherItem,
  launcherGroups,
  launcherHref,
  launcherItemsFor,
} from './launcher-items'
import { NavDialog } from './nav-dialog'

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** `busy`: es la que se está abriendo. `wait`: se está abriendo otra. */
type DoorState = 'idle' | 'busy' | 'wait'
type DoorPick = (item: LauncherItem, event: MouseEvent<HTMLElement>) => void
type DoorProps = {
  item: LauncherItem
  /** La pantalla a la que lleva; `null` si abre una hoja (entonces es un botón). */
  href: string | null
  state: DoorState
  onPick: DoorPick
}

/** Un link (lleva a una pantalla) o un botón (abre una hoja), con el mismo aspecto. */
function Door({
  item,
  href,
  state,
  onPick,
  className,
  children,
}: DoorProps & { className: string; children: ReactNode }) {
  const shared = {
    'data-launcher-item': item.key,
    'aria-busy': state === 'busy' ? true : undefined,
    'aria-disabled': state === 'wait' ? true : undefined,
    className: cn(className, state === 'wait' && 'pointer-events-none opacity-45'),
    onClick: (event: MouseEvent<HTMLElement>) => onPick(item, event),
  }
  if (href) {
    return (
      <Link href={href} {...shared}>
        {children}
      </Link>
    )
  }
  return (
    <button type="button" {...shared}>
      {children}
    </button>
  )
}

/** El giro de «abriendo». Con movimiento reducido queda quieto: igual dice que está en eso. */
function Opening({ className }: { className?: string }) {
  return (
    <LoaderCircle
      aria-hidden="true"
      className={cn('size-4 shrink-0 animate-spin motion-reduce:animate-none', className)}
    />
  )
}

/** Una de las cuatro de todos los días: un renglón grande, con su número de teclado en la compu. */
function MainDoor(props: DoorProps) {
  const { item, state } = props
  return (
    <Door
      {...props}
      className={cn(
        'group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent/70 motion-reduce:transition-none',
        FOCUS,
        'focus-visible:ring-inset',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] leading-snug font-semibold">{item.title}</span>
        <span className="block text-[13px] leading-snug text-pretty text-muted-foreground">
          {item.hint}
        </span>
      </span>
      {state === 'busy' ? (
        <Opening className="text-foreground" />
      ) : item.shortcut ? (
        <kbd className="hidden rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground lg:block">
          {item.shortcut}
        </kbd>
      ) : (
        <ArrowRight
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
        />
      )}
    </Door>
  )
}

/** Lo de cada tanto: una píldora chica. */
function ChipDoor(props: DoorProps) {
  const { item, state } = props
  return (
    <Door
      {...props}
      className={cn(
        'inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-[13px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground motion-reduce:transition-none',
        FOCUS,
      )}
    >
      {item.title}
      {state === 'busy' ? <Opening className="size-3.5" /> : null}
    </Door>
  )
}

/**
 * Las puertas del lanzador: cuatro renglones de todos los días (la Compra primero: «es lo que más
 * usamos») y una fila chica con lo de cada tanto. Sin el diálogo alrededor, para poder mirarlas en
 * un test.
 *
 * `pending` es la clave de la que se está abriendo: esa muestra el giro y las demás se apagan,
 * así nadie toca dos veces mientras llega la hoja.
 */
export function LauncherDoors({
  base,
  pending,
  onPick,
  items = LAUNCHER_ITEMS,
}: {
  /** `/<bar>/administracion`. */
  base: string
  pending: string | null
  onPick: DoorPick
  /** Las puertas que ve quien mira (`launcherItemsFor`). Por defecto, todas. */
  items?: readonly LauncherItem[]
}) {
  const { daily, sometimes } = launcherGroups(items)
  const opening = items.find((item) => item.key === pending)
  const door = (item: LauncherItem): DoorProps => ({
    item,
    href: launcherHref(base, item.target),
    state: pending === null ? 'idle' : pending === item.key ? 'busy' : 'wait',
    onPick,
  })
  return (
    <div className="space-y-3">
      <ul className="grid gap-0.5">
        {daily.map((item) => (
          <li key={item.key}>
            <MainDoor {...door(item)} />
          </li>
        ))}
      </ul>
      {sometimes.length > 0 ? (
        <ul
          aria-label="Cada tanto"
          className="flex flex-wrap gap-1.5 border-t border-border/70 pt-3"
        >
          {sometimes.map((item) => (
            <li key={item.key}>
              <ChipDoor {...door(item)} />
            </li>
          ))}
        </ul>
      ) : null}
      <p role="status" className="sr-only">
        {opening ? `Abriendo «${opening.title}»…` : ''}
      </p>
    </div>
  )
}

/** Avisa si hay una hoja de acción abierta (`?accion=` en la URL). */
function SheetWatch({ onChange }: { onChange: (sheetOpen: boolean) => void }) {
  const sheetOpen = useSearchParams().has(ACTION_PARAM)
  useEffect(() => {
    onChange(sheetOpen)
  }, [sheetOpen, onChange])
  return null
}

/** Si lo elegido no llegó en este tiempo, las puertas vuelven a quedar libres para reintentar. */
const OPENING_LIMIT_MS = 8000
/** Lo que tarda la hoja en terminar de irse: recién ahí se le devuelve el foco al botón. */
const SHEET_LEAVE_MS = 350

/**
 * El lanzador «¿Qué querés cargar?»: la única puerta de carga de la sección. Reemplaza a los dos
 * menús «Más» (el del encabezado y el de la barra del celular, que no decían lo mismo): ocho
 * puertas que se eligen por lo que pasó, y cada una abre la hoja (`?accion=`) o la pantalla que
 * ya existía.
 *
 * Al elegir una, el lanzador NO se cierra en el acto: esa puerta queda «abriendo» y el lanzador
 * se va recién cuando la hoja (o la pantalla) llegó. Abrir una hoja es una vuelta al servidor;
 * cerrando antes, la pantalla quedaba muda uno o dos segundos y daban ganas de tocar de nuevo.
 *
 * Controlado: quien lo abre guarda el estado (`LauncherButton`, el flotante del celular). Sin
 * permiso de escritura no se dibuja nada: la contadora no ve ninguna puerta de carga.
 */
export function Launcher({
  open,
  onOpenChange,
  onSheetClosed,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** La hoja que se abrió desde acá se cerró: para devolverle el foco a quien abrió el lanzador. */
  onSheetClosed?: () => void
}) {
  const { tenantSlug, readOnly, purchasesOnly, openAction, access } = useAccounting()
  const pathname = usePathname()
  const base = `/${tenantSlug}/administracion`
  // Con «solo compras y pagos»: Compra, Compra y pago y Pago. Sin Tex (no tiene Administración ahí).
  const buyer = purchasesOnly === true
  // El encargado carga también las horas extra (14/12/2026).
  const overtime = access.overtime === 'staff' || access.overtime === 'full'
  const items = useMemo(
    () => launcherItemsFor({ purchasesOnly: buyer, overtime }),
    [buyer, overtime],
  )
  const [pending, setPending] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  /** El lanzador se cerró porque la hoja ya tomó la pantalla (y el foco). */
  const handedOff = useRef(false)
  /** Falta devolverle el foco al botón cuando esa hoja se cierre. */
  const owesFocus = useRef(false)

  // Elegir una pantalla navega: el lanzador se cierra con la navegación (`openedAt` evita
  // cerrarlo en el mismo render que lo abre).
  const openedAt = useRef(pathname)
  useEffect(() => {
    if (!open) {
      openedAt.current = pathname
      return
    }
    if (openedAt.current !== pathname) onOpenChange(false)
  }, [open, pathname, onOpenChange])

  // Elegir una hoja: se cierra cuando la hoja ya está en la URL. Nunca quedan los dos a la vez.
  useEffect(() => {
    if (!open || !sheetOpen) return
    handedOff.current = true
    owesFocus.current = true
    onOpenChange(false)
  }, [open, sheetOpen, onOpenChange])

  // La hoja que salió de acá se cerró: el foco vuelve al botón «Cargar» (la tarjeta donde
  // estaba ya no existe). Se espera a que la hoja termine de irse.
  useEffect(() => {
    if (sheetOpen || !owesFocus.current) return
    owesFocus.current = false
    window.setTimeout(() => onSheetClosed?.(), SHEET_LEAVE_MS)
  }, [sheetOpen, onSheetClosed])

  useEffect(() => {
    if (open) handedOff.current = false
    else setPending(null)
  }, [open])

  useEffect(() => {
    if (pending === null) return
    const timer = window.setTimeout(() => setPending(null), OPENING_LIMIT_MS)
    return () => window.clearTimeout(timer)
  }, [pending])

  const pick = useCallback<DoorPick>(
    (item, event) => {
      // Ya se está abriendo una: un segundo toque no hace nada (tampoco navega).
      if (pending !== null) {
        event.preventDefault()
        return
      }
      const { target } = item
      if (target.kind === 'sheet') {
        setPending(item.key)
        openAction(target.action)
        return
      }
      // Una pantalla: el link navega solo. En otra pestaña (⌘ clic), acá no cambia nada.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
      if (launcherHref(base, target) === pathname) onOpenChange(false)
      else setPending(item.key)
    },
    [pending, openAction, base, pathname, onOpenChange],
  )

  // Los números abren las cuatro principales: quien carga todos los días no suelta el teclado.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const item = items.find((i) => i.shortcut === event.key)
      if (!item) return
      const element = document.querySelector<HTMLElement>(`[data-launcher-item="${item.key}"]`)
      element?.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, items])

  if (readOnly) return null

  return (
    <>
      {/* `useSearchParams` adentro de su propio Suspense: la barra nunca espera por esto. */}
      <Suspense fallback={null}>
        <SheetWatch onChange={setSheetOpen} />
      </Suspense>
      <NavDialog
        open={open}
        onOpenChange={onOpenChange}
        title={LAUNCHER_TITLE}
        description={LAUNCHER_DESCRIPTION}
        size="md"
        onCloseAutoFocus={(event) => {
          // La hoja ya tiene el foco: no se lo saca para devolvérselo al botón.
          if (handedOff.current) event.preventDefault()
        }}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p>{LAUNCHER_DROP_HINT}</p>
            {buyer ? null : <TexLauncherLink onPick={() => onOpenChange(false)} />}
          </div>
        }
      >
        <LauncherDoors base={base} pending={pending} onPick={pick} items={items} />
      </NavDialog>
    </>
  )
}

/**
 * El botón «＋ Cargar» con su lanzador. Lo usa la barra de la sección en la compu, el flotante
 * del celular (`LauncherFab`) y lo puede usar cualquier pantalla que quiera ofrecer «cargar
 * algo» sin elegir por el usuario qué. En modo lectura no se muestra (ni deshabilitado).
 */
export function LauncherButton({
  children,
  className,
}: {
  /** Por defecto, «＋ Cargar». */
  children?: ReactNode
  className?: string
}) {
  const { readOnly } = useAccounting()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  // Al cerrarse la hoja que se abrió desde acá, el foco vuelve a este botón; solo si quedó en
  // el aire y este es el botón que se ve (hay uno en la barra y otro flotante).
  const returnFocus = useCallback(() => {
    const button = buttonRef.current
    if (!button || button.getClientRects().length === 0) return
    const focused = document.activeElement
    if (focused && focused !== document.body) return
    button.focus({ preventScroll: true })
  }, [])

  if (readOnly) return null
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={cn(
          'inline-flex h-8.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground shadow-xs transition-[background-color,transform] hover:bg-primary/90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
          'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
          className,
        )}
      >
        {children ?? (
          <>
            <Plus className="size-4" aria-hidden="true" />
            Cargar
          </>
        )}
      </button>
      <Launcher open={open} onOpenChange={setOpen} onSheetClosed={returnFocus} />
    </>
  )
}

/** Para quien prefiere contarlo: Tex lo carga. Solo si Tex está en esta pantalla. */
function TexLauncherLink({ onPick }: { onPick: () => void }) {
  const [available, setAvailable] = useState(false)
  useEffect(() => setAvailable(texAvailable()), [])
  if (!available) return null
  return (
    <button
      type="button"
      onClick={() => {
        onPick()
        openTex()
      }}
      className="min-h-8 rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      O contale a Tex qué pasó
    </button>
  )
}
