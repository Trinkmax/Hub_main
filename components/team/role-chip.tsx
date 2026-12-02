import { cn } from '@/lib/utils'

/** Un rol en chico: su color y su nombre. El mismo en Equipo, en Roles y donde se elige. */
export function RoleChip({
  name,
  color,
  className,
}: {
  name: string
  color: string
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-border/70 bg-card px-2 text-xs font-medium',
        className,
      )}
    >
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="truncate">{name}</span>
    </span>
  )
}
