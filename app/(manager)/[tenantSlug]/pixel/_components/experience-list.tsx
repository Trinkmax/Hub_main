import { Panel } from '@/components/administracion/kit/panel'
import { formatCentsShort } from '@/lib/money'
import { count, type ExperienceRow } from '@/lib/ticketing/visit-report-view'
import { PosterThumb } from '../../entradas/_components/poster-thumb'

const SHOWN = 8

/**
 * «Qué miran»: cada película o evento con su propia escalera (la abrieron, empezaron a comprar, compraron). Sirve para ver
 * cuál atrae y no vende, o cuál vende sola.
 */
export function ExperienceList({ rows }: { rows: ExperienceRow[] }) {
  if (rows.length === 0) return null
  const top = Math.max(1, ...rows.map((row) => row.content))
  const shown = rows.slice(0, SHOWN)
  const rest = rows.slice(SHOWN)
  return (
    <Panel
      title="Qué miran"
      description="Cada película o evento: cuántos lo abrieron, cuántos empezaron a comprar y cuántos compraron."
    >
      <ul className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        {shown.map((row) => (
          <Item key={row.id} row={row} top={top} />
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="group mt-4">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            Ver {rest.length === 1 ? 'una más' : `${rest.length} más`}
          </summary>
          <ul className="mt-3 grid gap-x-8 gap-y-4 md:grid-cols-2">
            {rest.map((row) => (
              <Item key={row.id} row={row} top={top} />
            ))}
          </ul>
        </details>
      ) : null}
    </Panel>
  )
}

function Item({ row, top }: { row: ExperienceRow; top: number }) {
  const bar = (value: number) => `${Math.max(value > 0 ? 2 : 0, (value / top) * 100)}%`
  return (
    <li className="flex min-w-0 gap-3">
      <PosterThumb url={row.posterUrl} color={row.accent} sizes="48px" className="w-12" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{row.title}</p>
        <p className="text-xs tabular-nums text-muted-foreground">
          {row.orders > 0 ? (
            <>
              <strong className="font-semibold text-foreground">
                {count(row.orders)} {row.orders === 1 ? 'compra' : 'compras'}
              </strong>
              {' · '}
              {count(row.tickets)} {row.tickets === 1 ? 'entrada' : 'entradas'} ·{' '}
              {formatCentsShort(row.valueCents)}
            </>
          ) : (
            'Todavía sin compras'
          )}
        </p>
        <div className="mt-2 space-y-1" aria-hidden>
          <Bar width={bar(row.content)} tone="bg-adm-s1/45" />
          <Bar width={bar(row.checkout)} tone="bg-adm-s1" />
          <Bar width={bar(row.orders)} tone="bg-adm-s2" />
        </div>
        <p className="mt-1.5 text-xs tabular-nums text-muted-foreground">
          {count(row.content)} la abrieron · {count(row.checkout)} empezaron a comprar
          {row.per100 && row.orders > 0 ? ` · ${row.per100} de cada 100 la compraron` : ''}
        </p>
      </div>
    </li>
  )
}

function Bar({ width, tone }: { width: string; tone: string }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-adm-track">
      <div style={{ width }} className={`h-full rounded-full ${tone}`} />
    </div>
  )
}
