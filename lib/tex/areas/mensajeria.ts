import 'server-only'

import { can } from '@/lib/tenant/permissions'
import { audienciasExecutors, audienciasTools } from '../tools/mensajeria/audiencias'
import { bandejaExecutors, bandejaTools } from '../tools/mensajeria/bandeja'
import { difusionesExecutors, difusionesTools } from '../tools/mensajeria/difusiones'
import { flowsExecutors, flowsTools } from '../tools/mensajeria/flows'
import { MENSAJERIA_MANUAL, TAREAS_MANUAL } from '../tools/mensajeria/manual'
import { tareasExecutors, tareasTools } from '../tools/mensajeria/tareas'
import type { TexArea } from './types'

const WHOLE = {
  label: 'Mensajería y Marketing',
  summary:
    'El WhatsApp del bar: bandeja, difusiones, audiencias, automatizaciones y plantillas. Las tareas de marketing.',
  manual: MENSAJERIA_MANUAL,
}

const ONLY_TASKS = {
  label: 'Tareas de marketing',
  summary: 'El tablero de tareas y la rutina de la semana.',
  manual: TAREAS_MANUAL,
}

export const mensajeriaArea: TexArea = {
  id: 'mensajeria',
  ...WHOLE,
  forPerson: (ctx) => (can(ctx, 'messaging') ? WHOLE : ONLY_TASKS),
  // El orden es fijo: el caché de la API depende de que la lista sea siempre la misma.
  tools: [...bandejaTools, ...difusionesTools, ...audienciasTools, ...flowsTools, ...tareasTools],
  executors: {
    ...bandejaExecutors,
    ...difusionesExecutors,
    ...audienciasExecutors,
    ...flowsExecutors,
    ...tareasExecutors,
  },
  visible: (ctx) => can(ctx, 'messaging', 'tasks'),
}
