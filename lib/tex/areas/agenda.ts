import 'server-only'

import { agendaActionTools, agendaExecutors } from '../tools/agenda/actions'
import { agendaManual } from '../tools/agenda/manual'
import { agendaReadTools } from '../tools/agenda/read'
import type { TexArea } from './types'

export const agendaArea: TexArea = {
  id: 'agenda',
  label: 'Reservas, Calendario y Entradas',
  summary:
    'Las reservas, el cupo por servicio, los eventos del calendario, el tablero de la noche, las comisiones, las señas y la venta de entradas.',
  manual: agendaManual,
  tools: [...agendaReadTools, ...agendaActionTools],
  executors: agendaExecutors,
  // El encargado y el mozo también (01/12/2026): las reservas son suyas. Lo que es plata (comisiones, señas, entradas) y los
  // cupos siguen siendo del dueño, por el `need` de cada herramienta.
  visible: (ctx) =>
    ctx.role === 'owner' || ctx.role === 'host' || ctx.role === 'cashier' || ctx.role === 'waiter',
}
