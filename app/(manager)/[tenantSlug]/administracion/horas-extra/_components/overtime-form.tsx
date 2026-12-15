'use client'

import { Check, ClockPlus, LoaderCircle, RotateCw, Undo2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ACTION_SHEET_QUESTION,
  ActionSheetBody,
  ActionSheetHeader,
} from '@/components/administracion/action-sheet'
import { ChoiceChips } from '@/components/administracion/cajas-ventas/choice-chips'
import { DateInput } from '@/components/administracion/date-input'
import { EntityCombobox } from '@/components/administracion/entity-combobox'
import { MoneyField } from '@/components/administracion/money-input'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { loadOvertimeForm, saveOvertime, voidOvertime } from '@/lib/accounting/actions/overtime'
import {
  hoursInput,
  hoursLabel,
  type OvertimeEvent,
  type OvertimeForm as OvertimeFormData,
  type OvertimePerson,
  parseOvertimeHours,
  rateLabel,
  suggestedCents,
} from '@/lib/accounting/overtime'
import { addDays, WEEKDAY_NAMES_SHORT, weekdayOf } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

/** Las horas de un toque: lo que más se carga al cerrar. */
const HOUR_CHIPS = [1, 1.5, 2, 3, 4] as const

/** Sin tildes ni mayúsculas, para buscar a alguien por su nombre. */
function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * La última carga que salió y no se supo si llegó (se cortó la señal, salió una versión nueva en el medio). Vive en el
 * navegador hasta que la base contesta: si se vuelve a cargar LO MISMO (aunque se haya cerrado la hoja o recargado la
 * página), va con la misma clave y la base no la carga dos veces, ni saca dos veces la plata del cajón.
 */
const PENDING_KEY = 'hub_horas_extra_pendiente:'
type PendingLoad = { key: string; sig: string }

function readPending(slug: string): PendingLoad | null {
  try {
    const raw = window.sessionStorage.getItem(`${PENDING_KEY}${slug}`)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'key' in parsed &&
      'sig' in parsed &&
      typeof parsed.key === 'string' &&
      typeof parsed.sig === 'string'
    ) {
      return { key: parsed.key, sig: parsed.sig }
    }
  } catch {
    // Sin almacenamiento (modo privado): queda la clave de la hoja.
  }
  return null
}

function writePending(slug: string, pending: PendingLoad | null): void {
  try {
    if (pending) window.sessionStorage.setItem(`${PENDING_KEY}${slug}`, JSON.stringify(pending))
    else window.sessionStorage.removeItem(`${PENDING_KEY}${slug}`)
  } catch {
    // Sin almacenamiento: no pasa nada más que perder esta ayuda.
  }
}

export type BranchOption = { id: string; name: string }

/** Lo que se cargó recién en esta hoja (para poder deshacerlo sin salir). */
type Loaded = { id: string; name: string; hours: number; cents: number; undone: boolean }

/** «lun 14» */
export function shortDay(iso: string): string {
  return `${WEEKDAY_NAMES_SHORT[weekdayOf(iso)] ?? ''} ${Number(iso.slice(8, 10))}`.trim()
}

/**
 * La hoja de cargar horas extra: la que usa el encargado al cerrar el turno (audios de un socio, 14/12/2026: «quién,
 * cuántas, el monto que se pagó»). Todo en una pantalla, casi todo de un toque: la persona (los de siempre arriba), el día
 * (hoy o ayer), las horas (1, 1½, 2, 3, 4) y el monto, con lo que se le pagó la hora la última vez a mano. Si la caja del
 * turno está abierta, se puede anotar que salió del cajón y queda también el retiro (el arqueo cierra).
 *
 * Al guardar no se cierra: se limpia para la persona que sigue (al cerrar suelen ser dos o tres) y lo cargado queda
 * arriba, con «Deshacer». Corregir una (`editing`) es la misma hoja con lo suyo puesto.
 */
