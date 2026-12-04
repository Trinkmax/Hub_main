import { CloudOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { fetchWhatsAppProfile, humanizeProfileError } from '@/lib/meta/business-profile'
import type { WhatsAppChannelLike } from '@/lib/meta/whatsapp'
import { RetryButton } from './_retry-button'
import { WhatsAppProfileEditor } from './_whatsapp-profile-editor'

/**
 * «Cómo te ven en WhatsApp»: la foto, el nombre y los datos del número del bar.
 *
 * Pedido de Nacho Badra, 02/12/2026: el WhatsApp que manda los códigos no tenía foto ni nombre, y para ponerlos había que
 * entrar a Meta con el Facebook de un socio. Va adentro de Canales, que es la pantalla de ese número.
 *
 * Lo que se muestra lo contesta Meta en el momento. Por eso entra después que el resto de la pantalla (`Suspense`), y si Meta
 * no contesta se dice y todo lo demás sigue andando.
 */
export async function WhatsAppProfileSection({
  tenantSlug,
  channel,
  logoUrl,
  accent,
}: {
  tenantSlug: string
  channel: WhatsAppChannelLike
  logoUrl: string | null
  accent: string | null
}) {
  const result = await fetchWhatsAppProfile(channel).then(
    (data) => ({ ok: true as const, data }),
    (error: unknown) => {
      console.error('[whatsapp-profile.read]', {
        channelId: channel.id,
        error: (error as Error).message,
      })
      return { ok: false as const, message: humanizeProfileError(error) }
    },
  )

  if (!result.ok) {
    return (
      <ProfileCard>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <p className="flex min-w-0 items-start gap-2.5 text-sm text-pretty">
            <CloudOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span>
              No pudimos traer tu ficha. {result.message}{' '}
              <span className="text-muted-foreground">
                Los mensajes siguen entrando y saliendo igual.
              </span>
            </span>
          </p>
          <RetryButton />
        </div>
      </ProfileCard>
    )
  }

  return (
    <ProfileCard>
      <WhatsAppProfileEditor
        tenantSlug={tenantSlug}
        profile={result.data.profile}
        number={result.data.number}
        logoUrl={logoUrl}
        accent={accent}
      />
    </ProfileCard>
  )
}

export function WhatsAppProfileSkeleton() {
  return (
    <ProfileCard>
      <div
        className="grid gap-x-7 gap-y-6 p-5 @xl:grid-cols-[15.5rem_minmax(0,1fr)]"
        aria-busy="true"
      >
        <div className="space-y-3">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </div>
    </ProfileCard>
  )
}

function ProfileCard({ children }: { children: ReactNode }) {
  return (
    <section
      id="perfil"
      aria-label="Cómo te ven en WhatsApp"
      className="card-hairline scroll-mt-6 overflow-hidden rounded-xl border bg-card"
    >
      <header className="border-b border-border/60 px-5 py-4">
        <h2 className="font-serif text-lg font-semibold tracking-tight">Cómo te ven en WhatsApp</h2>
        <p className="mt-0.5 text-xs text-muted-foreground text-pretty">
          La foto, el nombre y los datos que ve cada cliente al que le llega un mensaje, también el
          código del club.
        </p>
      </header>
      {/* El ancho lo dicta la tarjeta y no la pantalla: al lado puede estar el menú. */}
      <div className="@container">{children}</div>
    </section>
  )
}
