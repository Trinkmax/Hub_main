import { PageHeader } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'

export default function Loading() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Equipo"
        title="Roles"
        description={<Skeleton className="h-4 w-80 max-w-full" />}
      />
      <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((key) => (
          <Skeleton key={key} className="h-64 rounded-2xl" />
        ))}
      </div>
    </div>
  )
}
