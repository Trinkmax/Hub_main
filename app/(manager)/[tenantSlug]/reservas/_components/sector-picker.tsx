'use client'

import { SEGMENT_TONE_CLASSES } from '@/components/reservations/segment-meter'
import { Skeleton } from '@/components/ui/skeleton'
import {
  type ReservationSector,
  SECTOR_QUESTION,
  SECTOR_UNDECIDED_LABEL,
  type SectorTone,
  sectorFill,
  sectorFillAria,
  sectorFillLabel,
} from '@/lib/salon/sectors'
import { cn } from '@/lib/utils'

/** El tono del medidor de un sector, con las mismas clases que el cupo del servicio (verde, ámbar, rojo). */
const TONE: Record<SectorTone, keyof typeof SEGMENT_TONE_CLASSES> = {
  idle: 'none',
  ok: 'ok',
  warn: 'warn',
  over: 'over',
}

const TILE =
  'relative flex min-h-[3.75rem] cursor-pointer flex-col justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-[border-color,background-color,box-shadow] has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50'
const TILE_ACTIVE = 'border-primary bg-primary/10 text-foreground shadow-inner'
const TILE_IDLE = 'border-border bg-card/40 text-muted-foreground hover:bg-secondary'

/**
 * «¿En qué sector?» del alta y la edición de una reserva en una sucursal sin plantas (el Cerro): los sectores del
 * plano de la sucursal, en el orden de sus pestañas, y «A definir».
 *
 * Cada sector dice cuánta gente ya tiene en ESE servicio contra sus lugares (las sillas de las mesas del plano), con
 * una barra: lo de las otras reservas en el color del estado y, en el sector elegido, lo de esta reserva más claro.
 * Así se decide dónde entra el grupo antes de guardar: «Terraza 18 de 20» vs «Patio 12 de 68». Pasarse no frena
 * (como el cupo del servicio): se dice y se guarda igual.
 *
 * Radios nativos con cara de tarjeta: un solo tab stop, flechas del teclado y el lector anuncia el sector con sus
 * números. Presentacional y sin estado: el form decide qué guardar.
 */
export function SectorPicker({
  sectors,
  value,
  onChange,
  others,
  guests,
  segmentLabel,
  loading,
  error,
}: {
  sectors: ReadonlyArray<ReservationSector>
  /** El sector elegido (`null` = «A definir»). */
  value: string | null
  onChange: (areaId: string | null) => void
  /**
   * Personas de cada sector en el servicio SIN esta reserva. `null` = todavía no llegó el cupo del día (o falló):
   * se ven los sectores sin números.
   */
  others: Readonly<Record<string, number>> | null
  /** Las personas de esta reserva: lo que suma el sector elegido. 0 si no ocupa lugar (una cancelada). */
  guests: number
  /** «la cena», «el almuerzo»… (`null` mientras no llegó el cupo del día). */
  segmentLabel: string | null
  /** El cupo del día está llegando: esqueletos en vez de números. */
  loading: boolean
  error?: string
}) {
  return (
    <fieldset className="min-w-0" aria-describedby="sector-picker-hint">
      <legend className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">
        {SECTOR_QUESTION}
      </legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {sectors.map((sector) => (
          <SectorTile
            key={sector.id}
            sector={sector}
            checked={value === sector.id}
            others={others ? (others[sector.id] ?? 0) : null}
            guests={guests}
            segmentLabel={segmentLabel}
            loading={loading}
            onPick={() => onChange(sector.id)}
          />
        ))}
        <label
          className={cn(
            TILE,
            'items-start',
            value === null ? TILE_ACTIVE : cn(TILE_IDLE, 'border-dashed'),
          )}
        >
          <input
            type="radio"
            name="sector"
            value=""
            checked={value === null}
            onChange={() => onChange(null)}
            className="sr-only"
          />
          <span className="font-medium">{SECTOR_UNDECIDED_LABEL}</span>
          <span className="text-[11px] leading-snug text-muted-foreground">Se elige después</span>
        </label>
      </div>
      {error ? (
        <p className="mt-2 text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <p id="sector-picker-hint" className="mt-2 text-[11px] leading-snug text-muted-foreground">
        {segmentLabel
          ? `Gente reservada en ${segmentLabel} y lugares de cada sector en el plano. Si se pasa, avisa y se guarda igual.`
          : 'Los lugares de cada sector salen del plano de mesas.'}
      </p>
    </fieldset>
  )
}

function SectorTile({
  sector,
  checked,
  others,
  guests,
  segmentLabel,
  loading,
  onPick,
}: {
  sector: ReservationSector
  checked: boolean
  /** Personas de las otras reservas en el servicio (`null` = sin cupo del día todavía). */
  others: number | null
  guests: number
  segmentLabel: string | null
  loading: boolean
  onPick: () => void
}) {
  const mine = checked ? guests : 0
  const known = others !== null
  const fill = sectorFill((others ?? 0) + mine, sector.seats)
  const tone = SEGMENT_TONE_CLASSES[TONE[fill.tone]]
  const seats = sector.seats
  // La barra: lo de las otras reservas y, encima, lo de esta. Sin lugares en el plano no hay contra qué medir.
  const basePct = seats > 0 && known ? Math.min(100, ((others ?? 0) / seats) * 100) : 0
  const minePct = seats > 0 && known ? Math.min(100 - basePct, (mine / seats) * 100) : 0
  const aria = known
    ? sectorFillAria(sector.name, fill, segmentLabel)
    : `${sector.name}: ${seats} lugares`

  return (
    <label
      className={cn(
        TILE,
        checked ? TILE_ACTIVE : TILE_IDLE,
        checked && fill.tone === 'over' && 'border-destructive/70 bg-destructive/5',
      )}
    >
      <input
        type="radio"
        name="sector"
        value={sector.id}
        checked={checked}
        onChange={onPick}
        aria-label={aria}
        className="sr-only"
      />
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className={cn('truncate font-medium', checked && 'text-foreground')}>
          {sector.name}
        </span>
        {known ? (
          <span
            aria-hidden
            className={cn(
              'shrink-0 font-mono text-[11px] tabular-nums',
              fill.tone === 'idle' ? 'text-muted-foreground' : tone.text,
            )}
          >
            {sectorFillLabel(fill)}
          </span>
        ) : loading ? (
          <Skeleton aria-hidden className="h-3.5 w-10 rounded-full" />
        ) : (
          <span aria-hidden className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {seats > 0 ? `${seats} lugares` : '—'}
          </span>
        )}
      </span>
      <span aria-hidden className="flex h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        <span
          className={cn('h-full transition-[width] duration-300 ease-out', tone.bar)}
          style={{ width: `${basePct}%` }}
        />
        <span
          className={cn('h-full opacity-45 transition-[width] duration-300 ease-out', tone.bar)}
          style={{ width: `${minePct}%` }}
        />
      </span>
      {checked && fill.excess > 0 ? (
        <span aria-hidden className="text-[11px] font-medium leading-none text-destructive">
          {fill.excess} de más
        </span>
      ) : null}
    </label>
  )
}
