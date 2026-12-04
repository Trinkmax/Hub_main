'use client'

import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'

/** Si no se pudieron leer, esto en vez de la pantalla de error de Next: qué pasó y cómo probar de nuevo. */
export default function TutorialesError({ reset }: { error: Error; reset: () => void }) {
  return (
    <PageShell width="comfortable">
      <div className="flex flex-col items-start gap-3">
        <h1 className="font-serif text-2xl font-semibold tracking-tight">Tutoriales</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          No pudimos mostrar los videos. Puede ser la conexión: probá de nuevo en un momento.
        </p>
        <Button onClick={reset} className="h-11 sm:h-9">
          <RotateCcw className="size-4" aria-hidden />
          Reintentar
        </Button>
      </div>
    </PageShell>
  )
}
