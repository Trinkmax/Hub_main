/**
 * Por qué un mensaje no llegó, en palabras, a partir de lo que quedó guardado: nuestro texto con el código de Meta adentro, o el
 * de Meta tal cual (lo que avisa después, por el webhook, viene en inglés y sin código). Puro: lo usan Difusiones, los Registros de
 * una automatización y Tex.
 */
export function deliveryFailureText(raw: string | null | undefined): string {
  const reason = (raw ?? '').toLowerCase()
  const has = (...signs: string[]) => signs.some((sign) => reason.includes(sign))
  if (has('131047', 're-engagement', '24 h')) {
    return 'Pasaron más de 24 h; hacía falta un mensaje aprobado.'
  }
  if (has('131030', 'allowed list')) return 'El número todavía no está habilitado para recibir.'
  if (has('131026', 'undeliverable', 'not a whatsapp')) {
    return 'No se pudo entregar (puede no tener WhatsApp).'
  }
  if (has('131049', 'healthy ecosystem')) {
    return 'WhatsApp no lo entregó: ya había recibido muchas promos esos días.'
  }
  if (has('131050', 'stop receiving marketing')) {
    return 'Eligió en WhatsApp no recibir promos de este número.'
  }
  if (has('130472', 'part of an experiment')) {
    return 'WhatsApp no lo entregó: deja afuera a algunas personas para medir las promos.'
  }
  if (has('131042', 'payment')) return 'Falta configurar el método de pago en Meta.'
  if (has('opt_out')) return 'El cliente dejó de aceptar promos antes del envío.'
  if (has('130403', 'block', 'bloque')) return 'El cliente bloqueó los mensajes.'
  return 'No se pudo enviar.'
}
