import { Check, CircleAlert, Clock, History, PencilLine, Workflow } from 'lucide-react'
import Link from 'next/link'
import { type ReactNode, Suspense } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { timeAheadPhrase, waitingDays } from '@/lib/flows/birthday-recipe'
import type { BirthdayRecipeFacts, BirthdayRecipeFlow } from '@/lib/flows/recipe-queries'
import { sendHourLabel } from '@/lib/flows/send-window'
import { fetchWhatsAppProfile } from '@/lib/meta/business-profile'
import type { WhatsAppChannelLike } from '@/lib/meta/whatsapp'
import { cn } from '@/lib/utils'
import { CheckReviewButton, RecipeSwitch } from './birthday-recipe-controls'
import { CustomerChatPreview } from './customer-chat-preview'

const people = (count: number) =>
  `${count.toLocaleString('es-AR')} ${count === 1 ? 'persona' : 'personas'}`

/**
 * La receta ya armada: los tres pasos que faltan (o faltaban), el mensaje y a cuántos les llega. La foto va primero porque es lo
 * que Nacho Badra quería resuelto antes de prenderla (02/12/2026).
 */
export function BirthdayRecipeProgress({
  tenantSlug,
  barName,
  flow,
  facts,
  channel,
  isOwner,
}: {
  tenantSlug: string
  barName: string
  flow: BirthdayRecipeFlow
  facts: BirthdayRecipeFacts
  /** El WhatsApp conectado, o `null`. */
  channel: WhatsAppChannelLike | null
  isOwner: boolean
}) {
  const status = flow.template?.status ?? null
  const approved = status === 'approved'
  const ready = approved && channel !== null
  const editHref = `/${tenantSlug}/mensajeria/flows/cumpleanos?editar=1`
  const when = `Todos los días a las ${sendHourLabel(flow.sendHour)}, a quien cumple años ${timeAheadPhrase(flow.daysBefore)}.`
  const days = waitingDays(flow.daysBefore)
  const until = days === 1 ? 'un día' : `${days} días`
  const reach =
    facts.nextMonth === 0
      ? 'En los próximos 30 días no le tocaría a nadie.'
      : `En los próximos 30 días les llegaría a ${people(facts.nextMonth)}.`

  return (
    <div className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="space-y-6">
        <section
          aria-label="Qué falta"
          className="card-hairline overflow-hidden rounded-xl border bg-card"
        >
          <ol className="divide-y divide-border/60">
            <Suspense
              fallback={
                <Step state="wait" title="La foto de tu WhatsApp">
                  <Skeleton className="h-4 w-52" />
                </Step>
              }
            >
              <PhotoStep tenantSlug={tenantSlug} channel={channel} isOwner={isOwner} />
            </Suspense>

            {approved ? (
              <Step state="done" title="Meta aprobó el mensaje" />
            ) : status === 'pending' ? (
              <Step state="wait" title="Meta lo está revisando">
                <p>
                  Suele tardar entre unos minutos y 24 horas. No hace falta que esperes acá: cuando
                  vuelvas va a decir cómo quedó.
                </p>
                <CheckReviewButton tenantSlug={tenantSlug} />
              </Step>
            ) : (
              <Step
                state="action"
                title={
                  status === 'rejected'
                    ? 'Meta no aprobó el mensaje'
                    : status === null
                      ? 'Falta el mensaje'
                      : 'WhatsApp pausó el mensaje'
                }
              >
                <p>
                  {status === 'rejected'
                    ? 'Cambiale el texto y mandalo de nuevo. Suele pasar cuando es muy corto o suena a venta.'
                    : 'Escribí uno y mandalo a revisar.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild className="h-11 gap-2 sm:h-9">
                    <Link href={editHref}>
                      <PencilLine className="size-4" aria-hidden />
                      Escribirlo de nuevo
                    </Link>
                  </Button>
                  {status === 'rejected' ? <CheckReviewButton tenantSlug={tenantSlug} /> : null}
                </div>
              </Step>
            )}

            <Step
              state={
                flow.active
                  ? ready && !flow.waiting
                    ? 'done'
                    : status === 'pending' && channel
                      ? 'wait'
                      : 'action'
                  : ready
                    ? 'action'
                    : 'wait'
              }
              title={
                !flow.active
                  ? 'Prendela'
                  : ready && !flow.waiting
                    ? 'Está prendida'
                    : status === 'pending' && channel
                      ? 'Está prendida, esperando a Meta'
                      : 'Está prendida, pero no sale'
              }
              badge={
                flow.active && ready && !flow.waiting ? (
                  <Badge variant="success">Prendida</Badge>
                ) : null
              }
            >
              <p>
                {channel === null
                  ? 'WhatsApp no está conectado: mientras tanto no sale ningún mensaje.'
                  : !approved
                    ? flow.active
                      ? 'Sin un mensaje aprobado no le llega a nadie.'
                      : 'Se puede cuando Meta apruebe el mensaje.'
                    : flow.active
                      ? when
                      : `${when} ${reach}`}
              </p>
              {flow.waiting ? (
                <p className="rounded-lg bg-warning/10 px-3 py-2 text-foreground">
                  {flow.waiting.count === 1
                    ? 'Hay 1 mensaje esperando. '
                    : `Hay ${flow.waiting.count.toLocaleString('es-AR')} mensajes esperando. `}
                  {flow.waiting.reason}{' '}
                  {flow.active
                    ? `Cuando se arregle salen solos. Si pasa más de ${until}, ya no.`
                    : `Si la prendés antes de ${until}, salen.`}
                </p>
              ) : null}
              <RecipeSwitch
                tenantSlug={tenantSlug}
                active={flow.active}
                ready={ready}
                summary={`${when} ${reach} Les llega una sola vez por cumpleaños, y solo a quienes aceptaron promos. Lo que ya salió no se puede deshacer.`}
              />
            </Step>
          </ol>
        </section>

        <dl className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-3">
          <Figure value={facts.withBirthday} label="cargaron su cumpleaños y aceptan promos" />
          <Figure value={facts.nextMonth} label="les tocaría en los próximos 30 días" />
          <Figure
            value={flow.sent}
            label={flow.sent === 1 ? 'mensaje ya salió' : 'mensajes ya salieron'}
          />
        </dl>

        <div className="flex flex-wrap gap-x-1 gap-y-2">
          <Button asChild variant="outline" className="h-11 gap-2 sm:h-9">
            <Link href={editHref}>
              <PencilLine className="size-4" aria-hidden />
              Cambiar el mensaje o la hora
            </Link>
          </Button>
          <Button asChild variant="ghost" className="h-11 gap-2 sm:h-9">
            <Link href={`/${tenantSlug}/mensajeria/flows/${flow.id}/registros`}>
              <History className="size-4" aria-hidden />A quién le llegó
            </Link>
          </Button>
          <Button asChild variant="ghost" className="h-11 gap-2 sm:h-9">
            <Link href={`/${tenantSlug}/mensajeria/flows/${flow.id}`}>
              <Workflow className="size-4" aria-hidden />
              Sumarle pasos
            </Link>
          </Button>
        </div>
      </div>

      {flow.template ? (
        <div className="lg:sticky lg:top-6">
          <p className="mb-2 text-xs text-muted-foreground">Así le llega a Juan</p>
          <CustomerChatPreview
            barName={barName}
            body={flow.template.message.body}
            footer={flow.template.message.footer}
            button={flow.template.message.button?.text ?? null}
            hour={flow.sendHour}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * ¿El WhatsApp del bar ya tiene foto? Se lo pregunta a Meta, así que entra cuando contesta. Es un consejo y no un requisito: sin
 * respuesta, o sin foto, la receta se puede prender igual.
 */
async function PhotoStep({
  tenantSlug,
  channel,
  isOwner,
}: {
  tenantSlug: string
  channel: WhatsAppChannelLike | null
  isOwner: boolean
}) {
  const link = isOwner ? (
    <Button asChild variant="outline" className="h-11 sm:h-9">
      <Link href={`/${tenantSlug}/mensajeria/canales#perfil`}>Ver cómo te ven</Link>
    </Button>
  ) : (
    <p>Se la pone el dueño, en Mensajería › Canales.</p>
  )
  if (!channel) {
    return (
      <Step state="action" title="Conectá tu WhatsApp">
        <p>De ahí sale el mensaje.</p>
        {isOwner ? (
          <Button asChild className="h-11 sm:h-9">
            <Link href={`/${tenantSlug}/mensajeria/canales`}>Ir a Canales</Link>
          </Button>
        ) : (
          <p>Lo conecta el dueño, en Mensajería › Canales.</p>
        )}
      </Step>
    )
  }
  const photo = await fetchWhatsAppProfile(channel).then(
    ({ profile }) => (profile.photoUrl ? 'yes' : 'no'),
    () => 'unknown',
  )
  if (photo === 'yes') return <Step state="done" title="Tu WhatsApp tiene foto" />
  if (photo === 'unknown') {
    return (
      <Step state="wait" title="La foto de tu WhatsApp">
        <p>Meta no contestó si tiene foto. Fijate antes de prenderla.</p>
        {link}
      </Step>
    )
  }
  return (
    <Step state="action" title="Ponele foto a tu WhatsApp">
      <p>Les va a llegar de un número sin foto: con el logo se sabe quién escribe.</p>
      {link}
    </Step>
  )
}

const STEP_STYLE = {
  done: { icon: Check, className: 'bg-success text-success-foreground' },
  wait: { icon: Clock, className: 'bg-secondary text-muted-foreground' },
  action: { icon: CircleAlert, className: 'bg-primary/12 text-primary' },
} as const

function Step({
  state,
  title,
  badge,
  children,
}: {
  state: keyof typeof STEP_STYLE
  title: string
  badge?: ReactNode
  children?: ReactNode
}) {
  const { icon: Icon, className } = STEP_STYLE[state]
  return (
    <li className="flex gap-3.5 px-5 py-4">
      <span
        className={cn('mt-px grid size-7 shrink-0 place-items-center rounded-full', className)}
        aria-hidden
      >
        <Icon className="size-4" strokeWidth={state === 'done' ? 3 : 2} />
      </span>
      <div className="min-w-0 flex-1 space-y-2.5 text-sm text-muted-foreground text-pretty">
        <p className="flex min-h-7 flex-wrap items-center gap-2 font-medium text-foreground">
          {title}
          {state === 'done' ? <span className="sr-only">(listo)</span> : null}
          {badge}
        </p>
        {children}
      </div>
    </li>
  )
}

function Figure({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-xs text-muted-foreground text-pretty">{label}</dt>
      <dd className="font-serif text-3xl font-semibold tracking-tight tabular-nums">
        {value.toLocaleString('es-AR')}
      </dd>
    </div>
  )
}
