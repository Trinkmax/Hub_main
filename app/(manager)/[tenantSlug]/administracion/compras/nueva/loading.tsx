import { SimplePage } from '@/components/administracion/planilla'
import { Skeleton } from '@/components/ui/skeleton'

const CHIPS = ['w-24', 'w-20', 'w-20', 'w-20', 'w-24'] as const

/** La forma de la carga mientras llega: a quién y cuánto, si se pagó, qué papel dieron y la foto al costado. */
export default function CargarCompraLoading() {
  return (
    <SimplePage className="pb-6 md:pb-6">
      <span className="sr-only" role="status">
        Cargando la compra…
      </span>
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="hidden h-10 w-56 rounded-full sm:block" />
      </div>
      <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1fr)_264px] lg:items-start">
        <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-xs">
          <div className="grid gap-4 p-4 sm:px-5">
            <div className="grid gap-x-6 gap-y-4 md:grid-cols-[minmax(0,1fr)_14.5rem]">
              {['quien', 'cuanto'].map((key) => (
                <div key={key} className="grid gap-2">
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ))}
            </div>
            {['pagada', 'papel'].map((key) => (
              <div key={key} className="grid gap-2 border-t border-border/60 pt-3.5">
                <Skeleton className="h-5 w-36" />
                <div className="flex flex-wrap gap-1.5">
                  {CHIPS.map((width, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: una lista fija que no cambia de orden
                    <Skeleton key={index} className={`h-9 rounded-full ${width}`} />
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-end border-t border-border/70 bg-secondary/40 px-3 py-2">
            <Skeleton className="h-9 w-36" />
          </div>
        </div>
        <Skeleton className="order-first h-44 w-full rounded-xl lg:order-none lg:h-64" />
      </div>
    </SimplePage>
  )
}
