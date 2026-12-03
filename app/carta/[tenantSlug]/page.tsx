import type { Metadata } from 'next'
import nextDynamic from 'next/dynamic'
import { BranchPicker } from './_components/branch-picker'
import {
  CartaFrame,
  CartaPickerFrame,
  type CartaSearchParams,
  cartaMetadata,
  loadCarta,
  resolveCarta,
} from './_lib/carta-page'
import { CartaExperience } from './nueva/_components/carta-experience'

export const dynamic = 'force-dynamic'

// La de siempre solo se baja en los bares que tienen apagada la nueva: quien abre la nueva no carga con
// su código.
const CartaClasica = nextDynamic(() =>
  import('./_components/carta-experience').then((module) => module.CartaExperience),
)

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<CartaSearchParams>
}): Promise<Metadata> {
  const { tenantSlug } = await params
  const { sucursal } = await searchParams
  return cartaMetadata(tenantSlug, { sucursal })
}

/**
 * La carta del bar: la dirección del QR. Si el bar tiene dos o más sucursales, primero se elige la
 * sucursal y cada una muestra su carta (`?sucursal=<slug>`, docs/features/carta-por-sucursal.md).
 * Muestra la nueva, o la de siempre si el bar tiene apagado el interruptor «Carta nueva»
 * (`docs/features/carta-rediseno.md`).
 */
export default async function CartaPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<CartaSearchParams>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const entry = await resolveCarta(tenantSlug, sp)

  if (entry.kind === 'picker') {
    const { tenant, branches, daypart } = entry.data
    return (
      <CartaPickerFrame brandAccent={tenant.brandAccent}>
        <BranchPicker
          tenantName={tenant.name}
          logoUrl={tenant.logoUrl}
          daypart={daypart}
          branches={branches}
        />
      </CartaPickerFrame>
    )
  }

  const data = await loadCarta(tenantSlug, sp, entry)
  const shared = {
    branch: data.branch,
    tenantName: data.tenant.name,
    logoUrl: data.tenant.logoUrl,
    tree: data.tree,
    promos: data.promos,
    tenantSlug,
    captureLinkSlug: data.captureLinkSlug,
    walletContent: data.walletContent,
    walletSummary: data.walletSummary,
    initialSheet: data.initialSheet,
    sponsors: data.sponsors,
  }

  return (
    <CartaFrame data={data}>
      {data.nuevaParaTodos ? (
        <CartaExperience {...shared} daypart={data.daypart} />
      ) : (
        <CartaClasica {...shared} />
      )}
    </CartaFrame>
  )
}
