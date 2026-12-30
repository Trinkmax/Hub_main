import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { headers } from 'next/headers'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ConnectionList } from '@/components/claude/connections'
import { PersonCredential } from '@/components/claude/credential'
import { ExampleQuestions } from '@/components/claude/examples'
import { TicketDesk } from '@/components/claude/ticket-desk'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { PageShell } from '@/components/ui/page-shell'
import { canonicalAppUrl } from '@/lib/canonical-url'
import { type ClaudePanel, loadClaudePanel } from '@/lib/mcp/panel'
import { requestOrigin } from '@/lib/mcp/url'
import { NOTHING_TO_SEE } from '@/lib/mcp/words'
import { isFeatureEnabled } from '@/lib/platform/features'
import { can, requireTenantAccess, TenantNotFoundError } from '@/lib/tenant'
import { cutConnectionAction, decideTicketAction, undoTicketAction } from './actions'

export const metadata = { title: 'Claude' }

// Lo que espera un OK cambia mientras se mira: nada que prerenderizar.
export const dynamic = 'force-dynamic'

/**
 * HUB en Claude, del lado del panel (docs/features/claude.md): conectarlo, confirmar lo que dejó preparado y ver dónde
 * está prestada la credencial. `?tique=<id>` es el link que da Claude para confirmar uno.
 */
export default async function ClaudePage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ tique?: string | string[] }>
}) {
  const [{ tenantSlug: slug }, { tique }] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(slug)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    throw error
  }
  const on = isFeatureEnabled(access.tenant, 'claude')
  // Apagado, lo ve quien administra el sistema, para prepararlo.
  if (!can(access, 'claude') || (!on && !access.isPlatformAdmin)) notFound()

  const panel = await loadClaudePanel(slug, {
    origin: requestOrigin(await headers(), canonicalAppUrl()),
    ticketId: typeof tique === 'string' ? tique : null,
  })
  const { holder, install, mine, team, tickets, examples } = panel
  // Un ingreso que quedó a medias no es tenerlo andando: se ofrece conectarlo igual.
  const connected = mine.some((connection) => connection.used !== null)
  // Un rol que trabaja solo en el salón: no hay para qué conectarlo.
  const useful = holder.opens.length > 0

  return (
    <PageShell width="comfortable" className="py-5 sm:py-8">
      <div className="grid gap-x-12 gap-y-9 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-8">
          <TicketDesk
            open={tickets.open}
            past={tickets.past}
            quiet={quietWords(panel)}
            notices={<Notices missing={tickets.missing} barIsOff={!on} />}
            decide={decideTicketAction.bind(null, slug)}
            undo={undoTicketAction.bind(null, slug)}
          />

          {useful && !connected ? <Connect install={install} /> : null}

          {examples.length > 0 ? (
            <section aria-labelledby="claude-ask" className="space-y-3">
              <h2 id="claude-ask" className="font-serif text-lg font-semibold tracking-tight">
                {connected ? 'Probá con' : 'Qué le podés pedir'}
              </h2>
              <ExampleQuestions questions={examples} />
            </section>
          ) : null}

          {useful && connected ? <Connect install={install} again /> : null}

          {team ? <Team team={team} slug={slug} /> : null}
        </div>

        <PersonCredential
          holder={holder}
          hanging="lg"
          detailed
          stamp={connected ? 'on' : null}
          className="lg:pt-6"
        >
          {mine.length > 0 ? (
            <div className="border-t border-border/60 pt-3.5">
              <ConnectionList connections={mine} cut={cutConnectionAction.bind(null, slug)} />
            </div>
          ) : null}
        </PersonCredential>
      </div>
    </PageShell>
  )
}

/** Lo que dice arriba cuando no hay nada esperando un OK. */
function quietWords({ holder, mine }: ClaudePanel): { title: string; body: string } {
  if (holder.opens.length === 0) return NOTHING_TO_SEE
  if (mine[0]?.used) {
    return {
      title: 'HUB está en tu Claude',
      body: `Lo usaste ${mine[0].used}. Preguntale lo que quieras del bar.`,
    }
  }
  return {
    title: 'Llevá HUB a tu Claude',
    body: 'Preguntale por el bar desde el chat, en la compu o en el celular. Lo que haya que cargar te lo deja preparado, y se guarda cuando lo confirmás vos.',
  }
}

function Notices({ missing, barIsOff }: { missing: boolean; barIsOff: boolean }) {
  return (
    <>
      {missing ? (
        <p role="status" className="text-sm font-medium text-warning-text">
          El tique que buscabas no es de tu usuario, o ya no está.
        </p>
      ) : null}
      {barIsOff ? (
        <p role="status" className="text-sm font-medium text-warning-text">
          En este bar está apagado: se prende en /admin. Hasta entonces, a nadie le conecta.
        </p>
      ) : null}
    </>
  )
}

