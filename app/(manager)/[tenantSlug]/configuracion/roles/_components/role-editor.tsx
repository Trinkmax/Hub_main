'use client'

import { Eye, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useId, useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useSwitchViewAs } from '@/components/shell/view-as'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import type { TenantFeatures } from '@/lib/platform/features'
import {
  DEFAULT_PERMISSIONS,
  EDITABLE_BASES,
  type EditableBase,
  normalizePermissions,
  type Permission,
  permissionsForFeatures,
  samePermissions,
} from '@/lib/tenant/permissions'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import { joinRoleNames, ROLE_PALETTE, type TeamRole } from '@/lib/tenant/team-roles'
import { cn } from '@/lib/utils'
import { previewRole, roleDescription } from '../_lib/preview'
import { deleteTeamRole, saveTeamRole } from '../actions'
import { PermissionFields } from './permission-fields'
import { firstName } from './role-credential'
import { RolePreviewPane } from './role-preview-pane'

/** Para qué sirve parecerse a cada uno: lo que no es un interruptor. */
const BASE_WHAT: Readonly<Record<EditableBase, string>> = {
  cashier: 'Entra por el salón y da el OK a los descuentos.',
  waiter: 'Entra por el salón y tiene sus mesas.',
  kitchen: 'Entra a la pantalla de cocina.',
  host: 'Entra por las reservas.',
  editor: 'Entra por la carta.',
}

/**
 * Editar un rol, o armar uno: a la izquierda los interruptores y a la derecha el menú que le va a quedar a esa persona,
 * que cambia con cada toque. Lo que guarda la base también lo audita (docs/features/roles-y-permisos.md).
 */
