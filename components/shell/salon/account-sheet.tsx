'use client'

import {
  ChevronRight,
  CirclePlay,
  KeyRound,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
} from 'lucide-react'
import Link from 'next/link'
import { useCallback, useState } from 'react'
import { NoticeSettings } from '@/components/pos/notices/notice-settings'
import { disableNotices } from '@/components/pos/notices/notice-setup'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import type { TenantRole } from '@/lib/tenant/types'
import { useViewAs, ViewAsDot, ViewAsSheetSection } from '../view-as'

/**
 * La cuenta del staff, colgada del topbar del salón.
 *
 * Es el único lugar del salón para cerrar sesión: un celular compartido entre
 * turnos no puede quedar con la cuenta del anterior.
 *
 * Va en el topbar y no en una tab: no es una tarea de la operativa, es chrome.
 *
 * Con el punto de venta, acá también se prenden los avisos de cocina de este equipo (`posNotices`). Y
 * al cerrar sesión el equipo deja de recibirlos: el teléfono pasa al del turno siguiente.
 */
export function AccountSheet({
  email,
  role,
  roleLabel,
  tenantName,
  tenantSlug,
  signOut,
  posNotices = false,
}: {
  email: string
  role: TenantRole
  /** Sus roles, para mostrar. Falta = el nombre del rol. */
  roleLabel?: string
  tenantName: string
  tenantSlug: string
  /** Server action de logout, inyectada por el shell (server component). */
  signOut: () => Promise<void>
  /** Muestra «Avisos de cocina»: el bar usa el punto de venta y esta persona atiende mesas. */
  posNotices?: boolean
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const viewAs = useViewAs()
  const initial = (email.charAt(0) || '?').toUpperCase()

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label="Tu cuenta"
          className="relative grid size-9 shrink-0 place-items-center rounded-full bg-primary/12 font-serif text-sm font-semibold text-primary transition-transform active:scale-95"
        >
          {initial}
          <ViewAsDot />
        </button>
      </SheetTrigger>

      <SheetContent side="bottom" className="gap-0">
        <SheetHeader className="text-left">
          <SheetTitle className="truncate">{email || 'Tu cuenta'}</SheetTitle>
          <SheetDescription>
            {roleLabel ?? ROLE_LABELS[role]} · {tenantName}
          </SheetDescription>
        </SheetHeader>

        {/* «Ver como»: mirando otro rol, cómo volver; para un superadmin, además, la lista (lib/tenant/view-as.ts). */}
        {viewAs ? <ViewAsSheetSection onSettled={close} /> : null}

        {posNotices ? <NoticeSettings slug={tenantSlug} /> : null}

        <div className="border-t border-border/60 px-4 py-3">
          {/* Los videos de cómo se usa, cada uno los de su rol (docs/features/tutoriales.md). */}
          <AccountRow
            href={`/${tenantSlug}/salon/tutoriales`}
            icon={CirclePlay}
            title="Tutoriales"
            what="Videos cortos de cómo se hace cada cosa."
            // La hoja vive en el marco del salón: si no se cierra acá, queda abierta arriba de la pantalla nueva.
            onGo={close}
          />
          {/* El PIN para entrar más rápido en este equipo (`lib/auth/pin.ts`). */}
          <AccountRow
            href={`/auth/pin?next=${encodeURIComponent(`/${tenantSlug}/salon`)}`}
            icon={KeyRound}
            title="PIN de este equipo"
            what="Cuatro números para entrar sin la contraseña."
          />
        </div>

        <div className="space-y-2 px-4 pb-4">
          {role === 'owner' ? (
            <Button asChild variant="outline" size="xl" className="w-full justify-start gap-3">
              <Link href={`/${tenantSlug}`} prefetch={false}>
                <LayoutDashboard className="size-5" aria-hidden />
                Volver al dashboard
              </Link>
            </Button>
          ) : null}

          <form
            action={async () => {
              // Este equipo deja de recibir los avisos de quien se va. Si no hay señal, no traba la
              // salida: la base lo da de baja sola cuando el próximo envío rebote.
              if (posNotices) {
                await Promise.race([
                  disableNotices(tenantSlug).catch(() => {}),
                  new Promise((done) => setTimeout(done, 2500)),
                ])
              }
              await signOut()
            }}
          >
            <Button
              type="submit"
              variant="outline"
              size="xl"
              className="w-full justify-start gap-3 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <LogOut className="size-5" aria-hidden />
              Cerrar sesión
            </Button>
          </form>
        </div>
      </SheetContent>
    </Sheet>
  )
}

function AccountRow({
  href,
  icon: Icon,
  title,
  what,
  onGo,
}: {
  href: string
  icon: LucideIcon
  title: string
  what: string
  onGo?: () => void
}) {
  return (
    <Link
      href={href}
      onClick={onGo}
      className="flex min-h-12 items-center gap-3 rounded-xl px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-sm">{title}</span>
        <span className="block text-muted-foreground text-xs">{what}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  )
}
