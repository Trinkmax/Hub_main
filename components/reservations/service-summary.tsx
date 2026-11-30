import { Cake, PartyPopper } from 'lucide-react'
import { type BranchRef, branchShortLabel } from '@/lib/branches/types'
import { UNPLACED_LABEL } from '@/lib/salon/event-floor'
import { NO_SECTOR_LABEL } from '@/lib/salon/sectors'
import type { ServiceBucket, ServiceRow, ZoneCovers } from '@/lib/salon/services'
import { serviceTimeRange } from '@/lib/salon/services'
import { ZONE_LABELS } from '@/lib/salon/types'
import { cn } from '@/lib/utils'

/**
 * El encabezado de un SERVICIO: cuántos cubiertos hay y dónde se sientan.
 *
 * "Desayuno: X en salón, X en terraza" fue el pedido literal del dueño. Lo que
 * resuelve no es un reporte: es la decisión de armar el salón. Por eso el corte
 * por zona va en una barra apilada y no en tres números sueltos — la proporción
 * (¿la cena está toda arriba?) se lee antes que los números.
 *
 * Sin estado: la dibuja el RSC de la lista /reservas, un encabezado por servicio.
 */

/** Cada zona con su color de gráfico, estable en claro y en oscuro. */
const ZONE_STYLE: Record<keyof ZoneCovers, { label: string; bar: string }> = {
  planta_alta: {
    label: ZONE_LABELS.planta_alta,
    bar: 'bg-chart-1',
  },
  planta_baja: {
    label: ZONE_LABELS.planta_baja,
    bar: 'bg-chart-4',
  },
  event_floating: {
    // Reservas de evento SIN planta elegida. Desde el 22/09 una reserva de
    // evento puede ir a Planta Alta o Baja (y cuenta ahí), así que "En evento"
    // ya no describía este tramo: es la gente que todavía no tiene dónde
    // sentarse. Mismo nombre que el filtro de planta del calendario.
    label: UNPLACED_LABEL,
    // chart-2 (terracota) y NO chart-3: en dark `--chart-1` y `--chart-3` son el
    // mismo ámbar (misma L, hue 88 vs 70) y la barra se leía como un bloque.
    bar: 'bg-chart-2',
  },
}

/**
 * El color de cada sector del plano, por su lugar en el plano (así la Terraza tiene el mismo color en la cena y en el
 * almuerzo, aunque el almuerzo no tenga a nadie en el Patio). Ocho tonos: los cinco del gráfico y tres más suaves;
 * el uno y el tres no van juntos porque en oscuro son casi el mismo ámbar.
 */
const SECTOR_TONES = [
  'bg-chart-1',
  'bg-chart-2',
  'bg-chart-4',
  'bg-chart-3',
  'bg-chart-5',
  'bg-chart-1/50',
  'bg-chart-2/50',
  'bg-chart-4/50',
] as const

/** Un tramo de la barra: una planta, un sector del plano, «Sin ubicar» o, mirando «Todas», una sucursal. */
type Slice = {
  key: string
  label: string
  covers: number
  tables: number
  /** Clase de color (plantas) o color de la sucursal. */
  className?: string
  color?: string
}

function slicesOf(
  bucket: ServiceBucket<ServiceRow>,
  branches: ReadonlyArray<BranchRef> | undefined,
): Slice[] {
  // «Todas»: dos lugares no comparten mesas, así que se reparte por sucursal y no por planta
  // (las plantas de Alta Córdoba mezcladas con el salón del Cerro no dicen dónde armar nada).
  if (branches && branches.length > 1) {
    return branches.flatMap((branch) => {
      const part = bucket.byBranch[branch.id]
      return part && part.covers > 0
        ? [
            {
              key: branch.id,
              label: branchShortLabel(branch),
              covers: part.covers,
              tables: part.tables,
              color: branch.color,
            },
          ]
        : []
    })
  }
  const zone = (key: keyof ZoneCovers): Slice => ({
    key,
    label: ZONE_STYLE[key].label,
    covers: bucket.byZone[key],
    tables: bucket.tablesByZone[key],
    className: ZONE_STYLE[key].bar,
  })
  // Una sucursal sin plantas (el Cerro): cada sector del plano, en su orden, y lo que todavía no tiene sector.
  const sectors: Slice[] = bucket.bySector.map((sector) => ({
    key: `sector:${sector.id}`,
    label: sector.name,
    covers: sector.covers,
    tables: sector.tables,
    className: SECTOR_TONES[Math.abs(sector.position) % SECTOR_TONES.length],
  }))
  const placed = sectors.reduce((sum, s) => sum + s.covers, 0)
  const placedTables = sectors.reduce((sum, s) => sum + s.tables, 0)
  const unplaced: Slice = {
    key: 'sin-sector',
    label: NO_SECTOR_LABEL,
    covers: Math.max(0, bucket.noZone.covers - placed),
    tables: Math.max(0, bucket.noZone.tables - placedTables),
    className: 'bg-foreground/30',
  }
  return [
    zone('planta_alta'),
    zone('planta_baja'),
    ...sectors,
    unplaced,
    zone('event_floating'),
  ].filter((slice) => slice.covers > 0)
}

