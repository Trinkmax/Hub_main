import { ChevronRight } from 'lucide-react'
import { Panel } from '@/components/administracion/kit/panel'
import { formatCentsShort } from '@/lib/money'
import { type ChannelRow, count } from '@/lib/ticketing/visit-report-view'
import { AdParams } from './ad-params'

/**
 * «De dónde vienen»: cada origen con sus visitas (la barra es su parte del total), sus compras y cuántos de cada 100
 * compran. Tocando uno se abren sus campañas y anuncios, o las páginas que mandaron gente.
 */
export function ChannelList({
  rows,
  adsTagged,
  metaUntagged,
}: {
  rows: ChannelRow[]
  adsTagged: boolean
  metaUntagged: number
}) {
  const best = bestChannel(rows)
  return (
    <Panel
      title="De dónde vienen"
      description={
        best
          ? `Los que llegan por «${best.label}» son los que más compran: ${best.per100} de cada 100.`
          : 'Cada origen, con sus visitas y lo que compraron.'
      }
    >
      <ul className="divide-y divide-border/60">
        {rows.map((row) => (
          <li key={row.channel}>
            {row.details.length > 0 ? (
              <details className="group/row">
                <summary className="cursor-pointer list-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  <RowBody row={row} expandable />
                </summary>
                <ul className="mb-3 ml-1 space-y-1.5 border-l-2 border-border/70 pl-4 sm:ml-3">
                  {row.details.map((detail) => (
                    <li
                      key={detail.key}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 text-sm"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{detail.label}</span>
                        {detail.sublabel ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {detail.sublabel}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-right text-xs tabular-nums text-muted-foreground">
                        {count(detail.visits)} {detail.visits === 1 ? 'visita' : 'visitas'}
                        {detail.orders > 0 ? (
                          <>
                            {' · '}
                            <strong className="font-semibold text-foreground">
                              {count(detail.orders)} {detail.orders === 1 ? 'compra' : 'compras'}
                            </strong>{' '}
                            · {formatCentsShort(detail.valueCents)}
                          </>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <RowBody row={row} />
            )}
          </li>
        ))}
      </ul>
      <AdParams tagged={adsTagged} metaUntagged={metaUntagged} />
    </Panel>
  )
}

function RowBody({ row, expandable = false }: { row: ChannelRow; expandable?: boolean }) {
  return (
    // En el celular, uno abajo del otro (nombre, barra, compras); desde md, en tres columnas.
    <div className="grid grid-cols-1 gap-y-2 py-3 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_13rem] md:items-center md:gap-x-5">
      <div className="min-w-0">
        <p className="flex items-center gap-1 text-sm font-medium">
          {expandable ? (
            <ChevronRight
              aria-hidden
              className="-ml-1 size-4 shrink-0 text-muted-foreground transition-transform group-open/row:rotate-90 motion-reduce:transition-none"
            />
          ) : null}
          {row.label}
        </p>
        <p className="text-xs text-muted-foreground text-pretty">{row.hint}</p>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-adm-track">
          <div
            style={{ width: `${Math.max(row.visits > 0 ? 1.5 : 0, row.share * 100)}%` }}
            className="h-full rounded-full bg-adm-s1"
          />
        </div>
        {/* Ancho fijo: así todas las barras miden lo mismo y se pueden comparar. */}
        <span className="w-36 shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
          {count(row.visits)} {row.visits === 1 ? 'visita' : 'visitas'}
          {row.sharePct ? ` · ${row.sharePct} %` : ''}
        </span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 tabular-nums md:block md:whitespace-nowrap md:text-right">
        <p className="text-sm">
          <strong className="font-semibold">{count(row.orders)}</strong>{' '}
          {row.orders === 1 ? 'compra' : 'compras'}
        </p>
        {row.orders > 0 ? (
          <p className="text-xs text-muted-foreground">
            {row.per100 ? `${row.per100} de cada 100 · ` : ''}
            {formatCentsShort(row.valueCents)}
          </p>
        ) : null}
      </div>
    </div>
  )
}

/** El origen que mejor convierte, si hay con qué comparar (dos o más con gente suficiente). */
function bestChannel(rows: ChannelRow[]): ChannelRow | null {
  const eligible = rows.filter((row) => row.visits >= 20 && row.orders >= 2)
  if (eligible.length < 2) return null
  return eligible.reduce((best, row) =>
    row.orders / row.visits > best.orders / best.visits ? row : best,
  )
}
