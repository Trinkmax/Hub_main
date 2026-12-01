'use client'

import { ArrowRight, CircleCheck, CircleDashed } from 'lucide-react'
import Link from 'next/link'
import { Panel } from '@/components/administracion/kit/panel'
import { BranchAwning } from '@/components/branches/awning'
import { useBranchScope } from '@/components/branches/branch-scope-provider'
import { Button } from '@/components/ui/button'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import type { OpeningBranchState } from '../_lib/opening-branches'
import '@/components/branches/branches.css'

/** «01/12/2026» de un instante, en Córdoba. */
function savedDay(instant: string): string {
  const date = new Date(instant)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Cordoba',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date)
}

/**
 * Los saldos iniciales de cada sucursal (01/12/2026): cuáles ya están y cuáles faltan. Cada una se carga UNA vez,
 * mirándola arriba: «Cargarlos» cambia el selector a esa sucursal (como elegirla arriba) y la pantalla muestra
 * su formulario. Lo que ya está lleva al asiento.
 */
export function OpeningBranches({
  tenantSlug,
  states,
  currentId,
  describe = true,
}: {
  tenantSlug: string
  states: readonly OpeningBranchState[]
  /** La que se mira (no se ofrece «Cargarlos» para ella: ya está en pantalla). */
  currentId: string | null
  /** La bajada del panel; sin ella cuando la página ya lo dice arriba. */
  describe?: boolean
}) {
  const context = useBranchScope()
  const colors = new Map(context?.scope.branches.map((b) => [b.id, b.color]) ?? [])
  const switching = context?.switching ?? false

  return (
    <Panel
      title="Saldos iniciales por sucursal"
      description={
        describe
          ? 'Cada sucursal carga los suyos una vez: lo que había en sus cajas y lo que les debía a sus proveedores.'
          : undefined
      }
    >
      <ul className="divide-y divide-border/60">
        {states.map(({ branch, doc }) => {
          const color = colors.get(branch.id)
          const loaded = doc !== null
          const who = doc?.createdByName?.trim()
          return (
            <li
              key={branch.id}
              className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-3">
                {loaded ? (
                  <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
                ) : (
                  <CircleDashed
                    className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                )}
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-medium">
                    {color ? <BranchAwning colors={[color]} className="h-3 w-[1.1rem]" /> : null}
                    <span className="truncate">{branch.name}</span>
                    {branch.id === currentId ? (
                      <span className="rounded-full bg-secondary px-1.5 py-px text-[11px] font-normal text-muted-foreground">
                        la que mirás
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground text-pretty">
                    {loaded && doc ? (
                      <>
                        Cargados el {savedDay(doc.createdAt)}
                        {who ? ` por ${who}` : ''} · {formatCentsShort(doc.totalCents)}
                        {doc.branchId === null ? ' · de todo el bar' : ''}
                      </>
                    ) : (
                      'Pendientes'
                    )}
                  </p>
                </div>
              </div>
              <div className="shrink-0 [&>*]:w-full sm:[&>*]:w-auto">
                {loaded && doc ? (
                  <Button asChild variant="outline" className="h-11 md:h-9">
                    <Link href={`/${tenantSlug}/administracion/comprobantes/${doc.id}`}>
                      Ver el asiento
                      {doc.seq ? <span className="text-muted-foreground">#{doc.seq}</span> : null}
                    </Link>
                  </Button>
                ) : branch.id !== currentId ? (
                  <Button
                    type="button"
                    className={cn('h-11 gap-1.5 md:h-9', switching && 'opacity-70')}
                    disabled={!context || switching}
                    onClick={() => context?.switchTo(branch.id)}
                  >
                    Cargarlos
                    <ArrowRight className="size-4" aria-hidden />
                  </Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

/**
 * La sucursal que se mira ya tiene sus saldos iniciales: lo dice, lleva al asiento y explica cómo se cambian
 * (como todo comprobante: se anula y se carga de nuevo). Abajo, las demás sucursales.
 */
export function OpeningBranchDone({
  tenantSlug,
  state,
}: {
  tenantSlug: string
  state: OpeningBranchState
}) {
  const { branch, doc } = state
  if (!doc) return null
  return (
    <div className="space-y-3">
      <h2 className="flex items-start gap-3 font-serif text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl">
        <CircleCheck className="mt-0.5 size-7 shrink-0 text-success sm:size-8" aria-hidden />
        {doc.branchId === null
          ? 'Los saldos iniciales de todo el bar ya están cargados.'
          : `Los saldos iniciales de ${branch.name} ya están cargados.`}
      </h2>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground text-pretty">
        Se guardaron el {savedDay(doc.createdAt)}
        {doc.createdByName ? ` (los cargó ${doc.createdByName})` : ''}. Para cambiarlos, anulá el
        asiento y cargalos de nuevo: se guardan una vez por sucursal.{' '}
        <Link
          href={`/${tenantSlug}/administracion/comprobantes/${doc.id}`}
          className="font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Ver el asiento{doc.seq ? ` #${doc.seq}` : ''}
        </Link>
      </p>
    </div>
  )
}
