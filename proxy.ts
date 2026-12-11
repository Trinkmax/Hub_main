import type { NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'

export async function proxy(request: NextRequest) {
  return updateSession(request)
}

export const config = {
  // Excluimos estáticos y los endpoints máquina-a-máquina (cron de pg_cron,
  // webhooks de Meta, pulso de la billetera): no tienen sesión de usuario y
  // se auto-protegen (CRON_SECRET / firma de Meta / capability por token).
  // `api/version` (qué versión está publicada) la pregunta cada pantalla abierta una vez por minuto: es
  // pública, no lleva sesión y no tiene por qué pagar el proxy. `api/entradas/paso` (cada paso de una visita
  // a la cartelera, Marketing › Píxel) tampoco: lo manda la cartelera, que es pública.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icons/|api/cron/|api/webhooks/|api/wallet/|api/version$|api/entradas/paso$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|css|js|map|webmanifest)$).*)',
  ],
}
