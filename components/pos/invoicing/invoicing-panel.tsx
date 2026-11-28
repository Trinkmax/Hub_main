'use client'

import {
  ArrowRight,
  Cable,
  Check,
  Eye,
  LoaderCircle,
  Printer,
  ReceiptText,
  Search,
  Store,
  TriangleAlert,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Panel } from '@/components/administracion/kit/panel'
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
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { saveArcaSettings } from '@/lib/arca/actions'
import { formatCuit, padPv } from '@/lib/fiscal'
import { formatCentsShort } from '@/lib/money'
import { emitterCuit, invoicingEnvironment } from '@/lib/pos/invoice/model'
import {
  type ArcaPointOfSale,
  listArcaPointsOfSale,
  saveBranchInvoicing,
} from '@/lib/pos/invoice/settings-actions'
import type { BranchInvoicing, InvoicingSetup } from '@/lib/pos/invoice/setup'
import { cn } from '@/lib/utils'

/**
 * «Factura electrónica con ARCA» en los ajustes del punto de venta (pedido de Nacho, 28/11/2026: «muy sencilla
 * la integración de todo lo referido a ARCA, bien claro, simple»).
 *
 * Tres pasos que se ven de un vistazo, cada uno se marca solo cuando está:
 *   1. ARCA conectado (lo hace un socio con la clave fiscal, en la guía de siempre);
 *   2. los datos que van en el tique (razón social, CUIT, Ingresos Brutos, inicio de actividades);
 *   3. cada sucursal con su punto de venta: se buscan en ARCA y se elige tocando. Ahí se prende.
 * «Ver cómo sale» muestra la factura de la comandera con los datos del bar, antes de prender nada.
 */

type Props = {
  slug: string
  setup: InvoicingSetup
  /** El tique de ejemplo ya dibujado (HTML), con los datos del bar. */
  previewHtml: string | null
}

const IVA_TEXT: Readonly<Record<string, string>> = {
  responsable_inscripto: 'Responsable inscripto',
  monotributo: 'Monotributo',
  exento: 'Exento',
}

function StepMark({ done, n }: { done: boolean; n: number }) {
  return (
    <span
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold',
        done ? 'bg-primary text-primary-foreground' : 'bg-secondary text-foreground',
      )}
      aria-hidden
    >
      {done ? <Check className="size-4" strokeWidth={3} /> : n}
    </span>
  )
}

function Step({
  n,
  done,
  title,
  children,
  action,
}: {
  n: number
  done: boolean
  title: string
  children?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <li className="flex gap-3 py-3 first:pt-0" data-done={done || undefined}>
      <StepMark done={done} n={n} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold leading-snug">
          {title}
          <span className="sr-only">{done ? ' (listo)' : ' (falta)'}</span>
        </p>
        {children ? (
          <div className="mt-0.5 text-sm text-muted-foreground text-pretty">{children}</div>
        ) : null}
      </div>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
    </li>
  )
}

