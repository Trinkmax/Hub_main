import { handleVisitStep } from '@/lib/ticketing/visit-steps'

/**
 * Un paso de una visita a la cartelera (entró, miró una función, empezó a comprar), mandado por el navegador con
 * `sendBeacon`. Es lo que Marketing › Píxel muestra: lo mismo que se le cuenta al píxel de Meta, contado también acá.
 * Público y sin sesión, como la cartelera: ver lib/ticketing/visit-steps.ts.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleVisitStep(request)
}
