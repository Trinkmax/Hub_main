import 'server-only'

import { runActing } from '@/lib/supabase/acting'
import { createClient } from '@/lib/supabase/server'

/**
 * La persona en su navegador, trabajando como cuando habla con Claude: con su rol de verdad («Ver como» es de la
 * pantalla) y con todas las sucursales a la vista. Así un tique se confirma en el panel con las mismas reglas con las que
 * se preparó, mire la sucursal que mire.
 */
export async function asInClaude<T>(slug: string, run: () => Promise<T>): Promise<T> {
  const client = await createClient()
  return runActing({ client, slug, branch: 'todas', memo: new Map() }, run)
}
