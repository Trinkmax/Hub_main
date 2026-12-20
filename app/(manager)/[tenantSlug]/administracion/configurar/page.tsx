import { notFound, redirect } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { ReadOnlyNotice } from '@/components/administracion/read-only'
import { keepsBooks } from '@/lib/accounting/books'
import { buildPostingContext, loadPostingCatalog } from '@/lib/accounting/context'
import { buildSetup } from '@/lib/accounting/home'
import { ONBOARDING_HAVE_AT_HAND } from '@/lib/accounting/onboarding'
import { getAccountingSettings, settleQuery } from '@/lib/accounting/queries'
import { getOnboarding } from '@/lib/accounting/queries/onboarding'
import { listOpenings } from '@/lib/accounting/queries/openings'
import { getBranchScope } from '@/lib/branches/scope'
import { formatIsoDay, todayInCordoba } from '@/lib/dates'
import { listManagers } from '@/lib/salon/queries'
import {
  ACCOUNTING_READ_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  type TenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { OpeningBranchDone, OpeningBranches } from './_components/opening-branches'
import { OpeningStep } from './_components/opening-step'
import { SetupDone } from './_components/setup-done'
import { SetupRail } from './_components/setup-rail'
import { SetupWizard } from './_components/setup-wizard'
import {
  allBranchesOpened,
  namesList,
  type OpeningBranchState,
  openingBranchStates,
  sharedTreasuriesElsewhere,
  treasuriesForOpening,
} from './_lib/opening-branches'
import { configSteps, doneNextSteps } from './_lib/setup-next'
import { OPENING_RAIL_STEP, welcomeChecklist } from './_lib/wizard-steps'

export const metadata = { title: 'Puesta en marcha · Administración' }

/** «franco.perez@…» → «Franco.perez»: lo último que queda si no hay nombre. */
function nameFromEmail(email: string | null): string {
  const local = (email ?? '').split('@')[0]?.trim() ?? ''
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : ''
}

/** El nombre de la persona en el bar (el de Reservas), o el de su email. */
async function defaultDisplayName(access: TenantAccess): Promise<string> {
  try {
    const managers = await listManagers({ tenantId: access.tenant.id, onlyActive: false })
    const mine = managers.find((m) => m.user_id === access.user.id)
    if (mine?.display_name.trim()) return mine.display_name.trim().slice(0, 80)
  } catch (error) {
    console.error(
      '[administracion.configurar] nombre por defecto',
      error instanceof Error ? error.name : 'desconocido',
    )
  }
  return nameFromEmail(access.user.email).slice(0, 80)
}

/**
 * La puesta en marcha (H.3). Las tres ramas de siempre, con el mismo riel de
 * cinco pasos: antes de configurar, el asistente (pasos 1 a 4), solo para el
 * dueño que puede hacerla; ya configurada y con los saldos iniciales
 * pendientes, el paso 5; y ya resuelto, «Listo». No hay parámetros de URL:
 * todo link a `/configurar` cae en lo que toca. Ninguna página confía solo en
 * el layout: acá se vuelve a mirar el acceso.
 *
 * Con más de una sucursal (01/12/2026) el paso 5 es de la sucursal que se mira arriba: cada una carga sus
 * saldos iniciales una vez (sus cajas y lo que les debía a sus proveedores). Mirando «Todas», cada sucursal
 * con lo suyo y un botón para cargar lo que falta. Las cajas de todo el bar van con la principal.
 */
export default async function ConfigurarPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  const base = `/${tenantSlug}/administracion`

  let access: TenantAccess
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, ACCOUNTING_READ_ROLES)
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      redirect(`/login?reason=session&redirectTo=${encodeURIComponent(`${base}/configurar`)}`)
    }
    if (error instanceof RoleRequiredError || error instanceof TenantNotFoundError) notFound()
    throw error
  }

  const acc = access.accounting
  if (!acc.enabled) notFound()
  const today = todayInCordoba()

  // ─── Todavía sin configurar: el asistente ──────────────────────────────────
  if (!acc.setUp) {
    if (access.role !== 'owner' || !acc.canSetUp) notFound()
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="Puesta en marcha" description="La armás una vez, en unos 15 minutos." />
        <SetupWizard
          tenantSlug={tenantSlug}
          today={today}
          tenantName={access.tenant.name}
          defaultDisplayName={await defaultDisplayName(access)}
          haveAtHand={welcomeChecklist(ONBOARDING_HAVE_AT_HAND)}
        />
      </AdmPage>
    )
  }

  // ─── Configurada ───────────────────────────────────────────────────────────
  if (!acc.read) notFound()
  const back = { href: base, label: 'Resumen' }

  if (!acc.write) {
    return (
      <AdmPage width="compact">
        <AdmHeader title="Puesta en marcha" back={back} />
        <ReadOnlyNotice
          description="La puesta en marcha y los saldos iniciales los cargan los dueños. Con Contabilidad ves todo en el Resumen y en los libros."
          href={base}
          linkLabel="Ir al Resumen"
        />
      </AdmPage>
    )
  }

  const settings = await getAccountingSettings(access.tenant.id)
  if (!settings) notFound()

  // «Listo» de toda la puesta en marcha: lo próximo sale de la guía «Cómo arrancar»; si no carga, ese bloque no va.
  const setupDone = async () => {
    const onboarding = await settleQuery(getOnboarding(access.tenant.id, keepsBooks(access.tenant)))
    const strip =
      onboarding.ok && onboarding.data
        ? buildSetup({ summary: null, settings, onboarding: onboarding.data, canWrite: true, base })
        : null
    return (
      <SetupDone
        tenantSlug={tenantSlug}
        next={strip ? doneNextSteps(configSteps(strip)) : []}
        guideHref={strip?.guideHref}
      />
    )
  }

  // ─── Sucursales: cada una carga los suyos (01/12/2026) ─────────────────────
  const scope = await getBranchScope(tenantSlug)
  const multi = scope.multi && settings.openingStatus !== 'skipped'
  let states: OpeningBranchState[] = []
  if (multi) {
    states = openingBranchStates(
      scope.branches.map((b) => ({ id: b.id, name: b.name, isDefault: b.isDefault })),
      await listOpenings(access.tenant.id),
    )
  }
  const viewed = multi ? (scope.current ?? null) : null
  const viewedState = viewed ? (states.find((s) => s.branch.id === viewed.id) ?? null) : null

  // ─── Listo ─────────────────────────────────────────────────────────────────
  if (!multi && settings.openingStatus !== 'pending') {
    return (
      <AdmPage width="compact">
        <AdmHeader title="Puesta en marcha" back={back} />
        {await setupDone()}
      </AdmPage>
    )
  }

  // Mirando «Todas»: cada sucursal con lo suyo. Mirando una que ya los cargó: que ya está y las demás.
  if (multi && (!viewed || viewedState?.doc)) {
    const all = allBranchesOpened(states)
    return (
      <AdmPage width="compact">
        <AdmHeader
          title={all ? 'Puesta en marcha' : 'Saldos iniciales'}
          description={
            all
              ? undefined
              : `Lo que había en cada caja y lo que se debía al empezar el ${formatIsoDay(settings.booksStartDate)}. Cada sucursal los carga una vez.`
          }
          back={back}
        />
        {all ? await setupDone() : null}
        {/* Con todas cargadas, «Listo» ya lo dice y el panel muestra cada una. */}
        {viewedState && !all ? (
          <OpeningBranchDone tenantSlug={tenantSlug} state={viewedState} />
        ) : null}
        <OpeningBranches
          tenantSlug={tenantSlug}
          states={states}
          currentId={viewed?.id ?? null}
          describe={all}
        />
      </AdmPage>
    )
  }

  // ─── Paso 5: saldos iniciales (de la sucursal que se mira, si hay varias) ──
  const catalog = await loadPostingCatalog(access.tenant.id)
  const ctx = buildPostingContext(catalog)
  const activeTreasuries = catalog.treasuries
    .filter((t) => t.active)
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'es'))
  const branch = viewed ? { id: viewed.id, isDefault: viewed.isDefault } : null
  const treasuries = treasuriesForOpening(activeTreasuries, branch).map((t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
  }))
  const elsewhere = sharedTreasuriesElsewhere(activeTreasuries, branch)
  const mainName = scope.branches.find((b) => b.isDefault)?.name ?? 'la principal'
  const accounts = catalog.accounts.map((a) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    postable: a.postable,
    active: a.active,
    description: a.description,
  }))
  const otherAccountIds = catalog.accounts
    .filter(
      (a) =>
        a.postable &&
        a.active &&
        a.manualSelectable &&
        !a.requiresParty &&
        !a.isTreasury &&
        a.systemKey !== 'opening_equity' &&
        a.systemKey !== 'share_capital',
    )
    .map((a) => a.id)

  return (
    <AdmPage width="comfortable">
      <AdmHeader
        // Corto: en el celular el título se achica arriba, al lado del selector (que ya dice la sucursal).
        title="Saldos iniciales"
        description={
          viewed
            ? `Lo que había en cada caja de ${viewed.name} y lo que se debía al empezar el ${formatIsoDay(settings.booksStartDate)}. Cada sucursal los carga una vez.`
            : `Lo que había en cada caja y lo que se debía al empezar el ${formatIsoDay(settings.booksStartDate)}. Se carga una sola vez.`
        }
        back={back}
      />
      <SetupRail current={OPENING_RAIL_STEP} orientation="horizontal" className="max-w-md" />
      <OpeningStep
        tenantSlug={tenantSlug}
        booksStartDate={settings.booksStartDate}
        treasuries={treasuries}
        ctx={ctx}
        accounts={accounts}
        otherAccountIds={otherAccountIds}
        loadedSinceStart={settings.hasDocuments}
        branch={viewed ? { id: viewed.id, name: viewed.name } : null}
        // «Arrancar en cero» es de todo el bar: solo mientras ninguna sucursal cargó los suyos.
        canSkip={settings.openingStatus === 'pending'}
        sharedNote={
          elsewhere.length > 0
            ? `${namesList(elsewhere.map((t) => t.name))} ${elsewhere.length === 1 ? 'es' : 'son'} de todo el bar: ${elsewhere.length === 1 ? 'va' : 'van'} con los saldos iniciales de ${mainName}.`
            : null
        }
      />
      {multi ? (
        <OpeningBranches tenantSlug={tenantSlug} states={states} currentId={viewed?.id ?? null} />
      ) : null}
    </AdmPage>
  )
}