export function OvertimeForm({
  tenantSlug,
  form: initialForm,
  branches,
  defaultBranchId,
  editing,
  personId,
  today,
  onDone,
}: {
  tenantSlug: string
  /** Lo que trajo la página. `null`: no llegó (se pide de nuevo acá). */
  form: OvertimeFormData | null
  /** Las sucursales donde quien carga puede cargar (solo las que ve la pantalla). */
  branches: readonly BranchOption[]
  /** La que se mira arriba (`null` en «Todas»). */
  defaultBranchId: string | null
  /** Corregir esta (solo se tocan las horas y la nota si salió del cajón). */
  editing: OvertimeEvent | null
  /** Abrir con esta persona elegida (desde su ficha). */
  personId: string | null
  /** Hoy para el bar (la madrugada es de la noche anterior). */
  today: string
  onDone: () => void
}) {
  const router = useRouter()
  const uid = useId()
  const [form, setForm] = useState<OvertimeFormData | null>(initialForm)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloading, setReloading] = useState(false)

  const reload = async () => {
    setReloading(true)
    setLoadError(null)
    const result = await loadOvertimeForm(tenantSlug)
    setReloading(false)
    if (result.ok) setForm(result.data)
    else setLoadError(result.message)
  }
  // Sin lo que necesita (la lista del equipo), lo pide apenas se abre.
  // biome-ignore lint/correctness/useExhaustiveDependencies: una sola vez al abrir
  useEffect(() => {
    if (!form) void reload()
  }, [])

  const title = editing ? `Corregir · ${editing.employeeName}` : 'Cargar horas extra'
  const description = editing
    ? editing.fromRegister
      ? 'Salió del cajón: acá se corrigen las horas y la nota. Para otro monto o para otra persona, anulala y cargala de nuevo.'
      : 'Corregí lo que haga falta. Queda registrado quién la cambió.'
    : 'Quién se quedó, cuántas horas y cuánto se le pagó.'

  if (!form) {
    return (
      <>
        <ActionSheetHeader title={title} description={description} />
        <ActionSheetBody>
          {loadError ? (
            <div role="alert" className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <p className="text-sm">{loadError}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void reload()}
                disabled={reloading}
              >
                <RotateCw className={cn('size-4', reloading && 'animate-spin')} aria-hidden />
                Probar de nuevo
              </Button>
            </div>
          ) : (
            <div
              role="status"
              className="grid gap-3"
              aria-busy="true"
              aria-label="Trayendo la lista del equipo"
            >
              {['a', 'b', 'c', 'd'].map((slot) => (
                <div key={slot} className="h-11 animate-pulse rounded-lg bg-secondary" />
              ))}
            </div>
          )}
        </ActionSheetBody>
      </>
    )
  }

  return (
    <FormBody
      key={editing?.id ?? 'nueva'}
      tenantSlug={tenantSlug}
      uid={uid}
      form={form}
      branches={branches}
      defaultBranchId={defaultBranchId}
      editing={editing}
      personId={personId}
      today={form.serviceDay ?? today}
      title={title}
      description={description}
      onSaved={() => router.refresh()}
      onDone={onDone}
    />
  )
}

