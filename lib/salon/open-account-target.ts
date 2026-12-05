import { normalizeText, splitTableLabel } from './operativo'

export type PlanTable = { id: string; label: string }

/**
 * A qué mesa del plano tiene que pasar la cuenta abierta cuando a la reserva le ponen otra mesa. PURO y testeado.
 *
 * `null` = se queda donde está: la etiqueta la sigue nombrando («60+61» con la cuenta en la 60) o no nombra ninguna mesa del
 * plano. Con varias mesas juntas, va a la primera.
 */
export function accountTarget(
  label: string,
  currentLabel: string | null,
  tables: readonly PlanTable[],
): PlanTable | null {
  const wanted = splitTableLabel(label)
  if (currentLabel && wanted.includes(normalizeText(currentLabel))) return null
  for (const name of wanted) {
    const table = tables.find((t) => normalizeText(t.label) === name)
    if (table) return table
  }
  return null
}
