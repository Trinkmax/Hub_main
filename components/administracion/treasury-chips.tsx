'use client'

import { RadioChips } from '@/app/(manager)/[tenantSlug]/administracion/compras/_components/form-feedback'
import { type TreasuryOption, TreasurySelect } from './treasury-select'

/** Hasta cuántas cajas van para tocar; con más, el desplegable de siempre. */
const MAX_TREASURY_CHIPS = 6

/**
 * ¿De dónde salió la plata? Las cajas a la vista, con un toque. Sin saldos: en un bar que no concilia Mercado Pago el
 * saldo no dice nada, y quien carga ya sabe con qué pagó.
 */
export function TreasuryChips({
  id,
  labelledBy,
  value,
  treasuries,
  invalid,
  onChange,
}: {
  id: string
  labelledBy: string
  value: string | null
  treasuries: readonly TreasuryOption[]
  invalid: boolean
  onChange: (id: string) => void
}) {
  const active = treasuries.filter((treasury) => treasury.active !== false || treasury.id === value)
  if (active.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No hay cajas ni cuentas activas. Activá una en Ajustes › Cuentas.
      </p>
    )
  }
  if (active.length > MAX_TREASURY_CHIPS) {
    return (
      <TreasurySelect
        id={id}
        value={value}
        onValueChange={onChange}
        treasuries={treasuries}
        invalid={invalid}
        aria-labelledby={labelledBy}
        className="max-w-sm"
      />
    )
  }
  return (
    <RadioChips
      labelledBy={labelledBy}
      value={value}
      invalid={invalid}
      options={active.map((treasury) => ({ value: treasury.id, label: treasury.name }))}
      onChange={onChange}
      className="gap-1.5 [&>button]:px-3 md:[&>button]:text-[13px]"
    />
  )
}
