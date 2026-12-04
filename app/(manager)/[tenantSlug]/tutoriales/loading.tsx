import { TutorialsSkeleton } from '@/components/tutorials/tutorials-skeleton'
import { PageShell } from '@/components/ui/page-shell'
import { Skeleton } from '@/components/ui/skeleton'

export default function Loading() {
  return (
    <PageShell width="comfortable" className="py-5 sm:py-6">
      <div className="space-y-2">
        <Skeleton className="h-10 w-44" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <TutorialsSkeleton />
    </PageShell>
  )
}
