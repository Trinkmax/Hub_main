import { Lock } from 'lucide-react'
import type { SummaryLine } from '@/lib/tenant/permissions'
import { cn } from '@/lib/utils'

/**
 * Un rol, como la credencial que se cuelga el que trabaja: su color, su nombre, lo que abre y quién la tiene. La misma en
 * la lista y arriba del editor, donde cambia mientras se prende y se apaga.
 */
export function RoleCredential({
  name,
  color,
  mark,
  description,
  lines,
  all,
  people,
  locked = false,
  className,
}: {
  name: string
  color: string
  /** A la derecha del nombre: «Cambiado», «Del bar». */
  mark?: string | null
  description: string
  /** Lo que ve, sección por sección. */
  lines: ReadonlyArray<SummaryLine>
  /** En lugar de la lista: los que ven todo (o una sola cosa). */
  all?: string
  people: ReadonlyArray<string>
  /** No se edita (Dueño, Contabilidad). */
  locked?: boolean
  className?: string
}) {
  return (
    <span
      className={cn(
        'card-hairline flex h-full flex-col overflow-hidden rounded-2xl border border-border/70 bg-card text-left',
        className,
      )}
    >
      <span
        className="relative flex flex-col gap-3 px-4 pt-3 pb-3.5 text-white"
        style={{ backgroundColor: color }}
      >
        {/* La ranura por donde pasa la cinta. */}
        <span
          aria-hidden
          className="mx-auto h-1.5 w-11 rounded-full bg-background/90 shadow-[inset_0_1px_2px_rgb(0_0_0/0.35)]"
        />
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate font-serif text-xl font-semibold tracking-tight">
            {name}
          </span>
          {locked ? (
            <Lock className="size-3.5 shrink-0 self-center opacity-80" aria-label="No se edita" />
          ) : mark ? (
            <span className="shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-medium">
              {mark}
            </span>
          ) : null}
        </span>
      </span>

      <span className="flex flex-1 flex-col gap-3 px-4 py-3.5">
        <span className="text-sm text-muted-foreground text-pretty">{description}</span>
        {all ? (
          <span className="text-sm font-medium">{all}</span>
        ) : lines.length > 0 ? (
          <span className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] leading-snug">
            {lines.map((line) => (
              <span key={line.key} className="contents">
                <span className="font-semibold">{line.label}</span>
                <span className="text-muted-foreground text-pretty">{line.detail}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="text-sm font-medium text-warning-text">Todavía no ve nada.</span>
        )}
        <People names={people} />
      </span>
    </span>
  )
}

const SHOWN = 3

/** Quién la tiene: las iniciales y los nombres. */
function People({ names }: { names: ReadonlyArray<string> }) {
  if (names.length === 0) {
    return (
      <span className="mt-auto border-t border-border/60 pt-3 text-xs text-muted-foreground">
        Nadie lo tiene
      </span>
    )
  }
  const shown = names.slice(0, SHOWN)
  const rest = names.length - shown.length
  return (
    <span className="mt-auto flex items-center gap-2.5 border-t border-border/60 pt-3">
      <span aria-hidden className="flex shrink-0 -space-x-1.5">
        {shown.map((name) => (
          <span
            key={name}
            className="grid size-6 place-items-center rounded-full bg-secondary text-[10px] font-semibold text-foreground/80 ring-2 ring-card"
          >
            {initials(name)}
          </span>
        ))}
      </span>
      <span className="min-w-0 truncate text-xs text-muted-foreground">
        {shown.map(firstName).join(', ')}
        {rest > 0 ? ` y ${rest} más` : ''}
      </span>
    </span>
  )
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  return `${words[0]?.[0] ?? '?'}${words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : ''}`.toUpperCase()
}
