import 'server-only'

import { can } from '@/lib/tenant/permissions'
import { negocioManual } from '../tools/negocio/_manual'
import { cartaExecutors, cartaTools } from '../tools/negocio/carta'
import { configuracionExecutors, configuracionTools } from '../tools/negocio/configuracion'
import { numerosTools } from '../tools/negocio/numeros'
import { promosExecutors, promosTools } from '../tools/negocio/promos'
import type { TexArea } from './types'

export const negocioArea: TexArea = {
  id: 'negocio',
  label: 'Carta, Estadísticas y Configuración',
  summary:
    'La carta, las promos, los números del negocio, las reseñas, las páginas y la configuración del bar. Su manual tiene el mapa de todo el panel.',
  manual: negocioManual,
  tools: [...cartaTools, ...promosTools, ...numerosTools, ...configuracionTools],
  executors: { ...cartaExecutors, ...promosExecutors, ...configuracionExecutors },
  visible: (ctx) =>
    can(
      ctx,
      'menu',
      'menu_availability',
      'promos',
      'publishing',
      'stats',
      'event_results',
      'reviews',
    ),
}