export function ServiceSummary({
  bucket,
  className,
  compact = false,
  branches,
}: {
  bucket: ServiceBucket<ServiceRow>
  className?: string
  /** Versión de una línea, para el subheader de una tabla apretada. */
  compact?: boolean
  /** Mirando «Todas»: las sucursales. Con más de una, la barra reparte por sucursal. */
  branches?: ReadonlyArray<BranchRef>
}) {
  const range = serviceTimeRange(bucket)
  const slices = slicesOf(bucket, branches)

  return (
    <div className={cn('min-w-0', className)}>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="font-serif text-base font-semibold tracking-tight text-foreground">
          {bucket.label}
        </span>
        {range ? (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{range}</span>
        ) : null}

        <span className="ml-auto flex items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-mono text-lg font-semibold leading-none tabular-nums">
            {bucket.covers}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {bucket.covers === 1 ? 'cubierto' : 'cubiertos'}
          </span>
          <span className="text-[11px] text-muted-foreground/70">
            · {bucket.activeCount} {bucket.activeCount === 1 ? 'reserva' : 'reservas'}
          </span>
        </span>
      </div>

      {bucket.covers > 0 ? (
        <>
          {/* La barra apilada: la proporción entre zonas se lee sin contar. */}
          <div
            className={cn(
              'mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-secondary',
              compact && 'mt-1.5 h-1',
            )}
            aria-hidden
          >
            {slices.map((slice) => (
              <div
                key={slice.key}
                className={slice.className}
                style={{
                  width: `${(slice.covers / bucket.covers) * 100}%`,
                  backgroundColor: slice.color,
                }}
              />
            ))}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {slices.map(({ key, label, covers, tables, className: tone, color }) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn('size-1.5 shrink-0 rounded-full', tone)}
                  style={color ? { backgroundColor: color } : undefined}
                />
                {label}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {covers}
                </span>
                {/* Cubiertos y mesas no son lo mismo: 38 personas pueden ser 9
                    mesas o 19, y para armar el salón hacen falta las dos. */}
                <span className="tabular-nums text-muted-foreground/70">
                  ({tables} {tables === 1 ? 'mesa' : 'mesas'})
                </span>
              </span>
            ))}

            {/* Lo que hay que preparar aparte, no lo que hay que sentar. */}
            {bucket.birthdays > 0 ? (
              <span className="inline-flex items-center gap-1 text-primary">
                <PartyPopper className="size-3" aria-hidden />
                {bucket.birthdays} {bucket.birthdays === 1 ? 'cumple' : 'cumples'}
              </span>
            ) : null}
            {bucket.cakes > 0 ? (
              <span className="inline-flex items-center gap-1 text-primary">
                <Cake className="size-3" aria-hidden />
                {bucket.cakes} {bucket.cakes === 1 ? 'torta' : 'tortas'}
              </span>
            ) : null}
            {bucket.inactiveCount > 0 ? (
              <span className="text-muted-foreground/70">{bucket.inactiveCount} sin efecto</span>
            ) : null}
          </div>
        </>
      ) : (
        <p className="mt-1 text-[11px] text-muted-foreground">
          {bucket.inactiveCount} {bucket.inactiveCount === 1 ? 'reserva' : 'reservas'} sin efecto
          (canceladas o que no vinieron).
        </p>
      )}
    </div>
  )
}
