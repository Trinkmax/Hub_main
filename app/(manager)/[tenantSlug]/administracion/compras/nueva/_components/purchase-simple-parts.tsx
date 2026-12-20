'use client'

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * La pregunta de la carga corta de una compra (bar sin contabilidad), con lo que se contesta debajo. Solo dibuja: el
 * estado, las validaciones y el envío viven en `purchase-form.tsx`, y lo que se deduce en vez de preguntar, en
 * `_lib/purchase-simple.ts`.
 */

export function Ask({
  id,
  labelFor,
  title,
  optional = false,
  aside,
  error,
  className,
  children,
}: {
  /** El `id` del título: para el grupo de opciones que lo usa de etiqueta. */
  id?: string
  /** El campo que contesta la pregunta, si es uno solo. */
  labelFor?: string
  title: ReactNode
  optional?: boolean
  /** Algo chico a la derecha: lo que resulta («Vence el viernes 08/01»). */
  aside?: ReactNode
  error?: string
  className?: string
  children: ReactNode
}) {
  const words = (
    <>
      {title}
      {optional ? (
        <span className="ml-1.5 font-sans text-xs font-normal tracking-normal text-muted-foreground">
          opcional
        </span>
      ) : null}
    </>
  )
  const voice = 'font-serif text-[17px] leading-snug font-semibold tracking-tight'
  return (
    <div className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2', className)}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        {labelFor ? (
          <label id={id} htmlFor={labelFor} className={voice}>
            {words}
          </label>
        ) : (
          <span id={id} className={voice}>
            {words}
          </span>
        )}
        {aside}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
