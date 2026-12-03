import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { Skeleton } from '@/components/ui/skeleton'

export default function PromosLoading() {
  return (
    <AdmPage width="comfortable">
      <AdmHeader title="Promos" description="A cuánto, con qué se paga y cuándo corre." />
      <div className="space-y-3">
        {['a', 'b', 'c'].map((key) => (
          <Skeleton key={key} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
    </AdmPage>
  )
}
