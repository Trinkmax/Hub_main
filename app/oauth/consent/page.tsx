import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { BrandWordmarkLarge } from '@/components/shell/brand-mark'
import { Button } from '@/components/ui/button'
import { canonicalAppUrl } from '@/lib/canonical-url'
import { type Consent, readConsent } from '@/lib/mcp/consent'
import { requestOrigin } from '@/lib/mcp/url'
import { NOTHING_TO_SEE } from '@/lib/mcp/words'
import { getCurrentUser } from '@/lib/tenant'
import { switchAccountAction } from './actions'
import { ConsentPanel } from './consent-panel'

/**
 * «Claude quiere entrar a HUB con tu credencial»: la manda Supabase Auth cuando alguien agrega HUB en su Claude
 * (docs/features/claude.md). Se abre casi siempre en el celular, en el navegador de adentro de la app de Claude: todo
 * entra en una pantalla. Sin sesión, el proxy lleva antes a ingresar y vuelve acá.
 */

export const metadata: Metadata = {
  title: 'Conectar Claude — HUB',
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ authorization_id?: string | string[] }>
}) {
  const { authorization_id: raw } = await searchParams
  const authorizationId = typeof raw === 'string' ? raw : ''
  const consent = await readConsent(
    authorizationId,
    requestOrigin(await headers(), canonicalAppUrl()),
  )

  return (
    <main className="bg-app-gradient relative flex min-h-dvh justify-center overflow-hidden px-5 pt-[calc(env(safe-area-inset-top)+2.25rem)] pb-[calc(env(safe-area-inset-bottom)+1.25rem)] sm:items-center sm:pt-9 sm:pb-2">
      <div className="w-full max-w-[25rem]">
        {consent.kind === 'ready' ? (
          <ConsentPanel
            authorizationId={authorizationId}
            holder={consent.holder}
            surface={consent.surface}
            returnsTo={consent.returnsTo}
            asksPassword={consent.asksPassword}
          />
        ) : (
          <NotNow consent={consent} authorizationId={authorizationId} />
        )}
      </div>
    </main>
  )
}

function words(consent: Exclude<Consent, { kind: 'ready' }>): {
  title: string
  body: string
  /** ¿Con otra cuenta podría andar? */
  switches: boolean
} {
  switch (consent.kind) {
    case 'gone':
      return {
        title: 'Este pedido ya no sirve',
        body: 'Duran diez minutos y se usan una sola vez. Volvé a Claude y tocá «Conectar» de nuevo.',
        switches: false,
      }
    case 'stranger':
      return {
        title: 'Esto no lo pide Claude',
        body: `Otra app quiso entrar a HUB${
          consent.returnsTo ? ` (la respuesta iba a ${consent.returnsTo})` : ''
        } y no le dimos nada. Si no sabés de dónde salió, cerrá esta ventana.`,
        switches: false,
      }
    case 'misaddressed':
      return {
        title: 'Esa dirección no es la de HUB',
        body: 'Copiala de nuevo desde tu menú de HUB, en «HUB en Claude», y agregala otra vez.',
        switches: false,
      }
    case 'outsider':
      return {
        title: 'Esta cuenta no es de ese bar',
        body: 'Para conectar Claude entrá con el usuario que usás para trabajar.',
        switches: true,
      }
    case 'closed':
      switch (consent.reason) {
        case 'off':
          return {
            title: `En ${consent.barName} todavía no está prendido`,
            body: 'HUB en Claude lo prende quien administra el sistema. Apenas esté, volvé a tocar «Conectar».',
            switches: false,
          }
        case 'empty':
          return { ...NOTHING_TO_SEE, switches: true }
        case 'forbidden':
          return {
            title: 'Tu credencial no abre Claude',
            // Con espacios duros: que un «›» no quede solo al empezar un renglón.
            body: 'Un dueño te lo habilita en Configuración\u00a0› Equipo\u00a0› Roles, con «HUB en Claude». Después volvé a tocar «Conectar».',
            switches: true,
          }
      }
  }
}

async function NotNow({
  consent,
  authorizationId,
}: {
  consent: Exclude<Consent, { kind: 'ready' }>
  authorizationId: string
}) {
  const { title, body, switches } = words(consent)
  const user = switches ? await getCurrentUser() : null
  return (
    <div className="space-y-6 text-center">
      <BrandWordmarkLarge />
      <div className="space-y-2">
        <h1 className="font-serif text-2xl leading-tight font-semibold tracking-tight text-balance">
          {title}
        </h1>
        <p className="text-sm text-muted-foreground text-balance">{body}</p>
      </div>
      <div className="space-y-2">
        {switches ? (
          <form action={switchAccountAction.bind(null, authorizationId)}>
            <Button type="submit" size="lg" className="h-12 w-full text-base">
              Entrar con otra cuenta
            </Button>
          </form>
        ) : null}
        <Button asChild size="lg" variant={switches ? 'ghost' : 'outline'} className="h-11 w-full">
          <Link href="/">Ir a HUB</Link>
        </Button>
      </div>
      {user?.email ? (
        <p className="text-xs text-muted-foreground">Entraste como {user.email}</p>
      ) : null}
    </div>
  )
}
