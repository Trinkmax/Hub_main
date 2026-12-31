import { formatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { NoAmount } from '../../_components/planilla-bits'

/**
 * Un importe de la cuenta: sin «$» (lo dice el título) y con los centavos más chicos, para que en una columna de números
 * se lean primero los pesos. En cero, una raya.
 */
export function AccountMoney({ cents, className }: { cents: number; className?: string }) {
  if (cents === 0) return <NoAmount />
  const text = formatCents(cents, { currency: false })
  const cut = text.lastIndexOf(',')
  return (
    <span className={cn('whitespace-nowrap tabular-nums', className)}>
      {text.slice(0, cut)}
      <span className="text-[0.82em] opacity-60">{text.slice(cut)}</span>
    </span>
  )
}
