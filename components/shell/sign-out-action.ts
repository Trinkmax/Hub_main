'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { VIEW_AS_COOKIE } from '@/lib/tenant/view-as'

/**
 * Cierra la sesión SOLO en este equipo. Sin `scope: 'local'`, la librería cierra la cuenta en todos lados: quien se va de
 * turno y cierra sesión en su celular apagaría la caja o las comanderas («HUB Impresoras») si usan su misma cuenta.
 */
export async function signOutAction() {
  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'local' })
  // «Ver como» no sobrevive al cierre de sesión: el próximo que entre arranca con su rol.
  ;(await cookies()).delete(VIEW_AS_COOKIE)
  redirect('/login')
}
