import 'server-only'

import { z } from 'zod'
import { setPromoActive } from '@/lib/promos/actions'
import { willChange } from '@/lib/promos/open-tables'
import { getEditorMenu, getPromoStats, listPromos, type PromoRow } from '@/lib/promos/queries'
import { statusWords } from '@/lib/promos/schedule'
import { statWords } from '@/lib/promos/stats'
import { conditionsWords, KIND_NAME, promoDoes, promoHero } from '@/lib/promos/words'
import { texScreenHref } from '../../screens'
import { simpleExecutor } from '../../simple-action'
import {
  defineTool,
  noInput,
  type TexExecutor,
  type TexToolNeed,
  type TexToolResult,
} from '../types'
import { pickNamed } from './_carta-values'

/**
 * Las promos (docs/features/promos.md): mirarlas con sus números y prenderlas o apagarlas. Armar una es de la pantalla: ahí se
 * ve cómo queda una cuenta antes de prenderla.
 */

const NEED: TexToolNeed = { can: 'promos', feature: 'pos' }

/** El salón cierra el día a las 5 de la mañana de Córdoba, como el resto de Tex. */
const TIME_ZONE = 'America/Argentina/Cordoba'

const fail = (message: string): TexToolResult => ({ kind: 'error', message })

/** Lo que se lee: los espacios duros de los montos no le aportan nada a Tex. */
const plain = (text: string): string => text.replace(/ /g, ' ')

const findPromo = (promos: readonly PromoRow[], wanted: string) =>
  pickNamed(promos, wanted, {
    option: (promo) => `${promo.name} (id ${promo.id})`,
    none:
      promos.length === 0
        ? 'Todavía no hay ninguna promo. Se arman en Carta › Promos.'
        : `No hay una promo «${wanted.trim()}». Las que hay: ${promos
            .slice(0, 12)
            .map((promo) => promo.name)
            .join(', ')}.`,
  })

const statePayload = z.object({ id: z.uuid(), name: z.string(), on: z.boolean() })

export const promosTools = [
  defineTool({
    name: 'ver_promos',
    description:
      'Las promos del bar (2x1, happy hour, combos, descuentos por medio de pago): qué hace cada una, con qué se paga, cuándo corre, si está prendida y cómo viene en los últimos 30 días.',
    input: noInput,
    need: NEED,
    byBranch: true,
    doing: () => 'Mirando las promos',
    done: () => 'Miré las promos',
    run: async (_input, ctx) => {
      const [promos, stats, menu] = await Promise.all([
        listPromos(ctx.tenantId),
        getPromoStats(ctx.tenantId, TIME_ZONE, ctx.branch.currentId),
        getEditorMenu(ctx.tenantId),
      ])
      const now = Date.now()
      return {
        kind: 'data',
        data: {
          sucursal:
            ctx.branch.branches.find((branch) => branch.id === ctx.branch.currentId)?.name ??
            'Todas',
          promos: promos.map((promo) => ({
            id: promo.id,
            nombre: promo.name,
            clase: KIND_NAME[promo.kind],
            valor: plain(promoHero(promo)),
            que_hace: plain(promoDoes(promo, menu)),
            condiciones: conditionsWords(promo, ctx.branch.branches),
            estado: statusWords(promo, now, TIME_ZONE),
            la_carga:
              promo.kind === 'combo'
                ? promo.loaded_by === 'cash'
                  ? 'quien tiene la caja'
                  : 'quien atiende'
                : promo.manual
                  ? 'quien atiende, desde Promociones (no se aplica sola)'
                  : promo.returning_only
                    ? 'se aplica sola, solo en la mesa de una reserva de quien ya vino a una función'
                    : 'se aplica sola',
            la_ve_el_cliente: promo.in_menu,
            ultimos_30_dias: stats
              ? (statWords(promo, stats.get(promo.id))?.map(plain).join(' · ') ?? 'sin uso')
              : 'no se pudo leer',
          })),
        },
      }
    },
  }),

  defineTool({
    name: 'preparar_prender_promo',
    description:
      'Prepara prender o apagar una promo del bar. No cambia el precio ni las condiciones (eso es en la pantalla). No guarda nada: muestra un tique para confirmar.',
    input: z.object({
      promo: z.string().trim().min(1).describe('La promo: nombre o id.'),
      prender: z.boolean().describe('true: prenderla. false: apagarla.'),
    }),
    need: NEED,
    mood: 'working',
    doing: (input) => (input.prender ? 'Preparando prenderla' : 'Preparando apagarla'),
    done: (input) => (input.prender ? 'Preparé prenderla' : 'Preparé apagarla'),
    run: async (input, ctx) => {
      const found = findPromo(await listPromos(ctx.tenantId), input.promo)
      if (!found.ok) return fail(found.message)
      const promo = found.value
      if (promo.active === input.prender) {
        return fail(`«${promo.name}» ya está ${promo.active ? 'prendida' : 'apagada'}.`)
      }
      return {
        kind: 'prepared',
        prepared: {
          executor: 'negocio.promo',
          payload: { id: promo.id, name: promo.name, on: input.prender },
          ticket: {
            kind: 'promo',
            title: input.prender ? 'Prender una promo' : 'Apagar una promo',
            subtitle: promo.name,
            rows: [
              { label: 'Vale', value: conditionsWords(promo, ctx.branch.branches) },
              {
                label: 'Apenas confirmes',
                value: input.prender
                  ? 'Entra en las comandas de los mozos, en su horario.'
                  : 'Deja de aplicarse. Las mesas que ya la pidieron la siguen teniendo.',
              },
            ],
            total: { label: 'Promo', value: promoHero(promo) },
            entry: [],
            warnings: [],
            confirmLabel: input.prender ? 'Prender la promo' : 'Apagar la promo',
          },
        },
      }
    },
  }),
]

export const promosExecutors: Readonly<Record<string, TexExecutor>> = {
  'negocio.promo': simpleExecutor(
    statePayload,
    async (payload, ctx) => {
      const result = await setPromoActive(ctx.slug, payload.id, payload.on)
      if (!result.ok) return { ok: false as const, code: 'error', message: result.message }
      // Las que ya pidieron no la toman solas: se decide en la pantalla, viendo cuánto cambia cada una.
      const before = willChange(result.data.openTables ?? []).length
      const open =
        before === 0
          ? ''
          : ` ${before === 1 ? 'Hay 1 mesa que ya pidió y sigue' : `Hay ${before} mesas que ya pidieron y siguen`} con la cuenta de antes: se lleva desde Carta › Promos, en «⋯» › «Llevar a las mesas abiertas».`
      return {
        ok: true as const,
        data: { name: payload.name },
        message: `${payload.on ? 'Prendí' : 'Apagué'} «${payload.name}».${open}`,
      }
    },
    (data, _payload, ctx) => {
      const link = texScreenHref(ctx.slug, 'carta.promos')
      return { href: link.ok ? link.href : null, point: data.name }
    },
  ),
}
