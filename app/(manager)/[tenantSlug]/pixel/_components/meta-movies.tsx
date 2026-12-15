import { ArrowUpRight, Check, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Panel } from '@/components/administracion/kit/panel'
import { CopyButton } from '@/components/ui/copy-button'
import { formatCentsShort } from '@/lib/money/format'
import { type MetaMovieRow, type MetaMoviesView, metaLine } from '@/lib/ticketing/meta-movies-view'
import { count } from '@/lib/ticketing/visit-report-view'
import { cn } from '@/lib/utils'
import { PosterThumb } from '../../entradas/_components/poster-thumb'
import { TestPurchaseButton } from './test-purchase'

const EVENTS_MANAGER_URL = 'https://business.facebook.com/events_manager2'

export type MetaServer = 'off' | 'on' | 'error'

/** Lo que va a decir la compra de prueba: el mínimo de personas de la película a su precio. */
export type TestValue = { people: number; priceCents: number }

/**
 * «Cada película, su conversión» (Marketing › Píxel): para que una campaña busque las compras de una sola película (pedido de
 * Nacho Badra, 14/12/2026). Cada compra le llega a Meta como «Compra» con la dirección de su película; acá está esa dirección
 * para la regla de la conversión, cuántas compras del período le llegaron y «Probar».
 */
export function MetaMovies({
  tenantSlug,
  view,
  testValues,
  periodWords,
  server,
}: {
  tenantSlug: string
  view: MetaMoviesView & { truncated: boolean }
  testValues: Record<string, TestValue>
  periodWords: string
  server: MetaServer
}) {
  return (
    <Panel
      id="conversiones"
      title="Cada película, su conversión"
      description={
        server === 'off' ? (
          <>
            Cada compra le llega a Meta como «Compra», con la dirección de su película. Para eso
            falta el token: conectalo arriba y después armá acá la conversión de cada una.
          </>
        ) : (
          <>
            Cada compra le llega a Meta como «Compra» apenas se aprueba el pago, con la dirección de
            su película. Para que una campaña busque las de una sola, armá su conversión con esa
            dirección (se puede antes de la primera venta).
          </>
        )
      }
    >
      <ol className="grid gap-2 rounded-xl bg-secondary/50 p-3 text-sm sm:grid-cols-2 sm:p-4 xl:grid-cols-4">
        <Step n={1}>
          En el{' '}
          <a
            href={EVENTS_MANAGER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2"
          >
            Administrador de eventos
            <ArrowUpRight className="size-3" aria-hidden />
          </a>
          , «Conversiones personalizadas» › «Crear».
        </Step>
        <Step n={2}>Origen: el píxel. Evento: «Compra».</Step>
        <Step n={3}>
          Regla: «URL» «contiene» y pegá la dirección de la película (copiala acá abajo).
        </Step>
        <Step n={4}>
          Ponele un nombre («Compra Ratatouille») y elegila como evento de conversión de la campaña.
        </Step>
      </ol>

      {/* En la compu, una grilla: las direcciones quedan en columna, una debajo de la otra, para copiarlas de corrido. */}
      <ul className="mt-1 divide-y divide-border/60 md:grid md:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:gap-x-4">
        <li
          aria-hidden
          className="hidden pt-3 pb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground md:col-span-full md:grid md:grid-cols-subgrid"
        >
          <span className="col-start-2">Película</span>
          <span className="col-start-3">URL contiene</span>
        </li>
        {view.rows.map((row) => (
          <Movie
            key={row.id}
            row={row}
            tenantSlug={tenantSlug}
            server={server}
            testValue={testValues[row.slug]}
            periodWords={periodWords}
          />
        ))}
      </ul>

      {view.truncated ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Hay más compras de las que entran acá: elegí un período más corto para verlas todas.
        </p>
      ) : null}
    </Panel>
  )
}