export function RoleEditor({
  tenantSlug,
  role,
  roles,
  people,
  features,
  accounting,
  canGrantPurchases,
  onClose,
}: {
  tenantSlug: string
  /** `null` = uno nuevo. */
  role: TeamRole | null
  roles: ReadonlyArray<TeamRole>
  people: ReadonlyArray<string>
  features: TenantFeatures
  accounting: boolean
  canGrantPurchases: boolean
  onClose: () => void
}) {
  const nameId = useId()
  const descriptionId = useId()
  const builtinOf = (target: EditableBase) =>
    roles.find((item) => item.builtin && item.base === target)?.permissions ??
    DEFAULT_PERMISSIONS[target]
  // Uno nuevo arranca de lo que hoy tiene ese rol en el bar, sin «Compras y pagos» si este dueño no lo puede dar.
  const startFrom = (target: EditableBase) =>
    builtinOf(target).filter((item) => canGrantPurchases || item !== 'accounting_purchases')

  const [base, setBase] = useState<EditableBase>(role?.base ?? 'waiter')
  const [permissions, setPermissions] = useState<ReadonlyArray<Permission>>(
    () => role?.permissions ?? startFrom('waiter'),
  )
  const [name, setName] = useState(role?.name ?? '')
  const [description, setDescription] = useState(role?.description ?? '')
  const [color, setColor] = useState(() => role?.color ?? freeColor(roles))
  const [nameError, setNameError] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const [asking, setAsking] = useState<'leave' | 'delete' | null>(null)
  const [saving, startSaving] = useTransition()
  const { pending: switching, switchTo } = useSwitchViewAs(tenantSlug)

  // El aviso del que se acaba de guardar sale abajo a la derecha, justo sobre «Guardar».
  useEffect(() => {
    toast.dismiss()
  }, [])

  const own = role === null || !role.builtin
  const available = useMemo(() => permissionsForFeatures(features), [features])
  const preview = useMemo(
    () => previewRole(base, permissions, { features, accounting }),
    [base, permissions, features, accounting],
  )
  const factory = normalizePermissions(DEFAULT_PERMISSIONS[base])
  const isFactory = samePermissions(permissions, factory)
  const dirty =
    role === null
      ? touched || name.trim() !== ''
      : !samePermissions(permissions, role.permissions) ||
        (own &&
          (name.trim() !== role.name ||
            description.trim() !== (role.description ?? '') ||
            color !== role.color))
  // Si lo que tenía este rol no se ve en este bar (una función apagada), se guarda igual: no se pierde.
  const empty = permissions.length === 0

  const change = (next: ReadonlyArray<Permission>) => {
    setTouched(true)
    setPermissions(next)
  }

  const close = () => {
    if (dirty && !saving) setAsking('leave')
    else onClose()
  }

  const save = () => {
    if (own && name.trim().length < 2) {
      setNameError('Ponele un nombre.')
      document.getElementById(nameId)?.focus()
      return
    }
    startSaving(async () => {
      const result = await saveTeamRole({
        slug: tenantSlug,
        id: role?.id ?? null,
        base,
        name: own ? name : ROLE_LABELS[base],
        description: own ? description.trim() || null : null,
        color: own ? color : null,
        permissions: role?.builtin && isFactory ? null : [...permissions],
        updatedAt: role?.updatedAt ?? null,
      })
      if (!result.ok) {
        if (result.field === 'name') {
          setNameError(result.message)
          document.getElementById(nameId)?.focus()
        } else {
          toast.error(result.message)
        }
        return
      }
      toast.success(role ? `${own ? name.trim() : role.name}: guardado.` : 'Rol creado.', {
        description:
          people.length > 0
            ? `Ya les cambió a ${joinRoleNames(people.slice(0, 4).map(firstName))}.`
            : role
              ? undefined
              : 'Dáselo a alguien desde Miembros.',
      })
      onClose()
    })
  }

  const remove = () => {
    if (!role) return
    startSaving(async () => {
      const result = await deleteTeamRole(tenantSlug, role.id)
      setAsking(null)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(`${role.name}: borrado.`)
      onClose()
    })
  }

  return (
    <>
      <Sheet open onOpenChange={(open) => (open ? undefined : close())}>
        <SheetContent
          className="w-full gap-0 border-l-0 p-0 sm:max-w-none lg:w-[min(64rem,calc(100vw-6rem))] [&>button:last-child]:text-white/85 [&>button:last-child]:hover:bg-white/15 [&>button:last-child]:hover:text-white"
          // Uno que ya existe se abre para mirar: sin el cursor en el nombre (en el celular saltaría el teclado).
          onOpenAutoFocus={(event) => {
            if (role === null) return
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
          }}
        >
          <header
            className="shrink-0 space-y-3 px-5 pt-3 pb-4 text-white transition-colors duration-(--duration-base) sm:px-7"
            style={{ backgroundColor: color }}
          >
            <span
              aria-hidden
              className="mx-auto block h-1.5 w-12 rounded-full bg-background/90 shadow-[inset_0_1px_2px_rgb(0_0_0/0.35)]"
            />
            {own ? (
              <div className="max-w-md pr-10">
                <SheetTitle className="sr-only">{role ? role.name : 'Rol nuevo'}</SheetTitle>
                <label htmlFor={nameId} className="sr-only">
                  Nombre del rol
                </label>
                <input
                  id={nameId}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value)
                    setNameError(null)
                  }}
                  maxLength={40}
                  autoComplete="off"
                  // biome-ignore lint/a11y/noAutofocus: un rol nuevo se empieza por el nombre
                  autoFocus={role === null}
                  placeholder="¿Cómo se llama el rol?"
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? `${nameId}-error` : undefined}
                  className="w-full border-b border-white/40 bg-transparent pb-1 font-serif text-2xl font-semibold tracking-tight outline-none placeholder:text-white/60 focus:border-white"
                />
                {nameError ? (
                  <p id={`${nameId}-error`} role="alert" className="mt-1.5 text-sm font-medium">
                    {nameError}
                  </p>
                ) : null}
              </div>
            ) : (
              <SheetTitle className="pr-10 font-serif text-2xl font-semibold tracking-tight text-white">
                {ROLE_LABELS[base]}
              </SheetTitle>
            )}
            <SheetDescription className="max-w-2xl text-sm text-white/85 text-pretty">
              {role === null
                ? 'Elegí a quién se parece y después prendé y apagá lo que quieras.'
                : roleDescription(role)}
            </SheetDescription>
          </header>

          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_21rem]">
            <div className="min-h-0 space-y-7 overflow-y-auto overscroll-contain px-5 py-6 sm:px-7">
              {role === null ? (
                <BasePicker
                  value={base}
                  onPick={(next) => {
                    setBase(next)
                    setTouched(false)
                    setPermissions(startFrom(next))
                  }}
                />
              ) : null}

              {own ? (
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="space-y-1.5">
                    <label htmlFor={descriptionId} className="block text-sm font-medium">
                      Para qué es{' '}
                      <span className="font-normal text-muted-foreground">(si querés)</span>
                    </label>
                    <input
                      id={descriptionId}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      maxLength={240}
                      autoComplete="off"
                      placeholder="Ej.: abre el local y recibe a los proveedores"
                      className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    />
                  </div>
                  <ColorPicker value={color} onPick={setColor} />
                </div>
              ) : null}

              <PermissionFields
                value={permissions}
                onChange={change}
                available={available}
                purchasesLocked={!canGrantPurchases}
              />

              <p className="text-[13px] text-muted-foreground text-pretty">
                <span className="font-medium text-foreground">Solo de los dueños:</span> el Resumen
                y las ventas en vivo, el equipo y los roles, la configuración, las entradas con
                Mercado Pago y el resto de Administración (cajas, ventas, sueldos y libros).
              </p>

              {/* En el celular el menú que le queda va al final, a lo ancho. */}
              <div className="border-t border-border/60 pt-6 lg:hidden">
                <h3 className="pb-3 font-serif text-lg font-semibold tracking-tight">
                  Así le queda
                </h3>
                <RolePreviewPane preview={preview} />
              </div>
            </div>

            <aside className="hidden min-h-0 overflow-y-auto overscroll-contain border-l border-border/60 bg-(--cream-tint) px-5 py-6 lg:block">
              <h3 className="pb-3 font-serif text-lg font-semibold tracking-tight">Así le queda</h3>
              <RolePreviewPane preview={preview} />
            </aside>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 bg-background px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-7">
            {role?.builtin && !isFactory ? (
              <Button type="button" variant="ghost" onClick={() => change(factory)}>
                <RotateCcw className="size-4" aria-hidden />
                Volver a como viene
              </Button>
            ) : null}
            {role && !role.builtin ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => setAsking('delete')}
                disabled={saving}
              >
                <Trash2 className="size-4" aria-hidden />
                Borrar
              </Button>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {role ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => switchTo(role.builtin ? role.base : role.id)}
                  disabled={dirty || switching || saving}
                  title={dirty ? 'Guardá los cambios para verlo' : undefined}
                >
                  {switching ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                  ) : (
                    <Eye className="size-4" aria-hidden />
                  )}
                  <span className="max-sm:sr-only">Verlo como este rol</span>
                </Button>
              ) : null}
              <Button type="button" onClick={save} disabled={saving || empty || !dirty}>
                {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {role ? 'Guardar' : 'Crear el rol'}
              </Button>
            </div>
          </footer>
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={asking !== null}
        onOpenChange={(open) => (open ? undefined : setAsking(null))}
      >
        <AlertDialogContent>
          {asking === 'delete' ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>¿Borrar «{role?.name}»?</AlertDialogTitle>
                <AlertDialogDescription>
                  {people.length > 0
                    ? `Lo ${people.length === 1 ? 'tiene' : 'tienen'} ${joinRoleNames(people.slice(0, 4).map(firstName))}. Cambiales el rol primero, desde Miembros.`
                    : 'Nadie lo tiene. Si lo querés de vuelta, hay que armarlo de nuevo.'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Volver</AlertDialogCancel>
                {people.length === 0 ? (
                  <AlertDialogAction
                    onClick={(event) => {
                      event.preventDefault()
                      remove()
                    }}
                    disabled={saving}
                    className="bg-destructive text-white hover:bg-destructive/90"
                  >
                    Borrar el rol
                  </AlertDialogAction>
                ) : null}
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>¿Salir sin guardar?</AlertDialogTitle>
                <AlertDialogDescription>
                  Se pierde lo que cambiaste en este rol.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Seguir editando</AlertDialogCancel>
                <AlertDialogAction onClick={onClose}>Salir sin guardar</AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** El primer color que no use otro rol. */
function freeColor(roles: ReadonlyArray<TeamRole>): string {
  const used = new Set(roles.map((role) => role.color))
  return ROLE_PALETTE.find((color) => !used.has(color)) ?? ROLE_PALETTE[0] ?? '#2f5d50'
}

function BasePicker({
  value,
  onPick,
}: {
  value: EditableBase
  onPick: (base: EditableBase) => void
}) {
  const name = useId()
  return (
    <fieldset className="space-y-2">
      <legend className="pb-2 font-serif text-lg font-semibold tracking-tight">
        ¿A quién se parece?
      </legend>
      <div className="flex flex-wrap gap-2">
        {EDITABLE_BASES.map((base) => (
          <label
            key={base}
            className={cn(
              'flex min-h-10 cursor-pointer items-center rounded-full border px-4 text-sm font-medium transition-colors',
              'has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
              base === value
                ? 'border-transparent bg-primary text-primary-foreground'
                : 'border-border/70 bg-card hover:bg-(--cream-tint)',
            )}
          >
            <input
              type="radio"
              name={name}
              value={base}
              checked={base === value}
              onChange={() => onPick(base)}
              className="sr-only"
            />
            {ROLE_LABELS[base]}
          </label>
        ))}
      </div>
      <p className="text-[13px] text-muted-foreground text-pretty">
        {BASE_WHAT[value]} Arranca con lo mismo que {ROLE_LABELS[value]}.
      </p>
    </fieldset>
  )
}

function ColorPicker({ value, onPick }: { value: string; onPick: (color: string) => void }) {
  const name = useId()
  return (
    <fieldset className="space-y-1.5">
      <legend className="pb-1.5 text-sm font-medium">Color</legend>
      <div className="flex flex-wrap gap-1.5 sm:max-w-44">
        {ROLE_PALETTE.map((color, index) => (
          <label
            key={color}
            className={cn(
              'grid size-7 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-background transition-transform active:scale-95',
              'has-focus-visible:ring-[3px] has-focus-visible:ring-ring/60',
              color === value && 'ring-2 ring-foreground/70',
            )}
            style={{ backgroundColor: color }}
          >
            <input
              type="radio"
              name={name}
              value={color}
              checked={color === value}
              onChange={() => onPick(color)}
              className="sr-only"
              aria-label={`Color ${index + 1}`}
            />
          </label>
        ))}
      </div>
    </fieldset>
  )
}
