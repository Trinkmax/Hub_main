import { PageShell } from '@/components/ui/page-shell'
import { Skeleton } from '@/components/ui/skeleton'

export default function PreciosLoading() {
  return (
    <PageShell className="space-y-4 py-4 sm:py-5" aria-busy="true">
      <div className="flex gap-2">
        <Skeleton className="h-9 w-72 rounded-lg" />
        <Skeleton className="h-9 w-24 rounded-full" />
        <Skeleton className="h-9 w-24 rounded-full" />
      </div>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-72 rounded-2xl" />
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-56 rounded-2xl" />
    </PageShell>
  )
}