function FormBody({
  tenantSlug,
  uid,
  form,
  branches,
  defaultBranchId,
  editing,
  personId,
  today,
  title,
  description,
  onSaved,
  onDone,
}: {
  tenantSlug: string
  uid: string
  form: OvertimeFormData
  branches: readonly BranchOption[]
  defaultBranchId: string | null
  editing: OvertimeEvent | null
  personId: string | null
  today: string
  title: string
  description: string
  onSaved: () => void
  onDone: () => void
}) {
  const locked = editing?.fromRegister === true
  // Las sucursales donde puede cargar, en el orden de la pantalla.
  const usable = useMemo(
    () => branches.filter((branch) => form.branchIds.includes(branch.id)),
    [branches, form.branchIds],
  )
  const peopleById = useMemo(() => new Map(form.people.map((p) => [p.id, p])), [form.people])

  const firstBranch = (person: OvertimePerson | null): string | null => {
    if (defaultBranchId && usable.some((b) => b.id === defaultBranchId)) return defaultBranchId
    if (person?.branchId && usable.some((b) => b.id === person.branchId)) return person.branchId
    return usable[0]?.id ?? null
  }

  const [employeeId, setEmployeeId] = useState<string | null>(
    () => editing?.employeeId ?? (personId && peopleById.has(personId) ? personId : null),
  )
  const person = employeeId ? (peopleById.get(employeeId) ?? null) : null
  const [branchId, setBranchId] = useState<string | null>(
    () => editing?.branchId ?? firstBranch(person),
  )
  const [day, setDay] = useState<string>(() => editing?.day ?? today)
  const [otherDay, setOtherDay] = useState(() =>
    Boolean(editing && editing.day !== today && editing.day !== addDays(today, -1)),
  )
  const [hoursText, setHoursText] = useState(() => hoursInput(editing?.hours))
  const [amount, setAmount] = useState<number | null>(() => editing?.amountCents ?? null)
  const [note, setNote] = useState(() => editing?.note ?? '')
  const [showNote, setShowNote] = useState(() => Boolean(editing?.note))
  // Del cajón, prendido de entrada para el equipo (cierra el turno y le paga de ahí). Un socio que carga desde otro lado
  // lo prende si fue así: si no, anotaría un retiro que no pasó y el arqueo del encargado daría sobrante.
  const [fromRegister, setFromRegister] = useState(form.level === 'staff')
  // La sucursal elegida a mano no la pisa elegir a la persona.
  const branchTouched = useRef(false)
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState<Loaded[]>([])
  // La misma clave mientras no se guarde: reintentar sin señal no carga dos veces.
  const keyRef = useRef(newKey())
  const whoId = `${uid}-who-combo`

  const hours = parseOvertimeHours(hoursText)
  const hoursError =
    fieldErrors.hours ??
    (hoursText.trim() && hours === null
      ? 'Escribí cuántas horas: 2, 1,5 o 1:30.'
      : attempted && hours === null
        ? '¿Cuántas horas fueron?'
        : null)
  const amountError =
    fieldErrors.amountCents ?? (attempted && !amount ? '¿Cuánto se le pagó?' : null)
  const whoError = fieldErrors.employeeId ?? (attempted && !employeeId ? 'Elegí a quién.' : null)

  // Lo que se le pagó la hora la última vez a esta persona; si nunca, lo que se suele pagar en el bar.
  const rate = person?.rateCents ?? form.usualRateCents
  const rateIsHis = person?.rateCents != null
  const suggestion = suggestedCents(hours, rate)

  // La caja abierta de esa sucursal, si el día es el del turno: se puede anotar que salió del cajón.
  const shift = !editing
    ? (form.shifts.find((s) => s.branchId === branchId && s.serviceDay === day) ?? null)
    : null
  const willUseRegister = shift !== null && fromRegister

  // Dos tandas: los de esta sucursal (los que más hacen, primero) y el resto.
  const options = useMemo(() => {
    const here = (p: OvertimePerson) => !branchId || p.branchId === branchId
    return [...form.people]
      .sort((a, b) => {
        if (here(a) !== here(b)) return here(a) ? -1 : 1
        if (a.recent !== b.recent) return b.recent - a.recent
        return a.name.localeCompare(b.name, 'es')
      })
      .map((p) => ({
        value: p.id,
        label: p.name,
        key: searchKey(p.name),
        group: here(p) ? null : 'De otra sucursal',
      }))
  }, [form.people, branchId])
  // Los de siempre: un toque, sin abrir la lista.
  const frequent = useMemo(
    () =>
      [...form.people]
        .filter((p) => p.recent > 0 && (!branchId || p.branchId === branchId))
        .sort((a, b) => b.recent - a.recent)
        .slice(0, 4),
    [form.people, branchId],
  )

  const pickPerson = (id: string) => {
    setEmployeeId(id)
    setFieldErrors(({ employeeId: _drop, ...rest }) => rest)
    // En «Todas», la sucursal sigue a la persona (donde trabaja), si quien carga la tiene y nadie la eligió a mano.
    if (!defaultBranchId && !branchTouched.current) {
      const next = peopleById.get(id)
      if (next?.branchId && usable.some((b) => b.id === next.branchId)) setBranchId(next.branchId)
    }
  }

  const reset = () => {
    setEmployeeId(null)
    setHoursText('')
    setAmount(null)
    setNote('')
    setShowNote(false)
    setAttempted(false)
    setFieldErrors({})
    setError(null)
    keyRef.current = newKey()
    // Lo recién cargado queda a la vista arriba, y el foco vuelve a «¿Quién?»: al cerrar suele haber otra persona.
    requestAnimationFrame(() => {
      document.getElementById(`${uid}-loaded`)?.scrollIntoView({ block: 'start' })
      document.getElementById(whoId)?.focus({ preventScroll: true })
    })
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    setError(null)
    if (busy) return
    if (!employeeId || hours === null || !amount || (!branchId && !willUseRegister)) {
      if (!branchId && !willUseRegister) setError('Elegí en qué sucursal.')
      return
    }
    const input = {
      id: editing?.id ?? null,
      branchId: willUseRegister ? null : branchId,
      employeeId,
      day: willUseRegister ? null : day,
      hours,
      amountCents: amount,
      note: note.trim() || null,
      shiftId: willUseRegister ? (shift?.id ?? null) : null,
    }
    // Lo mismo que quedó sin respuesta la otra vez va con la misma clave: la base no lo carga dos veces.
    const sig = JSON.stringify(input)
    const pending = editing ? null : readPending(tenantSlug)
    const key = editing ? null : pending?.sig === sig ? pending.key : keyRef.current
    if (key) writePending(tenantSlug, { key, sig })
    setBusy(true)
    let result: Awaited<ReturnType<typeof saveOvertime>>
    try {
      result = await saveOvertime(tenantSlug, { ...input, idempotencyKey: key })
    } catch {
      // Sin respuesta: no se sabe si llegó. La clave queda guardada para el reintento.
      setError(
        'Se cortó antes de saber si se guardó. Mirá la planilla: si no está, tocá «Cargar» de nuevo (no se carga dos veces).',
      )
      onSaved()
      return
    } finally {
      setBusy(false)
    }
    // La base contestó: lo que quedó pendiente ya se sabe.
    if (key) writePending(tenantSlug, null)
    if (!result.ok) {
      setError(result.message)
      setFieldErrors(result.fieldErrors ?? {})
      return
    }
    onSaved()
    const name = person?.name ?? editing?.employeeName ?? 'alguien del equipo'
    if (editing) {
      toast.success(`Corregida: ${hoursLabel(hours)} · ${formatCentsShort(amount)} · ${name}`)
      onDone()
      return
    }
    setLoaded((list) => [
      { id: result.data.id, name, hours, cents: amount, undone: false },
      ...list,
    ])
    reset()
  }

  const undo = async (item: Loaded) => {
    let result: Awaited<ReturnType<typeof voidOvertime>>
    try {
      result = await voidOvertime(tenantSlug, { id: item.id, reason: 'Me equivoqué al cargarla' })
    } catch {
      toast.error('Se cortó: no sé si se deshizo. Mirá la planilla.')
      return
    }
    if (!result.ok) {
      toast.error(result.message)
      return
    }
    setLoaded((list) => list.map((l) => (l.id === item.id ? { ...l, undone: true } : l)))
    onSaved()
  }

  const ready = Boolean(employeeId && hours !== null && amount)
  const submitLabel = editing
    ? 'Guardar'
    : ready && hours !== null && amount
      ? `Cargar ${hoursLabel(hours)} · ${formatCentsShort(amount)}`
      : 'Cargar'
  const done = loaded.filter((item) => !item.undone)

  return (
    <form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <ActionSheetHeader title={title} description={description} />
      <ActionSheetBody className="grid content-start gap-6">
        {loaded.length > 0 ? (
          <section
            id={`${uid}-loaded`}
            aria-label="Recién cargadas"
            className="grid scroll-mt-4 gap-1.5"
            aria-live="polite"
          >
            {loaded.map((item) => (
              <div
                key={item.id}
                className={cn(
                  'flex items-center gap-3 rounded-xl border px-3 py-2 text-sm',
                  item.undone
                    ? 'border-border/60 text-muted-foreground'
                    : 'border-success/30 bg-success/[0.07]',
                )}
              >
                {item.undone ? (
                  <Undo2 className="size-4 shrink-0" aria-hidden />
                ) : (
                  <Check className="size-4 shrink-0 text-success" aria-hidden />
                )}
                <span className={cn('min-w-0 flex-1 truncate', item.undone && 'line-through')}>
                  <b className="font-semibold">{item.name}</b> · {hoursLabel(item.hours)} ·{' '}
                  {formatCentsShort(item.cents)}
                </span>
                {item.undone ? (
                  <span className="text-xs">Deshecha</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void undo(item)}
                    className="min-h-8 rounded-sm text-xs font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                  >
                    Deshacer
                  </button>
                )}
              </div>
            ))}
            {done.length > 0 ? (
              <p className="px-1 text-xs text-muted-foreground">
                ¿Alguien más? Cargalo abajo, o tocá «Listo».
              </p>
            ) : null}
          </section>
        ) : null}

        {/* ¿Quién? */}
        <fieldset className="grid gap-2.5" disabled={locked}>
          <legend id={`${uid}-who`} className={cn(ACTION_SHEET_QUESTION, 'mb-2.5')}>
            ¿Quién se quedó?
          </legend>
          {frequent.length > 0 && !locked ? (
            <ChoiceChips<string>
              labelledBy={`${uid}-who`}
              value={employeeId && frequent.some((p) => p.id === employeeId) ? employeeId : null}
              onChange={pickPerson}
              options={frequent.map((p) => ({
                value: p.id,
                label: p.name.split(' ')[0] ?? p.name,
                ariaLabel: p.name,
              }))}
            />
          ) : null}
          <EntityCombobox
            id={whoId}
            aria-labelledby={`${uid}-who`}
            value={employeeId}
            selectedLabel={person?.name ?? editing?.employeeName}
            filter={(query) => {
              const key = searchKey(query)
              return options.filter((option) => !key || option.key.includes(key))
            }}
            onSelect={pickPerson}
            placeholder={frequent.length > 0 ? 'U otra persona del equipo' : 'Elegí a quién'}
            searchPlaceholder="Buscar por nombre"
            emptyText={(query) =>
              query
                ? `No hay nadie con «${query}» en Sueldos.`
                : 'Todavía no hay nadie del equipo cargado en Sueldos. Pedile a un socio que lo cargue.'
            }
            invalid={Boolean(whoError)}
          />
          {whoError ? (
            <p role="alert" className="text-sm text-destructive">
              {whoError}
            </p>
          ) : null}
        </fieldset>

        {/* ¿Cuántas horas? */}
        <div className="grid gap-2.5">
          <Label htmlFor={`${uid}-hours`} className={ACTION_SHEET_QUESTION}>
            ¿Cuántas horas?
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceChips<string>
              label="Horas"
              value={hours !== null && HOUR_CHIPS.some((h) => h === hours) ? String(hours) : null}
              onChange={(value) => {
                setHoursText(hoursInput(Number(value)))
                setFieldErrors(({ hours: _drop, ...rest }) => rest)
              }}
              options={HOUR_CHIPS.map((h) => ({ value: String(h), label: hoursLabel(h) }))}
            />
            <Input
              id={`${uid}-hours`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="Otra: 2,5"
              value={HOUR_CHIPS.some((h) => hoursInput(h) === hoursText) ? '' : hoursText}
              onChange={(e) => setHoursText(e.target.value)}
              aria-invalid={hoursError ? true : undefined}
              aria-describedby={hoursError ? `${uid}-hours-error` : undefined}
              className="h-11 w-28 text-base tabular-nums md:h-9 md:text-sm"
            />
          </div>
          {hoursError ? (
            <p id={`${uid}-hours-error`} role="alert" className="text-sm text-destructive">
              {hoursError}
            </p>
          ) : null}
        </div>

        {/* ¿Cuánto se le pagó? */}
        <MoneyField
          id={`${uid}-amount`}
          label={<span className={ACTION_SHEET_QUESTION}>¿Cuánto se le pagó?</span>}
          value={amount}
          onValueChange={(cents) => {
            setAmount(cents)
            setFieldErrors(({ amountCents: _drop, ...rest }) => rest)
          }}
          decimals="auto"
          minCents={1}
          disabled={locked}
          error={amountError}
          hint={
            locked
              ? 'Salió del cajón: el monto quedó en la caja.'
              : rate
                ? `${rateIsHis ? 'La última vez' : 'Lo que se suele pagar'}: ${rateLabel(rate)}.`
                : undefined
          }
        >
          {suggestion && suggestion !== amount && !locked ? (
            <button
              type="button"
              onClick={() => setAmount(suggestion)}
              className="inline-flex h-9 w-fit items-center gap-1.5 rounded-full border border-primary/40 bg-primary/[0.06] px-3.5 text-sm font-medium text-primary outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none md:h-8"
            >
              Usar {formatCentsShort(suggestion)}
              <span className="font-normal text-muted-foreground">
                · {hoursLabel(hours ?? 0)} × {formatCentsShort(rate ?? 0)}
              </span>
            </button>
          ) : null}
        </MoneyField>

        {/* ¿Qué día? */}
        <fieldset className="grid gap-2.5" disabled={locked}>
          <legend id={`${uid}-day`} className={cn(ACTION_SHEET_QUESTION, 'mb-2.5')}>
            ¿Qué noche?
          </legend>
          <ChoiceChips<string>
            labelledBy={`${uid}-day`}
            value={
              otherDay
                ? 'otro'
                : day === today
                  ? 'hoy'
                  : day === addDays(today, -1)
                    ? 'ayer'
                    : 'otro'
            }
            onChange={(value) => {
              if (value === 'otro') {
                setOtherDay(true)
                return
              }
              setOtherDay(false)
              setDay(value === 'hoy' ? today : addDays(today, -1))
            }}
            options={[
              { value: 'hoy', label: `Hoy · ${shortDay(today)}` },
              { value: 'ayer', label: `Ayer · ${shortDay(addDays(today, -1))}` },
              { value: 'otro', label: 'Otro día' },
            ]}
          />
          {otherDay ? (
            <DateInput
              aria-label="El día"
              value={day}
              onValueChange={(iso) => {
                if (iso) setDay(iso)
              }}
              min={form.level === 'staff' ? addDays(today, -45) : undefined}
              max={today}
              shortcuts={false}
              today={today}
            />
          ) : null}
          {fieldErrors.day ? (
            <p role="alert" className="text-sm text-destructive">
              {fieldErrors.day}
            </p>
          ) : null}
        </fieldset>

        {/* ¿Dónde? Solo si puede cargar en más de una y no hay una elegida arriba. */}
        {!editing && !defaultBranchId && usable.length > 1 ? (
          <div className="grid gap-2.5">
            <p id={`${uid}-branch`} className={ACTION_SHEET_QUESTION}>
              ¿En qué sucursal?
            </p>
            <ChoiceChips<string>
              labelledBy={`${uid}-branch`}
              value={branchId}
              onChange={(next) => {
                branchTouched.current = true
                setBranchId(next)
              }}
              options={usable.map((b) => ({ value: b.id, label: b.name }))}
            />
          </div>
        ) : null}

        {/* Salió del cajón del turno abierto. */}
        {shift ? (
          <div
            className={cn(
              'flex items-start gap-3 rounded-xl border p-3.5 transition-colors motion-reduce:transition-none',
              fromRegister ? 'border-primary/40 bg-primary/[0.05]' : 'border-border',
            )}
          >
            <Switch
              id={`${uid}-register`}
              checked={fromRegister}
              onCheckedChange={setFromRegister}
              className="mt-0.5"
            />
            <Label htmlFor={`${uid}-register`} className="grid cursor-pointer gap-0.5 font-normal">
              <span className="font-medium">
                Se le pagó del cajón{shift.label ? ` · turno ${shift.label}` : ''}
              </span>
              <span className="text-xs text-muted-foreground">
                {fromRegister
                  ? 'Queda anotado también como retiro de la caja: así el arqueo cierra.'
                  : 'No sale de la caja del turno (se le pagó de otro lado).'}
              </span>
            </Label>
          </div>
        ) : null}

        {/* Nota */}
        {showNote ? (
          <div className="grid gap-1.5">
            <Label htmlFor={`${uid}-note`}>
              Nota <span className="text-xs font-normal text-muted-foreground">(opcional)</span>
            </Label>
            <Input
              id={`${uid}-note`}
              value={note}
              maxLength={160}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Se quedó a cerrar, cubrió a alguien…"
              className="h-11 text-base md:h-9 md:text-sm"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowNote(true)}
            className="w-fit rounded-sm text-sm font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            + Agregar una nota
          </button>
        )}

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-sm"
          >
            {error}
          </p>
        ) : null}
      </ActionSheetBody>
      {/* El pie de las hojas de la sección, con «Listo» a la vista cuando ya se cargó alguien (cerrar también es la X). */}
      <div className="flex shrink-0 items-center gap-2 border-t border-border/60 bg-background px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:justify-end sm:gap-3 sm:px-7 sm:py-4">
        {done.length > 0 && !editing ? (
          <Button type="button" variant="outline" className="h-12" onClick={onDone}>
            Listo
          </Button>
        ) : null}
        <Button
          type="submit"
          disabled={busy}
          aria-disabled={!ready || undefined}
          className="h-auto min-h-12 flex-1 px-6 py-2 text-base leading-tight font-semibold whitespace-normal sm:min-w-52 sm:flex-none"
        >
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <ClockPlus className="size-4" aria-hidden />
          )}
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
