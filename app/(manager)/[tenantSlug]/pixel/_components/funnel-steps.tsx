import { TriangleAlert } from 'lucide-react'
import { Panel } from '@/components/administracion/kit/panel'
import { count, type FunnelStep } from '@/lib/ticketing/visit-report-view'
import { cn } from '@/lib/utils'

/**
 * «Dónde se quedan»: los cuatro pasos como una escalera, cada barra del largo de cuánta gente llegó hasta ahí. El paso donde
 * se va la mayor parte lleva su aviso y qué mirar.
 */
export function FunnelSteps({
  steps,
  worstHint,
}: {
  steps: FunnelStep[]
  worstHint: string | null
}) {
  const top = Math.max(1, steps[0]?.value ?? 0)
  return (
    <Panel
      title="Dónde se quedan"
      description="De la cartelera al pago, paso por paso: cuántos siguieron y cuántos se fueron en cada uno."
    >
      <ol className="space-y-3">
        {steps.map((step, index) => {
          const width = Math.max(step.value > 0 ? 1.5 : 0, (step.value / top) * 100)
          const last = index === steps.length - 1
          return (
            <li
              key={step.key}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-xl px-3 py-2.5 sm:grid-cols-[13rem_minmax(0,1fr)_11rem]',
                step.worst && 'bg-warning/8 ring-1 ring-warning/25',
              )}
            >
              <div className="min-w-0">
                <p className="text-sm font-medium leading-tight">{step.label}</p>
                <p className="text-xs text-muted-foreground">{step.detail}</p>
              </div>
              <p className="text-right font-serif text-2xl font-semibold leading-none tabular-nums sm:order-3 sm:text-left">
                {count(step.value)}
                {step.keptPct !== null ? (
                  <span className="ml-2 font-sans text-xs font-medium text-muted-foreground">
                    {step.keptPct} % siguió
                  </span>
                ) : null}
              </p>
              <div className="col-span-2 min-w-0 sm:order-2 sm:col-span-1">
                <div className="h-3 overflow-hidden rounded-full bg-adm-track">
                  <div
                    style={{ width: `${width}%` }}
                    className={cn('h-full rounded-full', last ? 'bg-adm-s2' : 'bg-adm-s1')}
                  />
                </div>
                {step.lost > 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                    Se fueron {count(step.lost)}
                  </p>
                ) : null}
              </div>
            </li>
          )
        })}
      </ol>
      {worstHint ? (
        <p className="mt-4 flex items-start gap-2 rounded-xl bg-secondary/50 p-3 text-sm text-pretty">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />
          <span>
            <strong className="font-medium">Acá se va la mayoría.</strong> {worstHint}
          </span>
        </p>
      ) : null}
    </Panel>
  )
}
