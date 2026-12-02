'use client'

import { Check, Eye, Loader2, Undo2 } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { createContext, useContext, useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import { VIEW_AS_CHOICES } from '@/lib/tenant/view-as'
import { setViewAs } from '@/lib/tenant/view-as-actions'
import { cn } from '@/lib/utils'

/**
 * «Ver como» en el shell (lib/tenant/view-as.ts). Los layouts del panel y del salón ponen el
 * estado en este contexto; el menú de usuario y la hoja «Tu cuenta» del salón lo leen. Así las
 * pantallas del punto de venta, que arman su propia barra con la misma hoja, lo traen sin
 * cambios.
 */
export type ViewAsState = {
  slug: string
  /** El rol que se está mirando, o null (es el dueño de siempre). */
  viewAs: { key: string; name: string } | null
  /**
   * Tiene la lista de roles en el menú: los superadmins, que graban los tutoriales (a ellos el panel se les ve igual que a
   * esa persona, sin la píldora de «Volver»). Un dueño entra desde Equipo › Roles y vuelve con la píldora o desde su menú.
   */
  canPick: boolean
}

const ViewAsContext = createContext<ViewAsState | null>(null)

/** `value` en null: esta persona no puede usar «Ver como» y no se muestra nada. */
export function ViewAsProvider({
  value,
  children,
}: {
  value: ViewAsState | null
  children: React.ReactNode
}) {
  return (
    <ViewAsContext value={value}>
      {children}
      <ViewAsPill />
    </ViewAsContext>
  )
}

export function useViewAs(): ViewAsState | null {
  return useContext(ViewAsContext)
}

/** Cambia de rol: uno de fábrica, uno del bar (su id) u `owner` para volver. Si sale bien, la action redirige; si no, avisa. */
export function useSwitchViewAs(slug: string) {
  const [pending, startTransition] = useTransition()
  const switchTo = (target: string) =>
    startTransition(async () => {
      const result = await setViewAs(slug, target)
      if (result && !result.ok) toast.error(result.error)
    })
  return { pending, switchTo }
}

/**
 * El punto en el avatar mientras se mira otro rol. Chico a propósito: el panel tiene que verse
 * como lo ve esa persona (es para grabar tutoriales), pero vos tenés que poder darte cuenta.
 */
export function ViewAsDot({ className }: { className?: string }) {
  const state = useViewAs()
  if (!state?.viewAs) return null
  return (
    <>
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-primary ring-2 ring-background',
          className,
        )}
      />
      <span className="sr-only">Estás viendo el panel como {state.viewAs.name}</span>
    </>
  )
}

/**
 * Para el dueño que entró a probar un rol: dónde está parado y cómo se vuelve, sin tener que saber que está en el menú.
 * Flota abajo, en el medio, arriba de la barra del celular (en el mapa del salón, arriba de todo). Al superadmin no se le muestra (graba tutoriales).
 */
function ViewAsPill() {
  const state = useViewAs()
  const { pending, switchTo } = useSwitchViewAs(state?.slug ?? '')
  // Abajo del mapa están sus botones: ahí va arriba.
  const onMap = usePathname().endsWith('/salon/mapa')
  if (!state?.viewAs || state.canPick) return null
  return (
    <div
      className={cn(
        'pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4 print:hidden',
        onMap
          ? 'top-[calc(env(safe-area-inset-top)+6.25rem)] sm:top-[calc(env(safe-area-inset-top)+4.25rem)]'
          : 'bottom-[calc(max(var(--dock-space,0px),var(--salon-tabbar-h,0px))+1rem)]',
      )}
    >
      <div
        role="status"
        className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full bg-foreground py-1.5 pr-1.5 pl-4 text-background text-sm shadow-lg"
      >
        <Eye className="size-4 shrink-0 opacity-70" aria-hidden />
        <span className="min-w-0 truncate">
          Así lo ve: <span className="font-semibold">{state.viewAs.name}</span>
        </span>
        <button
          type="button"
          disabled={pending}
          onClick={() => switchTo('owner')}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-background px-3.5 font-semibold text-foreground transition-transform active:scale-[0.98] disabled:opacity-60"
        >
          {pending ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Undo2 className="size-3.5" aria-hidden />
          )}
          Volver
        </button>
      </div>
    </div>
  )
}

/** Las opciones de la lista: los roles de siempre y, si se está mirando uno propio del bar, ese también. */
export function viewAsOptions(
  state: ViewAsState,
): ReadonlyArray<{ key: string; label: string; lands: string }> {
  const list = VIEW_AS_CHOICES.map(({ role, lands }) => ({
    key: role as string,
    label: role === 'owner' ? 'Dueño (vos)' : ROLE_LABELS[role],
    lands,
  }))
  const current = state.viewAs
  if (!current || list.some((option) => option.key === current.key)) return list
  return [...list, { key: current.key, label: current.name, lands: 'Rol del bar' }]
}

/**
 * Los roles en la hoja «Tu cuenta» del salón: botones grandes, uno por rol, para el pulgar.
 * El activo queda marcado (aria-pressed). Cuando termina el cambio (o falla) avisa con
 * `onSettled`, para que la hoja se cierre: si el rol nuevo también vive en el salón, la hoja no
 * se desmonta sola.
 */
export function ViewAsSheetSection({ onSettled }: { onSettled?: () => void }) {
  const state = useViewAs()
  const { pending, switchTo } = useSwitchViewAs(state?.slug ?? '')
  const [target, setTarget] = useState<string | null>(null)
  const wasPending = useRef(false)

  useEffect(() => {
    if (wasPending.current && !pending) {
      setTarget(null)
      onSettled?.()
    }
    wasPending.current = pending
  }, [pending, onSettled])

  if (!state) return null
  const current = state.viewAs?.key ?? 'owner'
  const go = (key: string) => {
    if (key === current) return
    setTarget(key)
    switchTo(key)
  }

  return (
    <section aria-labelledby="view-as-title" className="px-4 pb-3">
      <h3
        id="view-as-title"
        className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <Eye className="size-3.5" aria-hidden />
        Ver como
      </h3>
      {state.canPick ? (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {viewAsOptions(state).map(({ key, label, lands }) => {
            const active = key === current
            const going = pending && target === key
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                aria-busy={going || undefined}
                disabled={pending}
                onClick={() => go(key)}
                className={cn(
                  'flex min-h-12 min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-left transition-[transform,background-color,border-color] active:scale-[0.98] disabled:opacity-60',
                  active
                    ? 'border-primary/50 bg-primary/10'
                    : 'border-border/70 bg-card hover:bg-muted/60',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{label}</span>
                  <span className="block truncate text-xs text-muted-foreground">{lands}</span>
                </span>
                {going ? (
                  <Loader2
                    className="size-4 shrink-0 animate-spin text-muted-foreground"
                    aria-hidden
                  />
                ) : active ? (
                  <Check className="size-4 shrink-0 text-primary" aria-hidden />
                ) : null}
              </button>
            )
          })}
        </div>
      ) : (
        <button
          type="button"
          disabled={pending}
          onClick={() => go('owner')}
          className="mt-2 flex min-h-12 w-full items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2 text-left transition-[transform,background-color] hover:bg-muted/60 active:scale-[0.98] disabled:opacity-60"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">Volver a Dueño</span>
            <span className="block truncate text-xs text-muted-foreground">
              Estás viendo lo que ve {state.viewAs?.name}
            </span>
          </span>
          {pending ? (
            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          ) : (
            <Undo2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
        </button>
      )}
    </section>
  )
}
