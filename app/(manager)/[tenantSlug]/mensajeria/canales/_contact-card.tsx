'use client'

import { AtSign, Camera, Globe, Info, MapPin, Store, UserRound } from 'lucide-react'
import { useState } from 'react'
import type { WhatsAppNumber, WhatsAppProfileForm } from '@/lib/meta/profile-form'
import { chatTitle, tidyWebsite } from '@/lib/meta/profile-form'
import { cn } from '@/lib/utils'

/**
 * La ficha del bar como la ve un cliente en su WhatsApp: la fila de la lista de chats y lo que aparece al tocar la foto. Se va
 * completando mientras se escribe, así se entiende dónde cae cada dato sin explicarlo.
 */
export function ContactCard({
  photo,
  number,
  values,
  onChangePhoto,
}: {
  photo: string | null
  number: WhatsAppNumber
  values: WhatsAppProfileForm
  onChangePhoto: () => void
}) {
  const name = number.verifiedName ?? number.displayPhone ?? 'Tu WhatsApp'
  const websites = [values.website1, values.website2].map(tidyWebsite).filter(Boolean)
  const details = [
    { icon: Store, text: values.description.trim(), muted: false },
    { icon: MapPin, text: values.address.trim(), muted: false },
    { icon: AtSign, text: values.email.trim(), muted: false },
    ...websites.map((url) => ({ icon: Globe, text: url.replace(/^https?:\/\//, ''), muted: true })),
  ].filter((detail) => detail.text)

  return (
    <div className="space-y-3">
      <figure>
        <figcaption className="mb-1.5 text-xs text-muted-foreground">
          En su lista de chats
        </figcaption>
        <div className="flex items-center gap-3 rounded-xl border border-(--wa-border) bg-(--wa-panel) px-3 py-2.5">
          <ProfilePhoto photo={photo} className="size-11" iconClassName="size-6" />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <p className="truncate text-[15px] font-medium text-(--wa-text)">
                {chatTitle(number)}
              </p>
              <span className="shrink-0 text-[11px] text-(--wa-muted)">14:32</span>
            </div>
            <p className="truncate text-[13px] text-(--wa-muted)">
              Tu código de verificación es 482913
            </p>
          </div>
        </div>
      </figure>

      <figure>
        <figcaption className="mb-1.5 text-xs text-muted-foreground">Al tocar tu foto</figcaption>
        <div className="overflow-hidden rounded-xl border border-(--wa-border) bg-(--wa-panel)">
          <div className="px-4 pt-5 pb-4 text-center">
            <button
              type="button"
              onClick={onChangePhoto}
              aria-label={photo ? 'Cambiar la foto' : 'Poner una foto'}
              className="group relative mx-auto block rounded-full outline-none focus-visible:ring-2 focus-visible:ring-(--wa-accent) focus-visible:ring-offset-2"
            >
              <ProfilePhoto photo={photo} className="size-28" iconClassName="size-14" />
              <span className="absolute right-0 bottom-0 grid size-9 place-items-center rounded-full border-2 border-(--wa-panel) bg-(--wa-accent) text-white transition-transform group-hover:scale-105">
                <Camera className="size-4" aria-hidden />
              </span>
            </button>
            <p className="mt-3 text-xl leading-tight font-medium break-words text-(--wa-text)">
              {name}
            </p>
            {number.displayPhone && number.displayPhone !== name ? (
              <p className="mt-0.5 text-sm text-(--wa-muted)">{number.displayPhone}</p>
            ) : null}
            <p className="mt-0.5 text-xs text-(--wa-muted)">Cuenta de empresa</p>
          </div>

          <div className="space-y-2.5 border-t border-(--wa-border) px-4 py-3.5">
            {details.length > 0 ? (
              details.map(({ icon: Icon, text, muted }) => (
                <p key={text} className="flex items-start gap-3 text-[13px] leading-snug">
                  <Icon className="mt-0.5 size-4 shrink-0 text-(--wa-muted)" aria-hidden />
                  <span
                    className={cn(
                      'min-w-0 break-words whitespace-pre-line',
                      muted ? 'text-(--wa-accent-deep)' : 'text-(--wa-text)',
                    )}
                  >
                    {text}
                  </span>
                </p>
              ))
            ) : (
              <p className="text-[13px] text-(--wa-muted)">
                Sin descripción, dirección ni web: no se sabe qué es.
              </p>
            )}
          </div>

          {values.about.trim() ? (
            <p className="flex items-start gap-3 border-t border-(--wa-border) px-4 py-3.5 text-[13px] leading-snug text-(--wa-text)">
              <Info className="mt-0.5 size-4 shrink-0 text-(--wa-muted)" aria-hidden />
              <span className="min-w-0 break-words">{values.about.trim()}</span>
            </p>
          ) : null}
        </div>
      </figure>
    </div>
  )
}

/** La foto redonda; sin foto (o si el link de Meta venció), la silueta gris de WhatsApp. */
function ProfilePhoto({
  photo,
  className,
  iconClassName,
}: {
  photo: string | null
  className: string
  iconClassName: string
}) {
  const [broken, setBroken] = useState<string | null>(null)
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden rounded-full bg-(--wa-muted)/25 text-(--wa-muted)',
        className,
      )}
    >
      {photo && broken !== photo ? (
        // biome-ignore lint/performance/noImgElement: la sirve WhatsApp con un link que vence, o es la recién recortada
        <img
          src={photo}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setBroken(photo)}
          className="size-full object-cover"
        />
      ) : (
        <UserRound className={iconClassName} strokeWidth={1.5} aria-hidden />
      )}
    </span>
  )
}
