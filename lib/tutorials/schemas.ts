import { z } from 'zod'
import { TUTORIAL_SECTION_KEYS } from './sections'
import { parseVideoLink } from './youtube'

/** Los bordes de Tutoriales. Los textos de error salen tal cual debajo de cada campo o en un aviso. */

export const TITLE_MAX = 90
export const DESCRIPTION_MAX = 400

export const tutorialIdSchema = z.uuid('Ese tutorial no existe.')

export const videoLinkSchema = z
  .string()
  .trim()
  .min(1, 'Pegá el link del video.')
  .max(2000, 'Ese link es demasiado largo.')
  .transform((raw, ctx) => {
    const video = parseVideoLink(raw)
    if (video) return video
    ctx.addIssue({
      code: 'custom',
      message: 'Ese link no es de un video de YouTube. Copialo con «Compartir» desde el video.',
    })
    return z.NEVER
  })

/** Para quiénes: todo el equipo, algunos roles o solo los dueños. */
export const AUDIENCES = ['everyone', 'roles', 'owners'] as const
export type TutorialAudience = (typeof AUDIENCES)[number]

export const tutorialFormSchema = z
  .object({
    link: videoLinkSchema,
    title: z
      .string()
      .trim()
      .min(1, 'Ponele un nombre: es como lo van a buscar.')
      .max(TITLE_MAX, `El nombre no puede pasar de ${TITLE_MAX} letras.`),
    description: z
      .string()
      .trim()
      .max(DESCRIPTION_MAX, `La explicación no puede pasar de ${DESCRIPTION_MAX} letras.`)
      .transform((text) => (text === '' ? null : text)),
    section: z.enum(TUTORIAL_SECTION_KEYS, 'Elegí de qué parte es.'),
    audience: z.enum(AUDIENCES, 'Elegí para quiénes es.'),
    roleIds: z.array(z.uuid('Ese rol no existe.')).max(60),
    published: z.boolean(),
  })
  .superRefine((form, ctx) => {
    if (form.audience === 'roles' && form.roleIds.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['roleIds'],
        message: 'Elegí al menos un rol, o «Todos».',
      })
    }
  })

export type TutorialFormInput = z.input<typeof tutorialFormSchema>

/** El orden de un tema, de arriba para abajo. */
export const tutorialOrderSchema = z
  .array(tutorialIdSchema)
  .min(1, 'No hay nada para ordenar.')
  .max(200, 'Son demasiados para ordenar de una vez.')
  .refine((ids) => new Set(ids).size === ids.length, 'Hay un tutorial repetido.')
