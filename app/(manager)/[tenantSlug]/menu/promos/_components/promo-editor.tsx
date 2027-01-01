'use client'

import { GlassWater, Loader2, Minus, Plus, Trash2, TriangleAlert, X } from 'lucide-react'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { MoneyInput } from '@/components/administracion/money-input'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import type { Availability, AvailabilityPreset } from '@/lib/menu/availability'
import { formatCentsShort } from '@/lib/money/format'
import { METHOD_LABEL, PAY_METHODS, type PayMethod } from '@/lib/pos/cash/types'
import { savePromo } from '@/lib/promos/actions'
import {
  comboListRange,
  type DraftField,
  draftIssues,
  draftPayload,
  draftPromo,
  type EditorMenu,
  flatPriceWords,
  MAX_PARTS,
  newPart,
  type PartDraft,
  type PromoDraft,
  priceRange,
  savingWords,
  scopeCount,
  suggestLabel,
  suggestName,
} from '@/lib/promos/draft'
import { willChange } from '@/lib/promos/open-tables'
import type { PromoRow } from '@/lib/promos/queries'
import { promoOpenAt } from '@/lib/promos/schedule'
import { EMPTY_SCOPE, PROMO_PAYS } from '@/lib/promos/types'
import {
  conditionsWords,
  methodsWords,
  nxmLabel,
  PAYS_WORDS,
  promoDoes,
  whenWords,
} from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import { AvailabilityField } from '../../_components/availability-field'
import type { OpenTablesAsk } from './open-tables-dialog'
import { PromoPreview } from './promo-preview'
import { ScopeButton } from './scope-picker'

/**
 * Armar una promo: a la izquierda las preguntas, en el orden en que un dueño la cuenta (qué, cuánto, con qué se paga, cuándo);
 * a la derecha, cómo la ve el mozo y cómo queda una cuenta, que cambian con cada toque. Nada se prende sin haberlo visto.
 */

const CHIP =
  'inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-[3px] focus-visible:ring-ring/50'
const CHIP_OFF = 'border-border bg-card text-foreground hover:bg-(--cream-tint)'
const CHIP_ON = 'border-primary bg-primary text-primary-foreground'

/**
 * Cómo entra una rebaja en la mesa (09/12/2026): sola, a todo lo que se pide mientras corre, o desde Promociones, como un
 * combo, solo para lo que el mozo carga ahí («le comandamos dos hamburguesas desde Promociones»). Y desde el 10/12, sola pero
 * solo en la mesa de una reserva de quien ya vino a una función (el precio del cine para quien vuelve).
 */
const ENTERS = [
  {
    key: 'auto',
    manual: false,
    returningOnly: false,
    label: 'Sola',
    what: 'Se aplica a todo lo que pidan mientras corre.',
  },
  {
    key: 'manual',
    manual: true,
    returningOnly: false,
    label: 'Desde Promociones',
    what: 'La carga quien atiende y elige lo que lleva. A lo pedido suelto no le toca.',
  },
  {
    key: 'returning',
    manual: false,
    returningOnly: true,
    label: 'Sola, a quien ya vino',
    what: 'Solo en la mesa de una reserva de quien ya vino a una función.',
  },
] as const
/** El precio de la promo es lo que más se mira: va grande, como en el vale. */
const BIG_MONEY =
  '[&_input]:h-14 [&_input]:pl-9 [&_input]:font-serif [&_input]:text-2xl [&_input]:font-semibold [&_input]:tracking-tight md:[&_input]:h-14 md:[&_input]:text-2xl [&>span]:font-serif [&>span]:text-xl'
/** El calendario del sistema sigue el tema de la pantalla, no el de la computadora. */
const DATE = 'h-11 w-40 [color-scheme:light] dark:[color-scheme:dark]'

/** Los horarios que un bar le pone a una promo. */
const WHEN_PRESETS: ReadonlyArray<AvailabilityPreset> = [
  { id: 'always', label: 'Siempre', value: null },
  {
    id: 'mon-thu',
    label: 'De lunes a jueves',
    value: { windows: [{ days: [1, 2, 3, 4], from: null, to: null }] },
  },
  {
    id: 'happy',
    label: 'Happy hour',
    value: { windows: [{ days: [], from: '19:00', to: '21:00' }] },
  },
  {
    id: 'nights',
    label: 'Solo de noche',
    value: { windows: [{ days: [], from: '20:00', to: null }] },
  },
  {
    id: 'weekend',
    label: 'Viernes y sábados',
    value: { windows: [{ days: [5, 6], from: null, to: null }] },
  },
]

const OFFLINE = {
  ok: false as const,
  code: 'offline',
  message: 'No se guardó: parece que no hay conexión. Tu promo sigue acá, probá de nuevo.',
}

const DEALS: ReadonlyArray<{ take: number; bp: number }> = [
  { take: 2, bp: 10_000 },
  { take: 3, bp: 10_000 },
  { take: 2, bp: 5_000 },
  { take: 2, bp: 7_000 },
]
const PERCENTS = [10, 15, 20, 25, 30, 50]

