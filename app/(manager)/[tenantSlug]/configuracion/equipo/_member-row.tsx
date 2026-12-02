'use client'

import { Crown, KeyRound, Loader2, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { type ReactNode, useId, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { RoleChip } from '@/components/team/role-chip'
import { RolePicker } from '@/components/team/role-picker'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Permission } from '@/lib/tenant/permissions'
import { ROLE_COLORS, ROLE_LABELS } from '@/lib/tenant/roles'
import { joinRoleNames, rolesOf, type TeamRole } from '@/lib/tenant/team-roles'
import type { TeamMember } from '@/lib/tenant/team-roles-queries'
import { cn } from '@/lib/utils'
import { removeMember, setMemberPassword, setMemberRoles } from './actions'

function initials(member: TeamMember): string {
  const source = (member.fullName || member.email || '?').trim()
  if (!source) return '?'
  const parts = source
    .replace(/[^\w\sÀ-ÿ]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length >= 2) return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase()
  return source.slice(0, 2).toUpperCase()
}

export function MemberRow({
  member,
  tenantSlug,
  isCurrentUser,
  roles,
  available,
  canAddAccountant,
  canGrantPurchases,
  branches,
}: {
  member: TeamMember
  tenantSlug: string
  isCurrentUser: boolean
  /** Los roles del bar, para elegir y para mostrar los suyos. */
  roles: ReadonlyArray<TeamRole>
  available: ReadonlyArray<Permission>
  canAddAccountant: boolean
  canGrantPurchases: boolean
  /** Dónde trabaja (las fichas de sucursal), cuando el bar tiene más de una. */
  branches?: ReactNode
}) {
  const [isPending, startTransition] = useTransition()
  const [rolesOpen, setRolesOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)

  const mine = rolesOf(member, roles)
  const alone = member.role === 'owner' || member.role === 'accountant' ? member.role : null
  const label = alone ? ROLE_LABELS[alone] : joinRoleNames(mine.map((role) => role.name))

  const handleRemove = () => {
    startTransition(async () => {
      const r = await removeMember(tenantSlug, member.id)
      if (!r.ok) toast.error(r.message)
      else {
        toast.success('Miembro removido.')
        setRemoveOpen(false)
      }
    })
  }

  return (
    <div className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30">
      <Avatar className="size-9 ring-1 ring-border/60">
        <AvatarFallback
          className={cn(
            'text-xs font-semibold',
            member.role === 'owner'
              ? 'bg-primary/15 text-primary'
              : 'bg-secondary text-foreground/80',
          )}
        >
          {initials(member)}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p className="truncate text-sm font-medium">{member.name}</p>
          {isCurrentUser ? (
            <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
              vos
            </Badge>
          ) : null}
          {member.role === 'owner' ? <Crown aria-hidden className="size-3 text-primary" /> : null}
        </div>
        <p className="truncate text-xs text-muted-foreground font-mono">{member.email}</p>
        <button
          type="button"
          onClick={() => setRolesOpen(true)}
          aria-label={`Cambiar el rol de ${member.name}: ahora ${label}`}
          className="group/roles -mx-1 mt-1.5 flex max-w-full flex-wrap items-center gap-1 rounded-lg px-1 py-0.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {alone ? (
            <RoleChip name={ROLE_LABELS[alone]} color={ROLE_COLORS[alone]} />
          ) : (
            mine.map((role) => <RoleChip key={role.id} name={role.name} color={role.color} />)
          )}
          <span className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-xs text-muted-foreground transition-colors group-hover/roles:text-foreground">
            <Pencil className="size-3" aria-hidden />
            Cambiar
          </span>
        </button>
        {branches}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={isPending}
            className="size-8 p-0"
            aria-label="Más acciones"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault()
              setResetOpen(true)
            }}
            className="gap-2"
          >
            <KeyRound className="size-3.5" />
            Resetear contraseña
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={isCurrentUser}
            onSelect={(e) => {
              e.preventDefault()
              if (!isCurrentUser) setRemoveOpen(true)
            }}
            className="gap-2 text-destructive focus:text-destructive"
          >
            <Trash2 className="size-3.5" />
            Remover del bar
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ResetPasswordDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        member={member}
        tenantSlug={tenantSlug}
        roleLabel={label}
      />

      {rolesOpen ? (
        <RolesDialog
          member={member}
          tenantSlug={tenantSlug}
          isCurrentUser={isCurrentUser}
          current={alone ? [alone] : mine.map((role) => role.id)}
          roles={roles}
          available={available}
          canAddAccountant={canAddAccountant}
          canGrantPurchases={canGrantPurchases}
          onClose={() => setRolesOpen(false)}
        />
      ) : null}

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogTrigger className="hidden" />
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover a {member.email}</AlertDialogTitle>
            <AlertDialogDescription>
              Pierde el acceso al bar. Su cuenta de email queda intacta — podés volver a invitarlo
              después.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemove}
              disabled={isPending}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Remover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function RolesDialog({
  member,
  tenantSlug,
  isCurrentUser,
  current,
  roles,
  available,
  canAddAccountant,
  canGrantPurchases,
  onClose,
}: {
  member: TeamMember
  tenantSlug: string
  isCurrentUser: boolean
  /** Lo que tiene hoy: `owner`, `accountant` o los ids de sus roles. */
  current: string[]
  roles: ReadonlyArray<TeamRole>
  available: ReadonlyArray<Permission>
  canAddAccountant: boolean
  canGrantPurchases: boolean
  onClose: () => void
}) {
  const titleId = useId()
  const [picked, setPicked] = useState<string[]>(current)
  const [isPending, startTransition] = useTransition()
  const same = picked.length === current.length && picked.every((id) => current.includes(id))

  const save = () =>
    startTransition(async () => {
      const result = await setMemberRoles(tenantSlug, member.id, picked)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(`${member.name}: ${result.message}.`)
      onClose()
    })

  return (
    <Dialog open onOpenChange={(open) => (open || isPending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          {/* El id va adentro: el del título lo pone Radix para nombrar el diálogo. */}
          <DialogTitle>
            <span id={titleId}>Qué rol tiene {member.name}</span>
          </DialogTitle>
          <DialogDescription>Con más de uno, ve lo de todos.</DialogDescription>
        </DialogHeader>
        <RolePicker
          roles={roles}
          value={picked}
          onChange={setPicked}
          available={available}
          canAddAccountant={canAddAccountant}
          canGrantPurchases={canGrantPurchases}
          labelledBy={titleId}
          disabled={isPending}
        />
        {isCurrentUser && !picked.includes('owner') && current.includes('owner') ? (
          <p className="text-sm text-warning-text text-pretty">
            Sos vos: si dejás de ser dueño, te lo tiene que devolver otro socio.
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={isPending}>
            Cancelar
          </Button>
          <Button type="button" onClick={save} disabled={isPending || same || picked.length === 0}>
            {isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ResetPasswordDialog({
  open,
  onOpenChange,
  member,
  tenantSlug,
  roleLabel,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  member: TeamMember
  tenantSlug: string
  roleLabel: string
}) {
  const [password, setPassword] = useState('')
  const [isPending, startTransition] = useTransition()

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    startTransition(async () => {
      const r = await setMemberPassword(tenantSlug, member.id, password)
      if (!r.ok) {
        toast.error(r.message)
      } else {
        toast.success('Contraseña actualizada.', {
          description: `Compartile la nueva contraseña a ${member.email} en privado.`,
        })
        onOpenChange(false)
        setPassword('')
      }
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v)
        if (!v) setPassword('')
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Resetear contraseña</DialogTitle>
          <DialogDescription>
            Para <span className="font-mono">{member.email}</span> ({roleLabel}). El miembro puede
            cambiarla después desde su perfil.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="reset-pwd" className="text-xs text-muted-foreground">
              Nueva contraseña
            </Label>
            <Input
              id="reset-pwd"
              type="text"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              maxLength={72}
              required
              autoFocus
              autoComplete="off"
              className="font-mono text-sm"
              placeholder="Mínimo 8 caracteres + número"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={isPending || password.length < 8}>
              {isPending ? 'Guardando…' : 'Cambiar contraseña'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
