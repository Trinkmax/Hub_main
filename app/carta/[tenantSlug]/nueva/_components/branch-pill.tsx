import { ArrowLeftRight } from 'lucide-react'
import Link from 'next/link'
import type { CartaBranchView } from '@/lib/menu/carta-branch'
import { cn } from '@/lib/utils'

/** La sucursal que se está mirando, en su color. Tocarla vuelve al selector para cambiarla. */
export function BranchPill({
  branch,
  className,
}: {
  branch: CartaBranchView
  className?: string
}): React.JSX.Element {
  return (
    <Link
      href={branch.pickerHref}
      aria-label={`Estás en ${branch.name}. Cambiar de sucursal`}
      className={cn(
        'carta-press carta-focus inline-flex h-11 min-w-0 shrink-0 items-center gap-2 rounded-full bg-card pl-3.5 pr-3 text-[0.9375rem] font-semibold tracking-[-0.01em] text-foreground shadow-sm ring-1 ring-(--carta-line)',
        className,
      )}
    >
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: branch.color }}
      />
      <span className="max-w-[9.5rem] truncate">{branch.name}</span>
      <ArrowLeftRight aria-hidden className="size-4 shrink-0 text-(--carta-soft)" />
    </Link>
  )
}
