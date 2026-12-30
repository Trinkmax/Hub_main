import 'server-only'

import { documentExecutor } from '../document-action'
import { texActionTools, texExecutors } from '../tools/actions'
import { texReadTools } from '../tools/read'
import { administracionManual } from './administracion-manual'
import type { TexArea } from './types'

const SUMMARY =
  'La plata del bar: compras, pagos, gastos fijos, sueldos, cierres del día, proyección de ventas y cajas.'
const SUMMARY_WITH_BOOKS =
  'La plata del bar: compras, pagos, gastos fijos, sueldos, cierres del día, proyección de ventas, cajas y contabilidad.'

export const administracionArea: TexArea = {
  id: 'administracion',
  label: 'Administración',
  summary: SUMMARY_WITH_BOOKS,
  manual: administracionManual(),
  forPerson: (ctx) =>
    ctx.features.books
      ? { summary: SUMMARY_WITH_BOOKS, manual: administracionManual() }
      : { summary: SUMMARY, manual: administracionManual(false) },
  tools: [...texReadTools, ...texActionTools],
  executors: { document: documentExecutor, ...texExecutors },
  visible: (ctx) => ctx.access.read,
}
