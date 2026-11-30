'use client'

import { LoaderCircle, Search, X } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useId, useRef, useState, useTransition } from 'react'
import { Input } from '@/components/ui/input'
import { SALES_SEARCH_MAX, type SalesView, salesHref } from '@/lib/ticketing/sales-triage'
import { cn } from '@/lib/utils'

/** Cuánto se espera después de la última tecla para buscar. */
const SEARCH_DELAY_MS = 350

/**
 * Arriba de Ventas online: el buscador por nombre o WhatsApp y «Todas | Por confirmar». Pedido de
 * Nacho Badra (video del 27/11/2026): «un filtro acá que diga […] todos los que están por
 * confirmar» y «un buscador acá en esta parte de los nombres» para ver de una vez los intentos de
 * una persona («el miércoles 25 intentó pagar, no pudo; ayer tampoco y hoy sí pagó»).
 *
 * Busca MIENTRAS se escribe (350 ms después de la última tecla, al toque con Enter), como Compras.
 * Lo que se busca vive en la URL (`?q=`): buscar saca la semana (`?hasta=`) porque busca en todos
 * los días, y deja lo que se mira (`?ver=`).
 */
export function SalesToolbar({
  tenantSlug,
  view,
  q,
  toConfirm,
  showFilter,
}: {
  tenantSlug: string
  view: SalesView
  q: string | null
  /** Cuántas hay por confirmar (de todos los días): el número del filtro. */
  toConfirm: number
  /** El bar tiene alias para transferir: hay transferencias que confirmar. */
  showFilter: boolean
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <SalesSearch className="w-full sm:w-72 md:w-64 lg:w-72" />
      {showFilter ? (
        <nav
          aria-label="Qué compras ver"
          className="flex shrink-0 items-center gap-1 rounded-lg bg-muted/60 p-0.5"
        >
          <FilterLink href={salesHref(tenantSlug, { q })} active={view === 'all'}>
            Todas
          </FilterLink>
          <FilterLink
            href={salesHref(tenantSlug, { view: 'to_confirm', q })}
            active={view === 'to_confirm'}
          >
            Por confirmar
            {toConfirm > 0 ? (
              <span
                className={cn(
                  'ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums leading-5',
                  view === 'to_confirm'
                    ? 'bg-warning text-warning-foreground'
                    : 'bg-warning/20 text-warning-text',
                )}
              >
                {toConfirm}
                <span className="sr-only">{toConfirm === 1 ? ' compra' : ' compras'}</span>
              </span>
            ) : null}
          </FilterLink>
        </nav>
      ) : null}
    </div>
  )
}

function FilterLink({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'inline-flex min-h-10 flex-1 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors sm:flex-none md:min-h-8',
        active
          ? 'bg-background text-foreground shadow-xs'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </Link>
  )
}

/**
 * Un campo controlado propio (no se vuelve a montar con cada búsqueda, así no pierde el foco a
 * mitad de palabra). Si la URL cambia por otro lado (un link, «atrás»), el campo la sigue.
 */
function SalesSearch({ className }: { className?: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const id = useId()
  const urlQuery = searchParams.get('q') ?? ''
  const [value, setValue] = useState(urlQuery)
  const [pending, start] = useTransition()
  /** Lo último que se mandó a la URL: para no buscar dos veces lo mismo. */
  const sent = useRef(urlQuery)

  const apply = (raw: string) => {
    const next = raw.replace(/\s+/g, ' ').trim()
    if (next === sent.current) return
    sent.current = next
    const params = new URLSearchParams(searchParams.toString())
    if (next) params.set('q', next)
    else params.delete('q')
    // Busca en todos los días: la semana que se estaba mirando no corre.
    params.delete('hasta')
    const query = params.toString()
    start(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }))
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: busca solo cuando cambia lo escrito
  useEffect(() => {
    const timer = window.setTimeout(() => apply(value), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [value])

  // La URL cambió por otro lado: el campo muestra lo que se está viendo. Con una búsqueda en vuelo
  // no se pisa lo que la persona sigue escribiendo.
  useEffect(() => {
    if (pending || urlQuery === sent.current) return
    sent.current = urlQuery
    setValue(urlQuery)
  }, [urlQuery, pending])

  return (
    <search className={cn('relative min-w-0', className)}>
      <label htmlFor={id} className="sr-only">
        Buscar compras por nombre o WhatsApp
      </label>
      {pending ? (
        <LoaderCircle
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground motion-reduce:animate-none"
        />
      ) : (
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
      )}
      <Input
        id={id}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        maxLength={SALES_SEARCH_MAX}
        value={value}
        placeholder="Buscar por nombre o WhatsApp"
        aria-busy={pending}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            apply(value)
          }
          if (event.key === 'Escape' && value !== '') {
            event.preventDefault()
            setValue('')
            apply('')
          }
        }}
        className="h-10 rounded-lg pr-10 pl-8 text-base md:h-8 md:pr-8 md:text-[13px] [&::-webkit-search-cancel-button]:hidden"
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label="Borrar la búsqueda"
          onClick={() => {
            setValue('')
            apply('')
            document.getElementById(id)?.focus()
          }}
          className="absolute top-1/2 right-0 flex size-10 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </search>
  )
}
