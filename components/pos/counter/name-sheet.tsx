'use client'

import { useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { COUNTER_NAME_MAX, cleanCounterName } from '@/lib/pos/counter/draft'
import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'
import '../order/order.css'

/**
 * A nombre de quién va una venta del mostrador. No hace falta: el pedido ya tiene su número. Sirve para llamarlo cuando
 * está la comida. Sale en la pantalla de cocina y en el papel.
 */
export function NameSheet({
  open,
  title,
  name,
  onClose,
  onSave,
}: {
  open: boolean
  /** «Mostrador 205», o la venta nueva. */
  title: string
  name: string
  onClose: () => void
  onSave: (name: string) => void
}) {
  // Cada vez que se abre arranca del nombre que tiene en ese momento.
  const [form, setForm] = useState({ open: false, value: name })
  if (open !== form.open) setForm({ open, value: open ? name : form.value })

  const close = () => {
    const next = cleanCounterName(form.value)
    if (next !== name) onSave(next)
    onClose()
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && close()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="counter-name-sheet"
      >
        <SheetGrabber />
        <form
          className="pos-sheet-body cmd-sheet-body"
          onSubmit={(event) => {
            event.preventDefault()
            close()
          }}
        >
          <div className="cmd-sheet-head">
            <SheetTitle className="pos-sheet-title cmd-sheet-title">¿A nombre de quién?</SheetTitle>
            <SheetDescription className="cmd-sheet-sub is-ink">
              {title} · Para llamarlo cuando esté. Sale en la cocina y en el papel.
            </SheetDescription>
          </div>
          <div className="cmd-field">
            <label htmlFor="counter-name-input" className="sr-only">
              Nombre
            </label>
            <input
              id="counter-name-input"
              className="cmd-input"
              type="text"
              value={form.value}
              maxLength={COUNTER_NAME_MAX}
              onChange={(event) => setForm((f) => ({ ...f, value: event.target.value }))}
              placeholder="Martín"
              enterKeyHint="done"
              autoComplete="off"
              autoCapitalize="words"
              // biome-ignore lint/a11y/noAutofocus: la hoja se abre para escribir esto y nada más
              autoFocus
              data-testid="counter-name-input"
            />
          </div>
          <div className="cmd-sheet-foot">
            <button
              type="submit"
              className="pos-btn pos-btn-primary"
              data-testid="counter-name-done"
            >
              Listo
            </button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  )
}
