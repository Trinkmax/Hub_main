'use client'

import { UtensilsCrossed } from 'lucide-react'
import { useState } from 'react'
import { EventMenuEditor } from '@/components/reservations/event-menu-editor'
import { Button } from '@/components/ui/button'
import type { EventMenu } from '@/lib/salon/event-menu'

/** El botón que abre el editor del menú a elegir de un formato (ficha del evento y pestaña Formatos). */
export function EventMenuEditButton({
  tenantSlug,
  templateId,
  templateName,
  menu,
  label,
  variant = 'outline',
  size = 'sm',
  className,
}: {
  tenantSlug: string
  templateId: string
  templateName: string
  menu: EventMenu | null
  label: string
  variant?: 'outline' | 'ghost' | 'secondary'
  size?: 'sm' | 'default' | 'icon'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className ?? 'gap-1.5'}
        onClick={() => setOpen(true)}
        aria-label={size === 'icon' ? label : undefined}
        title={size === 'icon' ? label : undefined}
      >
        <UtensilsCrossed className="size-3.5" aria-hidden />
        {size === 'icon' ? null : label}
      </Button>
      <EventMenuEditor
        open={open}
        onOpenChange={setOpen}
        tenantSlug={tenantSlug}
        templateId={templateId}
        templateName={templateName}
        initialMenu={menu}
      />
    </>
  )
}
