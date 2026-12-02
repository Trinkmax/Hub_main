'use client'

import { CircleEllipsis } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { NAV_ICONS } from '@/components/shell/nav-icons'
import { cn } from '@/lib/utils'
import type { RolePreview } from '../_lib/preview'

/**
 * Cómo le queda el sistema a alguien con este rol, en vivo: el menú del panel en una compu y la barra de abajo en un
 * celular. Sale del menú de verdad (`previewRole`): lo que aparece acá es lo que va a ver.
 */
export function RolePreviewPane({ preview }: { preview: RolePreview }) {
  const still = useReducedMotion()
  const spring = still
    ? { duration: 0 }
    : ({ type: 'spring', stiffness: 520, damping: 40, mass: 0.7 } as const)

  return (
    <div className="space-y-5">
      <figure className="space-y-2">
        <figcaption className="text-xs font-medium text-muted-foreground">En la compu</figcaption>
        <div className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-xs">
          <div aria-hidden className="flex h-6 items-center gap-1 border-b border-border/60 px-2.5">
            {['a', 'b', 'c'].map((dot) => (
              <span key={dot} className="size-1.5 rounded-full bg-border" />
            ))}
          </div>
          {preview.panel.length > 0 ? (
            <ul className="space-y-0.5 p-2">
              <AnimatePresence initial={false} mode="popLayout">
                {preview.panel.map((entry) => {
                  const Icon = NAV_ICONS[entry.iconKey]
                  return (
                    <motion.li
                      key={entry.key}
                      layout={!still}
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -8 }}
                      transition={spring}
                      className={cn(
                        'flex items-start gap-2.5 rounded-lg px-2.5 py-2',
                        entry.home && 'bg-secondary',
                      )}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{entry.label}</span>
                          {entry.home ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              entra acá
                            </span>
                          ) : null}
                        </span>
                        {entry.tabs.length > 0 ? (
                          <span className="block text-xs text-muted-foreground text-pretty">
                            {entry.tabs.join(' · ')}
                          </span>
                        ) : null}
                      </span>
                    </motion.li>
                  )
                })}
              </AnimatePresence>
            </ul>
          ) : (
            <p className="px-4 py-5 text-sm text-muted-foreground text-pretty">
              No entra al panel: trabaja en la app del salón.
            </p>
          )}
        </div>
      </figure>

      {preview.salon ? (
        <figure className="space-y-2">
          <figcaption className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted-foreground">
            En el celular, en el salón
            {preview.salon.home ? <span className="font-normal">entra acá</span> : null}
          </figcaption>
          <div className="mx-auto max-w-72 rounded-b-[1.75rem] border border-t-0 border-border/70 bg-background px-3 pt-6 pb-3 shadow-xs">
            <ul className="flex items-stretch justify-between gap-0.5 rounded-2xl border border-border/60 bg-card px-1.5 py-1.5 shadow-sm">
              <AnimatePresence initial={false} mode="popLayout">
                {[
                  ...preview.salon.bar,
                  ...(preview.salon.more.length > 0
                    ? [{ key: 'more', label: 'Más', icon: CircleEllipsis }]
                    : []),
                ].map((tab) => {
                  const Icon = tab.icon
                  return (
                    <motion.li
                      key={tab.key}
                      layout={!still}
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={spring}
                      className="flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0.5 py-1"
                    >
                      <Icon className="size-4 text-primary" aria-hidden />
                      <span className="whitespace-nowrap text-[9px] font-medium tracking-tight">
                        {tab.label}
                      </span>
                    </motion.li>
                  )
                })}
              </AnimatePresence>
            </ul>
          </div>
          {preview.salon.more.length > 0 ? (
            <p className="text-center text-xs text-muted-foreground text-pretty">
              En «Más»: {preview.salon.more.map((tab) => tab.title).join(', ')}
            </p>
          ) : null}
        </figure>
      ) : null}
    </div>
  )
}
