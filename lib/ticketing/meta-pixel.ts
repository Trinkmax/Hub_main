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