export function InvoicingPanel({ slug, setup, previewHtml }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [points, setPoints] = useState<ArcaPointOfSale[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [busyBranch, setBusyBranch] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const [confirmFor, setConfirmFor] = useState<BranchInvoicing | null>(null)

  const prod = setup.connections.produccion
  // El bar de ejemplo factura de prueba (homologación); uno de verdad, en producción.
  const environment = invoicingEnvironment(setup.connections)
  const conn = setup.connections[environment]
  const connected = conn?.status === 'connected'
  const issuer = setup.issuer
  // La factura sale con la CUIT conectada con ARCA: si los datos fiscales dicen otra, algo está mal cargado.
  const otherCuit =
    connected &&
    issuer?.cuit &&
    conn?.representedCuit &&
    emitterCuit(issuer.cuit, null) !== emitterCuit(conn.representedCuit, null)
      ? conn.representedCuit
      : null
  const missing = [
    issuer?.cuit ? null : 'la CUIT',
    issuer?.iibbNumber ? null : 'Ingresos Brutos',
    issuer?.activityStartDate ? null : 'el inicio de actividades',
  ].filter((x): x is string => x !== null)
  const branchesWithoutAddress = setup.branches.filter((b) => !b.address).map((b) => b.name)
  const dataOk = missing.length === 0
  const anyOn = setup.branches.some((b) => b.enabled)
  const guideHref = `/${slug}/administracion/ajustes/arca`
  const arcaHref = `/${slug}/administracion/ajustes?tab=arca`
  const sasHref = `/${slug}/administracion/ajustes?tab=sas`

  const findPoints = async () => {
    setSearching(true)
    const result = await listArcaPointsOfSale(slug, environment)
    setSearching(false)
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    setPoints(result.data.points)
    if (result.data.points.length === 0) {
      toast('ARCA no tiene puntos de venta de web services para esta CUIT', {
        description: 'Creá uno («RECE para aplicativo y web services») y volvé a buscar.',
      })
    }
  }

  const save = async (
    branch: BranchInvoicing,
    patch: Parameters<typeof saveBranchInvoicing>[2],
    done?: string,
  ) => {
    setBusyBranch(branch.id)
    const result = await saveBranchInvoicing(slug, branch.id, { environment, ...patch })
    setBusyBranch(null)
    if (!result.ok) {
      toast.error(result.message)
      return false
    }
    if (done) toast.success(done)
    startTransition(() => router.refresh())
    return true
  }

  /** Prender una sucursal; si la emisión de producción está apagada, primero se confirma y se prende. */
  const turnOn = async (branch: BranchInvoicing) => {
    if (environment === 'produccion' && prod && !prod.emissionEnabled) {
      setConfirmFor(branch)
      return
    }
    await save(branch, { enabled: true }, `${branch.name} factura sola desde ahora`)
  }

  const confirmAndTurnOn = async () => {
    const branch = confirmFor
    if (!branch) return
    setBusyBranch(branch.id)
    const result = await saveArcaSettings(slug, {
      environment: 'produccion',
      emissionEnabled: true,
    })
    if (!result.ok) {
      setBusyBranch(null)
      toast.error(result.message)
      return
    }
    setConfirmFor(null)
    await save(branch, { enabled: true }, `${branch.name} factura sola desde ahora`)
  }

  return (
    <Panel
      id="factura"
      title="Factura electrónica con ARCA"
      description="Cada cobro «con factura» se factura solo con ARCA y sale por la comandera de la barra, con el detalle de la cuenta. Quien cobra no tiene que hacer nada."
      action={
        previewHtml ? (
          <button
            type="button"
            onClick={() => setPreview(true)}
            className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-sm font-medium shadow-xs transition hover:bg-secondary"
            data-testid="invoicing-preview"
          >
            <Eye className="size-4" aria-hidden />
            Ver cómo sale
          </button>
        ) : null
      }
    >
      {!setup.canSeeConnection ? (
        <div className="mt-4 space-y-3" data-testid="invoicing-readonly">
          {setup.branches.map((branch) => (
            <p key={branch.id} className="flex items-center gap-2 text-sm">
              <Store className="size-4 text-muted-foreground" aria-hidden />
              <b>{branch.name}</b>
              <span className="text-muted-foreground">
                {branch.enabled
                  ? `factura sola · punto de venta ${padPv(branch.pointOfSale ?? 0, 4)}`
                  : 'todavía no factura sola'}
              </span>
            </p>
          ))}
          <p className="text-sm text-muted-foreground">
            La conexión con ARCA la maneja un socio con acceso completo a Administración.
          </p>
        </div>
      ) : (
        <ol className="mt-4 divide-y" data-testid="invoicing-steps">
          <Step
            n={1}
            done={connected}
            title={connected ? 'ARCA está conectado' : 'Conectar el bar con ARCA'}
            action={
              connected ? null : (
                <Link
                  href={guideHref}
                  className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground shadow-xs"
                  data-testid="invoicing-connect"
                >
                  <Cable className="size-4" aria-hidden />
                  Conectar
                </Link>
              )
            }
          >
            {connected ? (
              <>
                {issuer?.legalName ?? 'La SAS'}
                {conn?.representedCuit ? ` · CUIT ${formatCuit(conn.representedCuit)}` : ''}
                {environment === 'homologacion' ? ' · de prueba (homologación)' : ''}.{' '}
                <Link
                  href={arcaHref}
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  Ver la conexión
                </Link>
              </>
            ) : (
              <>
                Lo hace una vez quien tiene la clave fiscal de la SAS: subir un certificado,
                autorizar la factura electrónica y crear un punto de venta por sucursal. La guía
                lleva de la mano (unos 40 minutos).
              </>
            )}
          </Step>

          <Step
            n={2}
            done={dataOk && branchesWithoutAddress.length === 0 && !otherCuit}
            title="Los datos que van en la factura"
            action={
              dataOk ? null : (
                <Link
                  href={sasHref}
                  className="inline-flex items-center gap-1 rounded-full border bg-background px-3 py-1.5 text-sm font-medium shadow-xs"
                >
                  Completar
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              )
            }
          >
            {dataOk ? (
              <>
                {issuer?.legalName} · CUIT {formatCuit(issuer?.cuit ?? '')} ·{' '}
                {IVA_TEXT[issuer?.ivaCondition ?? ''] ?? 'Responsable inscripto'} · Ingresos Brutos{' '}
                {issuer?.iibbNumber}.
              </>
            ) : (
              <>Faltan {missing.join(', ')}: ARCA los pide impresos en cada factura.</>
            )}
            {otherCuit ? (
              <span
                className="mt-1 block text-amber-800 dark:text-amber-300"
                data-testid="invoicing-cuit-mismatch"
              >
                Esta CUIT no es la conectada con ARCA ({formatCuit(otherCuit)}): las facturas salen
                con la de ARCA. Corregí la que esté mal.
              </span>
            ) : null}
            {branchesWithoutAddress.length > 0 ? (
              <span className="mt-1 block text-amber-800 dark:text-amber-300">
                Falta la dirección de {branchesWithoutAddress.join(' y ')} (va como domicilio
                comercial): se carga en Sucursales.
              </span>
            ) : null}
          </Step>

          <Step
            n={3}
            done={anyOn}
            title="Cada sucursal con su punto de venta"
            action={
              connected && setup.canEdit ? (
                <button
                  type="button"
                  onClick={() => void findPoints()}
                  disabled={searching}
                  className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-sm font-medium shadow-xs disabled:opacity-60"
                  data-testid="invoicing-find-points"
                >
                  {searching ? (
                    <LoaderCircle className="size-4 animate-spin" aria-hidden />
                  ) : (
                    <Search className="size-4" aria-hidden />
                  )}
                  Buscar en ARCA
                </button>
              ) : null
            }
          >
            En ARCA cada local tiene su punto de venta («RECE para aplicativo y web services», con
            la dirección del local). Elegí el de cada sucursal y prendela.
            <div className="mt-3 space-y-3">
              {setup.branches.map((branch) => (
                <BranchRow
                  key={branch.id}
                  branch={branch}
                  points={points}
                  canEdit={setup.canEdit && connected}
                  busy={busyBranch === branch.id || pending}
                  taken={setup.branches
                    .filter((b) => b.id !== branch.id && b.pointOfSale !== null)
                    .map((b) => b.pointOfSale as number)}
                  onPoint={(pointOfSale) =>
                    void save(
                      branch,
                      { pointOfSale },
                      `Punto de venta ${padPv(pointOfSale, 4)} para ${branch.name}`,
                    )
                  }
                  onEnabled={(on) =>
                    on
                      ? void turnOn(branch)
                      : void save(
                          branch,
                          { enabled: false },
                          `${branch.name} dejó de facturar sola`,
                        )
                  }
                  onAutoPrint={(on) => void save(branch, { autoPrint: on })}
                />
              ))}
            </div>
          </Step>
        </ol>
      )}

      <AlertDialog open={confirmFor !== null} onOpenChange={(open) => !open && setConfirmFor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Facturar de verdad con ARCA?</AlertDialogTitle>
            <AlertDialogDescription>
              Desde ahora, cada cobro «con factura» de {confirmFor?.name} sale con CAE de ARCA: es
              una factura real, que no se borra (si un cobro se anula, se hace sola la nota de
              crédito).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Todavía no</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void confirmAndTurnOn()}
              data-testid="invoicing-confirm"
            >
              Sí, facturar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={preview} onOpenChange={setPreview}>
        <DialogContent className="max-w-sm gap-3 p-4" data-testid="invoicing-preview-dialog">
          <DialogTitle className="font-serif text-lg">
            Así sale por la comandera de la barra
          </DialogTitle>
          <DialogDescription>
            Un ejemplo con los datos del bar. La de verdad lleva el número, el CAE y el QR que da
            ARCA.
          </DialogDescription>
          {previewHtml ? (
            <iframe
              title="Factura de ejemplo"
              srcDoc={previewHtml}
              sandbox=""
              className="h-[34rem] w-full rounded-lg border bg-[#d9d6cf]"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Panel>
  )
}

function BranchRow({
  branch,
  points,
  canEdit,
  busy,
  taken,
  onPoint,
  onEnabled,
  onAutoPrint,
}: {
  branch: BranchInvoicing
  points: ArcaPointOfSale[] | null
  canEdit: boolean
  busy: boolean
  /** Los puntos de venta que ya usan otras sucursales. */
  taken: number[]
  onPoint: (pointOfSale: number) => void
  onEnabled: (on: boolean) => void
  onAutoPrint: (on: boolean) => void
}) {
  const [typed, setTyped] = useState('')
  const typedNumber = Number(typed)
  const typedOk = /^\d{1,5}$/.test(typed) && typedNumber >= 1 && typedNumber <= 99998
  const { today } = branch
  return (
    <div
      className={cn(
        'rounded-xl p-3',
        branch.enabled ? 'bg-primary/5 ring-1 ring-primary/25' : 'bg-secondary/50',
      )}
      data-testid="invoicing-branch"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Store className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-tight">{branch.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {branch.address ?? 'Sin dirección cargada'}
          </p>
        </div>
        <span
          className={cn(
            'rounded-lg px-2.5 py-1 font-mono text-sm font-bold tabular-nums',
            branch.pointOfSale ? 'bg-background ring-1 ring-border' : 'text-muted-foreground',
          )}
        >
          {branch.pointOfSale ? `PV ${padPv(branch.pointOfSale, 4)}` : 'Sin PV'}
        </span>
        <div className="flex items-center gap-2 text-sm font-medium">
          <Switch
            checked={branch.enabled}
            disabled={!canEdit || busy || (!branch.enabled && branch.pointOfSale === null)}
            onCheckedChange={(on) => onEnabled(on)}
            aria-label={`Factura sola en ${branch.name}`}
            data-testid="invoicing-branch-enabled"
          />
          Factura sola
        </div>
      </div>

      {canEdit && points ? (
        <fieldset className="mt-3 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
          <legend className="sr-only">Puntos de venta para {branch.name}</legend>
          {points.map((point) => {
            const mine = branch.pointOfSale === point.number
            const other = taken.includes(point.number)
            return (
              <button
                key={point.number}
                type="button"
                disabled={!point.usable || other || busy}
                aria-pressed={mine}
                onClick={() => onPoint(point.number)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-semibold tabular-nums ring-1 transition',
                  mine
                    ? 'bg-primary text-primary-foreground ring-primary'
                    : 'bg-background ring-border hover:bg-secondary',
                  (!point.usable || other) && 'opacity-55',
                )}
                title={point.note ?? (other ? 'Lo usa otra sucursal' : undefined)}
              >
                {mine ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : null}
                {padPv(point.number, 4)}
                {point.note || other ? (
                  <small className="font-normal">· {other ? 'otra sucursal' : point.note}</small>
                ) : null}
              </button>
            )
          })}
        </fieldset>
      ) : null}

      {canEdit && !branch.pointOfSale && !points ? (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (typedOk) onPoint(typedNumber)
          }}
        >
          <label htmlFor={`pv-${branch.id}`} className="text-sm text-muted-foreground">
            O escribí el número:
          </label>
          <input
            id={`pv-${branch.id}`}
            inputMode="numeric"
            value={typed}
            onChange={(event) => setTyped(event.target.value.replace(/\D/g, '').slice(0, 5))}
            className="w-24 rounded-lg border bg-background px-2.5 py-1.5 font-mono text-sm tabular-nums"
            placeholder="0003"
          />
          <button
            type="submit"
            disabled={!typedOk || busy}
            className="rounded-full border bg-background px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          >
            Usar
          </button>
        </form>
      ) : null}

      {branch.enabled ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <div className="flex items-center gap-2">
            <Switch
              checked={branch.autoPrint}
              disabled={!canEdit || busy}
              onCheckedChange={(on) => onAutoPrint(on)}
              aria-label="La factura sale sola por la comandera de la barra"
            />
            <Printer className="size-4 text-muted-foreground" aria-hidden />
            Sale sola por la comandera de la barra
          </div>
          <span
            className="flex items-center gap-1.5 text-muted-foreground"
            data-testid="invoicing-today"
          >
            <ReceiptText className="size-4" aria-hidden />
            Hoy: {today.authorized} {today.authorized === 1 ? 'factura' : 'facturas'} ·{' '}
            {formatCentsShort(today.totalCents)}
            {today.moving > 0 ? ` · ${today.moving} en camino` : ''}
          </span>
          {today.failed > 0 ? (
            <span className="flex items-center gap-1.5 font-medium text-destructive">
              <TriangleAlert className="size-4" aria-hidden />
              {today.failed} sin hacer: mirá la cuenta de esas mesas
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
