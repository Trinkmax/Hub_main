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

/**
 * La planilla entra con todas sus columnas desde 47,5rem de ancho PROPIO, no de pantalla: con Tex abierto al lado, en una
 * compu también queda angosta. Más angosta, va como en el celular: el nombre y el saldo, sin deslizar para el costado.
 */
export const SHEET_MIN_WIDTH = 760
/** Una columna que en la planilla angosta se va sin desarmar la tabla: de ancho cero, los `colSpan` cuentan igual. */
export const NARROW_HIDDEN =
  '@max-[47.5rem]:w-0 @max-[47.5rem]:max-w-0 @max-[47.5rem]:overflow-hidden @max-[47.5rem]:p-0 @max-[47.5rem]:text-[0px] @max-[47.5rem]:[&>*]:hidden'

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
      width: '@min-[47.5rem]:w-32',
    },
    { key: 'purchases', sign: '+', label: 'Compras', width: '@min-[47.5rem]:w-[8.25rem]' },
    { key: 'payments', sign: '−', label: 'Pagos', width: '@min-[47.5rem]:w-[8.25rem]' },
    { key: 'credit_notes', sign: '−', label: 'Notas de crédito', width: '@min-[47.5rem]:w-28' },
    ...(input.withOther
      ? [{ key: 'other', sign: '+', label: 'Ajustes', width: '@min-[47.5rem]:w-28' } as const]
      : []),
  ]
}
