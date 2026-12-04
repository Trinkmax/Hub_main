import { Cake, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { timeAheadPhrase } from '@/lib/flows/birthday-recipe'
import type { BirthdayRecipeFlow } from '@/lib/flows/recipe-queries'
import { sendHourLabel } from '@/lib/flows/send-window'

/** En qué anda la receta, para la tarjeta. `null`: ya está prendida y alcanza con su renglón en la lista. */
export function recipeCardState(flow: BirthdayRecipeFlow | null): {
  badge: string
  variant: 'default' | 'warning' | 'outline'
  text: string
  action: string
} | null {
  if (!flow) {
    return {
      badge: 'Lista para usar',
      variant: 'default',
      text: 'Un WhatsApp un mes antes del cumpleaños, para que lo festejen en el bar. El mensaje ya está escrito.',
      action: 'Verla',
    }
  }
  const status = flow.template?.status
  if (flow.active) {
    if (status === 'pending') {
      return {
        badge: 'En revisión',
        variant: 'outline',
        text: 'Está prendida. A quien le toque mientras Meta revisa el mensaje nuevo, le llega cuando lo apruebe.',
        action: 'Ver cómo va',
      }
    }
    if (status !== 'approved') {
      return {
        badge: 'No está saliendo',
        variant: 'warning',
        text: 'Está prendida, pero Meta no deja usar el mensaje: hay que escribirlo de otra manera.',
        action: 'Corregirla',
      }
    }
    if (!flow.waiting) return null
    return {
      badge: 'No está saliendo',
      variant: 'warning',
      text: `${flow.waiting.count === 1 ? 'Hay 1 mensaje esperando' : `Hay ${flow.waiting.count} mensajes esperando`}. ${flow.waiting.reason}`,
      action: 'Ver qué pasó',
    }
  }
  const when = `${timeAheadPhrase(flow.daysBefore)}, a las ${sendHourLabel(flow.sendHour)}`
  switch (status) {
    case 'approved':
      return {
        badge: 'Falta prenderla',
        variant: 'warning',
        text: `Meta aprobó el mensaje. Avisa a quien cumple años ${when}.`,
        action: 'Prenderla',
      }
    case 'pending':
      return {
        badge: 'En revisión',
        variant: 'outline',
        text: 'Meta está revisando el mensaje. Suele tardar entre unos minutos y 24 horas.',
        action: 'Ver cómo va',
      }
    default:
      return {
        badge: 'Hay que corregirla',
        variant: 'warning',
        text: 'Meta no dejó usar el mensaje: hay que escribirlo de otra manera.',
        action: 'Corregirla',
      }
  }
}

export function BirthdayRecipeCard({
  tenantSlug,
  flow,
}: {
  tenantSlug: string
  flow: BirthdayRecipeFlow | null
}) {
  const state = recipeCardState(flow)
  if (!state) return null
  return (
    <Link
      href={`/${tenantSlug}/mensajeria/flows/cumpleanos`}
      className="group card-hairline flex items-center gap-4 rounded-xl border bg-card px-4 py-4 outline-none transition-shadow hover:shadow-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-5"
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-(--wa-accent-soft) text-(--wa-accent-deep)">
        <Cake className="size-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-[15px] font-semibold">Cumpleaños: avisar antes</span>
          <Badge variant={state.variant}>{state.badge}</Badge>
        </span>
        <span className="mt-1 block text-sm text-muted-foreground text-pretty">{state.text}</span>
      </span>
      <span className="hidden shrink-0 items-center gap-1 text-sm font-medium group-hover:text-primary sm:flex">
        {state.action}
        <ChevronRight className="size-4" aria-hidden />
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground sm:hidden" aria-hidden />
    </Link>
  )
}
