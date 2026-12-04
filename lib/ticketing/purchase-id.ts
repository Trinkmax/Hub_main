import 'server-only'
import { createHash } from 'node:crypto'

/**
 * Con qué id se le cuenta una compra a Meta. No es el del pedido: ese id es la llave de la entrada (abre el nombre y el QR que vale en
 * la puerta, `entry-code.ts`) y no sale del sistema. De este no se puede volver a aquel, y es siempre el mismo para la misma compra:
 * el aviso del navegador y el del servidor se cuentan una vez.
 */
export function purchaseEventId(orderId: string): string {
  return createHash('sha256').update(`compra:${orderId}`).digest('hex').slice(0, 32)
}
