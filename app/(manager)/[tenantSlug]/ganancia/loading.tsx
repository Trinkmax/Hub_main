import { AdmPage } from '@/components/administracion/kit/adm-page'
import { Skeleton } from '@/components/ui/skeleton'

export default function GananciaLoading() {
  return (
    <AdmPage width="default">
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-9 w-72 rounded-lg" />
        <div className="flex gap-2 sm:ms-auto">
          <Skeleton className="h-9 w-16 rounded-full" />
          <Skeleton className="h-9 w-16 rounded-full" />
          <Skeleton className="h-9 w-20 rounded-full" />
          <Skeleton className="h-9 w-24 rounded-full" />
        </div>
      </div>
      <Skeleton className="h-52 rounded-2xl" />
      <Skeleton className="h-96 rounded-2xl" />
    </AdmPage>
  )
}