const STEPS = [
  'Se abre tu Claude con todo escrito: tocá «Agregar» y después «Conectar».',
  'Poné tu contraseña de HUB y tocá «Permitir».',
  'La primera vez Claude pide permiso para usar cada cosa. Podés poner «Permitir siempre»: igual no guarda nada sin tu OK.',
] as const

/** Conectarlo: un botón con la dirección ya escrita y tres pasos. Conectado, queda plegado para otra compu. */
function Connect({ install, again = false }: { install: ClaudePanel['install']; again?: boolean }) {
  const other = (
    <details className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        {again ? 'Conectarlo en otro lado' : 'Otras formas de conectarlo'}
        <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      <dl className="mt-1 space-y-4 text-sm">
        {again ? (
          <Way title="Claude">
            <a
              href={install.link}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline underline-offset-4"
            >
              Agregarlo en otra cuenta
            </a>
            . En la compu y en el celular con la misma cuenta ya lo tenés.
          </Way>
        ) : null}
        <Way title="A mano">
          Es un conector personalizado, con esta dirección:
          <Copyable value={install.url} label="Copiar la dirección" />
        </Way>
        <Way title="Claude de una empresa (Team o Enterprise)">
          Lo{' '}
          <a
            href={install.teamLink}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline underline-offset-4"
          >
            agrega quien lo administra
          </a>{' '}
          y después cada uno entra con su usuario de HUB.
        </Way>
        <Way title="Claude Code">
          <Copyable value={install.command} label="Copiar el comando" />
        </Way>
      </dl>
    </details>
  )
  if (again) return other

  return (
    <section aria-label="Conectarlo" className="space-y-5">
      <div className="space-y-2">
        <Button asChild size="lg" className="h-12 px-6 text-base max-sm:w-full">
          <a href={install.link} target="_blank" rel="noreferrer">
            Agregar a Claude
            <ArrowUpRight aria-hidden className="size-4" />
          </a>
        </Button>
        <p className="text-sm text-muted-foreground text-pretty">
          Sirve cualquier plan, también el gratis.
          <span className="sm:hidden">
            {' '}
            Conviene hacerlo en una compu: después lo tenés también en el celular.
          </span>
        </p>
      </div>
      <ol className="max-w-xl space-y-3">
        {STEPS.map((step, index) => (
          <li key={step} className="flex gap-3 text-sm leading-snug">
            <span
              aria-hidden
              className="w-4 shrink-0 text-right font-serif text-lg leading-none font-semibold text-primary tabular-nums"
            >
              {index + 1}
            </span>
            <span className="text-pretty">{step}</span>
          </li>
        ))}
      </ol>
      {other}
    </section>
  )
}

function Way({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{title}</dt>
      <dd className="mt-0.5 text-muted-foreground text-pretty">{children}</dd>
    </div>
  )
}

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <span className="mt-1.5 flex max-w-xl items-center gap-2">
      <code className="min-w-0 flex-1 rounded-md bg-secondary/70 px-3 py-2 font-mono text-xs break-all text-foreground">
        {value}
      </code>
      <CopyButton value={value} label={label} iconOnly failedMessage="No se pudo copiar." />
    </span>
  )
}

/** Quién más lo tiene conectado: lo ve un dueño, y lo puede cortar. */
function Team({ team, slug }: { team: NonNullable<ClaudePanel['team']>; slug: string }) {
  return (
    <section aria-labelledby="claude-team" className="space-y-3">
      <h2 id="claude-team" className="font-serif text-lg font-semibold tracking-tight">
        {team.length > 0 ? 'Quién más lo usa' : 'Por ahora, en tu equipo no lo usa nadie más'}
      </h2>
      {team.length > 0 ? (
        <ul className="divide-y divide-border/60">
          {team.map((mate) => (
            <li
              key={mate.userId}
              className="grid gap-x-6 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-center"
            >
              <span className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                  style={{ backgroundColor: mate.color }}
                >
                  {mate.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 text-sm leading-tight">
                  <span className="block truncate font-medium">{mate.name}</span>
                  <span className="text-xs text-muted-foreground">{mate.roleLabel}</span>
                </span>
              </span>
              <ConnectionList
                connections={mate.connections}
                cut={cutConnectionAction.bind(null, slug)}
                owner={mate.name}
              />
            </li>
          ))}
        </ul>
      ) : null}
      <p className="max-w-xl text-sm text-muted-foreground text-pretty">
        Los socios lo pueden conectar siempre. Para el resto, prendé «HUB en Claude» en su{' '}
        <Link
          href={`/${slug}/configuracion/roles`}
          className="font-medium text-foreground underline underline-offset-4"
        >
          rol
        </Link>
        : cada uno ve solo lo que ya puede ver acá.
      </p>
    </section>
  )
}
