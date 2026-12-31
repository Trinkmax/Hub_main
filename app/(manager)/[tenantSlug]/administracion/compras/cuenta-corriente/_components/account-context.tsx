'use client'

import { createContext, useContext } from 'react'

/** Lo que se puede cambiar desde cualquier parte de la pantalla: la fecha y desde cuándo se cuentan los movimientos. */
export type AccountMove = { hasta?: string | null; desde?: string | null }

/**
 * La tarjeta de la fecha es la que cambia de fecha: mientras llega la cuenta nueva, muestra la que se eligió y atenúa la
 * planilla. Lo que está adentro de la planilla (el mes, «Ir al primer día») se lo pide por acá.
 */
export type AccountNavigation = {
  go: (move: AccountMove) => void
  /** Lo elegido en «desde», aunque la planilla todavía no haya llegado. */
  desde: string | null
}

export const AccountNavigationContext = createContext<AccountNavigation>({
  go: () => {},
  desde: null,
})

export function useAccountNavigation(): AccountNavigation {
  return useContext(AccountNavigationContext)
}
