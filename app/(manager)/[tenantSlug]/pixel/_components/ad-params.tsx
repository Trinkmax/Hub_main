import { Megaphone } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import { count } from '@/lib/ticketing/visit-report-view'
import { AD_URL_PARAMS } from '@/lib/ticketing/visit-source'

/**
 * Lo que hay que pegar en cada anuncio para que se separe de lo demás. Meta le pone `fbclid` a todo link que sale de
 * Instagram o Facebook, sea anuncio o publicación: sin estos parámetros, «Instagram y Facebook» mezcla las dos cosas.
 *
 * Mientras no llegó nadie con los parámetros, va abierto y dice cuántas visitas están mezcladas; después, plegado.
 */
export function AdParams({ tagged, metaUntagged }: { tagged: boolean; metaUntagged: number }) {
  const body = (
    <div className="mt-3 space-y-3 text-sm">
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground text-pretty">
        <li>En el Administrador de anuncios, abrí cada anuncio y bajá hasta «Seguimiento».</li>
        <li>En «Parámetros de URL», pegá esto (Meta completa la campaña y el anuncio solo):</li>
      </ol>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="min-w-0 flex-1 break-all rounded-lg border border-border/70 bg-background px-3 py-2 font-mono text-xs leading-relaxed">
          {AD_URL_PARAMS}
        </code>
        <CopyButton value={AD_URL_PARAMS} className="h-11 shrink-0 sm:h-9" />
      </div>
      <p className="text-xs text-muted-foreground text-pretty">
        Desde ahí, cada visita de un anuncio aparece en «Anuncios de Meta» con el nombre de su
        campaña y de su anuncio, y se ve cuál vende.
      </p>
    </div>
  )

  if (tagged) {
    return (
      <details className="group mt-4 rounded-xl bg-secondary/50 p-3 sm:p-4">
        <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <Megaphone aria-hidden className="size-4 text-muted-foreground" />
          Los parámetros para un anuncio nuevo
        </summary>
        {body}
      </details>
    )
  }
  return (
    <section
      aria-label="Separar los anuncios"
      className="mt-4 rounded-xl border border-dashed border-border bg-secondary/40 p-3 sm:p-4"
    >
      <p className="flex items-start gap-2 font-medium text-pretty">
        <Megaphone aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span>
          ¿Cuánto traen los anuncios?
          {metaUntagged > 0 ? (
            <span className="font-normal text-muted-foreground">
              {' '}
              Las {count(metaUntagged)} visitas de «Instagram y Facebook» mezclan anuncios y
              publicaciones.
            </span>
          ) : null}
        </span>
      </p>
      {body}
    </section>
  )
}
