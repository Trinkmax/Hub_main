import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { Skeleton } from '@/components/ui/skeleton'

/** La misma forma que la pantalla: el período, la pizarra con el mosaico y los paneles de abajo. */
export default function Loading() {
  return (
    <AdmPage width="comfortable">
      <AdmHeader
        title="Píxel de Meta"
        description={<Skeleton className="h-4 w-[28rem] max-w-full" />}
      />
      <div className="flex gap-1.5">
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-9 w-20 rounded-full" />
        ))}
      </div>
      <Skeleton className="h-80 w-full rounded-3xl" />
      <Skeleton className="h-64 w-full rounded-2xl" />
      <Skeleton className="h-56 w-full rounded-2xl" />
    </AdmPage>
  )
}
