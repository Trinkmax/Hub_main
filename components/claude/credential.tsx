import type { CSSProperties, ReactNode } from 'react'
import { Stamp } from '@/components/administracion/planilla/stamp'
import type { CredentialHolder } from '@/lib/mcp/holder'
import { cn } from '@/lib/utils'
import './claude.css'

/**
 * La credencial de una persona: la que se le presta a Claude. Es la misma pieza que cuelga cada rol en Configuración ›
 * Roles (su color, la ranura de la cinta, lo que abre), con nombre y apellido.
 */
export function PersonCredential({
  holder,
  hanging = false,
  detailed = false,
  stamp,
  children,
  className,
}: {
  holder: CredentialHolder
  /** Con la cinta, colgando desde arriba de la pantalla. `lg`: solo en la compu, donde no hay nada arriba. */
  hanging?: boolean | 'lg'
  /** Qué abre de cada sección, y no solo cuáles. */
  detailed?: boolean
  /** «Prestada a Claude»: el sello, entre la tapa y el cuerpo. `new`: cae recién. `null`: todavía no, con el lugar guardado. */
  stamp?: 'on' | 'new' | null
  /** Abajo: de qué cuenta es, o lo que haga falta. */
  children?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'relative self-start',
        hanging === true && 'claude-hanging',
        hanging === 'lg' && 'claude-hanging-lg',
        className,
      )}
      style={{ '--credential-color': holder.color } as CSSProperties}
    >
      <section
        aria-label={`Credencial de ${holder.name}`}
        className="card-hairline relative rounded-2xl border border-border/70 bg-card shadow-lg"
      >
        {hanging ? (
          <span aria-hidden className={cn('claude-lanyard', hanging === 'lg' && 'max-lg:hidden')} />
        ) : null}
        <div className="relative rounded-t-[calc(1rem-1px)] bg-(--credential-color) px-4 pt-3 pb-3.5 text-white">
          <span
            aria-hidden
            className="mx-auto block h-1.5 w-11 rounded-full bg-background/90 shadow-[inset_0_1px_2px_rgb(0_0_0/0.35)]"
          />
          <p className="mt-3 truncate font-serif text-2xl leading-tight font-semibold tracking-tight">
            {holder.name}
          </p>
          <p className="truncate text-[13px] text-white/85">
            {holder.roleLabel} · {holder.barName}
          </p>
          {stamp ? (
            <span className="absolute right-3 bottom-0 z-1 translate-y-1/2">
              <Stamp
                className={cn(
                  'bg-card text-(--credential-color) dark:bg-(--credential-color) dark:text-white',
                  stamp === 'new' && 'adm-stamp-in',
                )}
              >
                Prestada a Claude
              </Stamp>
            </span>
          ) : null}
        </div>
        <div className={cn('space-y-3 px-4 pb-3.5', stamp === undefined ? 'pt-3.5' : 'pt-5')}>
          {detailed && holder.opens.length > 0 ? (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] leading-snug">
              {holder.opens.map((line) => (
                <div key={line.key} className="contents">
                  <dt className="font-medium">{line.label}</dt>
                  <dd className="text-muted-foreground text-pretty">{line.detail}</dd>
                </div>
              ))}
            </dl>
          ) : holder.opens.length > 0 ? (
            <p className="text-[13px] leading-snug text-pretty">
              <span className="text-muted-foreground">Abre </span>
              <span className="font-medium">{listed(holder.opens.map((line) => line.label))}</span>
            </p>
          ) : (
            <p className="text-[13px] leading-snug text-muted-foreground">
              No abre nada del panel.
            </p>
          )}
          {children}
        </div>
      </section>
    </div>
  )
}

function listed(words: ReadonlyArray<string>): string {
  if (words.length < 2) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} y ${words[words.length - 1]}`
}
