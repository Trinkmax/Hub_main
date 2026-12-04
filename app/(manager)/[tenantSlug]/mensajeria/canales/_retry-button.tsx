'use client'

import { RefreshCw } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Button } from '@/components/ui/button'

/** Vuelve a pedirle la ficha a Meta sin recargar la pantalla. */
export function RetryButton() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 gap-2 sm:h-9"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      <RefreshCw className={pending ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
      {pending ? 'Probando…' : 'Probar de nuevo'}
    </Button>
  )
}
