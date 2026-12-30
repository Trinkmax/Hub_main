import type { TenantFeatures } from '@/lib/platform/features'
import {
  type Permission,
  permissionsForFeatures,
  roleSummary,
  type SummaryLine,
} from '@/lib/tenant/permissions'

/**
 * Lo que abre en Claude la credencial de una persona, en los mismos renglones que Configuración › Roles. Puro.
 *
 * Son las secciones del panel. Lo que se trabaja en el salón (mesas, caja, comandas) no está: ahí se toca una pantalla
 * con apuro, no se escribe. Los costos tampoco: ese permiso solo no alcanza para ver lo vendido (`sales-tool.ts`). Y el
 * nivel «solo compras y pagos» todavía no tiene herramientas.
 */
const NOT_IN_CLAUDE: ReadonlySet<string> = new Set(['salon', 'costos', 'administracion', 'claude'])

export function opensInClaude(input: {
  permissions: ReadonlyArray<Permission>
  features: TenantFeatures
  accounting: { read: boolean; write: boolean }
}): SummaryLine[] {
  const lines = roleSummary(input.permissions, permissionsForFeatures(input.features)).filter(
    (line) => !NOT_IN_CLAUDE.has(line.key),
  )
  // Administración no es de un rol: se le da a cada socio.
  return input.accounting.read
    ? [
        ...lines,
        {
          key: 'administracion',
          label: 'Administración',
          detail: input.accounting.write
            ? 'ventas, gastos, proveedores, cajas y sueldos'
            : 'ventas, gastos, proveedores, cajas y sueldos, para mirar',
        },
      ]
    : lines
}
