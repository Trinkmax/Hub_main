'use client'

import { Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { type Permission, roleSummary } from '@/lib/tenant/permissions'
import { ROLE_COLORS, ROLE_LABELS } from '@/lib/tenant/roles'
import { sumPermissions, type TeamRole } from '@/lib/tenant/team-roles'
import { cn } from '@/lib/utils'

/** Lo que se elige para una persona: `owner` o `accountant` solos, o uno o varios roles del bar (sus ids). */
export type PickedRoles = ReadonlyArray<string>

/** Estos van solos: uno ve todo y la otra, solo Administración. */
const ALONE = ['owner', 'accountant'] as const

/**
 * Los roles de una persona, como fichas que se prenden y se apagan. Se puede más de uno (la Encargada que además hace
 * Contenido) y abajo dice qué va a ver con esa combinación, antes de guardar.
 */
export function RolePicker({
  roles,
  value,
  onChange,
  available,
  canAddAccountant = false,
  canGrantPurchases,
  labelledBy,
  disabled = false,
}: {
  roles: ReadonlyArray<TeamRole>
  value: PickedRoles
  onChange: (next: string[]) => void
  /** Los permisos que tienen sentido en este bar, para el resumen. */
  available: ReadonlyArray<Permission>
  canAddAccountant?: boolean
  /** Este dueño puede dar (o sacar) un rol que entra a Compras y pagos. Si no, esas fichas quedan como están. */
  canGrantPurchases: boolean
  labelledBy: string
  disabled?: boolean
}) {
  const picked = roles.filter((role) => value.includes(role.id))
  const alone = ALONE.find((role) => value.includes(role)) ?? null

  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((item) => item !== id))
    else onChange([...value.filter((item) => item !== 'owner' && item !== 'accountant'), id])
  }

  return (
    <div className="space-y-3">
      {/* biome-ignore lint/a11y/useSemanticElements: un grupo de fichas que se prenden y apagan; un <fieldset> rompe el renglón */}
      <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5">
        {roles.map((role) => {
          const locked = !canGrantPurchases && role.permissions.includes('accounting_purchases')
          return (
            <PickChip
              key={role.id}
              on={value.includes(role.id)}
              color={role.color}
              disabled={disabled || locked}
              title={
                locked
                  ? 'Entra a Compras y pagos: lo da quien administra los accesos de Administración'
                  : undefined
              }
              onClick={() => toggle(role.id)}
            >
              {role.name}
            </PickChip>
          )
        })}
        {ALONE.filter(
          (role) => role === 'owner' || canAddAccountant || value.includes('accountant'),
        ).map((role) => (
          <PickChip
            key={role}
            on={value.includes(role)}
            color={ROLE_COLORS[role]}
            disabled={disabled}
            onClick={() => onChange(value.includes(role) ? [] : [role])}
          >
            {ROLE_LABELS[role]}
          </PickChip>
        ))}
      </div>
      <RoleSees alone={alone} picked={picked} available={available} />
    </div>
  )
}

function PickChip({
  on,
  color,
  disabled,
  title,
  onClick,
  children,
}: {
  on: boolean
  color: string
  disabled: boolean
  title?: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-[background-color,border-color,transform] active:scale-[0.98]',
        'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55',
        on
          ? 'border-transparent text-white'
          : 'border-border/70 bg-card text-foreground hover:bg-(--cream-tint)',
      )}
      style={on ? { backgroundColor: color } : undefined}
    >
      {on ? (
        <Check className="size-3.5" aria-hidden />
      ) : (
        <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: color }} />
      )}
      {children}
    </button>
  )
}

/** Qué va a ver con lo elegido. */
function RoleSees({
  alone,
  picked,
  available,
}: {
  alone: 'owner' | 'accountant' | null
  picked: ReadonlyArray<TeamRole>
  available: ReadonlyArray<Permission>
}) {
  if (alone) {
    return (
      <p className="text-sm text-muted-foreground text-pretty">
        {alone === 'owner'
          ? 'Ve todo. Administración va aparte: se le da en Administración › Ajustes › Accesos.'
          : 'Ve y exporta Administración entera. No carga ni cambia nada, y no ve el resto del panel.'}
      </p>
    )
  }
  if (picked.length === 0) {
    return <p className="text-sm text-muted-foreground">Elegí uno. Se puede más de uno.</p>
  }
  const lines = roleSummary(sumPermissions(picked), available)
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px] leading-snug">
      {lines.map((line) => (
        <div key={line.key} className="contents">
          <dt className="font-semibold">{line.label}</dt>
          <dd className="text-muted-foreground text-pretty">{line.detail}</dd>
        </div>
      ))}
    </dl>
  )
}