export function PromoEditor({
  tenantSlug,
  timeZone,
  promo,
  start,
  menu,
  branches,
  canSeeCarta,
  onAsk,
  onClose,
  onDelete,
}: {
  tenantSlug: string
  timeZone: string
  /** `null` = una nueva. */
  promo: PromoRow | null
  start: PromoDraft
  menu: EditorMenu
  branches: { id: string; name: string }[]
  canSeeCarta: boolean
  /** Se guardó y hay mesas abiertas que no la toman solas. */
  onAsk: (ask: OpenTablesAsk) => void
  onClose: () => void
  onDelete: (promo: PromoRow) => void
}) {
  const ids = useId()
  const [draft, setDraft] = useState(start)
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  /** Quieren guardar una que no baja nada: prendida o apagada. */
  const [flatAsk, setFlatAsk] = useState<{ active: boolean } | null>(null)
  const [saving, startSaving] = useTransition()
  const combo = draft.kind === 'combo'
  const bodyRef = useRef<HTMLDivElement>(null)
  const nextPart = useRef(0)

  // El aviso de lo último que se guardó sale justo sobre el botón de guardar.
  useEffect(() => {
    toast.dismiss()
  }, [])

  const patch = (change: Partial<PromoDraft>) => setDraft((current) => ({ ...current, ...change }))
  const shown = useMemo(() => draftPromo(draft, menu), [draft, menu])
  const issues = useMemo(() => draftIssues(draft, menu), [draft, menu])
  const issueOf = (field: DraftField, part?: string) =>
    tried
      ? (issues.find((issue) => issue.field === field && (!part || issue.part === part))?.message ??
        null)
      : null
  const dirty = JSON.stringify(draft) !== JSON.stringify(start)
  const proposed = suggestName(draft, menu)
  const flat = flatPriceWords(shown, menu)

  const close = () => {
    if (dirty && !saving) setAsking(true)
    else onClose()
  }

  const save = (active: boolean, sure = false) => {
    if (issues.length > 0) {
      setTried(true)
      // A la primera cosa que falta, con el cursor puesto.
      window.requestAnimationFrame(() => {
        const first = bodyRef.current?.querySelector<HTMLElement>('[data-issue]')
        first?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        const field =
          first?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
          first?.querySelector<HTMLElement>('input, button')
        field?.focus({ preventScroll: true })
      })
      return
    }
    if (flat && !sure) {
      setFlatAsk({ active })
      return
    }
    startSaving(async () => {
      const result = await savePromo(tenantSlug, {
        id: promo?.id ?? null,
        active,
        expectedUpdatedAt: promo?.updated_at ?? null,
        promo: draftPayload(draft, menu),
        // Sin señal la acción no contesta: lo armado se queda en la pantalla para volver a tocar Guardar.
      }).catch(() => OFFLINE)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      const { id, openTables } = result.data
      if (openTables && willChange(openTables).length > 0) {
        const { name, methods } = shown
        onAsk({ promo: { id, name, methods }, tables: openTables, done: 'guardada' })
        onClose()
        return
      }
      const open = promoOpenAt(shown, Date.now(), timeZone)
      const repriced =
        promo !== null &&
        combo &&
        (draft.priceCents !== start.priceCents || draft.otherPriceCents !== start.otherPriceCents)
      toast.success(promo ? `${shown.name}: guardada` : `${shown.name}: lista`, {
        description: !active
          ? 'Quedó apagada. Prendela cuando quieras.'
          : openTables === null
            ? 'No se pudieron mirar las mesas abiertas. Para llevarla: «⋯» › «Llevar a las mesas abiertas».'
            : repriced
              ? 'Las mesas que ya la pidieron siguen con el precio de antes.'
              : open
                ? 'Ya está en la comanda de todos los mozos.'
                : `Prendida. ${whenWords(shown) ?? ''}`,
      })
      onClose()
    })
  }

  const range = combo ? comboListRange(draft, menu) : null
  const saving18 = savingWords(draft.priceCents, range?.max ?? null)
  const list = draft.kind === 'price' ? priceRange(shown, menu) : null
  const listSaving = savingWords(draft.priceCents, list?.max ?? null)

  return (
    <>
      <Sheet open onOpenChange={(open) => (open ? undefined : close())}>
        <SheetContent
          showClose={false}
          className="w-full gap-0 border-l-0 p-0 sm:max-w-none lg:w-[min(68rem,calc(100vw-5rem))]"
          onOpenAutoFocus={(event) => {
            // Sin el cursor en el nombre: se propone solo, y en el celular saltaría el teclado.
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
          }}
          data-testid="promo-editor"
        >
          <header className="promo-vale-wrap force-light relative shrink-0 bg-(--vale-stub) px-5 pt-5 pb-4 text-(--vale-ink) [filter:none] sm:px-7">
            <SheetTitle className="sr-only">{promo ? promo.name : 'Promo nueva'}</SheetTitle>
            <div className="max-w-2xl pr-12" data-issue={issueOf('name') ? '' : undefined}>
              <label htmlFor={`${ids}-name`} className="sr-only">
                Nombre de la promo
              </label>
              <input
                id={`${ids}-name`}
                value={draft.named ? draft.name : draft.name || proposed}
                onChange={(event) => patch({ name: event.target.value, named: true })}
                onBlur={() => {
                  if (!draft.name.trim()) patch({ name: '', named: false })
                }}
                maxLength={60}
                autoComplete="off"
                placeholder="¿Cómo se llama la promo?"
                aria-invalid={issueOf('name') ? true : undefined}
                className="w-full border-b border-(--vale-ink)/30 bg-transparent pb-1 font-serif text-2xl font-semibold tracking-tight outline-none placeholder:text-(--vale-ink)/50 focus:border-(--vale-ink)"
                data-testid="promo-name"
              />
              {issueOf('name') ? (
                <p role="alert" className="mt-1.5 text-sm font-medium">
                  {issueOf('name')}
                </p>
              ) : null}
            </div>
            <SheetDescription className="mt-2 max-w-2xl text-sm text-(--vale-ink)/80 text-pretty">
              {[promoDoes(shown, menu), conditionsWords(shown, branches)]
                .filter(Boolean)
                .map((words) => `${words}.`)
                .join(' ')}
            </SheetDescription>
            <SheetClose className="absolute top-3 right-3 grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-(--vale-ink)/10 focus-visible:ring-2 focus-visible:ring-(--vale-ink)">
              <X className="size-5" aria-hidden />
              <span className="sr-only">Cerrar</span>
            </SheetClose>
          </header>

          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_23rem]">
            <div
              ref={bodyRef}
              className="min-h-0 space-y-8 overflow-y-auto overscroll-contain px-5 py-6 sm:px-7"
            >
              {combo ? (
                <>
                  <Question
                    title="¿Qué trae?"
                    hint="Cada cosa va a su cocina o a la barra, como siempre."
                    issue={draft.parts.length === 0 ? issueOf('parts') : null}
                  >
                    <ul className="space-y-3">
                      {draft.parts.map((part, index) => (
                        <li key={part.key}>
                          <PartField
                            part={part}
                            menu={menu}
                            issue={issueOf('parts', part.key)}
                            example={index === 0 ? 'Lomito' : 'Fernet'}
                            onChange={(next) =>
                              patch({
                                parts: draft.parts.map((each) =>
                                  each.key === part.key ? next : each,
                                ),
                              })
                            }
                            onRemove={
                              draft.parts.length > 1
                                ? () =>
                                    patch({
                                      parts: draft.parts.filter((each) => each.key !== part.key),
                                    })
                                : null
                            }
                          />
                        </li>
                      ))}
                    </ul>
                    {draft.parts.length < MAX_PARTS ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="mt-2 gap-1.5"
                        onClick={() => {
                          nextPart.current += 1
                          patch({ parts: [...draft.parts, newPart(`n${nextPart.current}`)] })
                        }}
                        data-testid="promo-part-add"
                      >
                        <Plus className="size-4" aria-hidden />
                        Agregar otra cosa
                      </Button>
                    ) : null}
                  </Question>

                  <Question title="¿A cuánto?" issue={issueOf('price')}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <MoneyInput
                        id={`${ids}-price`}
                        aria-label="Precio de la promo"
                        value={draft.priceCents}
                        onValueChange={(cents) => patch({ priceCents: cents })}
                        minCents={100}
                        decimals="auto"
                        placeholder="27.000"
                        invalid={issueOf('price') !== null}
                        className={cn('w-44', BIG_MONEY)}
                        data-testid="promo-price"
                      />
                      {range ? (
                        <p className="text-sm text-muted-foreground text-pretty">
                          En la carta, suelto,{' '}
                          {range.min === range.max
                            ? `son ${formatCentsShort(range.max)}`
                            : `va de ${formatCentsShort(range.min)} a ${formatCentsShort(range.max)}`}
                          {saving18 ? `: hasta ${saving18}` : ''}.
                        </p>
                      ) : null}
                    </div>
                  </Question>
                </>
              ) : null}

              {draft.kind === 'nxm' ? (
                <Question title="¿Cuál es la promo?" issue={issueOf('amount')}>
                  <DealField draft={draft} patch={patch} />
                </Question>
              ) : null}

              {draft.kind === 'percent' ? (
                <Question title="¿Cuánto menos?" issue={issueOf('amount')}>
                  <PercentField
                    bp={draft.bp}
                    max={90}
                    onChange={(bp) => patch({ bp })}
                    label="Porcentaje de descuento"
                  />
                </Question>
              ) : null}

              {draft.kind === 'price' ? (
                <Question title="¿A cuánto?" hint="Cada uno." issue={issueOf('amount')}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <MoneyInput
                      id={`${ids}-price`}
                      aria-label="Precio especial"
                      value={draft.priceCents}
                      onValueChange={(cents) => patch({ priceCents: cents })}
                      minCents={100}
                      decimals="auto"
                      placeholder="5.000"
                      invalid={issueOf('amount') !== null || flat !== null}
                      aria-describedby={list ? `${ids}-list` : undefined}
                      className={cn('w-44', BIG_MONEY)}
                      data-testid="promo-price"
                    />
                    {/* Contra la carta, mientras se escribe: un precio igual al de la carta no es una promo. */}
                    <p
                      id={`${ids}-list`}
                      aria-live="polite"
                      className={cn(
                        'min-w-0 flex-1 basis-56 text-sm text-pretty empty:hidden',
                        flat
                          ? 'flex items-start gap-1.5 font-medium text-destructive'
                          : 'text-muted-foreground',
                      )}
                      data-testid="promo-list-price"
                    >
                      {flat ? (
                        <>
                          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                          <span>{flat} Poné un precio menor.</span>
                        </>
                      ) : list ? (
                        `En la carta ${
                          list.min === list.max
                            ? `sale ${formatCentsShort(list.max)}`
                            : `va de ${formatCentsShort(list.min)} a ${formatCentsShort(list.max)}`
                        }${listSaving ? `: ${list.min === list.max ? '' : 'hasta '}${listSaving}` : ''}.${
                          list.same > 0 ? ` A ${list.same} de ${list.count} no les baja nada.` : ''
                        }`
                      ) : null}
                    </p>
                  </div>
                </Question>
              ) : null}

              {combo ? null : (
                <Question title="¿En qué?" issue={issueOf('scope')}>
                  <ScopeButton
                    value={draft.scope}
                    onChange={(scope) => patch({ scope })}
                    menu={menu}
                    title="¿En qué productos?"
                    empty="Elegir productos o grupos de la carta"
                    allowAll={draft.kind !== 'price'}
                    invalid={issueOf('scope') !== null}
                    testId="promo-scope"
                  />
                </Question>
              )}

              {draft.kind === 'percent' || draft.kind === 'price' ? (
                <Question
                  title="¿Tiene que venir con algo?"
                  hint="Por ejemplo: la Coca de litro y cuarto a $ 7.000, una por cada 2 hamburguesas."
                  issue={issueOf('needs')}
                >
                  <NeedsField
                    draft={draft}
                    patch={patch}
                    menu={menu}
                    invalid={issueOf('needs') !== null}
                  />
                </Question>
              ) : null}

              {draft.kind === 'nxm' ? (
                <Question
                  title="Si piden distintas, ¿cuál se paga?"
                  hint={
                    draft.bp >= 10_000
                      ? undefined
                      : 'El descuento va a una de cada grupo: acá se elige a cuál.'
                  }
                >
                  <fieldset>
                    <legend className="sr-only">Cuál se paga si piden distintas</legend>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {PROMO_PAYS.map((pays) => {
                        const on = draft.pays === pays
                        return (
                          <button
                            key={pays}
                            type="button"
                            aria-pressed={on}
                            onClick={() => patch({ pays })}
                            className={cn(
                              'min-h-16 rounded-xl border px-4 py-3 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:ring-[3px] focus-visible:ring-ring/50',
                              on ? CHIP_ON : CHIP_OFF,
                            )}
                            data-testid={`promo-pays-${pays}`}
                          >
                            <span className="block text-sm font-medium">
                              {PAYS_WORDS[pays].label}
                            </span>
                            <span
                              className={cn(
                                'mt-0.5 block text-[13px] leading-snug text-pretty',
                                on ? 'text-primary-foreground/85' : 'text-muted-foreground',
                              )}
                            >
                              {draft.bp >= 10_000
                                ? PAYS_WORDS[pays].what
                                : pays === 'highest'
                                  ? 'El descuento va a la más barata.'
                                  : pays === 'lowest'
                                    ? 'El descuento va a la más cara.'
                                    : PAYS_WORDS[pays].what}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </fieldset>
                </Question>
              ) : null}

              {combo ? null : (
                <Question
                  title="¿Cómo entra en la mesa?"
                  hint={
                    draft.manual
                      ? 'Sale en Promociones de la comanda, como un combo. La cocina recibe lo que se eligió.'
                      : draft.returningOnly
                        ? 'La reserva lo dice: quien la carga elige el precio de quien vuelve. En las demás mesas no se aplica.'
                        : undefined
                  }
                >
                  <fieldset>
                    <legend className="sr-only">Cómo entra en la mesa</legend>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {ENTERS.map(({ key, manual, returningOnly, label, what }) => {
                        const on =
                          draft.manual === manual &&
                          (manual || draft.returningOnly === returningOnly)
                        return (
                          <button
                            key={key}
                            type="button"
                            aria-pressed={on}
                            onClick={() => patch({ manual, returningOnly })}
                            className={cn(
                              'flex min-h-16 flex-col justify-start rounded-xl border px-4 py-3 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:ring-[3px] focus-visible:ring-ring/50',
                              on ? CHIP_ON : CHIP_OFF,
                            )}
                            data-testid={`promo-enters-${key}`}
                          >
                            <span className="block text-sm font-medium">{label}</span>
                            <span
                              className={cn(
                                'mt-0.5 block text-[13px] leading-snug text-pretty',
                                on ? 'text-primary-foreground/85' : 'text-muted-foreground',
                              )}
                            >
                              {what}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </fieldset>
                </Question>
              )}

              <Question
                title="¿Con qué se paga?"
                hint={
                  draft.methods === null
                    ? 'Vale con cualquier medio. Elegí uno o más para que valga solo con esos.'
                    : combo
                      ? undefined
                      : 'Con otro medio se cobra el precio de la carta: la cuenta lo calcula sola, aunque paguen mezclado.'
                }
                issue={issueOf('other')}
              >
                <MethodsField value={draft.methods} onChange={(methods) => patch({ methods })} />
                {combo && draft.methods !== null ? (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-4 py-3">
                    <label htmlFor={`${ids}-other`} className="text-sm font-medium">
                      Con otro medio sale
                    </label>
                    <MoneyInput
                      id={`${ids}-other`}
                      value={draft.otherPriceCents}
                      onValueChange={(cents) => patch({ otherPriceCents: cents })}
                      minCents={100}
                      decimals="auto"
                      invalid={issueOf('other') !== null}
                      className="w-32 md:[&_input]:h-11"
                      data-testid="promo-other-price"
                    />
                    <p className="min-w-48 flex-1 text-[13px] text-muted-foreground text-pretty">
                      {draft.otherPriceCents === null
                        ? 'Vacío, lo que suma la carta con lo que elijan. Escribilo si querés un precio fijo.'
                        : 'La caja lo cobra solo si pagan con otro medio.'}
                    </p>
                  </div>
                ) : null}
              </Question>

              <Question title="¿Cuándo corre?" issue={issueOf('dates')}>
                <AvailabilityField
                  drafts={draft.windows}
                  onChange={(windows) => patch({ windows })}
                  timeZone={timeZone}
                  heading={null}
                  presets={WHEN_PRESETS}
                  sentence={(value, now) => whenSentence(value, draft, now, timeZone)}
                />
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <label htmlFor={`${ids}-from`} className="flex items-center gap-2">
                    Desde el
                    <Input
                      id={`${ids}-from`}
                      type="date"
                      value={draft.startsOn}
                      onChange={(event) => patch({ startsOn: event.target.value })}
                      className={DATE}
                    />
                  </label>
                  <label htmlFor={`${ids}-to`} className="flex items-center gap-2">
                    hasta el
                    <Input
                      id={`${ids}-to`}
                      type="date"
                      value={draft.endsOn}
                      onChange={(event) => patch({ endsOn: event.target.value })}
                      className={DATE}
                    />
                  </label>
                  {draft.startsOn || draft.endsOn ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => patch({ startsOn: '', endsOn: '' })}
                    >
                      Sin fechas
                    </Button>
                  ) : (
                    <span className="text-muted-foreground">
                      Si no ponés fechas, sigue hasta que la apagues.
                    </span>
                  )}
                </div>
              </Question>

              {branches.length > 1 ? (
                <Question title="¿En qué sucursal?" issue={issueOf('branches')}>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={draft.branchIds === null}
                      onClick={() => patch({ branchIds: null })}
                      className={cn(CHIP, draft.branchIds === null ? CHIP_ON : CHIP_OFF)}
                    >
                      En todas
                    </button>
                    {branches.map((branch) => {
                      const on = draft.branchIds?.includes(branch.id) ?? false
                      return (
                        <button
                          key={branch.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => {
                            const now = draft.branchIds ?? []
                            const next = on
                              ? now.filter((id) => id !== branch.id)
                              : [...now, branch.id]
                            patch({
                              branchIds:
                                next.length === 0 || next.length === branches.length ? null : next,
                            })
                          }}
                          className={cn(CHIP, on ? CHIP_ON : CHIP_OFF)}
                          data-testid={`promo-branch-${branch.id}`}
                        >
                          {branch.name}
                        </button>
                      )
                    })}
                  </div>
                </Question>
              ) : null}

              <Question title="¿Quién la ve?">
                <ul className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card">
                  <SwitchRow
                    label="Los clientes, en la carta del QR"
                    what={
                      draft.inMenu
                        ? 'Sale en la carta de la sucursal mientras corre.'
                        : 'No sale en la carta: la ofrece el que atiende.'
                    }
                    checked={draft.inMenu}
                    onChange={(inMenu) => patch({ inMenu })}
                    testId="promo-in-menu"
                  />
                  {combo ? (
                    <SwitchRow
                      label="Los mozos la cargan"
                      what={
                        draft.loadedBy === 'floor'
                          ? 'La carga cualquiera que atiende mesas.'
                          : 'Solo la ve y la carga quien tiene la caja (el encargado).'
                      }
                      checked={draft.loadedBy === 'floor'}
                      onChange={(on) => patch({ loadedBy: on ? 'floor' : 'cash' })}
                      testId="promo-loaded-by"
                    />
                  ) : null}
                </ul>
                {draft.inMenu ? (
                  <label htmlFor={`${ids}-description`} className="mt-3 block space-y-1.5">
                    <span className="text-sm font-medium">
                      Qué dice abajo del nombre{' '}
                      <span className="font-normal text-muted-foreground">(si querés)</span>
                    </span>
                    <Input
                      id={`${ids}-description`}
                      value={draft.description}
                      onChange={(event) => patch({ description: event.target.value })}
                      maxLength={200}
                      placeholder="Con papas, y fernet toda la noche"
                      className="h-11"
                    />
                  </label>
                ) : null}
                {draft.inMenu && canSeeCarta ? (
                  <p className="mt-2 text-[13px] text-muted-foreground">
                    Al lado del precio dice con qué se paga: {methodsWords(draft.methods)}.
                  </p>
                ) : null}
              </Question>

              {/* En el celular, lo que va a pasar va al final, a lo ancho. */}
              <div className="border-t border-border/60 pt-6 lg:hidden">
                <PromoPreview promo={shown} menu={menu} />
              </div>
            </div>

            <aside className="hidden min-h-0 overflow-y-auto overscroll-contain border-l border-border/60 bg-(--cream-tint) px-5 py-6 lg:block">
              <PromoPreview promo={shown} menu={menu} />
            </aside>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 bg-background px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-7">
            {promo ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => onDelete(promo)}
                disabled={saving}
              >
                <Trash2 className="size-4" aria-hidden />
                Borrar
              </Button>
            ) : null}
            {tried && issues.length > 0 ? (
              <p role="alert" className="text-sm font-medium text-destructive">
                {issues.length === 1 ? 'Falta una cosa.' : `Faltan ${issues.length} cosas.`}
              </p>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {promo ? (
                <Button
                  type="button"
                  size="lg"
                  onClick={() => save(promo.active)}
                  disabled={saving || !dirty}
                  data-testid="promo-save"
                >
                  {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  Guardar
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={() => save(false)}
                    disabled={saving}
                    data-testid="promo-save-off"
                  >
                    Guardar apagada
                  </Button>
                  <Button
                    type="button"
                    size="lg"
                    onClick={() => save(true)}
                    disabled={saving}
                    data-testid="promo-save"
                  >
                    {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    Guardar y prender
                  </Button>
                </>
              )}
            </div>
          </footer>
        </SheetContent>
      </Sheet>

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Salir sin guardar?</AlertDialogTitle>
            <AlertDialogDescription>
              {promo
                ? 'Se pierde lo que cambiaste en esta promo.'
                : 'Se pierde la promo que estabas armando.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Seguir editando</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>Salir sin guardar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={flatAsk !== null}
        onOpenChange={(open) => (open ? undefined : setFlatAsk(null))}
      >
        <AlertDialogContent data-testid="promo-flat">
          <AlertDialogHeader>
            <AlertDialogTitle>Así la promo no baja nada</AlertDialogTitle>
            <AlertDialogDescription>
              {flat?.replace('No baja nada: en', 'En')} Con la promo a{' '}
              {formatCentsShort(draft.priceCents ?? 0)}, la cuenta queda igual.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                const active = flatAsk?.active ?? false
                setFlatAsk(null)
                save(active, true)
              }}
              data-testid="promo-flat-save"
            >
              Guardar igual
            </AlertDialogCancel>
            <AlertDialogAction>Corregir el precio</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** «Corre de lunes a jueves. Ahora está corriendo.» */
function whenSentence(
  value: Availability,
  draft: Pick<PromoDraft, 'startsOn' | 'endsOn'>,
  now: number | null,
  timeZone: string,
): [string, string | null] {
  const when = { schedule: value, starts_on: draft.startsOn || null, ends_on: draft.endsOn || null }
  const words = whenWords(when)
  return [
    words ? `Corre: ${words.charAt(0).toLowerCase()}${words.slice(1)}.` : 'Corre siempre.',
    now === null
      ? null
      : promoOpenAt(when, now, timeZone)
        ? 'Ahora estaría corriendo. La noche llega hasta las 5 de la mañana.'
        : 'Ahora no corre. La noche llega hasta las 5 de la mañana.',
  ]
}

function Question({
  title,
  hint,
  issue = null,
  children,
}: {
  title: string
  hint?: string | undefined
  issue?: string | null
  children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} data-issue={issue ? '' : undefined}>
      <h3 id={id} className="font-serif text-lg font-semibold tracking-tight">
        {title}
      </h3>
      {hint ? <p className="mt-0.5 text-sm text-muted-foreground text-pretty">{hint}</p> : null}
      <div className="mt-2.5">{children}</div>
      {issue ? (
        <p role="alert" className="mt-2 text-sm font-medium text-destructive">
          {issue}
        </p>
      ) : null}
    </section>
  )
}

function Counter({
  value,
  min,
  max,
  label,
  onChange,
}: {
  value: number
  min: number
  max: number
  label: string
  onChange: (next: number) => void
}) {
  const button =
    'grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40'
  return (
    <span className="inline-flex items-center rounded-full border bg-card">
      <button
        type="button"
        className={button}
        onClick={() => onChange(value - 1)}
        disabled={value <= min}
        aria-label={`Menos: ${label}`}
      >
        <Minus className="size-4" aria-hidden />
      </button>
      <output className="min-w-6 text-center font-medium tabular-nums" aria-label={label}>
        {value}
      </output>
      <button
        type="button"
        className={button}
        onClick={() => onChange(value + 1)}
        disabled={value >= max}
        aria-label={`Más: ${label}`}
      >
        <Plus className="size-4" aria-hidden />
      </button>
    </span>
  )
}

/** Una de las cosas que trae: cómo se llama, qué se puede elegir, cuántas, y si es libre. */
function PartField({
  part,
  menu,
  issue,
  example,
  onChange,
  onRemove,
}: {
  part: PartDraft
  menu: EditorMenu
  issue: string | null
  example: string
  onChange: (next: PartDraft) => void
  onRemove: (() => void) | null
}) {
  const id = useId()
  const name = part.label.trim() || example.toLowerCase()
  const missing = issue !== null && scopeCount(part.scope, menu) === 0
  return (
    <div
      className="space-y-3 rounded-2xl border bg-(--cream-tint) p-3.5"
      data-issue={issue ? '' : undefined}
    >
      <div className="flex items-center gap-2">
        <label htmlFor={`${id}-label`} className="sr-only">
          Cómo se llama
        </label>
        <Input
          id={`${id}-label`}
          value={part.label}
          onChange={(event) => onChange({ ...part, label: event.target.value })}
          maxLength={40}
          placeholder={`Por ejemplo: ${example}`}
          autoComplete="off"
          aria-invalid={issue !== null && !missing ? true : undefined}
          className="h-11 min-w-0 flex-1 bg-card font-medium placeholder:font-normal"
          data-testid="promo-part-label"
        />
        <Counter
          value={part.qty}
          min={1}
          max={6}
          label={`Cuántos ${name}`}
          onChange={(qty) => onChange({ ...part, qty })}
        />
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Quitar ${name}`}
            className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Trash2 className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      <ScopeButton
        value={part.scope}
        onChange={(scope) => {
          // Mientras no le pusieron nombre, se llama como lo que se eligió.
          const typed = part.label.trim() !== '' && part.label !== suggestLabel(part.scope, menu)
          onChange({ ...part, scope, label: typed ? part.label : suggestLabel(scope, menu) })
        }}
        menu={menu}
        title={
          part.label.trim()
            ? `¿Qué ${part.label.trim().toLowerCase()} entra?`
            : '¿Qué productos entran?'
        }
        empty="Elegir qué productos entran"
        allowAll={false}
        invalid={missing}
        testId="promo-part-scope"
      />
      {issue ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {issue}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label
          htmlFor={`${id}-free`}
          className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm"
        >
          <Switch
            id={`${id}-free`}
            checked={part.free}
            onCheckedChange={(free) => onChange({ ...part, free })}
            data-testid="promo-part-free"
          />
          <GlassWater className="size-4 text-muted-foreground" aria-hidden />
          <span>
            <span className="font-medium">Libre:</span> después de la primera, sin cargo
          </span>
        </label>
        {part.free ? (
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <button
              type="button"
              aria-pressed={part.freeMax === null}
              onClick={() => onChange({ ...part, freeMax: null })}
              className={cn(CHIP, 'min-h-10 px-3', part.freeMax === null ? CHIP_ON : CHIP_OFF)}
            >
              Sin límite
            </button>
            {part.freeMax === null ? (
              <button
                type="button"
                aria-pressed={false}
                onClick={() => onChange({ ...part, freeMax: 4 })}
                className={cn(CHIP, 'min-h-10 px-3', CHIP_OFF)}
              >
                Con límite
              </button>
            ) : (
              <span className="flex items-center gap-2">
                hasta
                <Counter
                  value={part.freeMax}
                  min={part.qty + 1}
                  max={50}
                  label="Hasta cuántas por promo"
                  onChange={(freeMax) => onChange({ ...part, freeMax })}
                />
                por promo
              </span>
            )}
          </span>
        ) : null}
      </div>
    </div>
  )
}

/** 2x1, 3x2, la segunda al 50 %… o la que se quiera. */
function DealField({
  draft,
  patch,
}: {
  draft: PromoDraft
  patch: (change: Partial<PromoDraft>) => void
}) {
  const preset = DEALS.some((deal) => deal.take === draft.take && deal.bp === draft.bp)
  const [custom, setCustom] = useState(!preset)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {DEALS.map((deal) => {
          const on = !custom && deal.take === draft.take && deal.bp === draft.bp
          return (
            <button
              key={`${deal.take}-${deal.bp}`}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setCustom(false)
                patch(deal)
              }}
              className={cn(CHIP, 'min-h-12 px-5 text-base', on ? CHIP_ON : CHIP_OFF)}
              data-testid={`promo-deal-${deal.take}-${deal.bp}`}
            >
              {nxmLabel(deal.take, deal.bp)}
            </button>
          )
        })}
        <button
          type="button"
          aria-pressed={custom}
          onClick={() => setCustom(true)}
          className={cn(CHIP, 'min-h-12 px-5 text-base', custom ? CHIP_ON : CHIP_OFF)}
        >
          Otra
        </button>
      </div>
      {custom ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
          Cada
          <Counter
            value={draft.take}
            min={2}
            max={12}
            label="Cada cuántas"
            onChange={(take) => patch({ take })}
          />
          una con
          <PercentField
            bp={draft.bp}
            max={100}
            presets={[]}
            onChange={(bp) => patch({ bp })}
            label="Cuánto menos"
          />
          menos
        </div>
      ) : null}
    </div>
  )
}

function PercentField({
  bp,
  max,
  presets = PERCENTS,
  label,
  onChange,
}: {
  bp: number
  max: number
  presets?: ReadonlyArray<number>
  label: string
  onChange: (bp: number) => void
}) {
  const id = useId()
  const preset = presets.includes(bp / 100)
  const [text, setText] = useState(() => (preset ? '' : String(bp / 100).replace('.', ',')))
  const type = (next: string) => {
    const clean = next.replace(/[^\d.,]/g, '').slice(0, 5)
    setText(clean)
    const value = Number(clean.replace(',', '.'))
    onChange(clean === '' || !Number.isFinite(value) ? 0 : Math.round(value * 100))
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {presets.map((percent) => (
        <button
          key={percent}
          type="button"
          aria-pressed={bp === percent * 100}
          onClick={() => {
            setText('')
            onChange(percent * 100)
          }}
          className={cn(CHIP, 'min-h-12 px-4 text-base', bp === percent * 100 ? CHIP_ON : CHIP_OFF)}
          data-testid={`promo-percent-${percent}`}
        >
          {percent} %
        </button>
      ))}
      <label
        htmlFor={id}
        className="flex h-12 items-center gap-1.5 rounded-full border bg-card px-4 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
      >
        <span className="sr-only">
          {label} (hasta {max})
        </span>
        <input
          id={id}
          inputMode="decimal"
          value={text}
          onChange={(event) => type(event.target.value)}
          placeholder={presets.length > 0 ? 'Otro' : undefined}
          className="w-11 bg-transparent text-right text-base font-medium outline-none tabular-nums placeholder:font-normal placeholder:text-muted-foreground"
        />
        <span aria-hidden className="text-muted-foreground">
          %
        </span>
      </label>
    </div>
  )
}

function MethodsField({
  value,
  onChange,
}: {
  value: PayMethod[] | null
  onChange: (next: PayMethod[] | null) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
        className={cn(CHIP, value === null ? CHIP_ON : CHIP_OFF)}
        data-testid="promo-method-any"
      >
        Cualquiera
      </button>
      {PAY_METHODS.map((method) => {
        const on = value?.includes(method) ?? false
        return (
          <button
            key={method}
            type="button"
            aria-pressed={on}
            onClick={() => {
              const next = PAY_METHODS.filter((each) =>
                each === method ? !on : (value?.includes(each) ?? false),
              )
              onChange(next.length === 0 || next.length === PAY_METHODS.length ? null : next)
            }}
            className={cn(CHIP, on ? CHIP_ON : CHIP_OFF)}
            data-testid={`promo-method-${method}`}
          >
            {METHOD_LABEL[method]}
          </button>
        )
      })}
    </div>
  )
}

function NeedsField({
  draft,
  patch,
  menu,
  invalid,
}: {
  draft: PromoDraft
  patch: (change: Partial<PromoDraft>) => void
  menu: EditorMenu
  invalid: boolean
}) {
  const needs = draft.needs
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={needs === null}
          onClick={() => patch({ needs: null })}
          className={cn(CHIP, needs === null ? CHIP_ON : CHIP_OFF)}
        >
          No, sola
        </button>
        <button
          type="button"
          aria-pressed={needs !== null}
          onClick={() => patch({ needs: needs ?? { per: 1, scope: EMPTY_SCOPE } })}
          className={cn(CHIP, needs !== null ? CHIP_ON : CHIP_OFF)}
          data-testid="promo-needs-on"
        >
          Sí, con otra cosa
        </button>
      </div>
      {needs ? (
        <div className="space-y-2.5 rounded-xl border bg-card p-3.5">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            Una por cada
            <Counter
              value={needs.per}
              min={1}
              max={12}
              label="Por cada cuántas"
              onChange={(per) => patch({ needs: { ...needs, per } })}
            />
            de
          </p>
          <ScopeButton
            value={needs.scope}
            onChange={(scope) => patch({ needs: { ...needs, scope } })}
            menu={menu}
            title="¿Con qué tiene que venir?"
            empty="Elegir con qué tiene que venir"
            allowAll={false}
            invalid={invalid}
            testId="promo-needs-scope"
          />
        </div>
      ) : null}
    </div>
  )
}

function SwitchRow({
  label,
  what,
  checked,
  onChange,
  testId,
}: {
  label: string
  what: string
  checked: boolean
  onChange: (next: boolean) => void
  testId: string
}) {
  const id = useId()
  return (
    <li>
      <label
        htmlFor={id}
        className="flex min-h-14 cursor-pointer items-center gap-4 px-4 py-2.5 transition-colors hover:bg-(--cream-tint)"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{label}</span>
          <span className="block text-[13px] text-muted-foreground text-pretty">{what}</span>
        </span>
        <Switch id={id} checked={checked} onCheckedChange={onChange} data-testid={testId} />
      </label>
    </li>
  )
}
