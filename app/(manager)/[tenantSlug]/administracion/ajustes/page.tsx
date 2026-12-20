import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { type ReactNode, Suspense } from 'react'
import { SimplePage } from '@/components/administracion/planilla'
import {
  AccountingDisabledError,
  AccountingForbiddenError,
  requireAccountingAccess,
} from '@/lib/accounting/access'
import { keepsBooks } from '@/lib/accounting/books'
import { todayInCordoba } from '@/lib/dates'
import {
  RoleRequiredError,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { RoomFrame } from './_components/room-frame'
import { PortadaSkeleton, RoomSkeleton } from './_components/room-skeleton'
import {
  AccesosRoom,
  ArcaRoom,
  CajasRoom,
  EjercicioRoom,
  ImpuestosRoom,
  IntegridadRoom,
  MediosRoom,
  Portada,
  PuntosRoom,
  type RoomContext,
  SasRoom,
} from './_components/rooms'
import { BOOKS_ROOMS, ROOMS, type RoomKey, readTab, roomOfTab } from './_lib/rooms'

export const metadata = { title: 'Ajustes · Administración' }

/**
 * Ajustes de Administración: la trastienda del bar. Sin `?tab=` se ve la
 * portada —«Puesta en marcha: N de M» y una fila por habitación—; con `?tab=`,
 * la habitación que se pide (todos los links de la app que mandan a «Ajustes ›
 * …» caen en lo que nombran).
 *
 * La página solo revisa el acceso y pone el marco: cada habitación carga lo
 * suyo y llega detrás de su esqueleto. La contadora ve todo en modo lectura:
 * sin campos ni botones.
 */
export default async function AjustesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const base = `/${tenantSlug}/administracion`

  let access: TenantAccess
  try {
    access = await requireAccountingAccess(tenantSlug, 'read')
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      redirect(`/login?reason=session&redirectTo=${encodeURIComponent(`${base}/ajustes`)}`)
    }
    if (
      error instanceof AccountingDisabledError ||
      error instanceof AccountingForbiddenError ||
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError
    ) {
      notFound()
    }
    throw error
  }

  const canWrite = access.accounting.write
  const ctx: RoomContext = {
    tenantSlug,
    tenantId: access.tenant.id,
    base,
    userId: access.user.id,
    canWrite,
    isOwner: access.role === 'owner',
    isAdmin: canWrite && access.accounting.admin,
    books: keepsBooks(access.tenant),
    today: todayInCordoba(),
  }

  const room = roomOfTab(sp.tab)
  // Ejercicio e Integridad son de los libros: sin contabilidad, la portada.
  if (room !== null && !ctx.books && BOOKS_ROOMS.has(room)) redirect(`${base}/ajustes`)

  if (room === null) {
    return (
      <SimplePage width="narrow">
        <h1 className="sr-only">Ajustes</h1>
        <Suspense fallback={<PortadaSkeleton />}>
          <Portada ctx={ctx} />
        </Suspense>
      </SimplePage>
    )
  }

  const content: Record<RoomKey, () => ReactNode> = {
    accesos: () => <AccesosRoom ctx={ctx} />,
    cajas: () => <CajasRoom ctx={ctx} />,
    impuestos: () => <ImpuestosRoom ctx={ctx} />,
    // `participes` abre la misma habitación con la lista de CUIT desplegada.
    medios: () => <MediosRoom ctx={ctx} cuitOpen={readTab(sp.tab) === 'participes'} />,
    sas: () => <SasRoom ctx={ctx} />,
    'puntos-de-venta': () => <PuntosRoom ctx={ctx} />,
    arca: () => <ArcaRoom ctx={ctx} />,
    ejercicio: () => <EjercicioRoom ctx={ctx} />,
    integridad: () => <IntegridadRoom ctx={ctx} ran={sp.verificar === '1'} />,
  }

  return (
    <RoomFrame
      base={base}
      room={room}
      books={ctx.books}
      description={
        room === 'cajas' ? (
          <>
            Las cajas, los bancos y las billeteras del bar. Acá se agregan y se les cargan los
            datos; la plata y los movimientos se miran en{' '}
            <Link
              href={`${base}/cajas`}
              className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Caja
            </Link>
            .
          </>
        ) : room === 'medios' ? (
          // En el celular la bajada no se dibuja (queda para lectores): el título del panel ya lo
          // dice, y lo primero que tiene que verse son los medios.
          <span className="max-sm:sr-only">{ROOMS.medios.description}</span>
        ) : undefined
      }
    >
      <Suspense key={`${room}-${sp.verificar ?? ''}`} fallback={<RoomSkeleton room={room} />}>
        {content[room]()}
      </Suspense>
    </RoomFrame>
  )
}
