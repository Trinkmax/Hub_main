import type { AccountColumn } from '@/lib/accounting/supplier-accounts'

export type SheetColumn = {
  key: AccountColumn
  /** El signo con el que entra en la cuenta. */
  sign: '' | '+' | '−'
  label: string
  /** Una aclaración corta abajo del nombre. */
  note?: string
  /** El ancho en compu: fijo, así al abrir un proveedor las columnas no se corren. */
  width: string
}

/** Las columnas de la planilla: la cuenta escrita de izquierda a derecha. «Ajustes», solo si hay alguno. */
export function sheetColumns(input: {
  startLabel: string
  startNote?: string
  withOther: boolean
}): SheetColumn[] {
  return [
    {
      key: 'start',
      sign: '',
      label: input.startLabel,
      ...(input.startNote ? { note: input.startNote } : {}),
      width: 'sm:w-32',
    },
    { key: 'purchases', sign: '+', label: 'Compras', width: 'sm:w-[8.25rem]' },
    { key: 'payments', sign: '−', label: 'Pagos', width: 'sm:w-[8.25rem]' },
    { key: 'credit_notes', sign: '−', label: 'Notas de crédito', width: 'sm:w-28' },
    ...(input.withOther
      ? [{ key: 'other', sign: '+', label: 'Ajustes', width: 'sm:w-28' } as const]
      : []),
  ]
}
