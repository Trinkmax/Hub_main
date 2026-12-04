import { Skeleton } from '@/components/ui/skeleton'

/** La lista mientras carga, con su forma: el que sigue arriba y los demás abajo. */
export function TutorialsSkeleton() {
  return (
    <div role="status" aria-label="Cargando los tutoriales" className="space-y-6 sm:space-y-8">
      <div className="space-y-3">
        <Skeleton className="h-8 w-36" />
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:items-center">
          <Skeleton className="aspect-video w-full rounded-2xl" />
          <div className="space-y-2.5">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-6 w-4/5" />
            <Skeleton className="h-11 w-24 rounded-lg" />
          </div>
        </div>
      </div>
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        {['a', 'b', 'c'].map((key) => (
          <div key={key} className="flex items-center gap-3.5 sm:flex-col sm:items-stretch">
            <Skeleton className="aspect-video w-36 shrink-0 rounded-lg sm:w-full" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        ))}
      </div>
    </div>
  )
}
