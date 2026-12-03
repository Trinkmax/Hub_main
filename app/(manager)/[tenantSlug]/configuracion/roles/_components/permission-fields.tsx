'use client'

import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import {
  PERMISSION_GROUPS,
  PERMISSION_INFO,
  PERMISSION_NEEDS,
  type Permission,
  type PermissionGroup,
  togglePermission,
} from '@/lib/tenant/permissions'
import { cn } from '@/lib/utils'

/**
 * Los interruptores de un rol, sección por sección y en el orden del menú. Prender algo prende lo que necesita para andar
 * (la caja se abre desde las mesas) y apagar algo apaga lo que dependía: se avisa al lado.
 */
export function PermissionFields({
  value,
  onChange,
  available,
  purchasesLocked,
}: {
  value: ReadonlyArray<Permission>
  onChange: (next: Permission[]) => void
  /** Los que tienen sentido en este bar. */
  available: ReadonlyArray<Permission>
  /** Este dueño no administra los accesos de Administración: «Compras y pagos» se ve pero no se toca. */
  purchasesLocked: boolean
}) {
  return (
    <div className="space-y-6">
      {PERMISSION_GROUPS.map((group) => {
        const items = group.permissions.filter((permission) => available.includes(permission))
        if (items.length === 0) return null
        return (
          <GroupFields
            key={group.key}
            group={group}
            items={items}
            value={value}
            onChange={onChange}
            purchasesLocked={purchasesLocked}
          />
        )
      })}
    </div>
  )
}

function GroupFields({
  group,
  items,
  value,
  onChange,
  purchasesLocked,
}: {
  group: PermissionGroup
  items: ReadonlyArray<Permission>
  value: ReadonlyArray<Permission>
  onChange: (next: Permission[]) => void
  purchasesLocked: boolean
}) {
  const headingId = useId()
  const on = items.filter((permission) => value.includes(permission)).length
  // La carta va por niveles; las promos, al lado, con su interruptor.
  const rows =
    group.key === 'carta'
      ? items.filter((permission) => permission !== 'menu' && permission !== 'menu_availability')
      : items
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="flex items-baseline justify-between gap-3 pb-1.5">
        <span className="font-serif text-lg font-semibold tracking-tight">{group.label}</span>
        {group.key === 'carta' ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">
            {on === 0 ? 'No lo ve' : on === items.length ? 'Todo' : `${on} de ${items.length}`}
          </span>
        )}
      </h3>
      {group.key === 'carta' ? <MenuLevel value={value} onChange={onChange} /> : null}
      {rows.length === 0 ? null : (
        <ul
          className={cn(
            'divide-y divide-border/60 rounded-xl border border-border/70 bg-card',
            group.key === 'carta' && 'mt-2',
          )}
        >
          {rows.map((permission) => (
            <PermissionRow
              key={permission}
              permission={permission}
              checked={value.includes(permission)}
              locked={permission === 'accounting_purchases' && purchasesLocked}
              onToggle={(next) => onChange(togglePermission(value, permission, next))}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function PermissionRow({
  permission,
  checked,
  locked,
  onToggle,
}: {
  permission: Permission
  checked: boolean
  locked: boolean
  onToggle: (next: boolean) => void
}) {
  const id = useId()
  const info = PERMISSION_INFO[permission]
  const needs = PERMISSION_NEEDS[permission]
  return (
    <li>
      <label
        htmlFor={id}
        className={cn(
          'flex min-h-14 cursor-pointer items-center gap-4 px-4 py-2.5 transition-colors hover:bg-(--cream-tint)',
          locked && 'cursor-default hover:bg-transparent',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{info.label}</span>
          <span className="block text-[13px] text-muted-foreground text-pretty">
            {info.what}
            {needs && !checked ? ` Prende también ${PERMISSION_INFO[needs].label}.` : ''}
            {locked ? ' Lo cambia quien administra los accesos de Administración.' : ''}
          </span>
        </span>
        <Switch id={id} checked={checked} onCheckedChange={onToggle} disabled={locked} />
      </label>
    </li>
  )
}

const MENU_LEVELS = [
  { key: 'none', label: 'No la ve', what: 'No le aparece en el menú.' },
  {
    key: 'toggle',
    label: 'Prende y apaga',
    what: 'Saca de la carta lo que se terminó y lo vuelve a poner. No toca precios ni textos.',
  },
  {
    key: 'full',
    label: 'La edita entera',
    what: 'Productos, precios, fotos, textos, horarios y a qué estación va cada cosa.',
  },
] as const

/** La carta tiene tres niveles, no dos interruptores: editarla entera ya incluye prender y apagar. */
function MenuLevel({
  value,
  onChange,
}: {
  value: ReadonlyArray<Permission>
  onChange: (next: Permission[]) => void
}) {
  const name = useId()
  const current = value.includes('menu')
    ? 'full'
    : value.includes('menu_availability')
      ? 'toggle'
      : 'none'
  const pick = (level: (typeof MENU_LEVELS)[number]['key']) => {
    const without = togglePermission(value, 'menu_availability', false)
    if (level === 'none') onChange(without)
    else onChange(togglePermission(without, level === 'full' ? 'menu' : 'menu_availability', true))
  }
  return (
    <div className="space-y-2">
      <div
        role="radiogroup"
        aria-label="Carta"
        className="grid grid-cols-3 gap-1 rounded-xl border border-border/70 bg-card p-1"
      >
        {MENU_LEVELS.map((level) => {
          const active = level.key === current
          return (
            <label
              key={level.key}
              className={cn(
                'flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 text-center text-sm font-medium transition-colors',
                'has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-(--cream-tint) hover:text-foreground',
              )}
            >
              <input
                type="radio"
                name={name}
                value={level.key}
                checked={active}
                onChange={() => pick(level.key)}
                className="sr-only"
              />
              {level.label}
            </label>
          )
        })}
      </div>
      <p className="px-1 text-[13px] text-muted-foreground text-pretty">
        {MENU_LEVELS.find((level) => level.key === current)?.what}
      </p>
    </div>
  )
}
