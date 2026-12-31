import { Skeleton } from '@/components/ui/skeleton'
import { SheetSkeleton } from '../../_components/planilla-skeleton'

/** La cuenta corriente mientras carga: la tarjeta de la fecha con su línea, y la planilla. */
export function AccountSkeleton() {
  return (
    <>
      <div className="grid items-end gap-x-8 gap-y-3 rounded-xl border border-border/70 bg-card px-4 py-3.5 shadow-xs md:grid-cols-[19.5rem_minmax(0,1fr)]">
        <div>
          <Skeleton className="h-7 w-60 max-w-full rounded-full" />
          <Skeleton className="mt-2 h-9 w-52 max-w-full" />
          <Skeleton className="mt-2 h-4 w-40" />
        </div>
        <Skeleton className="h-[5.5rem] w-full rounded-lg" />
      </div>
      <SheetSkeleton
        rows={9}
        columns={5}
        head={<Skeleton className="h-8 w-56 max-w-full rounded-lg" />}
      />
    </>
  )
}
