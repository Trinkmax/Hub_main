'use client'

import { ChefHat, CircleDollarSign, Eye, Plus, QrCode, Tag, UtensilsCrossed } from 'lucide-react'
import Link from 'next/link'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { BranchRef } from '@/lib/branches/types'
import type { listItemTags } from '@/lib/item-tags/queries'
import type { BranchSaleRow } from '@/lib/menu/branch-sales'
import type { listMenu } from '@/lib/menu/queries'
import type { MenuRevisionStatus } from '@/lib/menu/revision'
import type { TenantRole } from '@/lib/tenant/types'
import { CartaBranchBadge, CartaBranchProvider, CartaSummary, useCartaHref } from './branch-carta'
import { CartaRefreshButton } from './carta-refresh-button'
import { CartaTourButton } from './carta-tour'
import { MenuBoard } from './menu-board'
import { NewCategoryForm } from './new-category-form'
import { TagsManagerDialog } from './tags-manager-dialog'

export type MenuHubProps = {
  tenantSlug: string
  tenantId: string
  /** La zona horaria del bar: los horarios de las categorías van en su hora. */
  timeZone: string
  role: TenantRole
  menu: Awaited<ReturnType<typeof listMenu>>
  tags: Awaited<ReturnType<typeof listItemTags>>
  /** Mostrar los accesos a «Precios» y «Cocina y aclaraciones» (vienen con el punto de venta). */
  showPrices?: boolean
  /**
   * Versión de la carta pública: último cambio y última actualización a mano
   * (docs/features/carta-al-dia.md).
   */
  cartaStatus?: MenuRevisionStatus | null
  /** Entrar con el diálogo de etiquetas abierto (`?etiquetas=1`). */
  openTags?: boolean
  /**
   * Con varias sucursales: cuál se mira (la del selector de arriba; `null` = «Todas») y qué se vende en cada una
   * (`null` = la lectura falló). Sin esto, la carta es una sola.
   */
  branch?: {
    branches: BranchRef[]
    currentId: string | null
    rows: BranchSaleRow[] | null
  } | null
}

export function MenuHub(props: MenuHubProps): React.JSX.Element {
  const { branch = null, tenantSlug } = props
  if (!branch) return <MenuHubBody {...props} />
  return (
    <CartaBranchProvider
      slug={tenantSlug}
      branches={branch.branches}
      currentId={branch.currentId}
      rows={branch.rows}
      pricesHref={props.showPrices ? `/${tenantSlug}/menu/precios` : null}
    >
      <MenuHubBody {...props} />
    </CartaBranchProvider>
  )
}

function MenuHubBody(props: MenuHubProps): React.JSX.Element {
  const {
    tenantSlug,
    tenantId,
    timeZone,
    role,
    menu,
    tags,
    showPrices = false,
    cartaStatus = null,
    openTags = false,
  } = props
  const cartaHref = useCartaHref(tenantSlug)
  const itemIds = useMemo(() => menu.items.map((item) => item.id), [menu.items])

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      {/* CABECERA — título a la izquierda y TODAS las acciones a la derecha, en una
          sola fila. Al sacar el toggle Carta/Club ya no hace falta una toolbar aparte. */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
            Catálogo
          </p>
          {/* La sucursal va al lado del título, no adentro: la barra del celular copia el texto del h1. */}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-serif text-3xl font-semibold tracking-tight">Carta</h1>
            <CartaBranchBadge />
          </div>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground text-pretty">
            <CartaSummary categories={menu.categories.length} itemIds={itemIds} />
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <CartaTourButton role={role} />
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href={cartaHref} target="_blank" rel="noopener" data-tour="menu-ver-carta">
              <Eye className="size-4" />
              Ver carta
            </Link>
          </Button>
          {/* Los celulares con la carta abierta ya se actualizan solos; esto lo fuerza a mano. */}
          <CartaRefreshButton tenantSlug={tenantSlug} status={cartaStatus} />
          <TagsManagerDialog
            tenantSlug={tenantSlug}
            tags={tags}
            defaultOpen={openTags}
            trigger={
              <Button variant="outline" size="sm" className="gap-1.5" data-tour="menu-etiquetas">
                <Tag className="size-4" />
                Gestionar etiquetas
                {tags.length > 0 ? (
                  <span className="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-secondary px-1.5 text-[10px] font-medium tabular-nums text-secondary-foreground">
                    {tags.length}
                  </span>
                ) : null}
              </Button>
            }
          />
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href={`/print/carta/${tenantSlug}`} target="_blank" rel="noopener">
              <QrCode className="size-4" />
              QR de la carta
            </Link>
          </Button>
          {/* Buscar un producto y cambiarle el precio, o subir toda la carta un porcentaje. */}
          {showPrices ? (
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href={`/${tenantSlug}/menu/precios`} data-testid="menu-precios-link">
                <CircleDollarSign className="size-4" />
                Precios
              </Link>
            </Button>
          ) : null}
          {/* A qué estación de la cocina va cada cosa, y las aclaraciones de cada producto. */}
          {showPrices ? (
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href={`/${tenantSlug}/menu/cocina`} data-testid="menu-cocina-link">
                <ChefHat className="size-4" />
                Cocina y aclaraciones
              </Link>
            </Button>
          ) : null}
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" className="gap-1.5" data-tour="menu-nueva-categoria">
                <Plus className="size-4" />
                Nueva categoría
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-3" sideOffset={6}>
              <p className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
                Nueva categoría
              </p>
              <p className="mb-3 text-xs text-muted-foreground">
                Por ejemplo: Tragos, Comida, Postres.
              </p>
              <NewCategoryForm tenantId={tenantId} tenantSlug={tenantSlug} />
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {menu.categories.length === 0 ? (
        <EmptyState
          icon={UtensilsCrossed}
          title="Empezá creando una categoría"
          description="Las categorías agrupan tus ítems en la carta. Después agregás lo que vendés en cada una."
          action={
            <Popover>
              <PopoverTrigger asChild>
                <Button size="sm" className="gap-1.5">
                  <Plus className="size-4" />
                  Crear primera categoría
                </Button>
              </PopoverTrigger>
              <PopoverContent align="center" className="w-80 p-3" sideOffset={6}>
                <p className="mb-3 text-xs text-muted-foreground">
                  Por ejemplo: Tragos, Comida, Postres.
                </p>
                <NewCategoryForm tenantId={tenantId} tenantSlug={tenantSlug} />
              </PopoverContent>
            </Popover>
          }
        />
      ) : (
        <MenuBoard
          tenantSlug={tenantSlug}
          tenantId={tenantId}
          timeZone={timeZone}
          categories={menu.categories}
          items={menu.items}
          tags={tags}
        />
      )}
    </div>
  )
}
