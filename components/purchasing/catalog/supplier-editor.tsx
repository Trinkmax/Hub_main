'use client'

import { CalendarClock, ExternalLink, Link2, Loader2, X } from 'lucide-react'
import Link from 'next/link'
import { type FormEvent, useId, useState, useTransition } from 'react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { formatCuit } from '@/lib/fiscal'
import {
  linkSupplierParty,
  type SupplierSynced,
  saveSupplier,
  unlinkSupplierParty,
} from '@/lib/purchasing/catalog-actions'
import { nextDeliveryDate, relativeDayLabel, weekdaysText } from '@/lib/purchasing/dates'
import type { AccSupplierOption } from '@/lib/purchasing/parties'
import type { supplierSchema } from '@/lib/purchasing/schemas'
import type { PurSupplier, SupplierParty } from '@/lib/purchasing/types'
import { cn } from '@/lib/utils'
import {
  CatalogSheet,
  CatalogSheetBody,
  CatalogSheetFooter,
  SHEET_PRIMARY_BUTTON,
} from './catalog-sheet'
import { describedBy, FIELD_INPUT, Field, NumberStepper, WarningNote } from './form-bits'
import { WeekdayToggles } from './weekdays'

type SupplierInput = z.input<typeof supplierSchema>

/** Un proveedor como lo muestra la pantalla: con el WhatsApp ya formateado y sus insumos. */
export type SupplierView = PurSupplier & {
  /** «+54 9 351 123-4567» (lo arma el servidor desde los dígitos guardados). */
  whatsappDisplay: string | null
  /** Insumos activos que se le piden. */
  activeItems: number
  /** Los primeros, por nombre, para la ficha. */
  itemNames: string[]
  /** Las razones sociales de Administración con las que factura. */
  parties: SupplierParty[]
}

/** Lo de Administración que necesita la ficha: con quién se puede unir y si quien mira puede hacerlo. */
export type SupplierAccounting = {
  /** Los proveedores de Administración (vacío si no tiene acceso allá). */
  options: AccSupplierOption[]
  /** Puede cargar en Administración: unir le completa datos de allá. */
  canLink: boolean
  /** El bar tiene Administración prendida. */
  enabled: boolean
}

type SupplierDraft = {
  name: string
  contact: string
  whatsapp: string
  days: number[]
  /** Por sucursal, los días si recibe otros (`null` = los del proveedor). */
  branchDays: Record<string, number[] | null>
  leadDays: number
  notes: string
  active: boolean
}

/**
 * La ficha como se edita. Con varias sucursales, los días del proveedor son los de la principal (los mismos que en
 * Administración) y cada otra sucursal tiene los suyos o usa esos. Si la principal tuviera días propios guardados (de la
 * primera versión, 06/12/2026), pasan a ser los del proveedor: así se ve y se guarda lo mismo.
 */
function toDraft(supplier: SupplierView | null, principalId: string | null = null): SupplierDraft {
  const own = Object.fromEntries(
    Object.entries(supplier?.branchWeekdays ?? {}).map(([id, days]) => [id, [...days].sort()]),
  ) as Record<string, number[] | null>
  const principalOwn = principalId ? own[principalId] : undefined
  if (principalId && principalOwn) own[principalId] = null
  return {
    name: supplier?.name ?? '',
    contact: supplier?.contactName ?? '',
    whatsapp: supplier?.whatsappDisplay ?? '',
    days: [...(principalOwn ?? supplier?.deliveryWeekdays ?? [])].sort(),
    branchDays: own,
    leadDays: supplier?.leadDays ?? 1,
    notes: supplier?.notes ?? '',
    active: supplier?.active ?? true,
  }
}

function signature(draft: SupplierDraft): string {
  const branchDays = Object.fromEntries(
    Object.entries(draft.branchDays)
      .filter(([, days]) => days !== null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, days]) => [id, [...(days ?? [])].sort()]),
  )
  return JSON.stringify({ ...draft, days: [...draft.days].sort(), branchDays })
}

