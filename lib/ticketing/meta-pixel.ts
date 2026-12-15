import { z } from 'zod'

/** Lo que se carga del píxel de Meta. Puro: lo usan el formulario y la acción. */
export const metaPixelSchema = z.object({
  pixel_id: z
    .string()
    .transform((value) => value.replace(/\s/g, ''))
    .refine(
      (value) => /^\d{10,20}$/.test(value),
      'El identificador del píxel son solo números (unos 15 o 16).',
    ),
  /** El de la API de conversiones. Vacío = se deja el que está. */
  token: z
    .string()
    .nullish()
    .transform((value) => (value ?? '').replace(/\s/g, '') || null)
    .refine(
      (value) => value === null || /^[A-Za-z0-9|_.-]{40,900}$/.test(value),
      'Ese no parece un token de Meta: es una tira larga que empieza con «EAA».',
    ),
})

export type MetaPixelInput = z.input<typeof metaPixelSchema>

/**
 * La compra de prueba (Marketing › Píxel › «Probar»): qué película y el código de «Eventos de prueba» de Meta, que empieza
 * con TEST. Se pega como venga: se le sacan los espacios y se pasa a mayúsculas.
 */
export const metaTestSchema = z.object({
  experience_slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, 'Elegí una película.'),
  test_code: z
    .string()
    .transform((value) => value.replace(/\s/g, '').toUpperCase())
    .refine(
      (value) => /^TEST[A-Z0-9]{1,30}$/.test(value),
      'Es el código de «Eventos de prueba» en Meta: empieza con TEST.',
    ),
})

export type MetaTestInput = z.input<typeof metaTestSchema>

/**
 * Lo que se le dice al dueño al conectar el token: Meta recibe cada compra, y las de las últimas 48 horas salen ahora (después
 * de contestar: todavía no salieron cuando se lee esto).
 */
export function tokenSavedMessage(pending: number): string {
  const base = 'Listo: Meta recibe cada compra, con el nombre de la película.'
  if (pending <= 0) return base
  return pending === 1
    ? `${base} Le estamos mandando la de las últimas 48 horas.`
    : `${base} Le estamos mandando las ${pending} de las últimas 48 horas.`
}
