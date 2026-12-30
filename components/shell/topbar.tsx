import { BranchMobileButton } from '@/components/branches/branch-mobile'
import { BranchFringe, BranchSwitcher } from '@/components/branches/branch-switcher'
import { CommandPalette } from '@/components/command-palette/command-palette'
import { ThemeToggle } from '@/components/theme/theme-toggle'
import type { Tenant } from '@/lib/tenant/types'
import { claudeHref } from './claude-href'
import { MobileAccountButton, MobileTopbarTitle } from './mobile/mobile-topbar'
import type { NavViewer } from './nav-gate'
import { SidebarToggle } from './sidebar-state'
import { UserMenu } from './user-menu'

/**
 * La barra de arriba del panel. En la compu (desde 1024 px): el botón del menú lateral, ⌘K, el tema y tu
 * cuenta, igual que siempre. En el celular cambia de forma: sin hamburguesa (la navegación está en la barra
 * de abajo), transparente arriba de todo y de vidrio al correr la página, con la marca del bar que se funde
 * con el título de la pantalla, y tu cuenta en el avatar. Mide lo mismo en los dos (h-14): hay pantallas
 * que se pegan justo debajo (`top-14`).
 */

export function Topbar({
  tenant,
  viewer,
  homeHref,
  roleLabel,
  email,
}: {
  tenant: Pick<Tenant, 'id' | 'name' | 'slug' | 'logo_url'>
  viewer: NavViewer
  /** El inicio de esta persona. */
  homeHref: string
  /** Sus roles, para mostrar: «Encargado», «Encargado · Contenido». */
  roleLabel: string
  email: string
}) {
  const canManageBranches = viewer.role === 'owner'
  // Cada uno tiene los suyos, menos la contadora (entra solo a Administración).
  const tutorialsHref = viewer.role === 'accountant' ? null : `/${tenant.slug}/tutoriales`
  const inClaude = claudeHref(tenant.slug, viewer)
  return (
    <header
      data-app-topbar
      className="sticky top-0 z-20 flex h-14 items-center gap-3 px-4 sm:px-6 lg:border-b lg:border-border/60 lg:bg-background/85 lg:backdrop-blur-xl lg:supports-[backdrop-filter]:bg-background/65"
    >
      <MobileTopbarTitle homeHref={homeHref} tenantName={tenant.name} logoUrl={tenant.logo_url} />

      <SidebarToggle />

      {/* La sucursal que se mira: siempre a la vista en la compu, también con el menú lateral plegado. */}
      <div className="hidden lg:block">
        <BranchSwitcher canManage={canManageBranches} />
      </div>

      <div className="hidden flex-1 items-center md:flex">
        <CommandPalette tenantSlug={tenant.slug} viewer={viewer} />
      </div>

      <div className="ml-auto flex items-center gap-2">
        <div className="hidden items-center gap-2 lg:flex">
          <ThemeToggle />
          <UserMenu
            email={email}
            role={roleLabel}
            tutorialsHref={tutorialsHref}
            claudeHref={inClaude}
          />
        </div>
        <BranchMobileButton canManage={canManageBranches} />
        <MobileAccountButton
          email={email}
          roleLabel={roleLabel}
          tenantName={tenant.name}
          tutorialsHref={tutorialsHref}
          claudeHref={inClaude}
        />
      </div>

      {/* El fleco del toldo: el color de la sucursal que se mira, colgando del borde de la barra. */}
      <BranchFringe />
    </header>
  )
}
