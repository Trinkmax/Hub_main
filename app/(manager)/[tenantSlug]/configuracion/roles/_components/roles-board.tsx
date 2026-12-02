'use client'

import { Check, ClipboardCopy, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { TenantFeatures } from '@/lib/platform/features'
import { permissionsForFeatures, roleSummary } from '@/lib/tenant/permissions'
import { ROLE_COLORS, ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/lib/tenant/roles'
import type { TeamRole } from '@/lib/tenant/team-roles'
import { roleDescription, rolesAsText } from '../_lib/preview'
import { RoleCredential } from './role-credential'
import { RoleEditor } from './role-editor'

/**
 * Las credenciales de todos los roles del bar, y el editor de la que se toque. Dueño y Contabilidad van al final: se ven
 * para que el resumen esté completo, pero no se editan.
 */
export function RolesBoard({
  tenantSlug,
  barName,
  roles,
  people,
  features,
  accounting,
  canGrantPurchases,
  editable,
  openRoleId,
}: {
  tenantSlug: string
  barName: string
  roles: ReadonlyArray<TeamRole>
  /** Quién tiene cada rol: id del rol (u `owner`, `accountant`) → nombres. */
  people: Readonly<Record<string, string[]>>
  features: TenantFeatures
  /** Administración está en marcha en este bar. */
  accounting: boolean
  /** Este dueño puede darle o sacarle «Compras y pagos» a un rol. */
  canGrantPurchases: boolean
  /** `false`: los roles del bar no se pudieron leer y se muestran los de fábrica. */
  editable: boolean
  /** Un rol para abrir de entrada (`?rol=`): se llega desde Equipo. */
  openRoleId: string | null
}) {
  const [editing, setEditing] = useState<TeamRole | 'new' | null>(
    () => roles.find((role) => role.id === openRoleId) ?? null,
  )
  const available = useMemo(() => permissionsForFeatures(features), [features])
  const [copied, setCopied] = useState(false)

  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(rolesAsText(barName, roles, features))
      setCopied(true)
      toast.success('Resumen copiado.', { description: 'Pegalo en el chat de los socios.' })
      setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('No se pudo copiar. Probá de nuevo.')
    }
  }

  const accountants = people.accountant ?? []

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => setEditing('new')} disabled={!editable}>
          <Plus className="size-4" aria-hidden />
          Rol nuevo
        </Button>
        <Button type="button" variant="outline" onClick={copySummary}>
          {copied ? (
            <Check className="size-4 text-success" aria-hidden />
          ) : (
            <ClipboardCopy className="size-4" aria-hidden />
          )}
          Copiar el resumen
        </Button>
        <p className="w-full text-sm text-muted-foreground text-pretty sm:ml-auto sm:w-auto">
          Una persona puede tener más de uno: ve lo de todos.
        </p>
      </div>

      <ul className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
        {roles.map((role) => (
          <li key={role.id}>
            <button
              type="button"
              onClick={() => setEditing(role)}
              disabled={!editable}
              aria-label={`Editar el rol ${role.name}`}
              className="group block h-full w-full rounded-2xl outline-none transition-[transform,box-shadow] duration-(--duration-base) ease-(--ease-out) hover:-translate-y-0.5 hover:shadow-md focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.99] motion-reduce:transition-none"
            >
              <RoleCredential
                name={role.name}
                color={role.color}
                mark={role.builtin ? (role.edited ? 'Cambiado' : null) : 'Del bar'}
                description={roleDescription(role)}
                lines={roleSummary(role.permissions, available)}
                people={people[role.id] ?? []}
              />
            </button>
          </li>
        ))}
        <li>
          <RoleCredential
            name={ROLE_LABELS.owner}
            color={ROLE_COLORS.owner}
            description={ROLE_DESCRIPTIONS.owner}
            lines={[]}
            all="Ve todo. Administración va aparte: se le da a cada socio."
            people={people.owner ?? []}
            locked
          />
        </li>
        {accounting || accountants.length > 0 ? (
          <li>
            <RoleCredential
              name={ROLE_LABELS.accountant}
              color={ROLE_COLORS.accountant}
              description="Ve y exporta los libros, el IVA y las cuentas. No carga ni cambia nada."
              lines={[]}
              all="Solo Administración, para mirar."
              people={accountants}
              locked
            />
          </li>
        ) : null}
      </ul>

      {editing ? (
        <RoleEditor
          key={editing === 'new' ? 'new' : `${editing.id}:${editing.updatedAt}`}
          tenantSlug={tenantSlug}
          role={editing === 'new' ? null : editing}
          roles={roles}
          people={editing === 'new' ? [] : (people[editing.id] ?? [])}
          features={features}
          accounting={accounting}
          canGrantPurchases={canGrantPurchases}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  )
}