function Movie({
  row,
  tenantSlug,
  server,
  testValue,
  periodWords,
}: {
  row: MetaMovieRow
  tenantSlug: string
  server: MetaServer
  testValue: TestValue | undefined
  periodWords: string
}) {
  const line = metaLine(row, server)
  const Icon = line?.tone === 'ok' ? Check : line?.tone === 'warn' ? TriangleAlert : null
  const people = testValue?.people ?? 1
  const valueLabel = testValue
    ? `${people} ${people === 1 ? 'entrada' : 'entradas'}, ${formatCentsShort(testValue.priceCents * people)}`
    : 'una entrada'
  return (
    // En la compu, una fila: el afiche, la película con lo que le llegó a Meta, la dirección y «Probar». En el celular, la
    // dirección va abajo, a lo ancho.
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-3 md:col-span-full md:grid-cols-subgrid">
      <PosterThumb
        url={row.posterUrl}
        color={row.accent}
        sizes="40px"
        className="row-span-2 w-10 self-start md:row-span-1 md:self-center"
      />
      <div className="col-start-2 row-start-1 min-w-0">
        <p className="line-clamp-2 font-medium leading-snug md:line-clamp-1">{row.title}</p>
        <p className="mt-0.5 flex items-start gap-1.5 text-xs text-muted-foreground tabular-nums">
          {Icon ? (
            <Icon
              aria-hidden
              className={cn(
                'mt-px size-3.5 shrink-0',
                line?.tone === 'ok' ? 'text-success' : 'text-warning-text',
              )}
            />
          ) : null}
          <span className="text-pretty">
            {row.orders > 0 ? (
              <>
                <strong className="font-semibold text-foreground">
                  {count(row.orders)} {row.orders === 1 ? 'compra' : 'compras'}
                </strong>{' '}
                {periodWords === 'hoy' ? 'hoy' : `en ${periodWords}`}
                {line ? ` · ${line.text}` : null}
              </>
            ) : (
              line?.text
            )}
          </span>
        </p>
      </div>
      <Rule
        value={row.rule}
        title={row.title}
        className="col-span-2 col-start-2 row-start-2 md:col-span-1 md:col-start-3 md:row-start-1"
      />
      {server === 'off' ? null : (
        <div className="col-start-3 row-start-1 md:col-start-4">
          <TestPurchaseButton
            tenantSlug={tenantSlug}
            slug={row.slug}
            title={row.title}
            valueLabel={valueLabel}
          />
        </div>
      )}
      {row.clashes.length > 0 ? (
        // «Contiene» es por pedazo de texto: si otra película empieza igual, su compra también entraría en esta conversión.
        <p className="col-span-2 col-start-2 flex items-start gap-1.5 text-xs text-warning-text md:col-span-3">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          <span className="text-pretty">
            También agarra {row.clashes.map((clash) => `«${clash.title}»`).join(' y ')}: sumale a la
            regla «URL no contiene»{' '}
            {row.clashes.map((clash, index) => (
              <span key={clash.rule}>
                {index > 0 ? ' y ' : null}
                <code className="font-mono">{clash.rule}</code>
              </span>
            ))}
            .
          </span>
        </p>
      ) : null}
    </li>
  )
}

/**
 * La regla de la conversión, lista para copiar. En la compu va en su columna (el encabezado dice «URL contiene»); en el
 * celular, entera aunque ocupe dos renglones: lo que distingue a cada película es el final, que es lo que se cortaría.
 */
function Rule({ value, title, className }: { value: string; title: string; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      <span className="sr-only">URL contiene</span>
      <code className="min-w-0 rounded-md border border-border/70 bg-background px-2 py-1 font-mono text-xs leading-relaxed break-words md:max-w-[24rem] md:truncate">
        {breakable(value)}
      </code>
      <CopyButton
        value={value}
        iconOnly
        variant="ghost"
        label={`Copiar la dirección de ${title}`}
        copiedLabel="Copiada"
        className="size-11 shrink-0 sm:size-8"
      />
    </div>
  )
}

/** La dirección con lugares donde partir el renglón: después de cada barra y cada guion. */
function breakable(path: string): ReactNode[] {
  return path.split(/(?<=[/-])/).map((part, index, parts) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: los pedazos de una misma dirección, siempre en el mismo orden
    <span key={index}>
      {part}
      {index < parts.length - 1 ? <wbr /> : null}
    </span>
  ))
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-muted-foreground text-pretty">
      <span
        aria-hidden
        className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-background text-[11px] font-semibold tabular-nums text-foreground shadow-xs"
      >
        {n}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  )
}