function daysLabel(n: number): string {
  return n === 1 ? '1 día' : `${n} días`
}

/** «Si pedís hoy, llega el jue 12/11.» Con los días y la anticipación que se están cargando. */
function deliveryPreview(today: string, days: readonly number[], leadDays: number): string {
  const date = nextDeliveryDate(today, days, leadDays)
  if (!date) return ''
  const label = relativeDayLabel(date, today)
  return label === 'hoy' || label === 'mañana'
    ? `Si pedís hoy, llega ${label}.`
    : `Si pedís hoy, llega el ${label}.`
}

/** Sin tildes ni mayúsculas, para comparar nombres. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** Primero los de Administración que se llaman parecido al proveedor (San Jose ↔ San José, Markats SRL). */
function rankOptions(name: string, options: readonly AccSupplierOption[]): AccSupplierOption[] {
  const target = plain(name)
  const words = target.split(/\s+/).filter((w) => w.length >= 4)
  const score = (o: AccSupplierOption) => {
    const names = [o.name, o.tradeName ?? ''].map(plain)
    if (names.some((n) => n && (n.includes(target) || target.includes(n)))) return 2
    return names.some((n) => words.some((w) => n.includes(w))) ? 1 : 0
  }
  return [...options].sort(
    (a, b) =>
      score(b) - score(a) || (a.tradeName ?? a.name).localeCompare(b.tradeName ?? b.name, 'es'),
  )
}

function optionLabel(o: AccSupplierOption): string {
  const shown = o.tradeName && o.tradeName !== o.name ? `${o.tradeName} (${o.name})` : o.name
  return o.taxId ? `${shown} · ${formatCuit(o.taxId)}` : shown
}

/** La ficha del proveedor: a quién se le escribe, por dónde y qué días trae la mercadería. */
export function SupplierEditorSheet({
  tenantSlug,
  today,
  open,
  supplier,
  accounting,
  branches = [],
  viewBranchId = null,
  onClose,
  onSaved,
  onLinked,
}: {
  tenantSlug: string
  /** Hoy en Córdoba (`yyyy-MM-dd`), para el «si pedís hoy, llega…». */
  today: string
  open: boolean
  supplier: SupplierView | null
  accounting: SupplierAccounting
  /**
   * Con varias sucursales, cada una con sus días de entrega (Tomás, 07/12/2026: «San José entrega martes y viernes en el
   * Cerro, y en Alta Córdoba martes y jueves»). La principal usa los del proveedor.
   */
  branches?: ReadonlyArray<{ id: string; name: string; isDefault: boolean }>
  /** La sucursal elegida arriba: la ficha muestra y cambia sus días. `null` = «Todas»: las de todas. */
  viewBranchId?: string | null
  onClose: () => void
  onSaved: () => void
  /** Se unió o se soltó una razón social: la ficha sigue abierta y la lista se actualiza. */
  onLinked: () => void
}) {
  const uid = useId()
  const several = branches.length > 1
  const principal = several ? (branches.find((b) => b.isDefault) ?? branches[0] ?? null) : null
  const principalId = principal?.id ?? null
  const [draft, setDraft] = useState<SupplierDraft>(() => toDraft(supplier, principalId))
  const [baseline, setBaseline] = useState(() => signature(toDraft(supplier, principalId)))
  const [submitted, setSubmitted] = useState(false)
  const [pending, startTransition] = useTransition()

  // Cada vez que se abre arranca de lo guardado.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      const fresh = toDraft(supplier, principalId)
      setDraft(fresh)
      setBaseline(signature(fresh))
      setSubmitted(false)
    }
  }

  const [linking, startLinking] = useTransition()
  const [pick, setPick] = useState('')

  /** Lo que quedó en la base después de unir (los días y el WhatsApp pueden venir de Administración). */
  const applySynced = (synced: SupplierSynced) => {
    const patch = {
      days: [...synced.deliveryWeekdays].sort(),
      leadDays: synced.leadDays,
      whatsapp: synced.whatsappDisplay ?? '',
    }
    setDraft((prev) => ({ ...prev, ...patch }))
    setBaseline((prev) => signature({ ...(JSON.parse(prev) as SupplierDraft), ...patch }))
  }

  const link = () => {
    if (!supplier || !pick) return
    const before = { days: draft.days.join(','), lead: draft.leadDays, wa: draft.whatsapp }
    startLinking(async () => {
      try {
        const res = await linkSupplierParty({
          slug: tenantSlug,
          supplierId: supplier.id,
          partyId: pick,
        })
        if (!res.ok) {
          toast.error(res.message)
          return
        }
        applySynced(res.supplier)
        const changed =
          res.supplier.deliveryWeekdays.join(',') !== before.days ||
          res.supplier.leadDays !== before.lead ||
          (res.supplier.whatsappDisplay ?? '') !== before.wa
        toast.success(
          changed
            ? `Unido a ${res.partyName}. Trajimos de Administración lo que faltaba.`
            : `Unido a ${res.partyName}.`,
        )
        setPick('')
        onLinked()
      } catch {
        toast.error('No se pudo unir. Revisá la conexión y probá de nuevo.')
      }
    })
  }

  const unlink = (party: SupplierParty) => {
    if (!supplier) return
    startLinking(async () => {
      try {
        const res = await unlinkSupplierParty({
          slug: tenantSlug,
          supplierId: supplier.id,
          partyId: party.partyId,
        })
        if (!res.ok) {
          toast.error(res.message)
          return
        }
        toast.success(`Soltamos ${party.name}: los datos quedan como están, de los dos lados.`)
        onLinked()
      } catch {
        toast.error('No se pudo soltar. Revisá la conexión y probá de nuevo.')
      }
    })
  }

  const id = (field: string) => `${uid}-${field}`
  const set = <K extends keyof SupplierDraft>(key: K, value: SupplierDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }))
  const dirty = signature(draft) !== baseline
  const nameError = submitted && !draft.name.trim() ? 'Poné el nombre del proveedor.' : null
  // Los días de cada sucursal: la principal, los del proveedor; las otras, los suyos o los de la principal.
  const daysOf = (branchId: string): number[] =>
    branchId === principalId ? draft.days : (draft.branchDays[branchId] ?? draft.days)
  const viewed =
    several && viewBranchId ? (branches.find((b) => b.id === viewBranchId) ?? null) : null
  const shownDays = viewed ? daysOf(viewed.id) : draft.days
  const preview = deliveryPreview(today, shownDays, draft.leadDays)
  const daysText = weekdaysText(draft.days)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    const name = draft.name.trim()
    if (!name) {
      document.getElementById(id('name'))?.focus()
      return
    }
    const payload: SupplierInput = {
      slug: tenantSlug,
      id: supplier?.id ?? null,
      name,
      contactName: draft.contact.trim() || null,
      whatsapp: draft.whatsapp.trim() || null,
      // Los del proveedor son los de la principal (y los de Administración).
      deliveryWeekdays: [...draft.days].sort(),
      // Cada otra sucursal: sus días, o `null` = los de la principal. La principal nunca tiene propios.
      ...(several
        ? {
            branchWeekdays: branches.map((branch) => ({
              branchId: branch.id,
              weekdays:
                branch.id !== principalId && draft.branchDays[branch.id]
                  ? [...(draft.branchDays[branch.id] ?? [])].sort()
                  : null,
            })),
          }
        : {}),
      leadDays: draft.leadDays,
      notes: draft.notes.trim() || null,
      active: draft.active,
    }
    startTransition(async () => {
      const result = await saveSupplier(payload)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(supplier ? 'Guardamos los cambios.' : `Agregamos a «${name}».`)
      onSaved()
    })
  }

  const items = supplier?.itemNames ?? []
  const itemCount = supplier?.activeItems ?? 0

  return (
    <CatalogSheet
      open={open}
      onClose={onClose}
      busy={pending}
      dirty={dirty}
      title={supplier ? supplier.name : 'Nuevo proveedor'}
      description={
        supplier
          ? 'Con el WhatsApp y los días de entrega, el pedido sale solo y se sabe cuándo llega.'
          : 'A quién le pedís, por dónde y qué días trae la mercadería.'
      }
    >
      <form noValidate onSubmit={submit} className="contents">
        <CatalogSheetBody>
          <Field id={id('name')} label="Nombre" error={nameError}>
            <Input
              id={id('name')}
              value={draft.name}
              onChange={(e) => set('name', e.target.value)}
              maxLength={80}
              autoComplete="off"
              placeholder="Ej.: Distribuidora Norte"
              aria-invalid={Boolean(nameError)}
              aria-describedby={describedBy(id('name'), false, nameError)}
              className={FIELD_INPUT}
            />
          </Field>

          <Field id={id('contact')} label="Contacto" optional hint="Con quién se habla.">
            <Input
              id={id('contact')}
              value={draft.contact}
              onChange={(e) => set('contact', e.target.value)}
              maxLength={60}
              autoComplete="off"
              placeholder="Ej.: Juan"
              aria-describedby={describedBy(id('contact'), true, null)}
              className={FIELD_INPUT}
            />
          </Field>

          <div className="space-y-2">
            <Field
              id={id('whatsapp')}
              label="WhatsApp"
              hint="Con la característica, sin el 0 ni el 15. Si es de otro país, empezá con +."
            >
              <Input
                id={id('whatsapp')}
                type="tel"
                inputMode="tel"
                value={draft.whatsapp}
                onChange={(e) => set('whatsapp', e.target.value)}
                maxLength={30}
                autoComplete="off"
                placeholder="Ej.: 351 555 1234"
                aria-describedby={describedBy(id('whatsapp'), true, null)}
                className={cn(FIELD_INPUT, 'tabular-nums')}
              />
            </Field>
            {draft.whatsapp.trim() ? null : (
              <WarningNote>Sin WhatsApp no se abre el chat con el pedido.</WarningNote>
            )}
          </div>

          {several && principal ? (
            <BranchDays
              branches={branches}
              principalId={principal.id}
              viewBranchId={viewed?.id ?? null}
              daysOf={daysOf}
              ownOf={(branchId) => draft.branchDays[branchId] ?? null}
              onChange={(branchId, days) => {
                if (branchId === principal.id) set('days', days ?? draft.days)
                else set('branchDays', { ...draft.branchDays, [branchId]: days })
              }}
              hintId={id('days-hint')}
            />
          ) : (
            <div className="space-y-2">
              <WeekdayToggles
                legend="Días de entrega"
                value={draft.days}
                onChange={(days) => set('days', days)}
                describedById={id('days-hint')}
              />
              <p id={id('days-hint')} className="text-xs text-muted-foreground text-pretty">
                {daysText
                  ? `Trae la mercadería ${daysText}.`
                  : 'Tocá los días en que trae la mercadería.'}
              </p>
              {draft.days.length ? null : (
                <WarningNote>Sin días de entrega no se calcula cuándo llega.</WarningNote>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor={id('lead')}>Hay que pedirle con</Label>
            <NumberStepper
              id={id('lead')}
              value={draft.leadDays}
              min={0}
              max={14}
              onChange={(value) => set('leadDays', value)}
              format={daysLabel}
              decreaseLabel="Un día menos de anticipación"
              increaseLabel="Un día más de anticipación"
              describedById={id('lead-hint')}
            />
            <p id={id('lead-hint')} className="text-xs text-muted-foreground text-pretty">
              1 = lo que pedís hoy llega desde mañana.
              {draft.leadDays === 0 ? ' 0 = puede llegar el mismo día.' : ''}
            </p>
            {preview ? (
              <p className="flex items-center gap-2 rounded-lg bg-secondary/70 px-3 py-2.5 text-sm">
                <CalendarClock className="size-4 shrink-0 text-primary" aria-hidden />
                {preview}
              </p>
            ) : null}
          </div>

          {supplier && accounting.enabled ? (
            <section aria-labelledby={id('acc')} className="space-y-2">
              <h3 id={id('acc')} className="text-sm font-medium">
                En Administración
              </h3>
              {supplier.parties.length ? (
                <>
                  <ul className="space-y-1.5">
                    {supplier.parties.map((party) => (
                      <li
                        key={party.partyId}
                        className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-3 py-2"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{party.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {[
                              party.tradeName && party.tradeName !== party.name
                                ? party.tradeName
                                : null,
                              party.taxId ? `CUIT ${formatCuit(party.taxId)}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Razón social'}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <Link
                            href={`/${tenantSlug}/administracion/compras/proveedores/${party.partyId}?tab=datos`}
                            className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
                            aria-label={`Ver ${party.name} en Administración`}
                          >
                            <ExternalLink className="size-4" aria-hidden />
                          </Link>
                          <button
                            type="button"
                            onClick={() => unlink(party)}
                            disabled={linking}
                            className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
                            aria-label={`Soltar ${party.name}`}
                          >
                            <X className="size-4" aria-hidden />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted-foreground text-pretty">
                    {supplier.parties.length > 1
                      ? 'Factura con estas razones sociales: cada una tiene su cuenta en Administración, y acá es un solo proveedor. '
                      : ''}
                    Los días de entrega, la anticipación y el WhatsApp son los mismos que en
                    Administración: si los cambiás acá, cambian allá.
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground text-pretty">
                  Unilo con su ficha de Administración y los días de entrega, la anticipación y el
                  teléfono se cargan una sola vez.
                </p>
              )}
              {accounting.canLink ? (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select
                    value={pick}
                    onChange={(e) => setPick(e.target.value)}
                    aria-label={
                      supplier.parties.length
                        ? 'Otra razón social con la que factura'
                        : 'Proveedor de Administración'
                    }
                    className="h-11 min-w-0 flex-1 rounded-xl border border-input bg-background px-3 text-sm"
                  >
                    <option value="">
                      {supplier.parties.length
                        ? 'Sumar otra razón social…'
                        : 'Elegí el proveedor de Administración…'}
                    </option>
                    {rankOptions(
                      supplier.name,
                      accounting.options.filter((o) => o.supplierId === null && o.active),
                    ).map((o) => (
                      <option key={o.id} value={o.id}>
                        {optionLabel(o)}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={link}
                    disabled={!pick || linking}
                    className="h-11 shrink-0"
                  >
                    {linking ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                      <Link2 className="size-4" aria-hidden />
                    )}
                    Unir
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Para unirlo hace falta poder cargar en Administración.
                </p>
              )}
            </section>
          ) : null}

          <Field id={id('notes')} label="Notas" optional>
            <Textarea
              id={id('notes')}
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
              maxLength={500}
              rows={2}
              placeholder="Pedido mínimo, horario para escribirle…"
            />
          </Field>

          {supplier ? (
            <section aria-labelledby={id('items')} className="space-y-1.5">
              <h3 id={id('items')} className="text-sm font-medium">
                {itemCount === 0
                  ? 'Todavía no le pedís nada'
                  : itemCount === 1
                    ? 'Le pedís 1 insumo'
                    : `Le pedís ${itemCount} insumos`}
              </h3>
              <p className="text-sm text-muted-foreground text-pretty">
                {itemCount === 0
                  ? 'Se lo asignás desde la ficha de cada insumo, en «Proveedor».'
                  : `${items.join(', ')}${itemCount > items.length ? ` y ${itemCount - items.length} más` : ''}.`}
              </p>
            </section>
          ) : null}

          <div className="flex items-start justify-between gap-4 rounded-xl border border-border/70 p-4">
            <div className="space-y-1">
              <Label htmlFor={id('active')}>Activo</Label>
              <p className="text-xs text-muted-foreground text-pretty">
                {draft.active
                  ? 'Se le pueden mandar pedidos.'
                  : 'No se le mandan pedidos. Queda al final de la lista.'}
              </p>
            </div>
            <Switch
              id={id('active')}
              checked={draft.active}
              onCheckedChange={(checked) => set('active', checked)}
              className="mt-0.5"
            />
          </div>
        </CatalogSheetBody>

        <CatalogSheetFooter>
          <Button type="submit" disabled={pending} className={SHEET_PRIMARY_BUTTON}>
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {supplier ? 'Guardar proveedor' : 'Agregar proveedor'}
          </Button>
        </CatalogSheetFooter>
      </form>
    </CatalogSheet>
  )
}

/**
 * Los días de entrega de cada sucursal (Tomás, 07/12/2026). Con una sucursal elegida arriba, los de esa (y una línea con los
 * de las otras); en «Todas», un renglón por sucursal, la principal primero. La principal usa los del proveedor (los de
 * Administración); las otras, los suyos o, si no se tocaron, los de la principal.
 */
export function BranchDays({
  branches,
  principalId,
  viewBranchId,
  daysOf,
  ownOf,
  onChange,
  hintId,
}: {
  branches: ReadonlyArray<{ id: string; name: string; isDefault: boolean }>
  principalId: string
  viewBranchId: string | null
  daysOf: (branchId: string) => number[]
  /** Los días propios de una sucursal que no es la principal (`null` = usa los de la principal). */
  ownOf: (branchId: string) => number[] | null
  onChange: (branchId: string, days: number[] | null) => void
  hintId: string
}) {
  const principal = branches.find((b) => b.id === principalId)
  const ordered = [
    ...branches.filter((b) => b.id === principalId),
    ...branches.filter((b) => b.id !== principalId),
  ]
  const shown = viewBranchId ? ordered.filter((b) => b.id === viewBranchId) : ordered
  const others = viewBranchId ? ordered.filter((b) => b.id !== viewBranchId) : []
  return (
    <div className="space-y-4">
      {shown.map((branch) => {
        const days = daysOf(branch.id)
        const text = weekdaysText(days)
        const isPrincipal = branch.id === principalId
        const inherited = !isPrincipal && ownOf(branch.id) === null
        return (
          <div key={branch.id} className="space-y-2">
            <WeekdayToggles
              legend={`Días de entrega en ${branch.name}`}
              value={days}
              onChange={(next) => onChange(branch.id, next)}
              describedById={`${hintId}-${branch.id}`}
            />
            <p
              id={`${hintId}-${branch.id}`}
              className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground text-pretty"
            >
              <span>
                {text ? `Le trae ${text}.` : 'Tocá los días en que trae la mercadería.'}
                {inherited && principal ? ` Los mismos que ${principal.name}.` : ''}
              </span>
              {!isPrincipal && !inherited && principal ? (
                <button
                  type="button"
                  onClick={() => onChange(branch.id, null)}
                  className="font-medium text-foreground underline underline-offset-4 pointer-coarse:py-2"
                >
                  Usar los de {principal.name}
                </button>
              ) : null}
            </p>
            {days.length ? null : (
              <WarningNote>Sin días de entrega no se calcula cuándo llega.</WarningNote>
            )}
          </div>
        )
      })}
      {others.length ? (
        <p className="text-xs text-muted-foreground text-pretty">
          {others
            .map(
              (other) => `En ${other.name}: ${weekdaysText(daysOf(other.id)) || 'sin días fijos'}`,
            )
            .join(' · ')}
          .
        </p>
      ) : null}
    </div>
  )
}
